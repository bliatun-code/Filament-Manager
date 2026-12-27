//! Bound the refused AMS weight estimates kept for troubleshooting. They never
//! changed inventory, and every other printer event is left alone.
use super::database_core::FilamentDatabase;
use super::database_result::InventoryResult;

// Weight review and duplicate checks look back at most 30 minutes, so a day is
// ample. Plate history reads whole UTC days around a run (`Run::readings`), and
// a refused reading there can disprove a match. Keep those days complete until
// the run's usage is recorded. Unknown fields count as differences and unknown
// reasons are kept, so a newer event format is never judged by these rules.
const CLEAN_UP: &str = "
    WITH refused AS (
        SELECT e.rowid AS id, e.printer_id, e.event_type, e.created_at,
               json_remove(e.payload_json, '$.observed_at', '$.weight_observed_at',
                   '$.nozzle_temp_c', '$.nozzle_temp_fresh', '$.recent_print_capable_nozzle',
                   '$.thermal_state', '$.progress_percent', '$.progress_percent_fresh',
                   '$.remaining_minutes', '$.remaining_minutes_fresh') AS reading
        FROM printer_live_events e
        WHERE e.created_at < datetime('now', '-1 day')
          AND CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.reason') END
              = CASE e.event_type WHEN 'LIVE_AUTO_WEIGHT_REJECTED' THEN 'drop_outlier'
                                  WHEN 'LIVE_AUTO_WEIGHT_IGNORED' THEN 'increase' END
          AND NOT EXISTS (
              SELECT 1 FROM printer_live_usage_sessions run
              WHERE run.printer_id = e.printer_id AND run.plate_evidence_json IS NOT NULL
                AND run.plate_usage_source IS NULL AND run.total_used_g = 0
                AND e.created_at >= date(run.started_at)
                AND e.created_at < date(COALESCE(run.finished_at, run.last_seen_at), '+1 day'))
    )
    DELETE FROM printer_live_events WHERE rowid IN (
        SELECT id FROM (
            SELECT id, created_at, ROW_NUMBER() OVER (
                PARTITION BY printer_id, event_type, date(created_at), reading
                ORDER BY created_at, id) AS repetition
            FROM refused)
        WHERE repetition > 1 OR created_at < datetime('now', '-90 days'))";

