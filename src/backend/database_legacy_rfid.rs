//! Early AMS jobs retained a total and a journal of *booked* changes even
//! after purging a spool removed its allocation. Recover attribution only.
//! Never derive usage from ambient AMS readings or replay a weight change.
use super::{
    execution_time, insert_printer_live_event, positive_rfid, spool_is_outbound_loan_locked,
};
use crate::backend::{
    database_core::FilamentDatabase,
    database_printer_models::BambuLiveIntegrationRow,
    database_printer_usage_sessions::{execution_base_key, provisional_live_execution_key},
    database_result::InventoryResult,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use time::OffsetDateTime;

struct Run {
    printer: String,
    key: String,
    start: String,
    end: String,
    total: i64,
    ledger: Option<Ledger>,
}

struct Ledger {
    tray: u32,
    tag: String,
    original: String,
    baseline: i64,
    remaining: i64,
    last: Option<OffsetDateTime>,
    recorded: i64,
    corrected: i64,
}

impl Run {
    // The session ID identifies the execution. Old firmware reports the
    // unsuffixed key even on #run2. Never join two runs by that key alone.
    fn record(&mut self, printer: &str, kind: &str, created: &str, e: &Value) -> Option<()> {
        let key = e["usage_session_key"].as_str()?;
        let observed = execution_time(e["observed_at"].as_str()?)?;
        let created = execution_time(created)?;
        let end = execution_time(&self.end)?;
        if self.printer != printer
            || (!e["printer_id"].is_null() && e["printer_id"] != printer)
            || (!e["source"].is_null() && e["source"] != "BAMBU_AMS")
            || key.is_empty()
            || provisional_live_execution_key(key)
            || (key != self.key && key != execution_base_key(&self.key))
            || observed < execution_time(&self.start)?
            || observed > end
            || created > end
            // SQLite audit times have whole seconds. Only this comparison
            // may ignore the sample's fractional part, never the run bounds.
            || observed.unix_timestamp() > created.unix_timestamp()
            || e["matched_inventory_mode"] != "exact_rfid"
            || e["match_status"] != "clear_match"
        {
            return None;
        }
        let tag = positive_rfid(e["tray_uuid"].as_str())?;
        let tray = u32::try_from(e["tray_index"].as_i64()?).ok()?;
        let original = e["spool_id"].as_str()?.trim();
        let before = e["previous_grams"].as_i64()?;
        let after = e["remaining_grams"].as_i64()?;
        if original.is_empty()
            || tag.len() != 32
            || !tag.bytes().all(|b| b.is_ascii_hexdigit())
            || before < 0
            || after < 0
            || [
                "observed_tray_uuid",
                "rfid_tag",
                "tag_uid",
                "observed_tag_uid",
            ]
            .iter()
            .any(|field| {
                !e[field].is_null()
                    && !e[field]
                        .as_str()
                        .is_some_and(|s| s.eq_ignore_ascii_case(tag))
            })
        {
            return None;
        }
        let ledger = self.ledger.get_or_insert_with(|| Ledger {
            tray,
            tag: tag.to_owned(),
            original: original.to_owned(),
            baseline: before,
            remaining: before,
            last: None,
            recorded: 0,
            corrected: 0,
        });
        if ledger.tray != tray
            || !ledger.tag.eq_ignore_ascii_case(tag)
            || ledger.original != original
            || ledger.remaining != before
            || after > ledger.baseline
            || ledger.last.is_some_and(|prev| observed <= prev)
        {
            return None;
        }
        match kind {
            "LIVE_AUTO_WEIGHT_SYNC"
                if before > after
                    && e["accepted_decision"] == "decrease"
                    && e["usage_recorded_grams"].as_i64()? == before - after
                    && e["used_grams"].as_i64()? == before - after
                    && e["usage_attached_to_recent_completed_session"] == false
                    && e["usage_deferred_initial_delta"] == false
                    && e["usage_ignored_cold_nozzle"] == false
                    && e["usage_ignored_recent_completed_tail"] == false =>
            {
                ledger.recorded = ledger.recorded.checked_add(before - after)?;
            }
            "LIVE_AUTO_WEIGHT_CORRECTED"
                if after > before
                    && e["correction_grams"].as_i64()? == after - before
                    && e["baseline_grams"].as_i64()? == ledger.baseline
                    && e["previous_used_grams"].as_i64()? == ledger.baseline - before
                    && e["corrected_used_grams"].as_i64()? == ledger.baseline - after =>
            {
                ledger.corrected = ledger.corrected.checked_add(after - before)?;
            }
            _ => return None,
        }
        ledger.remaining = after;
        ledger.last = Some(observed);
        Some(())
    }
}

fn owner(conn: &Connection, ledger: &Ledger) -> InventoryResult<Option<String>> {
    // Count all owners, even those that cannot currently be used. A different
    // original inventory record must have been purged, not merely put aside.
    let mut query = conn.prepare(
        "SELECT id, status IN ('IN_STOCK','ASSIGNED','IN_USE','EMPTY')
         FROM filament_spools WHERE deleted_at IS NULL AND trim(rfid_tag)=?1 COLLATE NOCASE LIMIT 2",
    )?;
    let mut rows = query.query([&ledger.tag])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let spool: String = row.get(0)?;
    if !row.get::<_, bool>(1)?
        || rows.next()?.is_some()
        || (spool != ledger.original
            && conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM filament_spools WHERE id=?1)",
                [&ledger.original],
                |r| r.get::<_, bool>(0),
            )?)
        || spool_is_outbound_loan_locked(conn, &spool)?
    {
        return Ok(None);
    }
    Ok(Some(spool))
}

