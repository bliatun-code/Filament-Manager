//! Fallback for a physical feeder with no in-job RFID. Never synthesize a feed
//! reading or replay settlement. The original receipt limits what is assignable.
use super::{execution_time, positive_rfid, slot_allocations, Evidence, Job, Share};
use rusqlite::{params, Connection};
use serde_json::Value;
use time::{Duration, OffsetDateTime};

// Bound idle time on either side independently. Long prints need not be short.
const MAX_GAP: Duration = Duration::hours(6);
const MAX_DELAY: Duration = Duration::minutes(3);

struct Event {
    id: String,
    kind: String,
    at: OffsetDateTime,
    fresh: bool,
    body: Value,
}

impl Event {
    fn pair(&self) -> Option<(&str, &str)> {
        let physical = match self.kind.as_str() {
            // This event clears the *old assignment* when a new tag is read.
            "LIVE_AUTO_SLOT_EMPTIED" => self.body["reason"] == "unknown_rfid_replacement",
            "LIVE_AUTO_SLOT_MATCHED" => self.body["reason"] == "exact_rfid",
            "LIVE_TRAY_RFID_OBSERVED" => true,
            _ => false,
        };
        if !physical || !self.fresh || self.body["ambiguous"] == true {
            return None;
        }
        if let Some(index) = self.body["slot_index"].as_i64()
            && !self.body["slot_id"]
                .as_str()?
                .ends_with(&format!("_slot_{index}"))
        {
            return None;
        }
        let tray = positive_rfid(self.body["observed_tray_uuid"].as_str())?;
        let uid = positive_rfid(self.body["observed_tag_uid"].as_str())?;
        if tray.eq_ignore_ascii_case(uid)
            || [tray, uid]
                .iter()
                .any(|v| v.len() > 128 || v.chars().any(char::is_control))
            || positive_rfid(self.body["rfid_tag"].as_str())
                .is_some_and(|id| !matches_tag((tray, uid), id))
        {
            return None;
        }
        Some((tray, uid))
    }

    fn consistent(&self, slot: &str, pair: (&str, &str)) -> bool {
        if matches!(self.kind.as_str(), "LIVE_OFFLINE" | "LIVE_ONLINE")
            || self.body["destination_slot_id"] == slot
        {
            return false;
        }
        if self.body["slot_id"] != slot {
            return self.body["slot_id"].is_string()
                && ![
                    "observed_tray_uuid",
                    "observed_tag_uid",
                    "rfid_tag",
                    "tray_uuid",
                ]
                .iter()
                .any(|k| {
                    self.body[k]
                        .as_str()
                        .is_some_and(|v| matches_tag(pair, v.trim()))
                });
        }
        if self.kind.starts_with("LIVE_AUTO_WEIGHT_") {
            // Weight events may carry an old identity. They can contradict
            // continuity but cannot provide either endpoint.
            return positive_rfid(self.body["tray_uuid"].as_str())
                .is_some_and(|id| pair.0.eq_ignore_ascii_case(id));
        }
        self.pair()
            .is_some_and(|(t, u)| pair.0.eq_ignore_ascii_case(t) && pair.1.eq_ignore_ascii_case(u))
    }
}

fn matches_tag((tray, uid): (&str, &str), id: &str) -> bool {
    tray.eq_ignore_ascii_case(id) || uid.eq_ignore_ascii_case(id)
}

fn events(
    conn: &Connection,
    job: &Job,
    start: OffsetDateTime,
    end: OffsetDateTime,
) -> rusqlite::Result<Vec<Event>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id,event_type,created_at,payload_json FROM printer_live_events
         WHERE printer_id=?1 AND created_at>=datetime(?2,'unixepoch') AND created_at<datetime(?3,'unixepoch')
           AND event_type IN ('LIVE_TRAY_RFID_OBSERVED','LIVE_TRAY_RFID_INVALIDATED',
              'LIVE_AUTO_SLOT_MATCHED','LIVE_AUTO_SLOT_EMPTIED','LIVE_AUTO_SLOT_METADATA_MATCHED',
              'LIVE_OFFLINE','LIVE_ONLINE','LIVE_MANUAL_SLOT_CLEARED','LIVE_AMS_AUTO_REFILL_RETAINED',
              'LIVE_AUTO_WEIGHT_SYNC','LIVE_AUTO_WEIGHT_REBASED','LIVE_AUTO_WEIGHT_REJECTED','LIVE_AUTO_WEIGHT_IGNORED')")?;
    let mut rows = stmt.query(params![
        job.printer,
        start.unix_timestamp() - MAX_GAP.whole_seconds() - 1,
        end.unix_timestamp() + (MAX_GAP + MAX_DELAY).whole_seconds() + 1
    ])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let kind: String = row.get(1)?;
        let Some(written) = execution_time(&row.get::<_, String>(2)?) else {
            return Ok(vec![]);
        };
        let body: Value = serde_json::from_str(&row.get::<_, String>(3)?).unwrap_or_default();
        let observed = body["weight_observed_at"]
            .as_str()
            .or_else(|| body["observed_at"].as_str())
            .and_then(execution_time);
        // SQLite's audit clock truncates fractions of a second. A later write
        // cannot turn a carried pre-print sample into a post-print observation.
        let fresh = observed.is_some_and(|at| {
            written.unix_timestamp() >= at.unix_timestamp() && written - at <= MAX_DELAY
        }) && body["printer_id"]
            .as_str()
            .is_none_or(|id| id == job.printer);
        result.push(Event {
            id: row.get(0)?,
            kind,
            at: observed.filter(|_| fresh).unwrap_or(written),
            fresh,
            body,
        });
    }
    Ok(result)
}