impl FilamentDatabase {
    /// Delete refused weight readings after 90 days, and keep only the first of
    /// each distinct reading per day before that. Returns the number deleted.
    pub fn clean_up_refused_weight_readings(&self) -> InventoryResult<usize> {
        self.with_inventory_transaction(|conn| Ok(conn.execute(CLEAN_UP, [])?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use serde_json::{json, Value};

    const REJECTED: &str = "LIVE_AUTO_WEIGHT_REJECTED";
    const IGNORED: &str = "LIVE_AUTO_WEIGHT_IGNORED";

    fn database() -> FilamentDatabase {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        for printer in ["p", "other"] {
            db.upsert_printer_with_ams(printer, "Bambu Lab P1S", printer, 1, 4)
                .unwrap();
        }
        db
    }

    fn reading(change: Value) -> Value {
        let mut payload = json!({
            "reason":"drop_outlier", "spool_id":"roll", "slot_id":"slot", "tray_uuid":"tag",
            "current_grams":800, "remaining_grams":500, "usage_session_key":"run",
            "matched_inventory_mode":"exact_rfid", "match_status":"clear_match",
            "observed_at":"first", "weight_observed_at":"first",
            "nozzle_temp_c":220, "progress_percent":10, "remaining_minutes":60
        });
        for (key, value) in change.as_object().unwrap() {
            payload[key] = value.clone();
        }
        payload
    }

    /// `at` is a SQLite date expression, so ages follow the clock under test.
    fn event(db: &FilamentDatabase, id: &str, printer: &str, kind: &str, at: &str, body: &str) {
        db.connection()
            .execute(
                &format!(
                    "INSERT INTO printer_live_events(id,printer_id,event_type,payload_json,created_at)
                     VALUES(?1,?2,?3,?4,{at})"
                ),
                params![id, printer, kind, body],
            )
            .unwrap();
    }

    fn remaining(db: &FilamentDatabase) -> Vec<String> {
        db.connection()
            .prepare("SELECT id FROM printer_live_events ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    #[test]
    fn deletes_only_old_refused_readings_it_recognises() {
        let db = database();
        let drop = reading(json!({})).to_string();
        let rise = reading(json!({"reason":"increase"})).to_string();
        event(
            &db,
            "old-drop",
            "p",
            REJECTED,
            "datetime('now','-91 days')",
            &drop,
        );
        event(
            &db,
            "old-rise",
            "p",
            IGNORED,
            "datetime('now','-91 days')",
            &rise,
        );
        event(
            &db,
            "recent",
            "p",
            REJECTED,
            "datetime('now','-89 days')",
            &drop,
        );
        // Upgrade fixtures and future writers may carry payloads we cannot judge.
        for (id, body) in [
            ("unknown-blank", "{}"),
            ("unknown-broken", "{"),
            ("unknown-reason", r#"{"reason":"new_rule"}"#),
        ] {
            event(&db, id, "p", REJECTED, "datetime('now','-2 years')", body);
        }
        for kind in [
            "LIVE_AUTO_SLOT_EMPTIED",
            "LIVE_AUTO_SLOT_MATCHED",
            "LIVE_AUTO_WEIGHT_REBASED",
            "LIVE_AUTO_WEIGHT_SYNC",
            "LIVE_MANUAL_SLOT_CLEARED",
            "LIVE_PRINT_FINISHED",
        ] {
            event(&db, kind, "p", kind, "datetime('now','-2 years')", &drop);
        }

        assert_eq!(db.clean_up_refused_weight_readings().unwrap(), 2);
        assert_eq!(
            remaining(&db),
            [
                "LIVE_AUTO_SLOT_EMPTIED",
                "LIVE_AUTO_SLOT_MATCHED",
                "LIVE_AUTO_WEIGHT_REBASED",
                "LIVE_AUTO_WEIGHT_SYNC",
                "LIVE_MANUAL_SLOT_CLEARED",
                "LIVE_PRINT_FINISHED",
                "recent",
                "unknown-blank",
                "unknown-broken",
                "unknown-reason",
            ]
        );
    }

    #[test]
    fn keeps_the_first_of_each_distinct_reading_per_day() {
        let db = database();
        let at = |minutes: i64| {
            format!("datetime('now','-10 days','start of day','+{minutes} minutes')")
        };
        event(
            &db,
            "a-first",
            "p",
            REJECTED,
            &at(1),
            &reading(json!({})).to_string(),
        );
        // Only the clocks and the print's progress moved on.
        for minute in 2..=4 {
            let again = reading(json!({
                "observed_at":minute, "weight_observed_at":minute, "nozzle_temp_c":220 + minute,
                "progress_percent":10 + minute, "remaining_minutes":60 - minute
            }));
            event(
                &db,
                &format!("repeat-{minute}"),
                "p",
                REJECTED,
                &at(minute),
                &again.to_string(),
            );
        }
        for (id, change) in [
            ("b-weight", json!({"remaining_grams":510})),
            ("b-balance", json!({"current_grams":790})),
            ("b-spool", json!({"spool_id":"second"})),
            ("b-slot", json!({"slot_id":"slot-2"})),
            ("b-tag", json!({"tray_uuid":"tag-2"})),
            ("b-run", json!({"usage_session_key":"run-2"})),
            ("b-match", json!({"match_status":"ambiguous"})),
            ("b-future-field", json!({"added_later":true})),
        ] {
            event(&db, id, "p", REJECTED, &at(5), &reading(change).to_string());
        }
        event(
            &db,
            "c-printer",
            "other",
            REJECTED,
            &at(5),
            &reading(json!({})).to_string(),
        );
        event(
            &db,
            "c-next-day",
            "p",
            REJECTED,
            &at(1441),
            &reading(json!({})).to_string(),
        );

        assert_eq!(db.clean_up_refused_weight_readings().unwrap(), 3);
        assert_eq!(
            remaining(&db),
            [
                "a-first",
                "b-balance",
                "b-future-field",
                "b-match",
                "b-run",
                "b-slot",
                "b-spool",
                "b-tag",
                "b-weight",
                "c-next-day",
                "c-printer",
            ]
        );
        assert_eq!(db.clean_up_refused_weight_readings().unwrap(), 0);
    }

    #[test]
    fn leaves_the_last_day_for_weight_review_and_duplicate_checks() {
        let db = database();
        for minute in 1..=4 {
            event(
                &db,
                &format!("live-{minute}"),
                "p",
                REJECTED,
                &format!("datetime('now','-{minute} minutes')"),
                &reading(json!({})).to_string(),
            );
        }
        assert_eq!(db.clean_up_refused_weight_readings().unwrap(), 0);
        assert_eq!(remaining(&db).len(), 4);
    }
}
