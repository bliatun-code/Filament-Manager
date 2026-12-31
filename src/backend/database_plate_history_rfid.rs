//! Reconcile multiple inventory IDs for one historical feeder. A deleted ID
//! can only be identified by observations made during this execution.
use super::Evidence;
use crate::backend::{
    database_observed_rfid::positive_rfid, database_printer_usage_sessions::execution_time,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use time::OffsetDateTime;

#[derive(Default)]
struct Slot {
    tray: Option<String>,
    uid: Option<String>,
    paired: bool,
    witnessed: BTreeSet<String>,
}

fn tag<'a>(event: &'a Value, key: &str) -> Option<&'a str> {
    positive_rfid(event[key].as_str())
}

fn consistent(saved: &mut Option<String>, value: Option<&str>) -> bool {
    let Some(value) = value else { return true };
    saved
        .get_or_insert_with(|| value.to_ascii_lowercase())
        .eq_ignore_ascii_case(value)
}

impl Slot {
    // A tag UID and tray UUID are aliases only if reported together. A
    // different value in either namespace is evidence of a possible refill.
    fn observe(&mut self, event: &Value, slot_event: bool, exact: bool) -> bool {
        let tray = tag(
            event,
            if slot_event {
                "observed_tray_uuid"
            } else {
                "tray_uuid"
            },
        );
        let mut uid = tag(event, "observed_tag_uid");
        // Even an unassigned replacement can disprove continuity. Only an
        // exact slot match can establish a new alias or use the legacy field.
        if slot_event && exact {
            self.paired |= tray.is_some() && uid.is_some();
            if tray.is_none() && uid.is_none() {
                uid = tag(event, "rfid_tag");
            }
        }
        consistent(&mut self.tray, tray)
            && consistent(&mut self.uid, uid)
            && (!exact || tray.is_some() || slot_event && uid.is_some())
            && (!slot_event || !exact || tag(event, "rfid_tag").is_none_or(|id| self.has(id)))
    }

    fn tags(&self) -> impl Iterator<Item = &str> {
        let uid = self
            .uid
            .as_deref()
            .filter(|uid| Some(*uid) != self.tray.as_deref());
        self.tray.as_deref().into_iter().chain(uid)
    }

    fn has(&self, id: &str) -> bool {
        self.tags().any(|t| t.eq_ignore_ascii_case(id))
    }

    // Only a surviving historical feeder can receive the allocation. Never
    // transfer history to an unrelated record created after this print.
    fn owner(
        &self,
        conn: &Connection,
        ids: &BTreeSet<String>,
        end: &str,
    ) -> rusqlite::Result<Option<String>> {
        if !self.paired && self.tags().count() > 1 {
            return Ok(None);
        }
        let mut owner = None;
        let mut by_id = conn.prepare_cached(
            "SELECT rfid_tag, deleted_at IS NULL AND status<>'DELETED', COALESCE(julianday(created_at)<=julianday(?2),0)
             FROM filament_spools WHERE id=?1",
        )?;
        for id in ids {
            let Some((tag, active, existed)) = by_id
                .query_row(params![id, end], |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, bool>(1)?,
                        r.get::<_, bool>(2)?,
                    ))
                })
                .optional()?
            else {
                continue;
            };
            let tag = positive_rfid(tag.as_deref());
            if !existed || tag.is_some_and(|t| !self.has(t)) {
                return Ok(None);
            }
            if active {
                if tag.is_none() || owner.is_some() {
                    return Ok(None);
                }
                owner = Some(id.clone());
            }
        }
        if let Some(id) = &owner {
            let mut other = conn.prepare_cached(
                "SELECT 1 FROM filament_spools WHERE deleted_at IS NULL AND rfid_tag IS NOT NULL
                   AND trim(rfid_tag)=?1 COLLATE NOCASE AND id<>?2",
            )?;
            for tag in self.tags() {
                if other.exists(params![tag, id])? {
                    return Ok(None);
                }
            }
        }
        Ok(owner)
    }
}

