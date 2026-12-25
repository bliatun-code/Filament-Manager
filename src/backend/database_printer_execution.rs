//! Resolve a fresh printer report to one physical run before attaching plan or feeder evidence.
use super::{
    live_usage_session_key_prefix, merge_active_live_usage_session, next_live_usage_session_key,
    LiveUsageSessionInput, LIVE_USAGE_PROVISIONAL_SESSION_KEY,
};
use crate::backend::database_core::FilamentDatabase;
use crate::backend::database_ids::new_id;
use crate::backend::database_result::{InventoryError, InventoryResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

const CONTINUITY: Duration = Duration::minutes(3);

#[derive(Default, Clone, Copy)]
pub struct LiveExecutionWitness<'a> {
    pub start_time: Option<i64>,
    pub file_name: Option<&'a str>,
    pub plate: Option<i64>,
    pub total_layers: Option<i64>,
    pub progress: Option<(i64, &'a str)>,
    pub at_start: bool,
    pub paused: bool,
    pub terminal: bool,
    pub boundary_at: Option<&'a str>,
}

pub struct TrackedLiveExecution {
    pub id: String,
    pub session_key: String,
    pub started_at: Option<OffsetDateTime>,
}

#[derive(Default, Clone, PartialEq, Serialize, Deserialize)]
pub(in crate::backend) struct StoredExecution {
    pub(in crate::backend) file: Option<String>,
    pub(in crate::backend) plate: Option<i64>,
    pub(in crate::backend) layers: Option<i64>,
    pub(in crate::backend) progress: Option<i64>,
}

struct Run {
    job_name: Option<String>,
    legacy_without_evidence: bool,
    id: String,
    key: String,
    started: Option<OffsetDateTime>,
    seen: Option<OffsetDateTime>,
    start: Option<i64>,
    facts: StoredExecution,
}

pub(in crate::backend) fn time(raw: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(raw, &Rfc3339).ok().or_else(|| {
        let sqlite = raw.replace(' ', "T") + "Z";
        OffsetDateTime::parse(&sqlite, &Rfc3339).ok()
    })
}

pub(in crate::backend) fn base(key: &str) -> &str {
    key.rsplit_once("#run")
        .filter(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        .map_or(key, |(base, _)| base)
}

pub fn provisional_live_execution_key(key: &str) -> bool {
    let key = base(key);
    key == LIVE_USAGE_PROVISIONAL_SESSION_KEY
        || key
            .strip_prefix("subtask:")
            .is_some_and(|s| s.is_empty() || s == "-1" || s.bytes().all(|b| b == b'0'))
}

pub(super) fn same_reported_key(stored: &str, reported: &str) -> bool {
    stored == reported
        || base(stored) == reported
        || provisional_live_execution_key(stored) && provisional_live_execution_key(reported)
}

fn file(name: Option<&str>) -> Option<&str> {
    name.map(str::trim)
        .filter(|n| !n.is_empty())
        .and_then(|n| n.rsplit(['/', '\\']).next())
}

fn different<T: PartialEq>(a: Option<T>, b: Option<T>) -> bool {
    a.zip(b).is_some_and(|(x, y)| x != y)
}

fn runs(conn: &Connection, printer: &str) -> InventoryResult<Vec<Run>> {
    let mut query = conn.prepare(
        "SELECT id, session_key, started_at, last_seen_at, json_extract(plate_evidence_json, '$.start_time'),
                COALESCE(json_extract(plate_evidence_json, '$.execution.file'),
                    CASE WHEN lower(job_name) LIKE '%.3mf' OR lower(job_name) LIKE '%.gcode' THEN job_name END),
                COALESCE(json_extract(plate_evidence_json, '$.execution.plate'), json_extract(plate_evidence_json, '$.plan.plate')),
                COALESCE(json_extract(plate_evidence_json, '$.execution.layers'), json_extract(plate_evidence_json, '$.planned_for_layers')),
                COALESCE(json_extract(plate_evidence_json, '$.execution.progress'), json_extract(plate_evidence_json, '$.progress[0]')),
                job_name, plate_evidence_json IS NULL
         FROM printer_live_usage_sessions
         WHERE printer_id = ?1 AND status = 'RUNNING' AND finished_at IS NULL",
    )?;
    Ok(query
        .query_map([printer], |r| {
            Ok(Run {
                job_name: r.get(9)?,
                legacy_without_evidence: r.get(10)?,
                id: r.get(0)?,
                key: r.get(1)?,
                started: time(&r.get::<_, String>(2)?),
                seen: time(&r.get::<_, String>(3)?),
                start: r.get(4)?,
                facts: StoredExecution {
                    file: r.get(5)?,
                    plate: r.get(6)?,
                    layers: r.get(7)?,
                    progress: r.get(8)?,
                },
            })
        })?
        .collect::<Result<Vec<_>, _>>()?)
}

impl Run {
    fn recent(&self, at: OffsetDateTime) -> bool {
        self.seen
            .is_some_and(|seen| (Duration::ZERO..=CONTINUITY).contains(&(at - seen)))
    }

    fn boundary_before(&self, at: OffsetDateTime, w: LiveExecutionWitness<'_>) -> bool {
        w.boundary_at
            .and_then(time)
            .is_some_and(|boundary| self.seen.is_some_and(|seen| seen <= boundary) && boundary < at)
    }

    fn same_file(&self, w: LiveExecutionWitness<'_>) -> Option<bool> {
        let old = file(self.facts.file.as_deref())?;
        let new = file(w.file_name)?;
        let (_, old_extension) = old.rsplit_once('.')?;
        let (_, new_extension) = new.rsplit_once('.')?;
        old_extension
            .eq_ignore_ascii_case(new_extension)
            .then_some(old == new)
    }

    fn progress_restarted(&self, w: LiveExecutionWitness<'_>) -> bool {
        self.facts
            .progress
            .zip(w.progress)
            .is_some_and(|(before, (after, _))| before >= 15 && after <= 5)
    }

    fn witnessed_replacement(&self, at: OffsetDateTime, w: LiveExecutionWitness<'_>) -> bool {
        self.boundary_before(at, w)
            || w.at_start
                && !w.paused
                && (self.same_file(w) == Some(false)
                    || different(self.facts.plate, w.plate)
                    || different(self.facts.layers, w.total_layers)
                    || self.progress_restarted(w))
    }

    fn compatible(&self, key: &str, at: OffsetDateTime, w: LiveExecutionWitness<'_>) -> bool {
        if self.started.is_some_and(|start| at < start)
            || (!provisional_live_execution_key(key)
                && !provisional_live_execution_key(&self.key)
                && base(key) != base(&self.key))
            || different(self.start, w.start_time)
            || self.boundary_before(at, w)
        {
            return false;
        }
        let same_start = self.start.zip(w.start_time).is_some_and(|(a, b)| a == b);
        let same_file = self.same_file(w);
        let other_file = same_file == Some(false);
        let other_plate = different(self.facts.plate, w.plate);
        let other_layers = different(self.facts.layers, w.total_layers);
        let same_id = !provisional_live_execution_key(key) && base(key) == base(&self.key);
        if !same_start && (other_file || other_plate || (other_layers && (!same_id || w.at_start)))
        {
            return false;
        }
        if same_start {
            return true;
        }
        if w.at_start && !w.paused && self.progress_restarted(w) {
            return false;
        }
        if self.recent(at) {
            return true;
        }
        // A long pause or disconnected long-running job may continue with matching identity
        // and coherent progress. A zero placeholder by itself is never an execution identity.
        if same_id && !w.at_start && (self.facts.progress.is_none() || w.terminal) {
            return true;
        }
        (same_id || same_file == Some(true))
            && (w.paused
                || self
                    .facts
                    .progress
                    .zip(w.progress)
                    .is_some_and(|(a, (b, _))| b >= a && (!w.at_start || a == b)))
    }
}

fn select<'a>(
    active: &'a [Run],
    key: &str,
    at: OffsetDateTime,
    w: LiveExecutionWitness<'_>,
) -> Option<&'a Run> {
    let eligible = active.iter().filter(|r| r.compatible(key, at, w));
    // A known subtask or start timestamp can disambiguate an older overlapping anonymous row.
    let mut exact = eligible.clone().filter(|r| {
        w.start_time.is_some() && r.start == w.start_time
            || !provisional_live_execution_key(key) && base(&r.key) == base(key)
    });
    if let Some(r) = exact.next() {
        return exact.next().is_none().then_some(r);
    }
    let mut choices = eligible;
    let first = choices.next()?;
    choices.next().is_none().then_some(first)
}

