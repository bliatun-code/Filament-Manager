use super::matte_tests::{inventory_at, receive_first_print, receive_print};
use super::*;
use std::path::Path;

const A1_TAG: &str = "0102030405060708";

// Studio Clear as reported by the P1S while filament is still physically present.
fn blank(slot: u8) -> Value {
    json!({"id":(slot-1).to_string(), "tray_type":"", "tray_sub_brands":"", "tray_info_idx":"",
        "tray_color":"FFFFFF00", "tag_uid":"0000000000000000",
        "tray_uuid":"00000000000000000000000000000000", "tray_id_name":""})
}

fn configured(slot: u8, rgba: &str, preset: &str) -> Value {
    let mut row = blank(slot);
    row["tray_type"] = json!("PLA");
    row["tray_info_idx"] = json!(preset);
    row["tray_color"] = json!(rgba);
    row
}

fn ams(rows: Value) -> Value {
    json!({"gcode_state":"IDLE","ams":{"tray_exist_bits":"f","tray_reading_bits":"0",
        "ams":[{"id":"0","tray":rows}]}})
}

fn set_slot(db: &FilamentDatabase, number: u8, id: &str, palette: Option<&str>, ago: i64) {
    let slot = format!("{PRINTER}_ams_1_slot_{number}");
    db.assign_spool_to_ams_slot(PRINTER, &slot, Some(id), None, palette, true)
        .unwrap();
    // Place the operator's action between the relevant MQTT samples, without sleeping.
    db.connection()
        .execute(
            "UPDATE ams_slots SET last_seen_at=?2, live_cache_cleared_at=?2 WHERE id=?1",
            params![slot, seconds_ago(ago)],
        )
        .unwrap();
}

fn fixture(path: &Path, age: i64) -> FilamentDatabase {
    let db = inventory_at(path, "#FDC094");
    insert_rolls(
        &db,
        [
            (
                "tagged",
                "Bambu Lab",
                "PLA",
                "PLA Basic",
                "Green",
                "#37C150",
                "IN_STOCK",
                820,
            ),
            (
                "silver",
                "eSUN",
                "PLA",
                "PLA-Silk Magic",
                "Gold Silver",
                "multi(#DAA66A,#D4D0C7)",
                "IN_STOCK",
                793,
            ),
        ],
    );
    db.connection()
        .execute(
            "UPDATE filament_spools SET rfid_tag=?1 WHERE id='tagged'",
            [A1_TAG],
        )
        .unwrap();
    for (n, spool, rgb) in [
        (1, "tagged", "#37C150"),
        (2, "khaki", "#D3C5A3"),
        (3, "peach", "#E29072"),
        (4, "silver", "#CCCCCC"),
    ] {
        set_slot(&db, n, spool, Some(rgb), age + 120);
    }
    let mut a1 = configured(1, "37C150FF", "GFA00");
    a1["tag_uid"] = json!(A1_TAG);
    receive_print(
        path,
        ams(json!([
            a1,
            configured(2, "D3C5A3FF", "P0000a01"),
            configured(3, "E29072FF", "P0000a01"),
            configured(4, "CCCCCCFF", "Pa000bc2")
        ])),
        age + 100,
    );
    db
}

fn assigned(db: &FilamentDatabase) -> Vec<Option<String>> {
    let mut slots = db.get_printer_overview(PRINTER).unwrap().unwrap().slots;
    slots.retain(|s| s.slot_id.starts_with("studio-printer_ams_1_slot_"));
    slots.sort_by_key(|s| s.slot_index);
    slots.into_iter().map(|s| s.spool_id).collect()
}

fn expect_slots(db: &FilamentDatabase, middle: [Option<&str>; 2]) {
    assert_eq!(
        assigned(db),
        [Some("tagged"), middle[0], middle[1], Some("silver")].map(|s| s.map(str::to_owned))
    );
}

