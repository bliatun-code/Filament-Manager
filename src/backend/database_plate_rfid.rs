//! Keep physical feeder identity with the execution, independently of the inventory.
//! A later registration can allocate a still-unpriced share but cannot run settlement again.
use super::{slot_allocations, whole_grams, Evidence, FeederUncertainty, Plan};
use crate::backend::{
    database_ids::new_id,
    database_loan_queries::spool_is_outbound_loan_locked,
    database_observed_rfid::positive_rfid,
    database_printer_live_events::insert_printer_live_event,
    database_printer_usage_sessions::execution_time,
    database_result::{InventoryError, InventoryResult},
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[path = "database_legacy_rfid.rs"]
mod legacy;
#[path = "database_plate_rfid_window.rs"]
mod window;

#[derive(Clone, Copy)]
pub struct LiveFeederRfid<'a> {
    pub tray_uuid: Option<&'a str>,
    pub tag_uid: Option<&'a str>,
    pub observed_at: &'a str,
    pub ambiguous: bool,
}

#[derive(PartialEq, Serialize, Deserialize)]
pub(super) struct Reading {
    tray_uuid: Option<String>,
    tag_uid: Option<String>,
    observed_at: String,
    fed_at: String,
    pub(super) ambiguous: bool,
}

impl Reading {
    pub(super) fn confirmed_tags(
        &self,
        start: &str,
        end: &str,
    ) -> Option<(Option<&str>, Option<&str>)> {
        (!self.ambiguous && self.during(start, end))
            .then_some((self.tray_uuid.as_deref(), self.tag_uid.as_deref()))
    }

    pub(super) fn capture(
        tag: LiveFeederRfid<'_>,
        fed_at: &str,
        start: &str,
        seen: &str,
    ) -> Option<Self> {
        let start = execution_time(start)?;
        let seen = execution_time(seen)?;
        let observed = execution_time(tag.observed_at)?;
        let fed = execution_time(fed_at)?;
        if !(start..=seen).contains(&observed)
            || !(start..=seen).contains(&fed)
            || seen - observed > time::Duration::minutes(3)
            || seen - fed > time::Duration::minutes(3)
        {
            return None;
        }
        let valid = |id| {
            positive_rfid(id)
                .filter(|s| s.len() <= 128 && !s.chars().any(char::is_control))
                .map(str::to_ascii_lowercase)
        };
        let tray_uuid = valid(tag.tray_uuid);
        let tag_uid = valid(tag.tag_uid);
        if !tag.ambiguous && tray_uuid.is_none() && tag_uid.is_none() {
            return None;
        }
        Some(Self {
            tray_uuid,
            tag_uid,
            observed_at: tag.observed_at.to_owned(),
            fed_at: fed_at.to_owned(),
            ambiguous: tag.ambiguous,
        })
    }

    fn has(&self, tag: &str) -> bool {
        [self.tray_uuid.as_deref(), self.tag_uid.as_deref()]
            .into_iter()
            .flatten()
            .any(|id| id.eq_ignore_ascii_case(tag))
    }

    fn overlaps(&self, other: &Self) -> bool {
        [other.tray_uuid.as_deref(), other.tag_uid.as_deref()]
            .into_iter()
            .flatten()
            .any(|tag| self.has(tag))
    }

    fn during(&self, start: &str, end: &str) -> bool {
        let (Some(start), Some(end)) = (execution_time(start), execution_time(end)) else {
            return false;
        };
        [self.observed_at.as_str(), self.fed_at.as_str()]
            .into_iter()
            .all(|s| execution_time(s).is_some_and(|at| (start..=end).contains(&at)))
    }
}

// Retain a pair only when witnessed together. A conflicting identity, even if the
// first roll later returns, prevents allocating the entire slot to a single roll.
pub(super) fn remember(data: &mut Evidence, slot: String, reading: Reading) {
    use std::collections::btree_map::Entry;
    match data.feeder_rfids.entry(slot) {
        Entry::Vacant(entry) => {
            entry.insert(reading);
        }
        Entry::Occupied(mut entry) => {
            let first = entry.get_mut();
            let changed =
                |a: &Option<String>, b: &Option<String>| matches!((a,b), (Some(x),Some(y)) if x!=y);
            if reading.ambiguous
                || !first.overlaps(&reading)
                || changed(&first.tray_uuid, &reading.tray_uuid)
                || changed(&first.tag_uid, &reading.tag_uid)
            {
                first.ambiguous = true;
            } else if !first.ambiguous
                && reading.tray_uuid.is_some()
                && reading.tag_uid.is_some()
                && (first.tray_uuid.is_none() || first.tag_uid.is_none())
            {
                *first = reading;
            }
        }
    }
}