fn surrounding<'a>(
    events: &'a [Event],
    slot: &str,
    rfid: &str,
    start: OffsetDateTime,
    end: OffsetDateTime,
) -> Option<(&'a Event, &'a Event)> {
    let samples = events.iter().filter(|e| {
        e.body["slot_id"] == slot && e.pair().is_some_and(|pair| matches_tag(pair, rfid))
    });
    let before = samples
        .clone()
        .filter(|e| e.at < start && start - e.at <= MAX_GAP)
        .max_by_key(|e| e.at)?;
    let after = samples
        .filter(|e| e.at > end && e.at - end <= MAX_GAP)
        .min_by_key(|e| e.at)?;
    let pair = before.pair()?;
    events
        .iter()
        .filter(|e| {
            // Disconnections without a sample clock have second resolution.
            if e.fresh {
                (before.at..=after.at).contains(&e.at)
            } else {
                (before.at.unix_timestamp()..=after.at.unix_timestamp())
                    .contains(&e.at.unix_timestamp())
            }
        })
        .all(|e| e.consistent(slot, pair))
        .then_some((before, after))
}

// Account for every earlier link, including a direct in-print RFID on
// another slot. Purging a spool must never free that allocation for reuse.
fn unallocated(
    conn: &Connection,
    job: &Job,
    data: &Evidence,
    prior: i64,
    slot: &str,
) -> rusqlite::Result<bool> {
    let Some(plan) = &data.plan else {
        return Ok(false);
    };
    let mut query = conn.prepare_cached(
        "SELECT event_type,payload_json FROM printer_live_events
         WHERE printer_id=?1 AND event_type IN ('LIVE_PLATE_USAGE_SETTLED','LIVE_PLATE_RFID_LINKED')
         AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.session_id')=?2 END")?;
    let mut rows = query.query(params![job.printer, job.session])?;
    let mut original = None;
    let mut linked = 0;
    while let Some(row) = rows.next()? {
        let Ok(body) = serde_json::from_str::<Value>(&row.get::<_, String>(1)?) else {
            return Ok(false);
        };
        if row.get::<_, String>(0)? == "LIVE_PLATE_USAGE_SETTLED" {
            if original.is_some()
                || body["accounting"] != "file"
                || body["estimated_mg"] != job.total
                || body["plan_mg"] != plan.total_mg
                || body["plate_index"] != plan.plate
                || body["source"]
                    != if job.success {
                        "plate"
                    } else {
                        "plate_progress"
                    }
                || body["observed_used_g"] != 0
            {
                return Ok(false);
            }
            let Some(mg) = body["unallocated_mg"].as_i64() else {
                return Ok(false);
            };
            original = Some(mg);
        } else {
            let Some(mg) = body["allocated_mg"]
                .as_i64()
                .filter(|v| *v > 0 && *v <= prior - linked)
            else {
                return Ok(false);
            };
            if body["slot_id"] == slot || body["accounting"] != "history_only" {
                return Ok(false);
            }
            linked += mg;
        }
    }
    Ok(data.rfid_linked == (linked > 0) && original == Some(job.total - prior + linked))
}

pub(super) fn find(
    conn: &Connection,
    job: &Job,
    data: &Evidence,
    rfid: &str,
    prior: i64,
) -> rusqlite::Result<Option<Share>> {
    let (Some(start), Some(end), Some(plan)) = (
        execution_time(&job.start),
        execution_time(&job.end),
        data.plan.as_ref(),
    ) else {
        return Ok(None);
    };
    if start >= end
        || job.total > plan.total_mg
        || (job.success && job.total != plan.total_mg)
        || plan.total_mg > 1_000_000_000
        || plan
            .filament_mg
            .values()
            .any(|g| !(0..=1_000_000_000).contains(g))
        || data
            .execution
            .as_ref()
            .and_then(|e| e.plate)
            .is_some_and(|p| p != plan.plate)
        || data.feeder_rfids.values().any(|tag| tag.has(rfid))
    {
        return Ok(None);
    }
    let shares = slot_allocations(data, plan, job.total, job.success);
    let mut candidates = shares
        .into_iter()
        .filter(|(slot, mg)| {
            *mg > 0
                && *mg <= job.total - prior
                && data.feeders.get(slot).is_some_and(|ids| ids.is_empty())
                && !data.feeder_uncertainty.contains_key(slot)
                && !data.feeder_rfids.contains_key(slot)
                && !data.rfid_pending_mg.contains_key(slot)
        })
        .peekable();
    if candidates.peek().is_none() {
        return Ok(None);
    }
    let events = events(conn, job, start, end)?;
    let mut found = None;
    for (slot, mg) in candidates {
        let Some((before, after)) = surrounding(&events, &slot, rfid, start, end) else {
            continue;
        };
        let Some((tray, uid)) = before.pair() else {
            return Ok(None);
        };
        if found.is_some()
            || data
                .feeder_rfids
                .values()
                .any(|t| t.has(tray) || t.has(uid))
            || !unallocated(conn, job, data, prior, &slot)?
        {
            return Ok(None);
        }
        found = Some(Share {
            slot,
            mg,
            tray_uuid: Some(tray.to_owned()),
            tag_uid: Some(uid.to_owned()),
            surrounding_events: Some((before.id.clone(), after.id.clone())),
        });
    }
    Ok(found)
}