#[test]
fn studio_clear_releases_only_the_two_manual_rolls_once_and_preserves_the_next_operator_choice() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("inventory.sqlite");
    let db = fixture(&path, 0);
    expect_slots(&db, [Some("khaki"), Some("peach")]);

    let first = receive_print(&path, ams(json!([blank(2), blank(3)])), 80);
    expect_slots(&db, [None, None]);
    for index in [1, 2] {
        let tray = first.trays.iter().find(|t| t.tray_index == index).unwrap();
        assert!(tray.loaded);
        assert_eq!(tray.match_status.as_deref(), Some("profile_cleared"));
        assert!(
            tray.filament_type.is_none()
                && tray.filament_name.is_none()
                && tray.tray_info_idx.is_none()
        );
        assert!(tray.color_hex.is_none() && tray.physical_rfids().next().is_none());
        assert!(
            tray.remaining_grams.is_none()
                && tray.matched_inventory_spool_id.is_none()
                && tray.candidate_spool_ids.is_empty()
        );
    }
    let a1 = first.trays.iter().find(|t| t.tray_index == 0).unwrap();
    assert_eq!(a1.matched_inventory_mode.as_deref(), Some("exact_rfid"));
    assert_eq!(a1.matched_inventory_spool_id.as_deref(), Some("tagged"));
    let a4 = first.trays.iter().find(|t| t.tray_index == 3).unwrap();
    assert_eq!(a4.tray_info_idx.as_deref(), Some("Pa000bc2"));
    assert_eq!(a4.color_hex.as_deref(), Some("#CCCCCC"));
    for (id, grams) in [("khaki", 420), ("peach", 645)] {
        let roll = db.get_spool_by_id(id).unwrap().unwrap();
        assert_eq!(
            (roll.status.as_str(), roll.remaining_g),
            ("IN_STOCK", Some(grams))
        );
    }

    receive_print(&path, ams(json!([blank(3), blank(2)])), 70);
    set_slot(&db, 2, "marble", None, 60);
    // Reopen the database and rebuild the next observation from the committed snapshot each time.
    receive_first_print(&path, json!({"bed_temper":25}), 50);
    receive_print(&path, ams(json!([blank(2)])), 40);
    receive_print(&path, ams(json!([blank(2), blank(3)])), 30);
    expect_slots(&db, [Some("marble"), None]);
    for (id, grams) in [
        ("tagged", 820),
        ("khaki", 420),
        ("peach", 645),
        ("marble", 690),
        ("silver", 793),
    ] {
        assert_eq!(
            db.get_spool_by_id(id).unwrap().unwrap().remaining_g,
            Some(grams)
        );
    }
    let mut stmt = db.connection().prepare(
        "SELECT payload_json ->> '$.previous_spool_id',payload_json ->> '$.observed_at',payload_json ->> '$.weight_preserved'
         FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_EMPTIED' AND payload_json ->> '$.reason'='blank_studio_profile'
         ORDER BY payload_json ->> '$.slot_id'").unwrap();
    let audit = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    let first_at = first.last_seen_at.unwrap();
    assert_eq!(
        audit,
        [
            ("khaki".into(), first_at.clone(), true),
            ("peach".into(), first_at, true)
        ]
    );
    let accounting: (i64, i64, i64) = db
        .connection()
        .query_row(
            "SELECT (SELECT count(*) FROM weight_readings),(SELECT count(*) FROM print_jobs),
         (SELECT count(*) FROM printer_live_usage_sessions)",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(accounting, (0, 0, 0));
}

#[test]
fn first_original_clear_after_upgrade_works_with_only_the_parked_feeder_and_no_masks_or_job_state()
{
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("inventory.sqlite");
    let db = fixture(&path, 0);
    let entry = db.list_bambu_live_integrations().unwrap().pop().unwrap();
    let mut legacy = default_offline_state();
    legacy.online = true;
    legacy.mqtt_connected = true;
    legacy.last_seen_at = Some(seconds_ago(80));
    legacy.trays = entry.config.observed_state.as_ref().unwrap().trays.clone();
    for tray in legacy
        .trays
        .iter_mut()
        .filter(|r| [1, 2].contains(&r.tray_index))
    {
        tray.filament_type = None;
        tray.filament_name = None;
        tray.tray_info_idx = None;
        tray.color_hex = Some("#FFFFFF".into());
    }
    let parked = json!({"ams":{"tray_now":"255","ams":[{"id":"0","tray":[blank(2),blank(3)]}]}});
    legacy.raw_payload_json = Some(json!({"print":parked}));
    assert!(db
        .update_bambu_live_observation_if_current(PRINTER, &entry.config, Some(legacy), None, None)
        .unwrap());
    // Reopening or rendering the legacy snapshot alone cannot authorize a write.
    let mut restored = db
        .list_bambu_live_integrations()
        .unwrap()
        .pop()
        .unwrap()
        .config
        .observed_state
        .unwrap();
    check(&db, &mut restored, |_| None);
    expect_slots(&db, [Some("khaki"), Some("peach")]);
    let current = receive_first_print(&path, parked, 40);
    assert!(current.gcode_state.is_none() && current.active_ams_index.is_none());
    expect_slots(&db, [None, None]);
    for tray in current
        .trays
        .iter()
        .filter(|r| [1, 2].contains(&r.tray_index))
    {
        assert_eq!(tray.match_status.as_deref(), Some("profile_cleared"));
        assert!(tray.color_hex.is_none() && tray.candidate_spool_ids.is_empty());
    }
}

#[test]
fn a_later_idle_confirmation_after_a_long_print_releases_only_assignments_older_than_the_blank() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("inventory.sqlite");
    let db = fixture(&path, 1000);
    let mut active = ams(json!([blank(2), blank(3)]));
    active["gcode_state"] = json!("RUNNING");
    active["subtask_id"] = json!("4242");
    active["subtask_name"] = json!("Print fixture");
    active["mc_percent"] = json!(10);
    let first = receive_print(&path, active, 900);
    let open: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM printer_live_usage_sessions WHERE finished_at IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(open, 1);
    expect_slots(&db, [Some("khaki"), Some("peach")]);
    receive_print(
        &path,
        json!({"gcode_state":"FINISH","subtask_id":"4242","subtask_name":"Print fixture","mc_percent":100}),
        180,
    );
    set_slot(&db, 3, "beige", None, 90);
    receive_print(&path, json!({"gcode_state":"IDLE","bed_temper":23}), 60);
    expect_slots(&db, [Some("khaki"), Some("beige")]);
    let latest = receive_print(&path, ams(json!([blank(2), blank(3)])), 15);
    expect_slots(&db, [None, Some("beige")]);
    let counts: (i64, i64) = db
        .connection()
        .query_row(
            "SELECT
        (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_EMPTIED'
         AND payload_json ->> '$.reason'='blank_studio_profile'),
        (SELECT count(*) FROM weight_readings)",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (1, 0));
    let times: (String, String) = db
        .connection()
        .query_row(
            "SELECT payload_json ->> '$.blank_profile_since',payload_json ->> '$.observed_at'
         FROM printer_live_events WHERE payload_json ->> '$.reason'='blank_studio_profile'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        times,
        (first.last_seen_at.unwrap(), latest.last_seen_at.unwrap())
    );
}

#[test]
fn sparse_fields_and_real_white_or_rfid_never_form_a_studio_clear() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("inventory.sqlite");
    let db = fixture(&path, 0);
    let mut no_alias = blank(2);
    no_alias.as_object_mut().unwrap().remove("tag_uid");
    let mut missing_name = blank(2);
    missing_name
        .as_object_mut()
        .unwrap()
        .remove("tray_sub_brands");
    let mut opaque = blank(2);
    opaque["tray_color"] = json!("FFFFFFFF");
    let mut missing_profile_field = blank(2);
    missing_profile_field
        .as_object_mut()
        .unwrap()
        .remove("tray_info_idx");
    let mut positive = blank(1);
    positive["tag_uid"] = json!(A1_TAG);
    for (step, row) in [
        json!({"id":"1","tray_color":"FFFFFF00"}),
        json!({"id":"1","tray_type":"","tray_sub_brands":"","tray_info_idx":""}),
        no_alias,
        missing_name,
        missing_profile_field,
        opaque,
        positive,
        configured(3, "FFFFFFFF", "GFL99"),
    ]
    .into_iter()
    .enumerate()
    {
        let state = receive_print(&path, ams(json!([row])), 90 - 5 * step as i64);
        assert!(state
            .trays
            .iter()
            .all(|tray| tray.match_status.as_deref() != Some("profile_cleared")));
        if row["tray_info_idx"] == "GFL99" {
            let white = state
                .trays
                .iter()
                .find(|tray| tray.tray_index == 2)
                .unwrap();
            assert_eq!(white.filament_type.as_deref(), Some("PLA"));
            assert_eq!(white.color_hex.as_deref(), Some("#FFFFFF"));
        }
        expect_slots(&db, [Some("khaki"), Some("peach")]);
    }
    let clear_events: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_EMPTIED'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(clear_events, 0);
}
