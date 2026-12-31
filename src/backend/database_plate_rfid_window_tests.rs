use super::*;
use serde_json::Value;

const SLOT: &str = "p_ams_1_slot_3";
const EMPTY: &str = "LIVE_AUTO_SLOT_EMPTIED";
const OBSERVED: &str = "LIVE_TRAY_RFID_OBSERVED";
const TRAY: &str = "ABCDEF00112233445566778899AABBCC";
const UID: &str = "0291AB12233455EF";
const BEFORE: &str = "2026-12-02T21:38:14.123Z";
const AFTER: &str = "2026-12-03T01:04:20.321Z";
const FINISHED: &str = "2026-12-03T00:52:42.589Z";

fn event(db: &FilamentDatabase, printer: &str, kind: &str, at: &str, payload: Value) {
    db.connection()
        .execute(
            "INSERT INTO printer_live_events(id,printer_id,event_type,created_at,payload_json)
             VALUES(?1,?2,?3,datetime(?4),?5)",
            params![new_id(), printer, kind, at, payload.to_string()],
        )
        .unwrap();
}

fn replacement(at: &str) -> Value {
    let previous = new_id();
    json!({"slot_id":SLOT,"slot_index":3,"observed_at":at,
        "observed_tray_uuid":TRAY,"observed_tag_uid":UID,"rfid_tag":UID,
        "reason":"unknown_rfid_replacement","weight_preserved":true,
        "previous_spool_id":previous,"spool_id":previous})
}

// Legacy execution. The feeder was physically active but slot 3 had no inventory assignment.
fn settled() -> (FilamentDatabase, String) {
    let db = database(Path::new(":memory:"));
    let id = touch_at(&db, "2026-12-03T00:29:13.641Z");
    assert_eq!(touch(&db), id);
    event(
        &db,
        "p",
        "LIVE_ACTIVE_TRAY_CHANGED",
        AT,
        json!({"active_ams_index":0,"active_tray_index":2}),
    );
    let mut plan = white();
    plan.content_sha256 = "a".repeat(64);
    feed(&db, &plan, 3, None);
    db.finish_live_usage_with_plate(
        "p",
        RUN,
        Some(FINISHED),
        true,
        Some(LivePlateTerminal {
            progress: Some((100, FINISHED)),
            ..Default::default()
        }),
    )
    .unwrap();
    db.connection()
        .execute(
            "UPDATE printer_live_events SET created_at=datetime(?1)
             WHERE event_type='LIVE_PLATE_USAGE_SETTLED'",
            [FINISHED],
        )
        .unwrap();
    assert_eq!(settlement(&db, &id)["unallocated_mg"], 2510);
    assert_eq!(booked(&db, &id), (0, 0, 0));
    db.connection()
        .execute(
            "INSERT INTO filament_spools(id,master_id,status,initial_weight_g,current_weight_g,
                remaining_g,plate_rounding_remainder_mg,created_at)
             VALUES('white','master','IN_STOCK',1000,880,880,-17,'2026-12-03 19:15:00')",
            [],
        )
        .unwrap();
    (db, id)
}

fn paired(db: &FilamentDatabase) {
    event(db, "p", EMPTY, BEFORE, replacement(BEFORE));
    // The receipt can be written a few seconds after the actual sample.
    event(db, "p", EMPTY, "2026-12-03T01:04:34Z", replacement(AFTER));
}

fn register(db: &FilamentDatabase) {
    db.update_spool_rfid_tag(
        "white",
        Some(&TRAY.to_ascii_lowercase()),
        Some("2026-12-03T19:45:32Z"),
    )
    .unwrap();
}

fn sample(at: &str) -> Value {
    json!({"slot_id":SLOT,"observed_at":at,"observed_tray_uuid":TRAY,"observed_tag_uid":UID})
}

