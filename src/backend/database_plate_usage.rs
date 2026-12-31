//! Slicer estimates and physical feeder observations belong to one execution, including reprints.
use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::bambu_print_plate::BambuPrintPlate;
use super::database_core::FilamentDatabase;
use super::database_ids::new_id;
use super::database_loan_queries::spool_is_outbound_loan_locked;
use super::database_printer_usage_sessions::find_active_live_usage_session;
use super::database_result::{InventoryError, InventoryResult};
use super::database_spool_updates::set_spool_weight;
use super::database_spool_updates::update_spool_weight;

#[path = "database_plate_ams_corrections.rs"]
mod ams_corrections;
pub(crate) use ams_corrections::discrepancy as ams_discrepancy;
pub(crate) use ams_corrections::record_live_ams_correction;
pub use ams_corrections::LiveAmsInventoryCorrection;
#[path = "database_plate_rfid.rs"]
mod rfid;
pub(crate) use rfid::link_registered_spool;
pub use rfid::LiveFeederRfid;
#[path = "database_plate_history.rs"]
mod history;
pub use history::sources::{ProjectSlice, RecoveryFile, RecoveryJob, SavedUsage};
pub(crate) use history::{recover_finished_plate, recovery_layers};

#[derive(Default)]
pub struct LivePlateObservation<'a> {
    pub session_id: Option<&'a str>,
    /// The terminal MQTT frame was monitored on the same live subscription since layer zero.
    pub observed_from_start: bool,
    pub plate: Option<&'a BambuPrintPlate>,
    pub reported_plate_index: Option<i64>,
    pub current_layer: Option<i64>,
    pub total_layers: Option<i64>,
    /// Distinguish an explicit but unresolved tray map from a status-only delta.
    pub mapping_reported: bool,
    pub mapped_slots: BTreeMap<i64, String>,
    pub feeder_slot: Option<&'a str>,
    /// When physical feeding was confirmed, if separate from the last job status.
    pub feeder_at: Option<&'a str>,
    pub feeder_rfid: Option<LiveFeederRfid<'a>>,
    pub feeder_identity: LiveFeederIdentity<'a>,
    pub progress: Option<(i64, &'a str)>,
    pub start_time: Option<i64>,
}

#[derive(Default, Clone, Copy)]
pub enum LiveFeederIdentity<'a> {
    #[default]
    Confirmed,
    /// Physical tray evidence, a corroborated profile or the user's explicit override identifies this roll.
    Identified(&'a str),
    /// The active slot is known, but this observation cannot identify the physical roll.
    ConfiguredOnly,
    /// The database assignment can have changed since this physical sample was matched.
    Contradicted {
        spool_id: &'a str,
        observed_at: &'a str,
        actual_spool_id: Option<&'a str>,
    },
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum FeederUncertainty {
    ConfiguredOnly,
    AwaitingIdentity,
    ChangedDuringPrint,
}

#[derive(Default)]
pub struct LivePlateTerminal<'a> {
    pub observation: LivePlateObservation<'a>,
    pub progress: Option<(i64, &'a str)>,
    /// Fresh terminal report, never a display projection or a cached reading.
    pub report: Option<&'a super::database_printer_models::BambuLiveObservedStateRow>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Plan {
    sha256: String,
    plate: i64,
    total_mg: i64,
    filament_mg: BTreeMap<i64, i64>,
}

#[derive(Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Evidence {
    #[serde(skip_serializing_if = "Option::is_none")]
    execution: Option<super::database_printer_usage_sessions::StoredExecution>,
    plan: Option<Plan>,
    #[serde(skip_serializing_if = "Option::is_none")]
    planned_for_layers: Option<i64>,
    conflict: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    warmup_plan: bool,
    // Only a single change of archive on the same plate can be reviewed automatically.
    // An older receipt with an unexplained conflict must remain blocked.
    #[serde(skip_serializing_if = "Option::is_none")]
    superseded_plan: Option<Plan>,
    mapped_slots: BTreeMap<i64, String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    incomplete_mapping: bool,
    feeders: BTreeMap<String, BTreeSet<String>>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    feeder_rfids: BTreeMap<String, rfid::Reading>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    rfid_pending_mg: BTreeMap<String, i64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    rfid_linked: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    feeder_uncertainty: BTreeMap<String, FeederUncertainty>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    first_feeder_at: BTreeMap<String, BTreeMap<String, String>>,
    /// Positive means inventory already decreased. Rebounds reduce coverage on this roll only.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    ams_net_decrease_g: BTreeMap<String, i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    file_usage_settled: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    history_only: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    feeder_history_from_start: bool,
    progress: Option<(i64, String)>,
    start_time: Option<i64>,
}

impl Evidence {
    fn observed_from_start(&self) -> bool {
        self.feeder_history_from_start
    }

