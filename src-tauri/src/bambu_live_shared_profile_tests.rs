use super::*;
use crate::backend::database_studio_profiles::StudioProfileEntry;
use crate::backend::inventory_engine::{InventoryEngine, PrinterSlotOperationInput};

const USER_ID: &str = "Pabcdef7";
const WHITE: FixtureRoll = (
    "hs", "eSUN", "PETG", "PETG +HS", "White", "#E3E4D5", "IN_STOCK", 746,
);

fn white() -> Value {
    let mut row = report(USER_ID, "PETG");
    row["tray_color"] = json!("E3E4D5FF");
    row
}

fn share(db: &FilamentDatabase, key: &str, name: &str) -> String {
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let id = db.save_library_sync_settings(&settings).unwrap().library_id;
    let source = db
        .create_trusted_lan_paired_browser(None, key, None)
        .unwrap()
        .id;
    db.replace_studio_profiles(
        &id,
        &source,
        None,
        vec![StudioProfileEntry {
            id: USER_ID.to_owned(),
            profile: Some(StudioFilamentProfile {
                name: name.into(),
                vendor: "eSUN".into(),
                material: "PETG".into(),
            }),
        }],
    )
    .unwrap();
    source
}

#[test]
fn a_shared_profile_narrows_two_similar_whites_to_one_exact_product() {
    let db = empty_inventory();
    insert_rolls(
        &db,
        [WHITE, stock_roll("basic", "PETG", "Basic", "#E3E4D5")],
    );
    let first = receive(&db, white(), None, 12);
    assert!(slot_spool(&db, A2).is_none());
    share(&db, "client", "eSUN PETG +HS");
    // A display read can rank the correct roll but must not touch the slot.
    let mut view = first.clone();
    match_observed_trays(
        &db,
        &db.get_printer_overview(PRINTER).unwrap().unwrap(),
        &mut view,
    )
    .unwrap();
    assert_eq!(view.trays[0].candidate_spool_ids, ["hs"]);
    assert!(slot_spool(&db, A2).is_none());
    let selected = receive(&db, white(), Some(&first), 5);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("hs"));
    assert_eq!(
        selected.trays[0].match_status.as_deref(),
        Some("clear_match")
    );
    receive(&db, white(), Some(&selected), 2);
    assert_one_assignment_without_usage(&db);
    assert_eq!(
        db.get_spool_by_id("hs").unwrap().unwrap().remaining_g,
        Some(746)
    );
}

#[test]
fn a_known_or_disputed_id_cannot_fall_back_to_a_different_series() {
    let db = empty_inventory();
    insert_rolls(&db, [WHITE]);
    let conflict = share(&db, "first", "eSUN PETG Basic");
    let first = receive(&db, white(), None, 14);
    assert!(slot_spool(&db, A2).is_none());
    share(&db, "second", "eSUN PETG +HS");
    let second = receive(&db, white(), Some(&first), 10);
    assert!(slot_spool(&db, A2).is_none());
    db.revoke_trusted_lan_paired_browser(&conflict).unwrap();
    let other = StudioFilamentProfile {
        name: "eSUN PETG Basic".into(),
        vendor: "eSUN".into(),
        material: "PETG".into(),
    };
    crate::bambu_live_sync::enrich_with_studio_resolver(
        &db,
        PRINTER,
        packet_at(white(), Some(&second), seconds_ago(8)),
        |_| Some(other.clone()),
    )
    .unwrap();
    assert!(slot_spool(&db, A2).is_none());
    receive(&db, white(), Some(&second), 2);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("hs"));
}