#[test]
fn periodic_observations_resume_after_finish_and_only_book_the_missing_color() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[0.62, 0., 2.51]);
    observe(&db, &plan, 1, None, 1);
    feed(&db, &plan, 3, None);
    finish(&db, END, true).unwrap();
    let due = |at| db.tray_rfid_observation_due("p", SLOT, at).unwrap();
    let end = crate::backend::database_printer_usage_sessions::execution_time(END)
        .unwrap()
        .unix_timestamp();
    let before = "2026-12-03T00:26:00Z";
    assert!(due(end - 300));
    event(&db, "p", OBSERVED, before, sample(before));
    assert!(!due(end - 1));
    event(&db, "p", "LIVE_PRINT_FINISHED", END, json!({}));
    assert!(due(end + 1));
    let after = "2026-12-03T00:32:00Z";
    event(&db, "p", OBSERVED, after, sample(after));
    assert!(!due(end + 120));
    assert!(due(end + 3661));
    let original = balance(&db, "a");
    db.update_spool_rfid_tag("b", Some(UID), None).unwrap();
    assert_eq!(booked(&db, &id), (2, 3, 3130));
    assert_eq!(allocation(&db, &id, "a"), (1, 620));
    assert_eq!(allocation(&db, &id, "b"), (2, 2510));
    assert_eq!(balance(&db, "a"), original);
    assert_eq!(balance(&db, "b"), (100, 0));
}