// Called only within the registration or observer write transaction.
pub(super) fn link(
    conn: &Connection,
    printer: Option<&str>,
    registration: Option<&str>,
) -> InventoryResult<usize> {
    let mut query = conn.prepare(
        "SELECT id, printer_id, session_key, started_at, finished_at, total_used_g
         FROM printer_live_usage_sessions AS job
         WHERE (?1 IS NULL OR printer_id=?1) AND source='BAMBU_LIVE'
           AND ((status='COMPLETED' AND success=1) OR (status='FAILED' AND success=0))
           AND finished_at IS NOT NULL AND total_used_g>0
           AND plate_usage_source IS NULL AND plate_estimated_mg IS NULL AND plate_evidence_json IS NULL
           AND NOT EXISTS (SELECT 1 FROM printer_live_usage_session_spools WHERE session_id=job.id)",
    )?;
    let mut runs = query
        .query_map([printer], |row| {
            Ok((
                row.get::<_, String>(0)?,
                Run {
                    printer: row.get(1)?,
                    key: row.get(2)?,
                    start: row.get(3)?,
                    end: row.get(4)?,
                    total: row.get(5)?,
                    ledger: None,
                },
            ))
        })?
        .collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
    if runs.is_empty() {
        return Ok(0);
    }

    // A single pass for all candidates. Read the entire sequence by permanent
    // ID, including contradictory entries, before filtering by registered tag.
    let mut events = conn.prepare(
        "SELECT printer_id, event_type, created_at, payload_json,
           CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,
              CASE event_type WHEN 'LIVE_LEGACY_RFID_LINKED' THEN '$.session_id'
                              ELSE '$.usage_session_id' END) END AS run_id
         FROM printer_live_events
         WHERE event_type IN ('LIVE_AUTO_WEIGHT_SYNC','LIVE_AUTO_WEIGHT_CORRECTED','LIVE_LEGACY_RFID_LINKED')
           AND run_id IN (SELECT value FROM json_each(?1)) ORDER BY rowid",
    )?;
    let mut rows = events.query([json!(runs.keys().collect::<Vec<_>>()).to_string()])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(4)?;
        let Some(run) = runs.get_mut(&id) else {
            continue;
        };
        let printer: String = row.get(0)?;
        let kind: String = row.get(1)?;
        let created: String = row.get(2)?;
        let event = serde_json::from_str::<Value>(&row.get::<_, String>(3)?);
        // A previous receipt also vetoes replay after another spool purge.
        if kind == "LIVE_LEGACY_RFID_LINKED"
            || event
                .ok()
                .and_then(|e| run.record(&printer, &kind, &created, &e))
                .is_none()
        {
            runs.remove(&id);
        }
    }

    let mut count = 0;
    for (id, run) in runs {
        let Some(ledger) = run.ledger else { continue };
        if ledger.recorded - ledger.corrected != run.total
            || ledger.baseline - ledger.remaining != run.total
        {
            continue;
        }
        let Some(spool) = owner(conn, &ledger)? else {
            continue;
        };
        if registration.is_some_and(|target| target != spool) {
            continue;
        }
        // The link itself survives event-log maintenance and distinguishes an
        // AMS allocation from plate estimates when projecting a project cost.
        conn.execute(
            "INSERT INTO printer_live_usage_session_spools (id, session_id, spool_id, used_g)
             VALUES ('legacy_rfid:' || ?1, ?1, ?2, ?3)",
            params![id, spool, run.total],
        )?;
        insert_printer_live_event(
            conn,
            &run.printer,
            "LIVE_LEGACY_RFID_LINKED",
            &json!({
                "session_id": id, "spool_id": spool, "previous_spool_id": ledger.original,
                "recorded_g": ledger.recorded, "correction_g": ledger.corrected, "allocated_g": run.total,
                "accounting": "history_only", "inventory_debited_g": 0
            }),
        )?;
        count += 1;
    }
    Ok(count)
}

impl FilamentDatabase {
    /// Backfill rolls already registered when the live observer starts.
    pub fn reconcile_legacy_rfid_usage(
        &self,
        printer: &str,
        expected: &BambuLiveIntegrationRow,
    ) -> InventoryResult<usize> {
        self.with_inventory_transaction(|conn| {
            if !expected.enabled || !self.bambu_live_connection_is_current(printer, expected)? {
                return Ok(0);
            }
            link(conn, Some(printer), None)
        })
    }
}