struct Run {
    printer: String,
    key: String,
    start: OffsetDateTime,
    end: OffsetDateTime,
    require_exact: bool,
}

impl Run {
    fn readings(
        &self,
        conn: &Connection,
        data: &Evidence,
        start: &str,
        end: &str,
    ) -> rusqlite::Result<Option<BTreeMap<String, Slot>>> {
        // created_at is SQLite UTC, while the measurement may have an offset.
        // Use the index to limit the scan, then compare the actual sample clocks.
        let mut statement = conn.prepare_cached(
            "SELECT event_type,payload_json FROM printer_live_events
             WHERE printer_id=?1 AND created_at>=date(?2,'unixepoch') AND created_at<date(?3,'unixepoch','+1 day')
               AND event_type IN ('LIVE_AUTO_SLOT_MATCHED','LIVE_AUTO_SLOT_EMPTIED','LIVE_AUTO_WEIGHT_SYNC','LIVE_AUTO_WEIGHT_REBASED',
                                  'LIVE_AUTO_WEIGHT_REJECTED','LIVE_AUTO_WEIGHT_IGNORED')")?;
        let mut rows = statement.query(params![
            self.printer,
            self.start.unix_timestamp(),
            self.end.unix_timestamp()
        ])?;
        let mut slots = BTreeMap::<String, Slot>::new();
        let mut other_tags = BTreeSet::new();
        if self.require_exact {
            // Newer sessions retain physical tag pairs even for a short feed
            // that never caused an AMS weight change.
            for (slot, reading) in &data.feeder_rfids {
                let Some(ids) = data.feeders.get(slot) else {
                    return Ok(None);
                };
                let Some((tray, uid)) = reading.confirmed_tags(start, end) else {
                    return Ok(None);
                };
                let proof = slots.entry(slot.clone()).or_default();
                proof.tray = positive_rfid(tray).map(str::to_ascii_lowercase);
                proof.uid = positive_rfid(uid).map(str::to_ascii_lowercase);
                proof.paired = proof.tray.is_some() && proof.uid.is_some();
                if proof.tags().next().is_none() {
                    return Ok(None);
                }
                proof.witnessed.clone_from(ids);
            }
        }
        while let Some(row) = rows.next()? {
            let kind: String = row.get(0)?;
            let Ok(event) = serde_json::from_str::<Value>(&row.get::<_, String>(1)?) else {
                continue;
            };
            let slot_event = kind.starts_with("LIVE_AUTO_SLOT_");
            let clock = if slot_event {
                "observed_at"
            } else {
                "weight_observed_at"
            };
            let Some(at) = event[clock]
                .as_str()
                .and_then(execution_time)
                .filter(|t| (self.start..=self.end).contains(t))
            else {
                continue;
            };
            let Some(slot) = event["slot_id"].as_str() else {
                continue;
            };
            let exact = if slot_event {
                kind == "LIVE_AUTO_SLOT_MATCHED" && event["reason"] == "exact_rfid"
            } else {
                event["source"] == "BAMBU_AMS"
                    && event["matched_inventory_mode"] == "exact_rfid"
                    && event["match_status"] == "clear_match"
            };
            let key = event["usage_session_key"].as_str();
            let Some(ids) = data.feeders.get(slot) else {
                // Unused slots can change freely. A sync for this job on an
                // unrecorded feeder, or the same tag on two slots, is ambiguous.
                if kind == "LIVE_AUTO_WEIGHT_SYNC" && key == Some(&self.key) {
                    return Ok(None);
                }
                for field in [
                    "tray_uuid",
                    "observed_tray_uuid",
                    "observed_tag_uid",
                    "rfid_tag",
                ] {
                    if let Some(tag) = tag(&event, field) {
                        other_tags.insert(tag.to_ascii_lowercase());
                    }
                }
                continue;
            };
            let proof = slots.entry(slot.to_owned()).or_default();
            if self.require_exact
                && (kind == "LIVE_AUTO_SLOT_EMPTIED"
                    || kind == "LIVE_AUTO_WEIGHT_SYNC"
                        && (!exact || event["usage_recorded_grams"] != 0))
            {
                return Ok(None);
            }
            if !proof.observe(&event, slot_event, exact)
                || event["printer_id"]
                    .as_str()
                    .is_some_and(|p| p != self.printer)
            {
                return Ok(None);
            }
            if !exact {
                continue;
            }
            let Some(id) = event["spool_id"].as_str().filter(|id| ids.contains(*id)) else {
                return Ok(None);
            };
            if slot_event {
                if data.observed_from_start() && !self.require_exact {
                    proof.witnessed.insert(id.to_owned());
                }
            } else if let Some(key) = key {
                if key != self.key {
                    return Ok(None);
                }
                // Rejected, ignored and unkeyed measurements can contradict a
                // match but never establish a registration's use on this job.
                if kind == "LIVE_AUTO_WEIGHT_SYNC"
                    && data
                        .first_feeder_at
                        .get(slot)
                        .and_then(|times| times.get(id))
                        .and_then(|time| execution_time(time))
                        .is_some_and(|first| (self.start..=at).contains(&first))
                {
                    proof.witnessed.insert(id.to_owned());
                }
            }
        }
        for slot in slots.values() {
            if slot.tags().any(|tag| !other_tags.insert(tag.to_owned())) {
                return Ok(None);
            }
        }
        Ok(Some(slots))
    }
}

pub(super) fn resolve(
    conn: &Connection,
    session: &str,
    data: &mut Evidence,
    require_exact: bool,
) -> rusqlite::Result<bool> {
    let from_start = data.observed_from_start() && !require_exact;
    // Automatic reconciliation has a fresh 100% FINISH report. The separate
    // historical picker has to prove completion from the last RUNNING sample.
    if !require_exact
        && !from_start
        && (data.execution.as_ref().and_then(|run| run.progress) != Some(100)
            || data.progress.as_ref().map(|p| p.0) != Some(100))
    {
        return Ok(false);
    }
    // Slot assignments do not carry a session key. Exclude any time interval
    // that could put them in another execution on the same printer.
    let execution = conn.query_row(
        "SELECT printer_id,session_key,started_at,finished_at FROM printer_live_usage_sessions u
         WHERE id=?1 AND NOT EXISTS(
             SELECT 1 FROM printer_live_usage_sessions other
             WHERE other.printer_id=u.printer_id AND other.id<>u.id
               AND julianday(other.started_at)<julianday(u.finished_at)
               AND (other.finished_at IS NULL OR julianday(other.finished_at)>julianday(u.started_at)))",
        [session],
        |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?)),
    ).optional()?;
    let Some((printer, key, start_raw, end)) = execution else {
        return Ok(false);
    };
    let (Some(start), Some(finished)) = (execution_time(&start_raw), execution_time(&end)) else {
        return Ok(false);
    };
    if start >= finished || key.trim().is_empty() {
        return Ok(false);
    }
    let run = Run {
        printer,
        key,
        start,
        end: finished,
        require_exact,
    };
    let Some(slots) = run.readings(conn, data, &start_raw, &end)? else {
        return Ok(false);
    };
    for (slot, ids) in &mut data.feeders {
        if from_start && ids.len() == 1 {
            continue;
        }
        let Some(proof) = slots.get(slot) else {
            return Ok(false);
        };
        // Without the start marker every registration on every slot needs
        // its own exact, session-keyed weight observation after first feed.
        if *ids != proof.witnessed {
            return Ok(false);
        }
        let Some(owner) = proof.owner(conn, ids, &end)? else {
            return Ok(false);
        };
        *ids = BTreeSet::from([owner]);
    }
    Ok(true)
}
