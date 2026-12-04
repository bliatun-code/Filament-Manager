use super::{mint_ams_report, Fixture, SLOT};
use crate::backend::database_printer_models::BambuLiveObservedStateRow;
use crate::backend::filament_database::FilamentDatabase;
use crate::bambu_live_observation::{default_offline_state, merge_poll_payload, now_iso_string};
use crate::bambu_live_sync::enrich_with_match_status;
use serde_json::json;

fn stale_charcoal_fixture() -> Fixture {
    let f = Fixture::new();
    f.spool("mint", "Mint Green", "#69C296", Some(626));
    f.spool("khaki", "Light Khaki", "#C6C0A8", Some(420));
    f.spool("peach", "Peach Pink", "#EEB9B3", Some(645));
    f.spool("charcoal", "Matte Charcoal (11101)", "#000000", Some(490));
    f.db.connection().execute_batch("UPDATE filament_master_list SET vendor='Bambu' WHERE color_name='Matte Charcoal (11101)';
        UPDATE filament_spools SET rfid_tag='charcoal-tag' WHERE id='charcoal'").unwrap();
    f.db.assign_spool_to_ams_slot("p", SLOT, Some("charcoal"), None, None, false)
        .unwrap();
    f.db.connection()
        .execute(
            "UPDATE ams_slots SET last_seen_at=datetime('now','-38 days') WHERE id=?1",
            [SLOT],
        )
        .unwrap();
    f
}

fn save_file(db: &FilamentDatabase, vendor: &str, preset: &str) {
    // The archived preheat event had no feeder or mapping. Its 1-based palette index
    // is not the source slot: only the three physical profile attributes are looked up.
    let file = "Original_3DBenchy_3Dprintconcept.3mf";
    let data = json!({"gcode_state":null,"active_ams_index":null,"active_tray_index":255,
        "job_details":{"gcode_file":file,"print_plate":{"file_name":file,"plate_index":1,"content_sha256":"test-digest",
        "filaments":[{"filament_id":4,"used_g":11.39,"profile_id":preset,"material":"PLA","color":"#0EE2A0",
            "vendor":vendor,"profile_name":format!("{vendor} PLA Matte @Bambu Lab P1S 0.4 nozzle")}]}}});
    db.insert_printer_live_event("p", "LIVE_PRINT_FINISHED", &data)
        .unwrap();
    db.connection().execute("UPDATE printer_live_events SET created_at=datetime('now','-1 hour') WHERE event_type='LIVE_PRINT_FINISHED'",[]).unwrap();
}

fn idle() -> BambuLiveObservedStateRow {
    let mut state = BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        last_seen_at: Some(now_iso_string()),
        ..default_offline_state()
    };
    let mut ams = mint_ams_report();
    ams["tray_now"] = json!("255");
    assert!(merge_poll_payload(
        &mut state,
        &json!({"print":{"ams":ams}}),
        None
    ));
    assert!(state.gcode_state.is_none());
    assert!(state.trays[0].last_identity_seen_at.is_none());
    assert!(state.trays[0].remaining_grams.is_none());
    state
}

