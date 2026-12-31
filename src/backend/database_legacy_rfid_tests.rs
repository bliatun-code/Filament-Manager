use super::*;

const TRAY: &str = "AABBCCDD11223344556677889900EEFF";
const REGISTERED: &str = "2026-10-01T16:42:00Z";

// The older AMS events carry the base session key and the permanent run ID.
// They predate slot_id, weight_observed_at and G-code settlement.
fn retired_roll() -> FilamentDatabase {
    let db = database(Path::new(":memory:"));
    db.connection()
        .execute_batch(
            "INSERT INTO printer_live_usage_sessions(id,printer_id,session_key,job_name,print_type,
                 started_at,last_seen_at,finished_at,status,success,total_used_g,source)
             VALUES('job','p','subtask:12345#run2','Sample','cloud','2026-06-01T21:00:00Z',
                 '2026-06-01T22:00:00Z','2026-06-01T22:00:00Z','COMPLETED',1,110,'BAMBU_LIVE');
             INSERT INTO filament_spools(id,master_id,status,initial_weight_g,current_weight_g,
                 remaining_g,plate_rounding_remainder_mg,created_at)
             VALUES('new','master','IN_STOCK',1000,420,420,73,'2026-10-01 16:42:00');",
        )
        .unwrap();
    for (id, minute, before, after) in [
        ("first", 10, 960, 900),
        ("rebound", 20, 900, 910),
        ("last", 30, 910, 850),
    ] {
        let at = format!("2026-06-01T21:{minute}:00Z");
        let mut payload = json!({
            "usage_session_id":"job","usage_session_key":"subtask:12345",
            "spool_id":"retired","tray_uuid":TRAY,"tray_index":1,"tray_weight_g":1000,
            "match_status":"clear_match","matched_inventory_mode":"exact_rfid",
            "observed_at":at,"previous_grams":before,"remaining_grams":after,
            "job_name":"Sample","print_type":"cloud"
        });
        let kind = if after < before {
            payload["accepted_decision"] = json!("decrease");
            payload["used_grams"] = json!(before - after);
            payload["usage_recorded_grams"] = json!(before - after);
            payload["usage_attached_to_recent_completed_session"] = json!(false);
            payload["usage_deferred_initial_delta"] = json!(false);
            payload["usage_ignored_cold_nozzle"] = json!(false);
            payload["usage_ignored_recent_completed_tail"] = json!(false);
            "LIVE_AUTO_WEIGHT_SYNC"
        } else {
            payload["baseline_grams"] = json!(960);
            payload["previous_used_grams"] = json!(960 - before);
            payload["corrected_used_grams"] = json!(960 - after);
            payload["correction_grams"] = json!(after - before);
            "LIVE_AUTO_WEIGHT_CORRECTED"
        };
        db.connection()
            .execute(
                "INSERT INTO printer_live_events(id,printer_id,event_type,payload_json,created_at)
                 VALUES(?1,'p',?2,?3,datetime(?4,'+1 second'))",
                params![id, kind, payload.to_string(), at],
            )
            .unwrap();
    }
    db
}

fn register(db: &FilamentDatabase) -> InventoryResult<()> {
    db.update_spool_rfid_tag("new", Some(&TRAY.to_ascii_lowercase()), Some(REGISTERED))
}

fn links(db: &FilamentDatabase) -> i64 {
    db.connection()
        .query_row(
            "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_LEGACY_RFID_LINKED'",
            [],
            |r| r.get(0),
        )
        .unwrap()
}

