//! Independent physical measurements can confirm a persistent discrepancy on one assigned roll.
use super::{matches_physical_target, review_key, timestamp, LiveAmsInventoryCorrection};
use crate::backend::database_plate_usage::{bound_spool, decode};
use crate::backend::database_printer_usage_sessions::live_usage_session_key_prefix;
use crate::backend::database_result::{InventoryError, InventoryResult};
use crate::backend::database_settings::{delete_setting, get_setting, set_setting};
use crate::backend::filament_database::FilamentDatabase;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use time::Duration;

const MAX_AGE: Duration = Duration::days(7);
const SAMPLE_INTERVAL: Duration = Duration::minutes(5);

#[derive(Serialize, Deserialize)]
struct Sample {
    at: String,
    g: i64,
    session: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Series {
    slot: String,
    tag: String,
    expected: i64,
    nominal: i64,
    first: Sample,
    first_for_run: Option<Sample>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    relative_floor: Option<Sample>,
    latest: Sample,
    min: i64,
    max: i64,
    spaced_count: u8,
    last_spaced_at: String,
    coverage: Option<i64>,
    confirmed: bool,
}

impl Series {
    fn new(
        input: &LiveAmsInventoryCorrection<'_>,
        expected: i64,
        nominal: i64,
        session: Option<&str>,
    ) -> Self {
        let sample = || Sample {
            at: input.observed_at.into(),
            g: input.observed_g,
            session: session.map(str::to_owned),
        };
        Self {
            slot: input.slot_id.into(),
            tag: input.matched_rfid.trim().into(),
            expected,
            nominal,
            first: sample(),
            first_for_run: session.is_some().then(sample),
            relative_floor: None,
            latest: sample(),
            min: input.observed_g,
            max: input.observed_g,
            spaced_count: 1,
            last_spaced_at: input.observed_at.into(),
            coverage: None,
            confirmed: false,
        }
    }
}

fn key(spool: &str) -> String {
    format!("bambu_ams_discrepancy:{spool}")
}

fn read(conn: &Connection, spool: &str) -> InventoryResult<Option<Series>> {
    get_setting(conn, &key(spool))?
        .map(|v| serde_json::from_str(&v).map_err(|e| InventoryError::Db(e.to_string())))
        .transpose()
}

fn save(conn: &Connection, spool: &str, series: &Series) -> InventoryResult<()> {
    let json = serde_json::to_string(series).map_err(|e| InventoryError::Db(e.to_string()))?;
    set_setting(conn, &key(spool), &json)
}

pub(crate) fn clear(conn: &Connection, spool: &str) -> InventoryResult<()> {
    delete_setting(conn, &key(spool))
}

/// The unchanged/accepted measurement before a plate debit is also an independent physical
/// baseline for a later deliberate scan. Ordinary repeated publications keep plate debits.
pub(super) fn baseline(
    conn: &Connection,
    input: &LiveAmsInventoryCorrection<'_>,
    nominal: i64,
    session: Option<&str>,
) -> InventoryResult<()> {
    save(
        conn,
        input.spool_id,
        &Series::new(input, input.observed_g, nominal, session),
    )
}

/// Plate debits are known inventory changes. Keep a prior unfinished series across them.
pub(crate) fn after_plate(
    conn: &Connection,
    spool: &str,
    before: i64,
    after: i64,
) -> InventoryResult<()> {
    if let Some(mut series) = read(conn, spool)? {
        if series.expected != before {
            return clear(conn, spool);
        }
        series.expected = after;
        series.coverage = None;
        series.confirmed = false;
        save(conn, spool, &series)?;
    }
    Ok(())
}

fn feeder_session(
    conn: &Connection,
    input: &LiveAmsInventoryCorrection<'_>,
    session_key: Option<&str>,
) -> InventoryResult<Option<String>> {
    let Some(session_key) = session_key else {
        return Ok(None);
    };
    let mut stmt = conn.prepare(
        "SELECT id,plate_evidence_json FROM printer_live_usage_sessions
        WHERE printer_id=?1 AND (session_key=?2 OR session_key LIKE ?3 ESCAPE '\\')
        AND julianday(started_at)<=julianday(?4)
        AND julianday(?4)<=julianday(coalesce(finished_at,datetime(last_seen_at,'+3 minutes')))
        LIMIT 2",
    )?;
    let mut rows = stmt.query(params![
        input.printer_id,
        session_key,
        live_usage_session_key_prefix(session_key),
        input.observed_at
    ])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let id: String = row.get(0)?;
    let raw: Option<String> = row.get(1)?;
    if rows.next()?.is_some() {
        return Ok(None);
    }
    let e = decode(raw.as_deref())?;
    let first = e
        .first_feeder_at
        .get(input.slot_id)
        .and_then(|rolls| rolls.get(input.spool_id))
        .and_then(|at| timestamp(at));
    Ok((!e.conflict
        && bound_spool(&e, input.slot_id) == Some(input.spool_id)
        && first
            .zip(timestamp(input.observed_at))
            .is_some_and(|(first, measured)| first <= measured))
    .then_some(id))
}

impl FilamentDatabase {
    /// The AMS can count down while still above the user's inventory balance.
    /// Count only new lows for this exact feeder in one open run. Keep the
    /// absolute instrument reading separate from the relative inventory change.
    pub fn apply_live_ams_relative_drop(
        &self,
        input: &LiveAmsInventoryCorrection<'_>,
    ) -> InventoryResult<Option<i64>> {
        let apply = |conn: &Connection| {
            let (Some(id), Some(stock)) = (input.session_id, input.previous_g) else {
                return Ok(None);
            };
            if stock <= 0
                || input.observed_g <= stock
                || !matches_physical_target(conn, input)?
                || get_setting(conn, &review_key(input.spool_id))?.as_deref()
                    != Some(input.observed_at)
            {
                return Ok(None);
            }
            let Some(mut s) = read(conn, input.spool_id)?.filter(|s| {
                s.slot == input.slot_id
                    && s.tag.eq_ignore_ascii_case(input.matched_rfid.trim())
                    && s.expected == stock
                    && s.latest.at == input.observed_at
                    && s.latest.g == input.observed_g
                    && !s.confirmed
                    && input.observed_g - stock <= (s.nominal / 50).max(1)
            }) else {
                return Ok(None);
            };
            let key: Option<String> = conn
                .query_row(
                    "SELECT session_key FROM printer_live_usage_sessions
                 WHERE id=?1 AND printer_id=?2 AND status='RUNNING' AND finished_at IS NULL",
                    params![id, input.printer_id],
                    |row| row.get(0),
                )
                .optional()?;
            if feeder_session(conn, input, key.as_deref())?.as_deref() != Some(id) {
                return Ok(None);
            }
            let previous = s
                .relative_floor
                .as_ref()
                .filter(|p| p.session.as_deref() == Some(id));
            if previous.is_some_and(|p| input.observed_g >= p.g) {
                return Ok(None);
            }
            let drop = previous.map_or(0, |p| p.g - input.observed_g);
            if drop > stock || drop > (s.nominal / 50).max(1) {
                return Ok(None);
            }
            s.relative_floor = Some(Sample {
                at: input.observed_at.into(),
                g: input.observed_g,
                session: Some(id.into()),
            });
            s.expected = stock - drop;
            save(conn, input.spool_id, &s)?;
            if drop == 0 {
                return Ok(None);
            }
            crate::backend::database_spool_updates::set_spool_weight(
                conn,
                input.spool_id,
                Some(s.expected),
                Some(s.expected),
                None,
            )?;
            super::record_live_ams_correction(
                conn,
                &LiveAmsInventoryCorrection {
                    previous_g: Some(input.observed_g + drop),
                    ..*input
                },
            )?;
            Ok(Some(s.expected))
        };
        if self.connection().is_autocommit() {
            self.with_inventory_transaction(apply)
        } else {
            apply(self.connection())
        }
    }