#[test]
fn an_unresolved_personal_profile_can_fill_an_empty_slot_once_and_accept_correction() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("slots.db");
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams(PRINTER, "P1S", "Fixture", 1, 4)
        .unwrap();
    let engine = InventoryEngine::new(FilamentDatabase::open(&path).unwrap());
    let correct = |observed: &BambuLiveObservedStateRow,
                   previous: Option<&str>,
                   target: Option<&str>,
                   age| {
        let config = serde_json::from_value(json!({
            "enabled":true,"host":"test.invalid","printer_serial":"TEST","observed_state": observed,
        }))
        .unwrap();
        db.save_bambu_live_integration(PRINTER, &config).unwrap();
        engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: PRINTER.into(),
                slot_id: A2.into(),
                expected_current_spool_id: previous.map(str::to_owned),
                target_spool_id: target.map(str::to_owned),
                outgoing_measured_total_g: None,
                incoming_measured_total_g: None,
            })
            .unwrap();
        // Put the manual operation between the captured reports without sleeping.
        db.connection().execute(
            "UPDATE ams_slots SET last_seen_at=?2,live_cache_cleared_at=CASE WHEN live_cache_cleared_at IS NOT NULL THEN ?2 END WHERE id=?1",
            params![A2,seconds_ago(age)]).unwrap();
    };
    insert_rolls(
        &db,
        [
            WHITE,
            stock_roll("dark", "PETG", "Basic", "#272729"),
            stock_roll("empty", "PETG", "PETG Rapid", "#E3E4D5"),
            stock_roll("tagged", "PETG", "PETG Extra", "#E3E4D5"),
            stock_roll("loan", "PETG", "PETG Color", "#E3E4D5"),
            stock_roll("elsewhere", "PETG", "Standard", "#E3E4D5"),
            stock_roll("reinforced", "PETG", "PETG-CF", "#E3E4D5"),
            (
                "bambu",
                "Bambu Lab",
                "PETG",
                "PETG HF",
                "Cool White",
                "#E3E4D5",
                "IN_STOCK",
                1000,
            ),
        ],
    );
    db.connection()
        .execute_batch(
            "UPDATE filament_spools SET ownership_type='BORROWED_IN' WHERE id='loan';
      UPDATE filament_spools SET remaining_g=0 WHERE id='empty';
      UPDATE filament_spools SET rfid_tag='test-tag' WHERE id='tagged';",
        )
        .unwrap();
    db.assign_spool_to_ams_slot(PRINTER, A4, Some("elsewhere"), None, None, false)
        .unwrap();
    let mut row = white();
    row["tray_color"] = json!("E5E4D7FF");
    let first = receive(&db, row.clone(), None, 20);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("hs"));
    assert_eq!(
        first.trays[0].matched_inventory_spool_id.as_deref(),
        Some("hs")
    );
    let again = receive(&db, row.clone(), Some(&first), 15);
    assert_one_assignment_without_usage(&db);
    assert_eq!(
        db.get_spool_by_id("hs").unwrap().unwrap().remaining_g,
        Some(746)
    );
    let slot = || {
        db.get_printer_overview(PRINTER)
            .unwrap()
            .unwrap()
            .slots
            .into_iter()
            .find(|slot| slot.slot_id == A2)
            .unwrap()
    };
    assert!(slot().live_can_correct_estimated_assignment);
    correct(&again, Some("hs"), None, 12);
    receive(&db, row.clone(), Some(&again), 11);
    assert!(slot_spool(&db, A2).is_none());
    let cleared = receive(&db, row.clone(), None, 9);
    assert!(slot_spool(&db, A2).is_none());
    assert_eq!(
        db.get_spool_by_id("hs").unwrap().unwrap().remaining_g,
        Some(746)
    );
    insert_rolls(&db, [stock_roll("new", "PETG", "White PETG", "#E5E4D7")]);
    correct(&cleared, None, Some("new"), 7);
    assert!(!slot().live_can_correct_estimated_assignment);
    share(&db, "client", "eSUN PETG +HS");
    receive(&db, row, Some(&cleared), 2);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("new"));
    assert_one_assignment_without_usage(&db);
}