#[test]
fn restart_with_saved_profile_replaces_stale_slot_and_preserves_weights() {
    let f = stale_charcoal_fixture();
    save_file(&f.db, "eSUN", "P0000a01");
    let db = FilamentDatabase::open(f._temp.path().join("library.db")).unwrap();
    let cold = idle();
    let first = enrich_with_match_status(&db, "p", cold.clone()).unwrap();
    assert!(first.trays[0].file_filament.is_none());
    assert!(first.job_details.is_none());
    assert_eq!(
        first.trays[0].matched_inventory_spool_id.as_deref(),
        Some("mint")
    );
    assert_eq!(f.assigned().as_deref(), Some("mint"));
    enrich_with_match_status(&db, "p", cold).unwrap();
    let facts: (i64, i64, i64, i64) = db
        .connection()
        .query_row(
            "SELECT (SELECT count(*) FROM printer_live_usage_sessions),
        (SELECT count(*) FROM print_jobs), (SELECT count(*) FROM weight_readings),
        (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_METADATA_MATCHED'
         AND payload_json ->> '$.reason' = 'idle_profile_and_tray_replaced_stale_assignment')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(facts, (0, 0, 0, 1));
    for (roll, g) in [
        ("mint", 626),
        ("charcoal", 490),
        ("khaki", 420),
        ("peach", 645),
    ] {
        assert_eq!(
            db.get_spool_by_id(roll).unwrap().unwrap().remaining_g,
            Some(g)
        );
    }
}

#[test]
fn idle_reports_leave_manual_loan_ambiguous_stale_and_other_preset_assignments_alone() {
    for case in [
        "new_assignment",
        "override",
        "borrowed_candidate",
        "borrowed_current",
        "ambiguous",
        "other_preset",
        "stale",
        "open_job",
        "equal_candidates",
    ] {
        let f = stale_charcoal_fixture();
        save_file(
            &f.db,
            "eSUN",
            if case == "other_preset" {
                "different-preset"
            } else {
                "P0000a01"
            },
        );
        let mut report = idle();
        match case {
            "new_assignment" => {
                f.db.connection()
                    .execute(
                        "UPDATE ams_slots SET last_seen_at=datetime('now') WHERE id=?1",
                        [SLOT],
                    )
                    .unwrap();
            }
            "override" => {
                f.db.connection()
                    .execute(
                        "UPDATE ams_slots SET rfid_override_color_hex='#0EE2A0' WHERE id=?1",
                        [SLOT],
                    )
                    .unwrap();
            }
            "borrowed_candidate" | "borrowed_current" => {
                f.db.connection()
                    .execute(
                        "UPDATE filament_spools SET ownership_type='BORROWED_IN' WHERE id=?1",
                        [if case == "borrowed_candidate" {
                            "mint"
                        } else {
                            "charcoal"
                        }],
                    )
                    .unwrap();
            }
            "ambiguous" => save_file(&f.db, "other", "P0000a01"),
            "stale" => {
                report.raw_payload_json.as_mut().unwrap()["_bfm_observed_fields"]
                    ["ams_0_tray_3_metadata_at"] = json!("2025-01-01T00:00:00Z");
            }
            "open_job" => {
                f.db.touch_live_usage_session(
                    crate::backend::database_printer_usage_sessions::LiveUsageSessionInput {
                        printer_id: "p",
                        session_key: "subtask:123",
                        job_name: None,
                        print_type: None,
                        observed_at: Some("2026-01-01T00:00:00Z"),
                    },
                )
                .unwrap();
            }
            "equal_candidates" => f.spool("other-mint", "Mint Green", "#69C296", Some(600)),
            _ => {}
        }
        enrich_with_match_status(&f.db, "p", report).unwrap();
        assert_eq!(f.assigned().as_deref(), Some("charcoal"), "{case}");
    }
}

#[test]
fn idle_firmware_profile_requires_an_explicit_product_and_an_exact_swatch_without_an_archive() {
    for (profile, color, wanted) in [
        ("eSUN PLA Matte", "69C296FF", "mint"),
        ("Generic PLA", "69C296FF", "charcoal"),
        ("eSUN PLA Matte", "0EE2A0FF", "charcoal"),
    ] {
        let f = stale_charcoal_fixture();
        let mut ams = mint_ams_report();
        ams["tray_now"] = json!("255");
        ams["ams"][0]["tray"][0]["tray_sub_brands"] = json!(profile);
        ams["ams"][0]["tray"][0]["tray_color"] = json!(color);
        let mut state = BambuLiveObservedStateRow {
            online: true,
            mqtt_connected: true,
            last_seen_at: Some(now_iso_string()),
            ..default_offline_state()
        };
        assert!(merge_poll_payload(
            &mut state,
            &json!({"print":{"ams":ams}}),
            None
        ));
        let reported = enrich_with_match_status(&f.db, "p", state).unwrap();
        assert!(reported.trays[0].file_filament.is_none());
        assert!(reported.job_details.is_none());
        assert_eq!(f.assigned().as_deref(), Some(wanted), "{profile} {color}");
    }
}