fn may_open(
    conn: &Connection,
    input: &LiveUsageSessionInput<'_>,
    at: OffsetDateTime,
    w: LiveExecutionWitness<'_>,
) -> InventoryResult<bool> {
    if let Some(start) = w.start_time {
        let closed = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM printer_live_usage_sessions
               WHERE printer_id = ?1 AND finished_at IS NOT NULL AND json_extract(plate_evidence_json, '$.start_time') = ?2)",
            params![input.printer_id, start], |row| row.get::<_, bool>(0),
        )?;
        if closed {
            return Ok(false);
        }
    }
    let lookup = base(input.session_key);
    let mut stmt = conn.prepare(
        "SELECT session_key, finished_at, json_extract(plate_evidence_json, '$.start_time'),
                COALESCE(json_extract(plate_evidence_json, '$.execution.progress'), json_extract(plate_evidence_json, '$.progress[0]'))
         FROM printer_live_usage_sessions
         WHERE printer_id = ?1 AND finished_at IS NOT NULL
           AND (plate_usage_source IS NOT NULL OR json_extract(plate_evidence_json, '$.execution') IS NOT NULL)
           AND (session_key = ?2 OR session_key LIKE ?3 ESCAPE '\\' OR (?4 AND (
                  session_key GLOB 'active-print*' OR session_key GLOB 'subtask:0*'
                  OR session_key GLOB 'subtask:-1*' OR session_key = 'subtask:' OR session_key GLOB 'subtask:#run*')))
         ORDER BY julianday(finished_at) DESC, id DESC",
    )?;
    let mut records = stmt.query(params![
        input.printer_id,
        lookup,
        live_usage_session_key_prefix(lookup),
        provisional_live_execution_key(lookup)
    ])?;
    while let Some(r) = records.next()? {
        let old_key: String = r.get(0)?;
        if !same_reported_key(&old_key, lookup) {
            continue;
        }
        let ended = r.get::<_, String>(1)?;
        let Some(ended) = time(&ended) else {
            return Ok(false);
        };
        if at <= ended {
            return Ok(false);
        }
        if w.start_time
            .zip(r.get::<_, Option<i64>>(2)?)
            .is_some_and(|(new, old)| new > old)
        {
            return Ok(true);
        }
        if w.at_start
            && w.boundary_at
                .and_then(time)
                .is_some_and(|b| b >= ended && b < at)
        {
            return Ok(true);
        }
        let before = r.get::<_, Option<i64>>(3)?;
        return Ok(w.progress.is_some_and(|(p, t)| {
            (0..100).contains(&p) && before != Some(p) && time(t).is_some_and(|t| t > ended)
        }));
    }
    Ok(true)
}