    // An RFID may be registered later. Keep the physical slot distinct from
    // the inventory binding, but never collapse a refill or a conflicting tag.
    fn sole_abort_slot(&self) -> Option<&str> {
        let (slot, ids) = self.feeders.first_key_value()?;
        (self.observed_from_start()
            && !self.incomplete_mapping
            && self.feeders.len() == 1
            && ids.len() <= 1
            && self.feeder_uncertainty.is_empty()
            && self
                .feeder_rfids
                .iter()
                .all(|(s, tag)| s == slot && !tag.ambiguous)
            && self.ams_net_decrease_g.keys().all(|id| ids.contains(id)))
        .then_some(slot.as_str())
    }
}

fn mg(g: f64) -> Option<i64> {
    (g.is_finite() && (0.0..=1_000_000.0).contains(&g)).then(|| (g * 1000.0).round() as i64)
}

fn whole_grams(mg: i64) -> i64 {
    (mg + 500) / 1000
}

/// The signed remainder belongs to this physical roll, even when a job rounds to zero grams.
fn debit_plate_balance(
    conn: &Connection,
    spool: &str,
    balance_g: i64,
    remainder_mg: i64,
    uncovered_mg: i64,
) -> InventoryResult<i64> {
    let due_mg = remainder_mg + uncovered_mg;
    let debited_g = whole_grams(due_mg).min(balance_g);
    let remaining_g = balance_g - debited_g;
    let mut next_remainder_mg = due_mg - debited_g * 1000;
    if remaining_g == 0 {
        // Do not carry an overdraft into a subsequent weighing.
        next_remainder_mg = next_remainder_mg.min(0);
    }
    if debited_g > 0 {
        set_spool_weight(
            conn,
            spool,
            Some(remaining_g),
            Some(remaining_g),
            Some(next_remainder_mg),
        )?;
        ams_discrepancy::after_plate(conn, spool, balance_g, remaining_g)?;
    } else if next_remainder_mg != remainder_mg {
        conn.execute(
            "UPDATE filament_spools SET plate_rounding_remainder_mg = ?2 WHERE id = ?1",
            params![spool, next_remainder_mg],
        )?;
    }
    Ok(debited_g)
}

impl Plan {
    fn from_plate(plate: &BambuPrintPlate) -> Option<Self> {
        let total_mg = mg(plate.weight_g)?;
        if plate.plate_index < 1 || plate.content_sha256.is_empty() {
            return None;
        }
        let mut filament_mg = BTreeMap::new();
        for filament in &plate.filaments {
            if filament.filament_id < 1
                || filament_mg
                    .insert(filament.filament_id, mg(filament.used_g)?)
                    .is_some()
            {
                return None;
            }
        }
        Some(Self {
            sha256: plate.content_sha256.clone(),
            plate: plate.plate_index,
            total_mg,
            filament_mg,
        })
    }
}

fn decode(raw: Option<&str>) -> InventoryResult<Evidence> {
    raw.map(serde_json::from_str)
        .transpose()
        .map(Option::unwrap_or_default)
        .map_err(|e| InventoryError::Db(e.to_string()))
}

fn encode(data: &Evidence) -> InventoryResult<String> {
    serde_json::to_string(data).map_err(|e| InventoryError::Db(e.to_string()))
}

impl FilamentDatabase {
    /// Older firmware can replay its last RUNNING snapshot after reconnection without an
    /// execution start ID. Wait for a newer, changed job progress report before reopening the
    /// same subtask. A different subtask or an already active execution is unaffected.
    pub fn live_plate_progress_can_reopen(
        &self,
        printer: &str,
        key: &str,
        progress: Option<(i64, &str)>,
    ) -> InventoryResult<bool> {
        let conn = self.connection();
        if find_active_live_usage_session(conn, printer, key)?.is_some() {
            return Ok(true);
        }
        let prefix = super::database_printer_usage_sessions::live_usage_session_key_prefix(key);
        let latest: Option<(String,Option<i64>)> = conn.query_row(
            "SELECT finished_at, json_extract(plate_evidence_json, '$.progress[0]')
             FROM printer_live_usage_sessions WHERE printer_id = ?1 AND finished_at IS NOT NULL
               AND plate_usage_source IS NOT NULL AND (session_key = ?2 OR session_key LIKE ?3 ESCAPE '\\')
             ORDER BY unixepoch(finished_at) DESC, started_at DESC, id DESC LIMIT 1",
            params![printer, key, prefix], |r| Ok((r.get(0)?,r.get(1)?)),
        ).optional()?;
        let Some((closed, last_percent)) = latest else {
            return Ok(true);
        };
        let Some((percent, at)) = progress else {
            return Ok(false);
        };
        let newer: bool = conn.query_row(
            "SELECT COALESCE(julianday(?1) > julianday(?2),0)",
            params![at, closed],
            |r| r.get(0),
        )?;
        Ok(newer && (0..100).contains(&percent) && last_percent != Some(percent))
    }