#[test]
fn exact_older_ams_readings_restore_only_the_corrected_grams_to_the_repeated_job() {
    let db = retired_roll();
    let run = || db.project_run("p", "job").unwrap().unwrap();
    assert!(run().cost.is_none());
    register(&db).unwrap();
    assert_eq!(booked(&db, "job"), (1, 110, 0));
    assert!(run().cost.is_none());
    price(&db, "new");
    register(&db).unwrap();
    assert_eq!(links(&db), 1);
    assert_eq!(balance(&db, "new"), (420, 73));
    assert_eq!(run().grams, Some(110.));
    assert!((run().cost.unwrap()["NOK"] - 32.89).abs() < 1e-9);
    let grams: i64 = db
        .connection()
        .query_row(
            "SELECT used_g FROM printer_live_usage_session_spools
             WHERE session_id='job' AND spool_id='new' AND plate_added_mg IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(grams, 110);
}

#[test]
fn fractional_ams_samples_can_share_the_audit_second_but_cannot_cross_the_run_end() {
    for (observed, created, accepted) in [
        ("21:30:00", "21:30:00", true),
        ("21:30:00.321", "21:30:00", true),
        ("21:30:00.500", "21:30:00", true),
        ("21:30:00.501", "21:30:00", false),
        ("21:30:00.321", "21:29:59", false),
        ("21:30:00.321", "21:30:01", false),
    ] {
        let db = retired_roll();
        db.connection()
            .execute(
                "UPDATE printer_live_usage_sessions SET finished_at='2026-06-01T21:30:00.500Z',
                 last_seen_at='2026-06-01T21:30:00.500Z' WHERE id='job'",
                [],
            )
            .unwrap();
        db.connection()
            .execute(
                "UPDATE printer_live_events SET created_at=?1,
                 payload_json=json_set(payload_json,'$.observed_at',?2) WHERE id='last'",
                params![
                    format!("2026-06-01 {created}"),
                    format!("2026-06-01T{observed}Z")
                ],
            )
            .unwrap();
        register(&db).unwrap();
        register(&db).unwrap();
        assert_eq!(links(&db), i64::from(accepted), "{observed} / {created}");
        assert_eq!(
            booked(&db, "job"),
            if accepted { (1, 110, 0) } else { (0, 0, 0) }
        );
        assert_eq!(balance(&db, "new"), (420, 73));
    }
}

#[test]
fn earlier_ambiguous_or_unbalanced_evidence_cannot_replace_a_missing_roll() {
    for change in [
        "UPDATE printer_live_events SET created_at='2026-06-01 20:59:01',
            payload_json=json_set(payload_json,'$.observed_at','2026-06-01T20:59:00Z')
         WHERE id='first'",
        "DELETE FROM printer_live_events WHERE id='rebound'",
        "UPDATE printer_live_usage_sessions SET total_used_g=111",
        "UPDATE printer_live_usage_sessions SET session_key='subtask:12345-other#run2'",
        "UPDATE printer_live_events SET payload_json=
             json_set(payload_json,'$.usage_session_id','other') WHERE id='last'",
        "UPDATE printer_live_events SET payload_json=
             json_set(payload_json,'$.matched_inventory_mode','metadata') WHERE id='first'",
        "UPDATE printer_live_events SET payload_json=
             json_set(payload_json,'$.tray_uuid','different') WHERE id='rebound'",
        "UPDATE printer_live_events SET payload_json=
             json_set(payload_json,'$.spool_id','other') WHERE id='last'",
        "INSERT INTO filament_spools(id,master_id,status,current_weight_g,remaining_g)
         VALUES('retired','master','IN_STOCK',100,100)",
        "UPDATE filament_spools SET rfid_tag=(SELECT json_extract(payload_json,'$.tray_uuid')
         FROM printer_live_events WHERE id='first') WHERE id='b'",
    ] {
        let db = retired_roll();
        assert_eq!(db.connection().execute(change, []).unwrap(), 1);
        register(&db).unwrap();
        assert_eq!(booked(&db, "job"), (0, 0, 0), "{change}");
        assert_eq!(links(&db), 0);
    }
}

#[test]
fn failed_legacy_audit_rolls_back_registration_and_allocation_together() {
    let db = retired_roll();
    db.connection()
        .execute_batch(
            "CREATE TRIGGER refuse BEFORE INSERT ON printer_live_events
             WHEN NEW.event_type='LIVE_LEGACY_RFID_LINKED' BEGIN SELECT RAISE(ABORT,'test'); END;",
        )
        .unwrap();
    assert!(register(&db).is_err());
    assert!(db
        .get_spool_by_id("new")
        .unwrap()
        .unwrap()
        .rfid_tag
        .is_none());
    assert_eq!(booked(&db, "job"), (0, 0, 0));
    assert_eq!(balance(&db, "new"), (420, 73));
    db.connection()
        .execute_batch("DROP TRIGGER refuse")
        .unwrap();
    register(&db).unwrap();
    assert_eq!(booked(&db, "job"), (1, 110, 0));
}

#[test]
fn observer_rechecks_current_binding_and_never_replays_a_removed_repair() {
    use crate::backend::database_printer_models::BambuLiveIntegrationRow;

    let db = retired_roll();
    db.connection()
        .execute(
            "UPDATE filament_spools SET rfid_tag=?1 WHERE id='new'",
            [TRAY],
        )
        .unwrap();
    let mut live: BambuLiveIntegrationRow =
        serde_json::from_value(json!({"enabled":true,"host":"desk"})).unwrap();
    let repair =
        |config: &BambuLiveIntegrationRow| db.reconcile_legacy_rfid_usage("p", config).unwrap();
    assert_eq!(repair(&live), 0);
    db.save_bambu_live_integration("p", &live).unwrap();
    let old = live.clone();
    live.host = Some("new-endpoint".into());
    db.save_bambu_live_integration("p", &live).unwrap();
    assert_eq!(repair(&old), 0);
    let mut off = live.clone();
    off.enabled = false;
    db.save_bambu_live_integration("p", &off).unwrap();
    assert_eq!(repair(&off), 0);
    db.save_bambu_live_integration("p", &live).unwrap();
    assert_eq!(repair(&live), 1);
    assert_eq!(repair(&live), 0);
    assert_eq!(booked(&db, "job"), (1, 110, 0));
    let receipt: String = db.connection().query_row(
        "SELECT payload_json FROM printer_live_events WHERE event_type='LIVE_LEGACY_RFID_LINKED'",[],|r|r.get(0)
    ).unwrap();
    let receipt: serde_json::Value = serde_json::from_str(&receipt).unwrap();
    assert_eq!(receipt["recorded_g"], 120);
    assert_eq!(receipt["correction_g"], 10);
    assert_eq!(receipt["allocated_g"], 110);
    assert_eq!(receipt["inventory_debited_g"], 0);
    db.connection()
        .execute(
            "DELETE FROM printer_live_usage_session_spools WHERE session_id='job'",
            [],
        )
        .unwrap();
    assert_eq!(repair(&live), 0);
    assert_eq!(links(&db), 1);
    assert_eq!(balance(&db, "new"), (420, 73));
}