/// Older versions could create a duplicate anonymous session from the last few status packets
/// of a print that already settled. Only remove a row entirely accounted for by that print.
fn discard_proven_duplicate(conn: &Connection, run: &Run) -> InventoryResult<bool> {
    if !provisional_live_execution_key(&run.key) {
        return Ok(false);
    }
    let removed = conn.execute(
        "DELETE FROM printer_live_usage_sessions AS duplicate
         WHERE duplicate.id = ?1 AND duplicate.total_used_g = 0
           AND duplicate.plate_usage_source IS NULL
           AND json_extract(duplicate.plate_evidence_json, '$.execution') IS NULL
           AND json_extract(duplicate.plate_evidence_json, '$.start_time') IS NULL
           AND json_extract(duplicate.plate_evidence_json, '$.progress[0]') BETWEEN 90 AND 100
           AND NOT EXISTS (SELECT 1 FROM json_each(duplicate.plate_evidence_json, '$.feeders'))
           AND NOT EXISTS (SELECT 1 FROM json_each(duplicate.plate_evidence_json, '$.ams_net_decrease_g'))
           AND NOT EXISTS (SELECT 1 FROM printer_live_usage_session_spools WHERE session_id = duplicate.id)
           AND 1 = (
             SELECT count(*) FROM printer_live_usage_sessions settled
             WHERE settled.printer_id = duplicate.printer_id AND settled.plate_usage_source IS NOT NULL
               AND settled.success = 1
               AND julianday(settled.started_at) <= julianday(duplicate.started_at)
               AND julianday(duplicate.last_seen_at) <= julianday(settled.finished_at)
               AND unixepoch(settled.finished_at) - unixepoch(duplicate.started_at) BETWEEN 0 AND 180
               AND json_extract(duplicate.plate_evidence_json, '$.plan.sha256') =
                   json_extract(settled.plate_evidence_json, '$.plan.sha256')
               AND json_extract(duplicate.plate_evidence_json, '$.plan.plate') =
                   json_extract(settled.plate_evidence_json, '$.plan.plate')
               AND json_extract(duplicate.plate_evidence_json, '$.plan.total_mg') = settled.plate_estimated_mg
           )",
        [&run.id],
    )?;
    Ok(removed == 1)
}