fn unambiguous<'a>(data: &'a Evidence, slot: &str) -> Option<&'a Reading> {
    let tag = data.feeder_rfids.get(slot)?;
    if tag.ambiguous
        || !data.feeders.get(slot)?.is_empty()
        || matches!(
            data.feeder_uncertainty.get(slot),
            Some(FeederUncertainty::ChangedDuringPrint)
        )
        || data
            .feeder_rfids
            .iter()
            .any(|(key, other)| key != slot && tag.overlaps(other))
    {
        return None;
    }
    Some(tag)
}

// Freeze only the unassigned portions at settlement. Moving/deleting a spool
// later must never make its previously booked grams available again.
pub(super) fn save_pending(
    conn: &Connection,
    id: &str,
    data: &Evidence,
    plan: &Plan,
    mg: i64,
    success: bool,
    at: &str,
) -> InventoryResult<()> {
    if data.feeder_rfids.is_empty()
        || data
            .execution
            .as_ref()
            .and_then(|r| r.plate)
            .is_some_and(|p| p != plan.plate)
    {
        return Ok(());
    }
    let start: String = conn.query_row(
        "SELECT started_at FROM printer_live_usage_sessions WHERE id=?1",
        [id],
        |r| r.get(0),
    )?;
    let shares: BTreeMap<_, _> = slot_allocations(data, plan, mg, success)
        .into_iter()
        .filter(|(slot, mass)| {
            *mass > 0 && unambiguous(data, slot).is_some_and(|tag| tag.during(&start, at))
        })
        .collect();
    if !shares.is_empty() {
        let json = serde_json::to_string(&shares).map_err(|e| InventoryError::Db(e.to_string()))?;
        conn.execute(
            "UPDATE printer_live_usage_sessions SET plate_evidence_json=
            json_set(plate_evidence_json,'$.rfid_pending_mg',json(?2)) WHERE id=?1",
            params![id, json],
        )?;
    }
    Ok(())
}

struct Job {
    session: String,
    printer: String,
    start: String,
    end: String,
    total: i64,
    success: bool,
}

struct Share {
    slot: String,
    mg: i64,
    tray_uuid: Option<String>,
    tag_uid: Option<String>,
    surrounding_events: Option<(String, String)>,
}

fn direct(data: &Evidence, job: &Job, rfid: &str) -> Option<Share> {
    data.rfid_pending_mg.iter().find_map(|(slot, &mg)| {
        let tag = unambiguous(data, slot)?;
        (tag.has(rfid) && tag.during(&job.start, &job.end)).then(|| Share {
            slot: slot.clone(),
            mg,
            tray_uuid: tag.tray_uuid.clone(),
            tag_uid: tag.tag_uid.clone(),
            surrounding_events: None,
        })
    })
}