    /// Never reopen a finished execution from a retained RUNNING report. When a named
    /// job is reprinted without a terminal report, the printer start time distinguishes it.
    pub fn accept_live_plate_execution(
        &self,
        printer: &str,
        key: &str,
        start: i64,
        at: Option<&str>,
    ) -> InventoryResult<bool> {
        self.with_inventory_transaction(|conn| {
            let closed: bool = conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM printer_live_usage_sessions
                 WHERE printer_id = ?1 AND finished_at IS NOT NULL
                   AND json_extract(plate_evidence_json, '$.start_time') = ?2)",
                params![printer, start],
                |row| row.get(0),
            )?;
            if closed {
                return Ok(false);
            }
            if let Some(id) = find_active_live_usage_session(conn, printer, key)? {
                let previous: Option<i64> = conn.query_row(
                    "SELECT json_extract(plate_evidence_json, '$.start_time')
                     FROM printer_live_usage_sessions WHERE id = ?1",
                    [&id],
                    |row| row.get(0),
                )?;
                if let Some(previous) = previous
                    && previous != start
                {
                    if previous > start {
                        return Ok(false);
                    }
                    conn.execute(
                        "UPDATE printer_live_usage_sessions SET status = 'FAILED', success = 0,
                            finished_at = COALESCE(?2,last_seen_at) WHERE id = ?1",
                        params![id, at],
                    )?;
                }
            }
            Ok(true)
        })
    }

    pub fn finish_live_usage_with_plate(
        &self,
        printer: &str,
        key: &str,
        at: Option<&str>,
        success: bool,
        terminal: Option<LivePlateTerminal<'_>>,
    ) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| {
            super::database_printer_usage_sessions::finish_with_plate(
                conn, printer, key, at, success, terminal,
            )
        })
    }

    /// Capture a feeder against its current physical assignment under the same write lock.
    pub fn observe_live_plate_usage(
        &self,
        printer: &str,
        key: &str,
        input: LivePlateObservation<'_>,
    ) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| {
            let Some(id) = find_active_live_usage_session(conn, printer, key)? else {
                return Ok(());
            };
            if input.session_id.is_some_and(|expected| expected != id) {
                return Ok(());
            }
            observe_in_transaction(conn, printer, &id, input)
        })
    }
}