fn merge_legacy_neighbour(
    conn: &Connection,
    input: &LiveUsageSessionInput<'_>,
    active: &[Run],
    named: &Run,
    at: OffsetDateTime,
    at_raw: &str,
) -> InventoryResult<()> {
    // A legacy version could open a second, anonymous usage row during a named run.
    // Join a single adjacent row only when it has no plate, feeder or execution evidence.
    if active.len() == 2
        && let Some(extra) = active.iter().find(|r| r.id != named.id)
        && provisional_live_execution_key(&extra.key)
        && extra.legacy_without_evidence
        && extra
            .job_name
            .as_deref()
            .is_none_or(|name| Some(name) == input.job_name)
        && named.recent(at)
        && extra.recent(at)
        && extra.started >= named.started
    {
        merge_active_live_usage_session(conn, &named.id, &extra.id, Some(at_raw))?;
    }
    Ok(())
}

fn legacy_terminal<'a>(
    conn: &Connection,
    input: &LiveUsageSessionInput<'_>,
    active: &'a [Run],
    at: OffsetDateTime,
) -> InventoryResult<Option<&'a Run>> {
    // Some older cloud printers published a different positive subtask id at FINISH.
    // Those rows have no plate evidence to settle. Only close the identified legacy row.
    if let [old] = active
        && old.legacy_without_evidence
        && !provisional_live_execution_key(&old.key)
        && !provisional_live_execution_key(input.session_key)
        && base(&old.key) != base(input.session_key)
        && input
            .job_name
            .is_some_and(|name| !name.trim().is_empty() && old.job_name.as_deref() == Some(name))
        && old
            .seen
            .is_some_and(|seen| (Duration::ZERO..=Duration::hours(3)).contains(&(at - seen)))
        && super::find_latest_live_usage_session(conn, input.printer_id, input.session_key)?
            .is_none()
    {
        return Ok(Some(old));
    }
    Ok(None)
}