#[test]
fn matching_physical_pair_across_midnight_prices_only_the_unassigned_history_once() {
    let (db, id) = settled();
    let receipt = settlement(&db, &id);
    paired(&db);
    event(
        &db,
        "p",
        "LIVE_AUTO_WEIGHT_IGNORED",
        AT,
        json!({"slot_id":"p_ams_1_slot_4",
        "weight_observed_at":AT,"tray_uuid":"F00D","source":"BAMBU_AMS"}),
    );
    register(&db);
    let run = || db.project_run("p", &id).unwrap().unwrap();
    assert_eq!(allocation(&db, &id, "white"), (3, 2510));
    assert!(run().cost.is_none());
    price(&db, "white");
    register(&db);
    assert_eq!(run().grams, Some(2.51));
    assert!((run().cost.unwrap()["NOK"] - 0.75049).abs() < 1e-9);
    assert_eq!(booked(&db, &id), (1, 3, 2510));
    assert_eq!(balance(&db, "white"), (880, -17));
    assert_eq!(settlement(&db, &id), receipt);
    let audits: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_PLATE_RFID_LINKED'
               AND json_extract(payload_json,'$.session_id')=?1
               AND json_extract(payload_json,'$.decision')='matching_rfid_before_and_after'
               AND json_extract(payload_json,'$.prior_slot_event_id') IS NOT NULL
               AND json_extract(payload_json,'$.later_slot_event_id') IS NOT NULL
               AND json_extract(payload_json,'$.inventory_debited_g')=0",
            [&id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(audits, 1);
}

#[test]
fn both_endpoints_must_be_fresh_complete_and_agree_on_both_identifiers() {
    for reason in [
        "before only",
        "after only",
        "both before",
        "both after",
        "stale before",
        "stale after",
        "cached",
        "other printer",
        "other slot",
        "other tray",
        "other uid",
        "missing uid",
    ] {
        let (db, id) = settled();
        let first = match reason {
            "both after" => "2026-12-03T00:54:00Z",
            "stale before" => "2026-12-02T18:28:00Z",
            _ => BEFORE,
        };
        let last = match reason {
            "both before" => "2026-12-03T00:22:00Z",
            "stale after" => "2026-12-03T06:54:00Z",
            _ => AFTER,
        };
        let mut printer = "p";
        let mut after = replacement(last);
        match reason {
            "other printer" => {
                printer = "other";
                db.upsert_printer_with_ams(printer, "P1S", "Other", 1, 4)
                    .unwrap();
            }
            "cached" => after["observed_at"] = json!("2026-12-03T00:58:00Z"),
            "other slot" => {
                after["slot_id"] = json!("p_ams_1_slot_4");
                after["slot_index"] = json!(4);
            }
            "other tray" => after["observed_tray_uuid"] = json!("1234567890ABCDEF0011223344556677"),
            "other uid" => {
                after["observed_tag_uid"] = json!("0112233445566778");
                after["rfid_tag"] = after["observed_tag_uid"].clone();
            }
            "missing uid" => {
                after["observed_tag_uid"] = Value::Null;
                after["rfid_tag"] = Value::Null;
            }
            _ => (),
        }
        if reason != "after only" {
            event(&db, "p", EMPTY, first, replacement(first));
        }
        if reason != "before only" {
            event(&db, printer, EMPTY, last, after);
        }
        register(&db);
        assert_eq!(booked(&db, &id), (0, 0, 0), "{reason}");
    }
}

#[test]
fn matching_endpoints_cannot_override_a_gap_conflict_or_another_owner() {
    for reason in [
        "swap",
        "invalidated",
        "other feeder",
        "duplicate tag in another slot",
        "conflicting weight tag",
        "refill",
        "disconnect",
        "cleared",
        "competing owner",
        "no feed",
        "conflict",
        "wrong receipt",
    ] {
        let (db, id) = settled();
        paired(&db);
        let change = |sql: &str| assert_eq!(db.connection().execute(sql, []).unwrap(), 1);
        match reason {
            "swap" => {
                let mut swap = replacement(AT);
                swap["observed_tray_uuid"] = json!("1234567890ABCDEF0011223344556677");
                event(&db, "p", EMPTY, AT, swap);
            }
            "disconnect" => event(&db, "p", "LIVE_OFFLINE", AT, json!({})),
            "invalidated" => event(&db, "p", "LIVE_TRAY_RFID_INVALIDATED", AT,
                json!({"slot_id":SLOT,"observed_at":AT,"reason":"empty"})),
            "other feeder" => change(
                "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,
                 '$.feeder_rfids.p_ams_1_slot_3', json('{\"tag_uid\":\"other\",\"observed_at\":\"2026-12-03T00:30:00Z\",\"fed_at\":\"2026-12-03T00:30:00Z\",\"ambiguous\":false}'))",
            ),
            "duplicate tag in another slot" => {
                let mut other = sample(AT);
                other["slot_id"] = json!("p_ams_1_slot_1");
                event(&db,"p",OBSERVED,AT,other);
            }
            "conflicting weight tag" => event(&db, "p", "LIVE_AUTO_WEIGHT_REJECTED", AT,
                json!({"slot_id":SLOT,"weight_observed_at":AT,"tray_uuid":"different"})),
            "refill" => event(&db, "p", "LIVE_AMS_AUTO_REFILL_RETAINED", AT,
                json!({"slot_id":"p_ams_1_slot_2","destination_slot_id":SLOT})),
            "cleared" => event(&db, "p", "LIVE_MANUAL_SLOT_CLEARED", AT, json!({"slot_id":SLOT})),
            "competing owner" => {
                db.connection()
                    .execute("UPDATE filament_spools SET rfid_tag=?1 WHERE id='b'", [UID])
                    .unwrap();
            }
            "no feed" => change(
                "UPDATE printer_live_usage_sessions SET plate_evidence_json=
                 json_remove(plate_evidence_json,'$.feeders.p_ams_1_slot_3')",
            ),
            "conflict" => change(
                "UPDATE printer_live_usage_sessions SET plate_evidence_json=
                 json_set(plate_evidence_json,'$.conflict',json('true'))",
            ),
            "wrong receipt" => change(
                "UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.unallocated_mg',2500)
                 WHERE event_type='LIVE_PLATE_USAGE_SETTLED'",
            ),
            _ => unreachable!(),
        }
        register(&db);
        assert_eq!(booked(&db, &id), (0, 0, 0), "{reason}");
        assert_eq!(balance(&db, "white"), (880, -17));
    }
}