    /// The native caller already claimed this timestamp and verified that it is a fresh,
    /// settled hardware weight. A completed scan may precede or follow its tray payload.
    pub fn confirm_live_ams_discrepancy(
        &self,
        input: &LiveAmsInventoryCorrection<'_>,
        completed_read: Option<(&str, &str)>,
        session_key: Option<&str>,
        nominal_g: i64,
    ) -> InventoryResult<bool> {
        let confirm = |conn: &Connection| {
            let Some(at) = timestamp(input.observed_at) else {
                return Ok(false);
            };
            if nominal_g <= 0
                || nominal_g > 100_000
                || input.observed_g > nominal_g
                || get_setting(conn, &review_key(input.spool_id))?.as_deref()
                    != Some(input.observed_at)
                || !matches_physical_target(conn, input)?
            {
                return Ok(false);
            }
            // An old sample received following a manual weighing or a slot cache clear cannot seed new evidence.
            let stale: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM weight_readings WHERE spool_id=?1 AND source!='BAMBU_AMS'
                    AND julianday(captured_at)>=julianday(?3))
                 OR EXISTS(SELECT 1 FROM ams_slots WHERE id=?2 AND julianday(live_cache_cleared_at)>=julianday(?3))",
                params![input.spool_id, input.slot_id, input.observed_at],
                |row| row.get(0),
            )?;
            if stale {
                return Ok(false);
            }
            let tolerance = (nominal_g / 50).max(1);
            let session = feeder_session(conn, input, session_key)?;
            let Some(expected) = input.previous_g.filter(|g| *g != input.observed_g) else {
                baseline(conn, input, nominal_g, session.as_deref())?;
                return Ok(false);
            };
            let sample = || Sample {
                at: input.observed_at.into(),
                g: input.observed_g,
                session: session.clone(),
            };
            let previous = read(conn, input.spool_id)?;
            if previous
                .as_ref()
                .is_some_and(|s| timestamp(&s.latest.at).is_none_or(|latest| at <= latest))
            {
                return Ok(false);
            }
            let scan_start = completed_read
                .and_then(|(start, done)| timestamp(start).zip(timestamp(done)))
                .filter(|(start, done)| {
                    start <= done
                        && *done - *start <= Duration::minutes(3)
                        && at >= *start
                        && at <= *done + Duration::minutes(3)
                })
                .map(|(start, _)| start);
            let before_scan = |point: &Sample| {
                timestamp(&point.at)
                    .zip(scan_start)
                    .is_some_and(|(measured, start)| measured < start)
            };
            let same_roll = previous.filter(|s| {
                s.slot == input.slot_id
                    && s.tag.eq_ignore_ascii_case(input.matched_rfid.trim())
                    && s.nominal == nominal_g
                    && s.expected == expected
                    && timestamp(&s.first.at).is_some_and(|first| at - first <= MAX_AGE)
            });
            let continuing = same_roll.as_ref().is_some_and(|s| {
                // A verified neutral baseline is an independent reading for a later physical
                // scan. Routine status samples still need previous evidence in the same direction.
                ((s.latest.g - expected).signum() == (input.observed_g - expected).signum()
                    || (s.latest.g == expected && before_scan(&s.latest)))
                    && s.max.max(input.observed_g) - s.min.min(input.observed_g) <= tolerance
            });
            if !continuing {
                let mut next = Series::new(input, expected, nominal_g, session.as_deref());
                // An outlier restarts discrepancy confirmation, but must not
                // turn a rebound into another debit for the same execution.
                next.relative_floor = same_roll.and_then(|s| s.relative_floor);
                save(conn, input.spool_id, &next)?;
                return Ok(false);
            }
            let mut s = same_roll.expect("continuing a known measurement series");
            if timestamp(&s.last_spaced_at).is_some_and(|prior| at - prior >= SAMPLE_INTERVAL) {
                s.spaced_count = s.spaced_count.saturating_add(1);
                s.last_spaced_at = input.observed_at.into();
            }
            let previous_session = s.first_for_run.as_ref().and_then(|p| p.session.as_ref());
            let other_run = previous_session
                .zip(session.as_ref())
                .is_some_and(|(a, b)| a != b);
            let confirmed = before_scan(&s.first)
                || (input.observed_g.abs_diff(expected) > tolerance as u64
                    && (other_run || s.spaced_count >= 3));
            // Only the change measured within this feeder's current execution can cover its plate.
            let change = s
                .first_for_run
                .as_ref()
                .filter(|p| p.session.is_some() && p.session == session)
                .map_or(0, |p| p.g - input.observed_g);
            s.coverage = Some(change.clamp(
                (expected - input.observed_g).min(0),
                (expected - input.observed_g).max(0),
            ));
            s.confirmed = confirmed;
            if session.is_some() && previous_session != session.as_ref() {
                s.first_for_run = Some(sample());
            }
            s.min = s.min.min(input.observed_g);
            s.max = s.max.max(input.observed_g);
            s.latest = sample();
            save(conn, input.spool_id, &s)?;
            Ok(confirmed)
        };
        if self.connection().is_autocommit() {
            self.with_inventory_transaction(confirm)
        } else {
            confirm(self.connection())
        }
    }
}

pub(super) struct Assessment {
    pub nominal: i64,
    pub confirmed: bool,
    pub coverage: Option<i64>,
    pub session: Option<String>,
}

pub(super) fn assessment(
    conn: &Connection,
    input: &LiveAmsInventoryCorrection<'_>,
) -> InventoryResult<Option<Assessment>> {
    Ok(read(conn, input.spool_id)?
        .filter(|s| {
            s.slot == input.slot_id
                && s.tag.eq_ignore_ascii_case(input.matched_rfid.trim())
                && s.expected == input.previous_g.unwrap_or(input.observed_g)
                && s.latest.at == input.observed_at
                && s.latest.g == input.observed_g
        })
        .map(|s| Assessment {
            nominal: s.nominal,
            confirmed: s.confirmed,
            coverage: s.coverage,
            session: s.latest.session,
        }))
}
