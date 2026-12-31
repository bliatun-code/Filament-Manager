use super::*;
use crate::bambu_live_observation::{
    default_offline_state, merge_idle_observation, merge_poll_payload,
};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

fn database() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
        .unwrap();
    db
}

fn message(previous: Option<&State>, seconds_ago: i64, print: Value) -> State {
    let at = OffsetDateTime::now_utc() - Duration::seconds(seconds_ago);
    let mut next = State {
        online: true,
        mqtt_connected: true,
        last_seen_at: Some(at.format(&Rfc3339).unwrap()),
        ..default_offline_state()
    };
    assert!(merge_poll_payload(
        &mut next,
        &json!({"print":print}),
        previous
    ));
    merge_idle_observation(previous, next)
}

fn rows(rows: Value) -> Value {
    json!({"ams":{"ams":[{"id":"0","tray":rows}]}})
}

fn tagged() -> Value {
    rows(json!([{"id":"2","tray_uuid":"AA11","tag_uid":"BB22","chip_id":"excluded"}]))
}

fn events(db: &FilamentDatabase) -> Vec<(String, Value)> {
    let mut query = db.connection().prepare(
        "SELECT event_type,payload_json FROM printer_live_events WHERE event_type LIKE 'LIVE_TRAY_RFID_%' ORDER BY rowid"
    ).unwrap();
    query
        .query_map([], |row| {
            let data: String = row.get(1)?;
            Ok((row.get(0)?, serde_json::from_str(&data).unwrap()))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn unassigned_tray_records_only_a_real_pair_and_resamples_after_finish() {
    let db = database();
    let idle = message(None, 120, tagged());
    record(&db, "p", None, &idle).unwrap();
    let repeat = message(Some(&idle), 110, tagged());
    record(&db, "p", Some(&idle), &repeat).unwrap();
    let running = message(Some(&repeat), 90, json!({"gcode_state":"RUNNING"}));
    let finish = message(
        Some(&running),
        60,
        json!({"gcode_state":"FINISH","mc_percent":100}),
    );
    super::super::log_state_changes(&db, "p", Some(&running), &finish).unwrap();
    let heartbeat = message(Some(&finish), 50, json!({"nozzle_temper":60}));
    record(&db, "p", Some(&finish), &heartbeat).unwrap();
    let partial = message(
        Some(&heartbeat),
        40,
        rows(json!([{"id":2,"tag_uid":"BB22"}])),
    );
    assert_eq!(aliases(&partial.trays[0]), [Some("AA11"), Some("BB22")]);
    record(&db, "p", Some(&heartbeat), &partial).unwrap();
    let after = message(Some(&partial), 30, tagged());
    record(&db, "p", Some(&partial), &after).unwrap();
    record(&db, "p", Some(&after), &after).unwrap();
    let expected = |state: &State| {
        (
            "LIVE_TRAY_RFID_OBSERVED".into(),
            json!({
                "slot_id":"p_ams_1_slot_3","observed_at":state.last_seen_at,
                "observed_tray_uuid":"AA11","observed_tag_uid":"BB22"
            }),
        )
    };
    assert_eq!(events(&db), [expected(&idle), expected(&after)]);
    assert!(db
        .get_printer_overview("p")
        .unwrap()
        .unwrap()
        .slots
        .iter()
        .all(|slot| slot.spool_id.is_none()));
}

#[test]
fn unknown_to_unknown_changes_and_physical_interruptions_break_continuity() {
    let db = database();
    let a = message(None, 120, tagged());
    record(&db, "p", None, &a).unwrap();
    let b = message(
        Some(&a),
        110,
        rows(json!([{"id":2,"tray_uuid":"CC33","tag_uid":"DD44"}])),
    );
    record(&db, "p", Some(&a), &b).unwrap();
    let changed = message(Some(&b), 100, rows(json!([{"id":2,"tag_uid":"EE55"}])));
    record(&db, "p", Some(&b), &changed).unwrap();
    let untagged = message(
        Some(&changed),
        90,
        rows(
            json!([{"id":2,"tray_uuid":"0000","tag_uid":"","tray_type":"PLA","tray_color":"123456FF"}]),
        ),
    );
    record(&db, "p", Some(&changed), &untagged).unwrap();
    let loaded = message(Some(&untagged), 80, tagged());
    record(&db, "p", Some(&untagged), &loaded).unwrap();
    let empty = message(Some(&loaded), 70, json!({"ams":{"tray_exist_bits":"0"}}));
    record(&db, "p", Some(&loaded), &empty).unwrap();
    let again = message(Some(&empty), 60, json!({"ams":{"tray_exist_bits":"0"}}));
    record(&db, "p", Some(&empty), &again).unwrap();
    let log = events(&db);
    assert_eq!(log.len(), 6);
    assert_eq!(log[1].1["observed_tag_uid"], "DD44");
    assert_eq!(log[2].1["reason"], "changed");
    assert_eq!(log[3].1["reason"], "untagged");
    assert_eq!(log[4].1["observed_tag_uid"], "BB22");
    assert_eq!(
        log[5],
        (
            "LIVE_TRAY_RFID_INVALIDATED".into(),
            json!({
                "slot_id":"p_ams_1_slot_3","observed_at":empty.last_seen_at,"reason":"empty"
            })
        )
    );
}

#[test]
fn duplicate_alias_breaks_both_slots_once_including_the_unchanged_slot() {
    let db = database();
    let a = message(None, 120, tagged());
    let second = rows(json!([{"id":1,"tray_uuid":"DD44","tag_uid":"bb22"}]));
    let both = message(Some(&a), 100, second.clone());
    record(&db, "p", Some(&a), &both).unwrap();
    let again = message(Some(&both), 90, second);
    record(&db, "p", Some(&both), &again).unwrap();
    let log = events(&db);
    assert_eq!(log.len(), 2);
    assert!(log
        .iter()
        .all(|(kind, body)| kind == "LIVE_TRAY_RFID_INVALIDATED" && body["reason"] == "ambiguous"));
    assert_ne!(log[0].1["slot_id"], log[1].1["slot_id"]);
}

#[test]
fn conflicting_reports_for_one_position_and_restart_interrupt_an_existing_pair() {
    let db = database();
    let a = message(None, 120, tagged());
    let duplicate = message(
        Some(&a),
        100,
        rows(json!([
            {"id":"2","tray_uuid":"CC33","tag_uid":"DD44"},
            {"id":2,"tray_uuid":"AA11","tag_uid":"BB22"}
        ])),
    );
    record(&db, "p", Some(&a), &duplicate).unwrap();
    let mut restart = message(None, 90, json!({"nozzle_temper":24}));
    restart.raw_payload_json.as_mut().unwrap()["_bfm_capture"] =
        json!({"first_subscription_snapshot":true});
    record(&db, "p", Some(&duplicate), &restart).unwrap();
    let log = events(&db);
    assert_eq!(log.len(), 2);
    assert_eq!(log[0].1["reason"], "ambiguous");
    assert_eq!(log[1].1["reason"], "resubscribed");
}

#[test]
fn cached_stale_busy_known_and_disconnected_reports_are_not_new_evidence() {
    let db = database();
    let stale = message(None, 240, tagged());
    let mut cached = message(None, 90, tagged());
    cached.fresh_rfid_trays.clear();
    let mut known = message(None, 80, tagged());
    known.trays[0].matched_inventory_mode = Some("exact_rfid".into());
    let mut offline = message(None, 70, tagged());
    offline.mqtt_connected = false;
    let mut payload = tagged();
    payload["ams"]["tray_reading_bits"] = json!("4");
    let busy = message(None, 60, payload);
    for state in [stale, cached, known, offline, busy] {
        record(&db, "p", None, &state).unwrap();
    }
    assert!(events(&db).is_empty());
}