#[test]
fn a_new_profile_or_roll_between_ranking_and_assignment_cancels_the_guess() {
    for change in ["profile", "roll", "revocation"] {
        let db = empty_inventory();
        insert_rolls(&db, [WHITE]);
        let device = if change == "revocation" {
            Some(share(&db, "fixture", "eSUN PETG +HS"))
        } else {
            None
        };
        let mut observed = packet_at(white(), None, seconds_ago(2));
        let overview = db.get_printer_overview(PRINTER).unwrap().unwrap();
        let ranked = match_observed_trays(&db, &overview, &mut observed).unwrap();
        assert!(ranked.values().any(|entry| entry.changes_slot));
        match device {
            Some(id) => db.revoke_trusted_lan_paired_browser(&id).unwrap(),
            None if change == "profile" => {
                share(&db, "new client", "eSUN PETG Basic");
            }
            _ => insert_rolls(&db, [stock_roll("basic", "PETG", "Basic", "#E3E4D5")]),
        }
        crate::bambu_live_usage::sync_observed_usage(
            &db,
            &overview,
            &observed,
            &Default::default(),
            &ranked,
        )
        .unwrap();
        assert!(slot_spool(&db, A2).is_none(), "{change}");
    }
}

#[test]
fn no_guess_for_partial_or_stale_reports_tags_competing_palettes_or_disagreements() {
    for case in [
        "tag", "unread", "conflict", "stale", "color", "material", "partial", "active", "two",
        "multi", "blocked", "system",
    ] {
        let db = empty_inventory();
        insert_rolls(&db, [WHITE]);
        let mut row = white();
        match case {
            "tag" => row["tag_uid"] = json!("99887766"),
            "unread" => {
                row.as_object_mut().unwrap().remove("tray_uuid");
            }
            "partial" => {
                row.as_object_mut().unwrap().remove("tray_color");
            }
            "conflict" => row["tray_sub_brands"] = json!("eSUN PETG Basic"),
            "system" => row["tray_info_idx"] = json!("GFGUNKNOWN"),
            "color" => row["tray_color"] = json!("000000FF"),
            "material" => row["tray_type"] = json!("PLA"),
            "two" => insert_rolls(&db, [stock_roll("runner", "PETG", "PETG", "#F5F5F5")]),
            "multi" => insert_rolls(
                &db,
                [stock_roll(
                    "runner",
                    "PETG",
                    "PETG",
                    "multi(#E5E4D7,#000000)",
                )],
            ),
            _ => {}
        }
        let mut observation = packet_at(
            row,
            None,
            seconds_ago(if case == "stale" { 720 } else { 2 }),
        );
        if case == "active" {
            observation.gcode_state = Some("RUNNING".into());
        }
        crate::bambu_live_sync::enrich_with_studio_resolver(&db, PRINTER, observation, |_| {
            if case == "blocked" {
                Lookup::Blocked
            } else {
                Lookup::Missing
            }
        })
        .unwrap();
        assert!(slot_spool(&db, A2).is_none(), "{case}");
    }
}

#[test]
fn two_coincident_slots_cannot_claim_the_same_untagged_roll() {
    let db = empty_inventory();
    insert_rolls(&db, [WHITE]);
    check_competing_slots(&db);
    // Suggestions can include composites, but the unknown PETG preset
    // may only infer plain PETG. The only eligible ID can be off screen.
    for id in ["cf1", "cf2", "cf3", "cf4", "cf5", "cf6"] {
        insert_rolls(&db, [stock_roll(id, "PETG", "PETG-CF", "#E3E4D5")]);
    }
    check_competing_slots(&db);
}

fn check_competing_slots(db: &FilamentDatabase) {
    let mut other = white();
    other["id"] = json!("3");
    let mut observation = BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        last_seen_at: Some(seconds_ago(2)),
        ..default_offline_state()
    };
    assert!(merge_poll_payload(
        &mut observation,
        &json!({"print":{"ams":{"ams":[{"id":"0","tray":[white(),other]}]}}}),
        None
    ));
    let display =
        crate::bambu_live_sync::enrich_with_match_status(db, PRINTER, observation).unwrap();
    assert!(display
        .trays
        .iter()
        .all(|tray| tray.candidate_spool_ids.len() <= 5));
    assert!(slot_spool(db, A2).is_none() && slot_spool(db, A4).is_none());
}