pub(crate) fn link_registered_spool(
    conn: &Connection,
    spool: &str,
    rfid: Option<&str>,
) -> InventoryResult<()> {
    let Some(rfid) = positive_rfid(rfid) else {
        return Ok(());
    };
    if spool_is_outbound_loan_locked(conn, spool)? {
        return Ok(());
    }
    // Materialize before writing. A spool can have fed multiple separate runs of the same file.
    let mut query = conn.prepare(
        "SELECT id, printer_id, started_at, finished_at, plate_estimated_mg, success, plate_evidence_json
         FROM printer_live_usage_sessions AS job
         WHERE source='BAMBU_LIVE' AND finished_at IS NOT NULL AND plate_estimated_mg > 0
           AND ((status='COMPLETED' AND success=1 AND plate_usage_source='plate')
             OR (status='FAILED' AND success=0 AND plate_usage_source='plate_progress'))
           AND CASE WHEN json_valid(plate_evidence_json) THEN
             json_extract(plate_evidence_json,'$.file_usage_settled')=1 AND (
               (instr(plate_evidence_json,'\"rfid_pending_mg\"')>0 AND instr(lower(plate_evidence_json),lower(?1))>0)
               OR (EXISTS(SELECT 1 FROM json_each(plate_evidence_json,'$.feeders') WHERE value='[]')
                   AND plate_estimated_mg > (SELECT coalesce(sum(plate_added_mg),0)
                       FROM printer_live_usage_session_spools WHERE session_id=job.id))
             ) END",
    )?;
    let jobs = query
        .query_map([rfid], |r| {
            Ok((
                Job {
                    session: r.get(0)?,
                    printer: r.get(1)?,
                    start: r.get(2)?,
                    end: r.get(3)?,
                    total: r.get(4)?,
                    success: r.get(5)?,
                },
                r.get::<_, String>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (job, raw) in jobs {
        let Ok(mut data) = super::decode(Some(&raw)) else {
            continue;
        };
        if !data.file_usage_settled || data.history_only || data.conflict || data.plan.is_none() {
            continue;
        }
        let session = &job.session;
        let total = job.total;
        let (prior, grams, conflict): (i64, i64, bool) = conn.query_row(
            "SELECT coalesce(sum(plate_added_mg),0), coalesce(sum(used_g),0),
                EXISTS(SELECT 1 FROM printer_live_usage_session_spools
                       WHERE session_id=?1 AND (spool_id=?2 OR plate_added_mg IS NULL OR plate_added_mg<0))
             FROM printer_live_usage_session_spools WHERE session_id=?1",
            params![session, spool],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        if conflict || prior >= total || grams != whole_grams(prior) {
            continue;
        }
        let share = match direct(&data, &job, rfid) {
            Some(share) => share,
            None => match window::find(conn, &job, &data, rfid, prior)? {
                Some(share) => share,
                None => continue,
            },
        };
        let Share {
            slot,
            mg,
            tray_uuid,
            tag_uid,
            surrounding_events,
        } = share;
        // A collision on either physical alias blocks the link, including an
        // alias claimed by another currently ineligible roll.
        let unique: bool = conn.query_row(
            "SELECT COUNT(*)=1 AND MAX(id=?1 AND status IN ('IN_STOCK','ASSIGNED','IN_USE','EMPTY'))
             FROM filament_spools WHERE deleted_at IS NULL AND trim(rfid_tag) COLLATE NOCASE IN (?2,?3)",
            params![spool, tray_uuid, tag_uid],
            |r| r.get(0),
        )?;
        if !unique || mg <= 0 || mg > total - prior {
            continue;
        }
        data.rfid_pending_mg.remove(&slot);
        // Change only these keys. Other execution metadata can have been
        // written by a newer build and should survive the history update.
        let pending = if data.rfid_pending_mg.is_empty() {
            None
        } else {
            Some(
                serde_json::to_string(&data.rfid_pending_mg)
                    .map_err(|e| InventoryError::Db(e.to_string()))?,
            )
        };
        conn.execute(
            "INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
             VALUES (?1,?2,?3,?4,?5)",
            params![new_id(), session, spool, whole_grams(prior+mg)-grams, mg],
        )?;
        conn.execute(
            "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(
                CASE WHEN ?2 IS NULL THEN json_remove(plate_evidence_json,'$.rfid_pending_mg')
                     ELSE json_set(plate_evidence_json,'$.rfid_pending_mg',json(?2)) END,
                '$.rfid_linked',json('true')) WHERE id=?1",
            params![session, pending],
        )?;
        let mut receipt = serde_json::json!({
            "session_id":session,"spool_id":spool,"slot_id":slot,"allocated_mg":mg,
            "unallocated_mg":total-prior-mg,"inventory_debited_g":0,"accounting":"history_only"
        });
        if let Some((before, after)) = surrounding_events {
            receipt["decision"] = "matching_rfid_before_and_after".into();
            receipt["prior_slot_event_id"] = before.into();
            receipt["later_slot_event_id"] = after.into();
        }
        insert_printer_live_event(conn, &job.printer, "LIVE_PLATE_RFID_LINKED", &receipt)?;
    }
    legacy::link(conn, None, Some(spool))?;
    Ok(())
}