fn resolve(
    db: &FilamentDatabase,
    input: &LiveUsageSessionInput<'_>,
    w: LiveExecutionWitness<'_>,
    write: bool,
) -> InventoryResult<Option<TrackedLiveExecution>> {
    let run = |conn: &Connection| {
        let at_raw = match input.observed_at {
            Some(raw) => raw.to_owned(),
            None => conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
                r.get(0)
            })?,
        };
        let Some(at) = time(&at_raw) else {
            return Ok(None);
        };
        let active = runs(conn, input.printer_id)?;
        let mut selected = select(&active, input.session_key, at, w);
        if !write
            && w.terminal
            && selected.is_none()
            && w.file_name.is_none()
            && w.total_layers.is_none()
            && w.plate.is_none()
            && w.start_time.is_none()
        {
            selected = legacy_terminal(conn, input, &active, at)?;
        }
        if selected.is_none()
            && active
                .iter()
                .any(|r| r.compatible(input.session_key, at, w))
        {
            // More than one open execution fits. There is no new boundary or unique target.
            return Ok(None);
        }
        if !write {
            return Ok(selected.map(|r| TrackedLiveExecution {
                id: r.id.clone(),
                session_key: r.key.clone(),
                started_at: r.started,
            }));
        }
        if active.iter().any(|r| {
            r.seen.is_some_and(|seen| at < seen)
                || w.start_time
                    .zip(r.start)
                    .is_some_and(|(new, old)| new < old)
        }) {
            return Ok(None);
        }
        let key = if provisional_live_execution_key(input.session_key) {
            LIVE_USAGE_PROVISIONAL_SESSION_KEY
        } else {
            base(input.session_key)
        };
        let chosen = if let Some(old) = selected {
            let promoted =
                provisional_live_execution_key(&old.key) && !provisional_live_execution_key(key);
            if !provisional_live_execution_key(key) && !promoted && !w.at_start {
                merge_legacy_neighbour(conn, input, &active, old, at, &at_raw)?;
            }
            let stored = if promoted {
                next_live_usage_session_key(conn, input.printer_id, key)?
            } else {
                old.key.clone()
            };
            conn.execute(
                "UPDATE printer_live_usage_sessions SET session_key = ?2, job_name = COALESCE(?3, job_name),
                    print_type = COALESCE(?4, print_type), last_seen_at = ?5 WHERE id = ?1",
                params![old.id, stored, input.job_name, input.print_type, at_raw],
            )?;
            TrackedLiveExecution {
                id: old.id.clone(),
                session_key: stored,
                started_at: old.started,
            }
        } else {
            let different_id = !provisional_live_execution_key(key)
                && active
                    .iter()
                    .all(|r| !provisional_live_execution_key(&r.key) && base(&r.key) != key);
            let newer_start = w.start_time.is_some_and(|start| {
                active
                    .iter()
                    .all(|r| r.start.is_some_and(|old| start > old))
            });
            let witnessed_start = active.iter().all(|old| old.witnessed_replacement(at, w));
            if !active.is_empty()
                && (!witnessed_start && !different_id && !newer_start
                    || active
                        .iter()
                        .any(|r| r.start.is_some() && r.start == w.start_time))
            {
                return Ok(None);
            }
            if !may_open(conn, input, at, w)? {
                return Ok(None);
            }
            // Allocate before discarding a proven old duplicate so late reads cannot reuse its key.
            let stored = next_live_usage_session_key(conn, input.printer_id, key)?;
            for old in &active {
                if discard_proven_duplicate(conn, old)? {
                    continue;
                }
                // No terminal observation established this run's output. Leave its usage untouched.
                let closed_at = different_id.then_some(&at_raw);
                conn.execute(
                    "UPDATE printer_live_usage_sessions SET status = 'FAILED', success = 0,
                         finished_at = COALESCE(?2, last_seen_at), last_seen_at = COALESCE(?2, last_seen_at)
                     WHERE id = ?1",
                    params![old.id, closed_at],
                )?;
            }
            let id = new_id();
            conn.execute(
                "INSERT INTO printer_live_usage_sessions (
                    id, printer_id, session_key, job_name, print_type, started_at, last_seen_at, status, total_used_g, source
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, 'RUNNING', 0, 'BAMBU_LIVE')",
                params![id, input.printer_id, stored, input.job_name, input.print_type, at_raw],
            )?;
            TrackedLiveExecution {
                id,
                session_key: stored,
                started_at: Some(at),
            }
        };
        let mut facts = selected.map(|r| r.facts.clone()).unwrap_or_default();
        if let Some(name) = file(w.file_name) {
            facts.file = Some(name.to_owned())
        }
        facts.plate = w.plate.or(facts.plate);
        facts.layers = w.total_layers.or(facts.layers);
        if let Some((percent, _)) = w.progress {
            facts.progress = Some(percent)
        }
        let json = serde_json::to_string(&facts).map_err(|e| InventoryError::Db(e.to_string()))?;
        conn.execute(
            "UPDATE printer_live_usage_sessions SET plate_evidence_json = json_set(
                COALESCE(plate_evidence_json, '{}'), '$.execution', json(?2),
                '$.start_time', COALESCE(?3, json_extract(plate_evidence_json, '$.start_time')))
             WHERE id = ?1",
            params![chosen.id, json, w.start_time],
        )?;
        Ok(Some(chosen))
    };
    if write && db.connection().is_autocommit() {
        db.with_inventory_transaction(run)
    } else {
        run(db.connection())
    }
}

impl FilamentDatabase {
    pub fn track_live_execution(
        &self,
        input: LiveUsageSessionInput<'_>,
        witness: LiveExecutionWitness<'_>,
    ) -> InventoryResult<Option<TrackedLiveExecution>> {
        resolve(self, &input, witness, true)
    }
    pub fn current_live_execution(
        &self,
        input: LiveUsageSessionInput<'_>,
        witness: LiveExecutionWitness<'_>,
    ) -> InventoryResult<Option<TrackedLiveExecution>> {
        resolve(self, &input, witness, false)
    }
}

#[cfg(test)]
#[path = "database_printer_execution_tests.rs"]
mod tests;