pub(super) fn observe_in_transaction(
    conn: &Connection,
    printer: &str,
    id: &str,
    input: LivePlateObservation<'_>,
) -> InventoryResult<()> {
    let (raw, observed_at, started_at): (Option<String>, String, String) = conn.query_row(
        "SELECT plate_evidence_json,last_seen_at,started_at FROM printer_live_usage_sessions WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let mut data = decode(raw.as_deref())?;
    if let Some(start) = input.start_time {
        if data.start_time.is_some_and(|seen| seen != start) {
            return Ok(());
        }
        data.start_time = Some(start);
    }
    // Replace on every observation. A new subscription cannot rely on a previous
    // process' feeder history to prove that only one material was used.
    data.feeder_history_from_start = input.observed_from_start;
    // A corrected layer count can make a previously unique plate ambiguous.
    // Discard its estimate even if the replacement file read never finishes.
    if let Some(plan) = &data.plan {
        let invalidated = match input.reported_plate_index {
            Some(index) => index != plan.plate,
            None => matches!((input.total_layers, data.planned_for_layers),
                (Some(reported), Some(planned)) if reported != planned),
        };
        if invalidated {
            data.plan = None;
            data.superseded_plan = None;
            data.warmup_plan = false;
            data.planned_for_layers = None;
        }
    }
    if let Some(plan) = input.plate.and_then(Plan::from_plate) {
        let warmup = input.current_layer == Some(0)
            && data.feeders.is_empty()
            && input.feeder_slot.is_none();
        if let Some(old) = data.plan.as_ref().filter(|old| **old != plan) {
            // An archive already observed during production must never be
            // replaced by a later upload with the same name and layer count.
            data.superseded_plan = (data.warmup_plan && !data.conflict
                && old.plate == plan.plate && old.sha256 != plan.sha256
                && matches!((input.current_layer,input.total_layers), (Some(layer),Some(n)) if (0..n).contains(&layer)))
                .then(|| old.clone());
            data.conflict = true;
        }
        data.warmup_plan = warmup && !data.conflict && (data.plan.is_none() || data.warmup_plan);
        data.plan = Some(plan);
        data.planned_for_layers = input
            .total_layers
            .filter(|_| input.reported_plate_index.is_none());
    }
    // A later explicit map can contain an unknown tray. The accumulated map
    // must not make that look like a fully confirmed single feeder at abort.
    if input.mapping_reported || !input.mapped_slots.is_empty() {
        data.incomplete_mapping = match &data.plan {
            Some(plan) => plan
                .filament_mg
                .iter()
                .any(|(id, mg)| *mg > 0 && !input.mapped_slots.contains_key(id)),
            // The G-code download may finish after the updated map. Until
            // then, any lost assignment could belong to a required color.
            None => data
                .mapped_slots
                .keys()
                .any(|id| !input.mapped_slots.contains_key(id)),
        };
    }
    for (filament, slot) in input.mapped_slots {
        if data
            .mapped_slots
            .get(&filament)
            .is_some_and(|old| old != &slot)
        {
            data.conflict = true;
            data.superseded_plan = None;
        }
        data.mapped_slots.insert(filament, slot);
    }
    if let Some(slot) = input.feeder_slot {
        let assignment: Option<Option<String>> = conn
            .query_row(
                "SELECT s.spool_id FROM ams_slots s JOIN ams_units u ON u.id = s.ams_id
                     WHERE u.printer_id = ?1 AND s.id = ?2",
                params![printer, slot],
                |row| row.get(0),
            )
            .optional()?;
        if assignment.is_some()
            && let (Some(tag), Some(at)) = (input.feeder_rfid, input.feeder_at)
            && let Some(reading) = rfid::Reading::capture(tag, at, &started_at, &observed_at)
        {
            rfid::remember(&mut data, slot.to_owned(), reading);
        }
        let spool = assignment.flatten();
        record_feeder(
            &mut data,
            slot,
            spool.as_deref(),
            input.feeder_identity,
            input.feeder_at.unwrap_or(&observed_at),
        );
    }
    if let Some((percent, at)) = input.progress.filter(|(p, _)| (0..=100).contains(p)) {
        data.progress = Some((percent, at.to_owned()));
    }
    let encoded = encode(&data)?;
    if data != Evidence::default() && raw.as_ref() != Some(&encoded) {
        conn.execute(
            "UPDATE printer_live_usage_sessions SET plate_evidence_json = ?2 WHERE id = ?1",
            params![id, encoded],
        )?;
    }
    Ok(())
}

fn record_feeder(
    data: &mut Evidence,
    slot: &str,
    assigned: Option<&str>,
    identity: LiveFeederIdentity<'_>,
    at: &str,
) {
    use FeederUncertainty::{AwaitingIdentity, ChangedDuringPrint, ConfiguredOnly};
    let spools = data.feeders.entry(slot.to_owned()).or_default();
    let previous = data.feeder_uncertainty.get(slot).copied();
    if previous == Some(ChangedDuringPrint) {
        return;
    }
    let mut actual = assigned;
    if let LiveFeederIdentity::Identified(id) = identity {
        actual = Some(id);
    }
    if let LiveFeederIdentity::Contradicted {
        spool_id,
        observed_at,
        actual_spool_id,
    } = identity
    {
        if spools.contains(spool_id) {
            // A cached observation from before the first feed cannot establish a later change.
            let time = |t: &str| {
                time::OffsetDateTime::parse(t, &time::format_description::well_known::Rfc3339).ok()
            };
            let first = data.first_feeder_at.get_mut(slot);
            if previous != Some(ConfiguredOnly)
                && first
                    .as_ref()
                    .and_then(|entries| entries.get(spool_id))
                    .and_then(|t| time(t))
                    .zip(time(observed_at))
                    .is_some_and(|(first, observed)| observed < first)
            {
                return;
            }
            if previous != Some(ConfiguredOnly) {
                data.feeder_uncertainty
                    .insert(slot.to_owned(), ChangedDuringPrint);
                return;
            }
            spools.remove(spool_id);
            if let Some(entries) = first {
                entries.remove(spool_id);
            }
        }
        // A verified RFID identifies the feeder even if the slot still shows the previous roll.
        actual = actual_spool_id.or(assigned.filter(|id| *id != spool_id));
        if actual.is_none() {
            data.feeder_uncertainty
                .insert(slot.to_owned(), AwaitingIdentity);
            return;
        }
    }
    let Some(assigned) = actual else {
        return;
    };
    if matches!(identity, LiveFeederIdentity::ConfiguredOnly) {
        if previous == Some(AwaitingIdentity) {
            return;
        }
        if spools.is_empty() {
            data.feeder_uncertainty
                .insert(slot.to_owned(), ConfiguredOnly);
        }
    } else {
        data.feeder_uncertainty.remove(slot);
        if previous == Some(ConfiguredOnly)
            && spools.contains(assigned)
            && let Some(first) = data.first_feeder_at.get_mut(slot)
        {
            first.insert(assigned.to_owned(), at.to_owned());
        }
    }
    spools.insert(assigned.to_owned());
    data.first_feeder_at
        .entry(slot.to_owned())
        .or_default()
        .entry(assigned.to_owned())
        .or_insert_with(|| at.to_owned());
}

/// The slot operation has already verified the auto-placement and applied the correction in this
/// transaction. Only relabel an unambiguous feeder from the same, still-unbooked physical run.
pub(crate) fn correct_open_plate_feeder(
    conn: &Connection,
    printer_id: &str,
    slot_id: &str,
    previous_id: &str,
    target_id: &str,
    estimated_at: &str,
) -> InventoryResult<()> {
    if previous_id == target_id {
        return Ok(());
    }
    let active: Option<(String, String)> = conn
        .query_row(
            "SELECT u.id,u.plate_evidence_json FROM printer_live_usage_sessions u
         WHERE u.printer_id = ?1 AND u.status = 'RUNNING' AND u.finished_at IS NULL
           AND u.plate_evidence_json IS NOT NULL AND u.total_used_g = 0
           AND (SELECT COUNT(*) FROM printer_live_usage_sessions other
                WHERE other.printer_id = ?1 AND other.finished_at IS NULL) = 1
           AND unixepoch(?3) BETWEEN unixepoch(u.started_at) AND unixepoch(u.last_seen_at)
           AND NOT EXISTS (SELECT 1 FROM printer_live_usage_session_spools part
                           WHERE part.session_id = u.id AND part.used_g > 0)
           AND EXISTS (SELECT 1 FROM ams_slots slot JOIN ams_units unit ON unit.id = slot.ams_id
                       WHERE unit.printer_id = ?1 AND slot.id = ?2 AND slot.spool_id = ?4)",
            params![printer_id, slot_id, estimated_at, target_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((id, raw)) = active else {
        return Ok(());
    };
    let mut evidence = decode(Some(&raw))?;
    if evidence.conflict
        || bound_spool(&evidence, slot_id) != Some(previous_id)
        || evidence.ams_net_decrease_g.contains_key(previous_id)
    {
        return Ok(());
    }
    evidence
        .feeders
        .insert(slot_id.to_owned(), BTreeSet::from([target_id.to_owned()]));
    if let Some(first) = evidence.first_feeder_at.get_mut(slot_id)
        && let Some(at) = first.remove(previous_id)
    {
        first.insert(target_id.to_owned(), at);
    }
    conn.execute(
        "UPDATE printer_live_usage_sessions SET plate_evidence_json = ?2 WHERE id = ?1",
        params![id, encode(&evidence)?],
    )?;
    Ok(())
}

/// When an anonymous stream acquires a subtask ID, both sets of feeder observations must survive.
pub(super) fn merge_evidence(conn: &Connection, target: &str, source: &str) -> InventoryResult<()> {
    let read = |id: &str| -> InventoryResult<Evidence> {
        let raw: Option<String> = conn.query_row(
            "SELECT plate_evidence_json FROM printer_live_usage_sessions WHERE id = ?1",
            [id],
            |row| row.get(0),
        )?;
        decode(raw.as_deref())
    };
    let mut kept = read(target)?;
    let old = read(source)?;
    if old == Evidence::default() {
        return Ok(());
    }
    kept.superseded_plan = None;
    kept.warmup_plan = false;
    kept.conflict |= old.conflict
        || matches!((&kept.plan, &old.plan), (Some(a), Some(b)) if a != b)
        || matches!((kept.start_time,old.start_time), (Some(a),Some(b)) if a != b);
    if kept.plan.is_none() {
        kept.plan = old.plan;
        kept.planned_for_layers = old.planned_for_layers;
    }
    kept.start_time = kept.start_time.or(old.start_time);
    kept.execution = kept.execution.or(old.execution);
    kept.incomplete_mapping |= old.incomplete_mapping;
    for (id, slot) in old.mapped_slots {
        kept.conflict |= kept
            .mapped_slots
            .get(&id)
            .is_some_and(|current| current != &slot);
        kept.mapped_slots.insert(id, slot);
    }
    for (slot, spools) in &old.feeders {
        use FeederUncertainty::{AwaitingIdentity, ChangedDuringPrint, ConfiguredOnly};
        let earlier = old.feeder_uncertainty.get(slot).copied();
        let Some(kept_spools) = kept.feeders.get(slot) else {
            if let Some(state) = earlier {
                kept.feeder_uncertainty.insert(slot.to_owned(), state);
            }
            continue;
        };
        let later = kept.feeder_uncertainty.get(slot).copied();
        let merged = match (earlier, later) {
            (Some(ChangedDuringPrint), _) | (_, Some(ChangedDuringPrint)) => {
                Some(ChangedDuringPrint)
            }
            (Some(AwaitingIdentity), _) if !kept_spools.is_empty() => Some(ChangedDuringPrint),
            (_, Some(AwaitingIdentity)) if !spools.is_empty() => Some(ChangedDuringPrint),
            (Some(AwaitingIdentity), _) | (_, Some(AwaitingIdentity)) => Some(AwaitingIdentity),
            (Some(ConfiguredOnly), Some(ConfiguredOnly)) => Some(ConfiguredOnly),
            _ => None,
        };
        if let Some(state) = merged {
            kept.feeder_uncertainty.insert(slot.clone(), state);
        } else {
            kept.feeder_uncertainty.remove(slot);
        }
    }
    for (slot, reading) in old.feeder_rfids {
        rfid::remember(&mut kept, slot, reading);
    }
    for (slot, spools) in old.feeders {
        kept.feeders.entry(slot).or_default().extend(spools);
    }
    for (slot, spools) in old.first_feeder_at {
        for (spool, at) in spools {
            let first = kept
                .first_feeder_at
                .entry(slot.clone())
                .or_default()
                .entry(spool)
                .or_insert_with(|| at.clone());
            if at < *first {
                *first = at;
            }
        }
    }
    for (spool, grams) in old.ams_net_decrease_g {
        *kept.ams_net_decrease_g.entry(spool).or_default() += grams;
    }
    if old.progress.as_ref().map(|(_, t)| t) > kept.progress.as_ref().map(|(_, t)| t) {
        kept.progress = old.progress;
    }
    conn.execute(
        "UPDATE printer_live_usage_sessions SET plate_evidence_json = ?2 WHERE id = ?1",
        params![target, encode(&kept)?],
    )?;
    Ok(())
}

fn bound_spool<'a>(data: &'a Evidence, slot: &str) -> Option<&'a str> {
    if matches!(
        data.feeder_uncertainty.get(slot),
        Some(FeederUncertainty::ChangedDuringPrint | FeederUncertainty::AwaitingIdentity)
    ) {
        return None;
    }
    let ids = data.feeders.get(slot)?;
    (ids.len() == 1).then(|| ids.first().unwrap().as_str())
}

fn allocations(
    data: &Evidence,
    plan: &Plan,
    target_mg: i64,
    success: bool,
) -> BTreeMap<String, i64> {
    let mut result = BTreeMap::new();
    for (slot, mg) in slot_allocations(data, plan, target_mg, success) {
        if let Some(spool) = bound_spool(data, &slot) {
            *result.entry(spool.to_owned()).or_default() += mg;
        }
    }
    result
}

// A local watcher may record a failed attempt only if the entire estimate
// actually landed on the sole witnessed spool. A planned palette, an archive
// by itself or an old weight-based row cannot certify an interrupted job.
pub(super) fn interrupted_archive(conn: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    let mut query = conn.prepare_cached(
        "SELECT u.plate_evidence_json, u.plate_estimated_mg, part.spool_id, a.metadata
         FROM printer_live_usage_sessions u
         JOIN printer_live_usage_session_spools part ON part.session_id=u.id
         JOIN project_plate_archive a ON a.printer_id=u.printer_id
           AND a.digest=json_extract(u.plate_evidence_json,'$.plan.sha256')
           AND a.plate=json_extract(u.plate_evidence_json,'$.execution.plate')
         WHERE u.id=?1 AND u.source='BAMBU_LIVE' AND u.status='FAILED' AND u.success=0
           AND u.plate_usage_source='plate_progress' AND u.plate_estimated_mg>0
           AND part.plate_added_mg=u.plate_estimated_mg AND part.used_g=u.total_used_g
           AND NOT EXISTS (SELECT 1 FROM printer_live_usage_session_spools other
                           WHERE other.session_id=u.id AND other.id<>part.id)",
    )?;
    let mut rows = query.query([id])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let raw: String = row.get(0)?;
    let mg: i64 = row.get(1)?;
    let spool: String = row.get(2)?;
    let archive: String = row.get(3)?;
    let (Ok(data), Ok(plate)) = (decode(Some(&raw)), serde_json::from_str(&archive)) else {
        return Ok(None);
    };
    let Some(plan) = Plan::from_plate(&plate) else {
        return Ok(None);
    };
    if data.history_only
        || data.conflict
        || !data.file_usage_settled
        || data.plan.as_ref() != Some(&plan)
        || mg > plan.total_mg
        || !super::database_project_library::digest(&plan.sha256)
        || data.sole_abort_slot().and_then(|s| bound_spool(&data, s)) != Some(spool.as_str())
        || allocations(&data, &plan, mg, false).get(&spool) != Some(&mg)
    {
        return Ok(None);
    }
    Ok(Some(plan.sha256))
}

// Resolve the slicer's plan to observed physical feeders before looking up inventory IDs.
// An unregistered feeder can still have a precise share of the finished job.
fn slot_allocations(
    data: &Evidence,
    plan: &Plan,
    target_mg: i64,
    success: bool,
) -> BTreeMap<String, i64> {
    let used: Vec<_> = plan.filament_mg.iter().filter(|(_, g)| **g > 0).collect();
    let mut result = BTreeMap::new();
    if used.len() == 1 && data.feeders.len() == 1 {
        let slot = data.feeders.first_key_value().unwrap().0;
        if used
            .first()
            .and_then(|(id, _)| data.mapped_slots.get(id))
            .is_none_or(|mapped| mapped == slot)
        {
            result.insert(slot.to_owned(), target_mg);
        }
        return result;
    }
    if used.is_empty() {
        return result;
    }
    // A refill or unknown extra feeder makes the slicer's original allocation ambiguous.
    if data
        .feeders
        .keys()
        .any(|slot| !data.mapped_slots.values().any(|mapped| mapped == slot))
    {
        return result;
    }
    let parts: i64 = used.iter().map(|(_, g)| **g).sum();
    if (parts - plan.total_mg).abs() > 10 * used.len() as i64 {
        return result;
    }
    if !success {
        // The printer can route several virtual colors through one slot.
        // Require a complete mapping before summing the physical roll's cap.
        let mut slot_plans = BTreeMap::new();
        for (filament, grams) in &used {
            let Some(slot) = data.mapped_slots.get(filament) else {
                return result;
            };
            *slot_plans.entry(slot.as_str()).or_insert(0_i64) += **grams;
        }
        if data.feeders.len() == 1 {
            if let Some(slot) = data.sole_abort_slot()
                && let Some(planned) = slot_plans.get(slot)
            {
                result.insert(slot.to_owned(), target_mg.min(*planned));
            }
            return result;
        }
        // Seeing all planned feeders allows a proportional estimate even after a late join.
        if slot_plans.len() != used.len()
            || !slot_plans
                .keys()
                .copied()
                .eq(data.feeders.keys().map(String::as_str))
        {
            return result;
        }
    }
    // Each cumulative boundary is rounded once, so the final parts sum to the plate total.
    let mut cumulative = 0_i64;
    let mut boundary = 0_i64;
    for (filament, grams) in used {
        cumulative += grams;
        let next = (cumulative * target_mg + parts / 2) / parts;
        if let Some(slot) = data
            .mapped_slots
            .get(filament)
            .filter(|slot| success || !data.feeder_uncertainty.contains_key(*slot))
        {
            *result.entry(slot.to_owned()).or_default() += next - boundary;
        }
        boundary = next;
    }
    result
}

pub(crate) fn settle(
    conn: &Connection,
    id: &str,
    success: bool,
    at: &str,
    terminal_progress: Option<(i64, &str)>,
) -> InventoryResult<()> {
    let (raw, measured, printer): (Option<String>, i64, String) = conn.query_row(
        "SELECT plate_evidence_json, total_used_g, printer_id FROM printer_live_usage_sessions
         WHERE id = ?1 AND plate_usage_source IS NULL",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let data = decode(raw.as_deref())?;
    let Some(plan) = data.plan.as_ref().filter(|_| !data.conflict) else {
        return Ok(());
    };
    let fresh_fraction = |value: Option<(i64, &str)>| -> InventoryResult<Option<i64>> {
        let Some((percent, when)) = value.filter(|(p, _)| (0..=100).contains(p)) else {
            return Ok(None);
        };
        let fresh: bool = conn.query_row(
            "SELECT COALESCE(unixepoch(?1)-unixepoch(?2) BETWEEN 0 AND 180,0)",
            params![at, when],
            |r| r.get(0),
        )?;
        Ok(fresh.then_some(percent))
    };
    let last = fresh_fraction(data.progress.as_ref().map(|(p, t)| (*p, t.as_str())))?;
    let current = fresh_fraction(terminal_progress)?;
    let percent = current.filter(|p| *p > 0).or(last).or(current);
    let (target, source) = if success {
        let source = if measured == 0 {
            "plate"
        } else if measured * 1000 >= plan.total_mg {
            "observed_weight"
        } else {
            "plate_with_observed_weight"
        };
        (Some(plan.total_mg), source)
    } else if measured > 0 {
        (None, "observed_weight")
    } else if let Some(percent) = percent {
        (Some((plan.total_mg * percent + 50) / 100), "plate_progress")
    } else {
        (None, "unknown")
    };
    // Upgrading an open execution can leave an irrevocably posted weight-based usage line.
    // Preserve that legacy basis. New AMS observations update inventory and never create one.
    let legacy = measured > 0;
    let mut debited = 0;
    let mut attributed = 0;
    let mut covered_by_ams = 0;
    let mut covered_mg = 0;
    if let Some(target) = target {
        let budget = (whole_grams(target) - measured).max(0);
        let allocation = allocations(&data, plan, target, success);
        let mut cumulative = 0;
        let mut boundary = 0;
        for (spool, planned) in allocation {
            cumulative += planned;
            let next = whole_grams(cumulative);
            let spool_target = next - boundary;
            boundary = next;
            let previous: i64 = conn.query_row(
                "SELECT COALESCE(SUM(used_g),0) FROM printer_live_usage_session_spools
                 WHERE session_id = ?1 AND spool_id = ?2",
                params![id, spool],
                |r| r.get(0),
            )?;
            let current: Option<(String, Option<i64>, i64)> = conn.query_row(
                "SELECT s.id, COALESCE(f.current_weight_g, f.remaining_g), f.plate_rounding_remainder_mg FROM filament_spools f
                 JOIN ams_slots s ON s.spool_id = f.id JOIN ams_units u ON u.id = s.ams_id
                 WHERE f.id = ?1 AND f.deleted_at IS NULL AND f.status IN ('ASSIGNED','IN_USE') AND u.printer_id = ?2",
                params![spool, printer], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            ).optional()?;
            let Some((slot, weight, remainder_mg)) = current else {
                continue;
            };
            if bound_spool(&data, &slot) != Some(&spool)
                || spool_is_outbound_loan_locked(conn, &spool)?
            {
                continue;
            }
            if legacy && weight.is_none() {
                continue;
            }
            let available = weight.unwrap_or(0).max(0);
            let outstanding = if legacy {
                (spool_target - previous).max(0).min(budget - attributed)
            } else {
                spool_target
            };
            let ams_decrease_g = data
                .ams_net_decrease_g
                .get(&spool)
                .copied()
                .unwrap_or(0)
                .max(0);
            let already_debited = ams_decrease_g.min(outstanding);
            let uncovered_mg = if legacy {
                (outstanding - already_debited) * 1000
            } else {
                (planned - ams_decrease_g.saturating_mul(1000)).max(0)
            };
            // A percentage at cancellation is an estimate. When AMS has
            // already reduced this sole feeder's stock, book the estimate
            // for cost only. Do not carry its difference into a later print.
            let keep_ams_balance =
                !success && ams_decrease_g > 0 && data.sole_abort_slot() == Some(slot.as_str());
            let added = if weight.is_some() && !keep_ams_balance {
                debit_plate_balance(conn, &spool, available, remainder_mg, uncovered_mg)?
            } else {
                0
            };
            let (used_g, plate_mg) = if legacy {
                (
                    added + already_debited,
                    (planned - previous * 1000)
                        .max(0)
                        .min((target - measured * 1000 - covered_mg).max(0))
                        .min(
                            available
                                .saturating_add(already_debited)
                                .saturating_mul(1000),
                        ),
                )
            } else {
                (spool_target, planned)
            };
            if used_g > 0 || plate_mg > 0 {
                conn.execute(
                    "INSERT INTO printer_live_usage_session_spools (id, session_id, spool_id, used_g, plate_added_mg)
                     VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(session_id,spool_id) DO UPDATE SET
                     used_g = used_g + excluded.used_g, plate_added_mg = excluded.plate_added_mg",
                    params![new_id(),id,spool,used_g,plate_mg],
                )?;
            }
            attributed += used_g;
            debited += added;
            covered_by_ams += already_debited;
            covered_mg += plate_mg;
        }
    }
    conn.execute(
        "UPDATE printer_live_usage_sessions SET plate_estimated_mg = ?2, plate_usage_source = ?3,
         total_used_g = MAX(total_used_g, COALESCE(?4, 0)),
         plate_evidence_json=json_set(plate_evidence_json,'$.file_usage_settled',json(?5)) WHERE id = ?1",
        params![id, target, source, target.map(whole_grams),if legacy {"false"} else {"true"}],
    )?;
    super::database_printer_live_events::insert_printer_live_event(
        conn,
        &printer,
        "LIVE_PLATE_USAGE_SETTLED",
        &serde_json::json!({
            "session_id": id, "source": source, "plate_index": plan.plate,
            "plan_mg": plan.total_mg, "estimated_mg": target, "observed_used_g": measured,
            "accounting": if legacy {"legacy_recorded_weight"} else {"file"},
            "extra_attributed_g": debited, "progress_percent": percent,
            "inventory_debited_g": debited, "attributed_job_g": attributed + measured,
            "covered_by_ams_g": covered_by_ams,
            "unallocated_g": target.map(|n|(whole_grams(n)-measured-attributed).max(0)),
            "unallocated_mg": target.filter(|_| !legacy).map(|n| (n - covered_mg).max(0)),
        }),
    )?;
    if !legacy && let Some(mg) = target.filter(|mg| *mg > covered_mg) {
        rfid::save_pending(conn, id, &data, plan, mg, success, at)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "database_plate_usage_tests.rs"]
mod tests;
