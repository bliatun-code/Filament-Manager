use super::*;

#[path = "bambu_live_shared_profile_tests.rs"]
mod shared_profiles;

const A2: &str = "studio-printer_ams_1_slot_2";

fn empty_inventory() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams(PRINTER, "P1S", "Brutus fixture", 1, 4)
        .unwrap();
    db
}

fn inventory_with_marble_and_silver(silver: &'static str) -> FilamentDatabase {
    let db = empty_inventory();
    insert_rolls(
        &db,
        [
            (
                "marble",
                "eSUN",
                "PLA",
                "PLA-Marble",
                "Grey",
                "#A3A4A8",
                "IN_STOCK",
                690,
            ),
            (
                "metal",
                "Generic",
                "PLA",
                "Metal Silver",
                "Metal Silver",
                silver,
                "IN_STOCK",
                592,
            ),
        ],
    );
    db
}

fn a2_report() -> Value {
    report("GFL99", "PLA")
}

fn report(preset: &str, material: &str) -> Value {
    json!({"id":"1","tray_type":material,"tray_color":"929398FF","tray_info_idx":preset,
           "tray_sub_brands":"","tray_uuid":"","tag_uid":"","remain":-1,"tray_weight":"0"})
}

fn receive(
    db: &FilamentDatabase,
    row: Value,
    previous: Option<&BambuLiveObservedStateRow>,
    age: i64,
) -> BambuLiveObservedStateRow {
    let state = packet_at(row, previous, seconds_ago(age));
    crate::bambu_live_sync::enrich_with_match_status(db, PRINTER, state).unwrap()
}

fn slot_spool(db: &FilamentDatabase, id: &str) -> Option<String> {
    db.get_printer_overview(PRINTER)
        .unwrap()
        .unwrap()
        .slots
        .into_iter()
        .find(|slot| slot.slot_id == id)
        .unwrap()
        .spool_id
}

#[test]
fn a2_assigns_only_available_pla_in_range_and_repeats_without_usage() {
    let db = inventory_with_marble_and_silver("#D6D6D6");
    insert_rolls(
        &db,
        [
            (
                "abs", "eSUN", "ABS", "ABS", "Grey", "#929398", "IN_STOCK", 800,
            ),
            (
                "registered",
                "Other",
                "PLA",
                "PLA+",
                "Grey RFID",
                "#929398",
                "IN_STOCK",
                800,
            ),
            (
                "elsewhere",
                "eSUN",
                "PLA",
                "PLA+",
                "Other grey",
                "#929398",
                "IN_STOCK",
                800,
            ),
            (
                "empty",
                "eSUN",
                "PLA",
                "PLA+",
                "Empty grey",
                "#929398",
                "IN_STOCK",
                0,
            ),
            (
                "borrowed",
                "eSUN",
                "PLA",
                "PLA+",
                "Loan grey",
                "#929398",
                "IN_STOCK",
                800,
            ),
        ],
    );
    db.assign_spool_to_ams_slot(PRINTER, A4, Some("elsewhere"), None, None, false)
        .unwrap();
    db.connection()
        .execute(
            "UPDATE filament_spools SET ownership_type='BORROWED_IN' WHERE id='borrowed'",
            [],
        )
        .unwrap();
    let first = receive(&db, a2_report(), None, 9);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("marble"));
    let repeated = receive(&db, a2_report(), Some(&first), 2);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("marble"));
    assert_eq!(
        repeated.trays[0].matched_inventory_spool_id.as_deref(),
        Some("marble")
    );
    for (id, grams) in [("marble", 690), ("metal", 592)] {
        assert_eq!(
            db.get_spool_by_id(id).unwrap().unwrap().remaining_g,
            Some(grams)
        );
    }
    assert_one_assignment_without_usage(&db);
}

fn assert_one_assignment_without_usage(db: &FilamentDatabase) {
    let counts: (i64, i64, i64, i64) = db.connection().query_row(
        "SELECT (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_METADATA_MATCHED'),
                (SELECT count(*) FROM weight_readings), (SELECT count(*) FROM print_jobs),
                (SELECT count(*) FROM printer_live_usage_sessions)",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).unwrap();
    assert_eq!(counts, (1, 0, 0, 0));
}

#[test]
fn two_available_pla_rolls_in_range_stay_manual_even_when_one_leads_by_over_four() {
    // Metal Silver now matches the reported color exactly. Marble is 5.51 OKLab points away.
    let db = inventory_with_marble_and_silver("#929398");
    let state = receive(&db, a2_report(), None, 2);
    assert_eq!(state.trays[0].candidate_spool_ids, ["metal", "marble"]);
    assert_eq!(state.trays[0].match_status.as_deref(), Some("ambiguous"));
    assert!(state.trays[0].matched_inventory_spool_id.is_none());
    assert!(slot_spool(&db, A2).is_none());
}

#[test]
fn an_unknown_tag_or_another_ams_preset_cannot_trigger_generic_pla_assignment() {
    for (field, value) in [
        ("tag_uid", "99887766"),
        ("tray_info_idx", "GFLUNKNOWN"),
        ("tray_color", "0000FFFF"),
    ] {
        let db = inventory_with_marble_and_silver("#D6D6D6");
        let mut row = a2_report();
        row[field] = json!(value);
        receive(&db, row, None, 2);
        assert!(slot_spool(&db, A2).is_none(), "{field}={value}");
    }
}

#[test]
fn repeated_generic_pla_after_a_manual_clear_keeps_the_slot_empty() {
    let db = inventory_with_marble_and_silver("#D6D6D6");
    let before = receive(&db, a2_report(), None, 10);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("marble"));
    db.assign_spool_to_ams_slot(PRINTER, A2, None, None, None, true)
        .unwrap();
    db.connection()
        .execute(
            "UPDATE ams_slots SET last_seen_at=?2,live_cache_cleared_at=?2 WHERE id=?1",
            params![A2, seconds_ago(7)],
        )
        .unwrap();
    receive(&db, a2_report(), Some(&before), 2);
    assert!(slot_spool(&db, A2).is_none());
}

fn stock_roll(
    id: &'static str,
    material: &'static str,
    product: &'static str,
    hex: &'static str,
) -> FixtureRoll {
    (id, "eSUN", material, product, id, hex, "IN_STOCK", 710)
}

fn high_speed_black(id: &'static str, product: &'static str, grams: i64) -> FixtureRoll {
    (
        id, "eSUN", "PLA", product, "Black", "#272729", "IN_STOCK", grams,
    )
}

fn a4_high_speed_report() -> Value {
    let mut row = report("GFL95", "PLA");
    row["id"] = json!("3");
    row["tray_color"] = json!("272729FF");
    row
}

#[test]
fn gfl95_assigns_the_only_started_copy_of_identical_black_rolls_once() {
    let db = empty_inventory();
    insert_rolls(
        &db,
        [
            high_speed_black("full", "PLA+HS", 1000),
            high_speed_black("started", "PLA+HS", 200),
        ],
    );
    let first = receive(&db, a4_high_speed_report(), None, 9);
    assert_eq!(slot_spool(&db, A4).as_deref(), Some("started"));
    let repeated = receive(&db, a4_high_speed_report(), Some(&first), 2);
    assert_eq!(
        repeated.trays[0].matched_inventory_spool_id.as_deref(),
        Some("started")
    );
    assert_eq!(slot_spool(&db, A4).as_deref(), Some("started"));
    for (id, grams) in [("started", 200), ("full", 1000)] {
        assert_eq!(
            db.get_spool_by_id(id).unwrap().unwrap().remaining_g,
            Some(grams)
        );
    }
    assert_one_assignment_without_usage(&db);
}

#[test]
fn gfl95_ambiguous_rolls_remain_manual_without_one_started_and_all_other_copies_full() {
    for (case, first_g, second_g, second_initial, second_product) in [
        ("two started", 136, Some(76), Some(1000), "PLA+HS"),
        ("two full", 1000, Some(1000), Some(1000), "PLA+HS"),
        (
            "full and unknown remaining",
            1000,
            None,
            Some(1000),
            "PLA+HS",
        ),
        (
            "started and unknown remaining",
            200,
            None,
            Some(1000),
            "PLA+HS",
        ),
        (
            "started and unknown initial",
            200,
            Some(1000),
            None,
            "PLA+HS",
        ),
        (
            "different products",
            200,
            Some(1000),
            Some(1000),
            "PLA High Speed",
        ),
    ] {
        let db = empty_inventory();
        insert_rolls(
            &db,
            [
                high_speed_black("first", "PLA+HS", first_g),
                high_speed_black("second", second_product, 1000),
            ],
        );
        db.connection().execute(
            "UPDATE filament_spools SET initial_weight_g=?1,current_weight_g=?2,remaining_g=?2 WHERE id='second'",
            params![second_initial, second_g],
        ).unwrap();
        let state = receive(&db, a4_high_speed_report(), None, 2);
        let tray = &state.trays[0];
        let mut candidates = tray.candidate_spool_ids.clone();
        candidates.sort();
        assert_eq!(candidates, ["first", "second"], "{case}");
        assert_eq!(tray.match_status.as_deref(), Some("ambiguous"), "{case}");
        assert!(tray.matched_inventory_spool_id.is_none(), "{case}");
        assert!(slot_spool(&db, A4).is_none(), "{case}");
    }
}

#[test]
fn gfl95_does_not_count_a_full_weight_roll_with_recorded_use_as_unused() {
    let db = empty_inventory();
    insert_rolls(
        &db,
        [
            high_speed_black("lighter", "PLA+HS", 200),
            high_speed_black("used", "PLA+HS", 1000),
        ],
    );
    db.connection()
        .execute(
            "INSERT INTO print_jobs (id, printer_id, spool_id, material_used_g)
         VALUES ('prior-use', ?1, 'used', 1)",
            [PRINTER],
        )
        .unwrap();
    let state = receive(&db, a4_high_speed_report(), None, 2);
    assert_eq!(state.trays[0].match_status.as_deref(), Some("ambiguous"));
    assert!(slot_spool(&db, A4).is_none());
}

#[test]
fn untagged_tpu_presets_keep_their_integrated_ams_slot_and_diameter() {
    for (model, unit, slots) in [("Bambu Lab P3C", 33, 7), ("Bambu Lab H3C", 32, 9)] {
        for (preset, expected) in [("GFU99", "soft"), ("GFU97", "wide"), ("GFU98", "ams")] {
            let db = FilamentDatabase::open(":memory:").unwrap();
            db.apply_schema().unwrap();
            db.upsert_printer_with_ams(PRINTER, model, "Studio test", 1, slots)
                .unwrap();
            insert_rolls(
                &db,
                [
                    stock_roll("soft", "TPU", "TPU 95A", "#929398"),
                    stock_roll("wide", "TPU", "TPU 75A (2.85mm)", "#929398"),
                    stock_roll("ams", "TPU", "TPU for AMS", "#929398"),
                ],
            );
            let mut row = report(preset, "TPU");
            row["id"] = json!((slots - 1).to_string());
            let mut state = BambuLiveObservedStateRow {
                online: true,
                mqtt_connected: true,
                last_seen_at: Some(seconds_ago(2)),
                ..default_offline_state()
            };
            let packet = json!({"print":{"ams":{"ams":[{"id":unit.to_string(),"tray":[row]}]}}});
            assert!(merge_poll_payload(&mut state, &packet, None));
            let matched =
                crate::bambu_live_sync::enrich_with_match_status(&db, PRINTER, state).unwrap();
            let slot = format!("{PRINTER}_ams_{}_slot_{slots}", unit + 1);
            assert_eq!(
                slot_spool(&db, &slot).as_deref(),
                Some(expected),
                "{model} {preset}"
            );
            let tray = &matched.trays[0];
            assert_eq!(
                tray.matched_inventory_mode.as_deref(),
                Some("configured_metadata")
            );
            assert_eq!(tray.match_status.as_deref(), Some("clear_match"));
            assert_eq!(tray.matched_inventory_spool_id.as_deref(), Some(expected));
            assert!(tray.physical_rfids().next().is_none());
        }
    }
}

#[test]
fn every_bundled_generic_preset_can_assign_a_matching_spool_through_mqtt() {
    #[derive(serde::Deserialize)]
    struct CatalogProfile<'a> {
        id: &'a str,
        vendor: &'a str,
        name: &'a str,
        material: &'a str,
    }
    let catalog: Vec<CatalogProfile<'static>> = serde_json::from_str(include_str!(
        "../../src/data/bambu_studio_system_filaments.json"
    ))
    .unwrap();
    let generic: Vec<_> = catalog
        .iter()
        .filter(|entry| entry.vendor == "Generic")
        .collect();
    assert_eq!(generic.len(), 30);
    for profile in generic {
        let db = empty_inventory();
        let product = profile.name.strip_prefix("Generic ").unwrap();
        insert_rolls(
            &db,
            [stock_roll("matching", profile.material, product, "#929398")],
        );
        receive(&db, report(profile.id, profile.material), None, 2);
        assert_eq!(
            slot_spool(&db, A2).as_deref(),
            Some("matching"),
            "{} ({})",
            profile.name,
            profile.id
        );
    }
}

#[test]
fn generic_petg_assigns_once_while_excluding_other_materials_and_out_of_range_colors() {
    let db = empty_inventory();
    insert_rolls(
        &db,
        [
            stock_roll("petg", "PETG", "PETG", "#A3A4A8"),
            stock_roll("too-light", "PETG", "PETG", "#D6D6D6"),
            stock_roll("cf", "PETG", "PETG-CF", "#929398"),
            stock_roll("pctg", "PCTG", "PCTG", "#929398"),
        ],
    );
    let before = receive(&db, report("GFG99", "PETG"), None, 9);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("petg"));
    let again = receive(&db, report("GFG99", "PETG"), Some(&before), 2);
    assert_eq!(
        again.trays[0].matched_inventory_spool_id.as_deref(),
        Some("petg")
    );
    assert_eq!(
        db.get_spool_by_id("petg").unwrap().unwrap().remaining_g,
        Some(710)
    );
    assert_one_assignment_without_usage(&db);
}

#[test]
fn generic_petg_stays_manual_with_zero_or_two_eligible_spools() {
    let db = empty_inventory();
    insert_rolls(&db, [stock_roll("too-light", "PETG", "PETG", "#D6D6D6")]);
    let none = receive(&db, report("GFG99", "PETG"), None, 9);
    assert!(none.trays[0].matched_inventory_spool_id.is_none());
    assert!(slot_spool(&db, A2).is_none());

    insert_rolls(
        &db,
        [
            stock_roll("close", "PETG", "PETG", "#A3A4A8"),
            stock_roll("exact", "PETG", "PETG", "#929398"),
        ],
    );
    let both = receive(&db, report("GFG99", "PETG"), Some(&none), 2);
    assert!(both.trays[0]
        .candidate_spool_ids
        .starts_with(&["exact".into(), "close".into()]));
    assert_eq!(both.trays[0].match_status.as_deref(), Some("ambiguous"));
    assert!(slot_spool(&db, A2).is_none());
}

const ESUN_PETG_HS_RED: FixtureRoll = (
    "red-hs", "eSUN", "PETG", "PETG+HS", "Red", "#B40200", "IN_STOCK", 996,
);

fn petg_report(preset: &str, tray: &str, rgba: &str) -> Value {
    let mut row = report(preset, "PETG");
    row["id"] = json!(tray);
    row["tray_color"] = json!(rgba);
    row
}

#[test]
fn generic_petg_keeps_matching_esun_hs_blue_in_a2() {
    let db = empty_inventory();
    insert_rolls(&db, [stock_roll("blue-hs", "PETG", "PETG+HS", "#01378D")]);
    receive(&db, petg_report("GFG99", "1", "01378DFF"), None, 2);
    assert_eq!(slot_spool(&db, A2).as_deref(), Some("blue-hs"));
}

#[test]
fn generic_petg_hf_assigns_esun_hs_red_to_a3_once() {
    let db = empty_inventory();
    insert_rolls(
        &db,
        [
            ESUN_PETG_HS_RED,
            stock_roll("plain", "PETG", "PETG", "#B40200"),
            stock_roll("cf", "PETG", "PETG-CF", "#B40200"),
        ],
    );
    let report = petg_report("GFG96", "2", "B40200FF");
    let first = receive(&db, report.clone(), None, 9);
    assert_eq!(slot_spool(&db, A3).as_deref(), Some("red-hs"));
    let again = receive(&db, report, Some(&first), 2);
    assert_eq!(
        again.trays[0].matched_inventory_spool_id.as_deref(),
        Some("red-hs")
    );
    assert_eq!(
        db.get_spool_by_id("red-hs").unwrap().unwrap().remaining_g,
        Some(996)
    );
    assert_one_assignment_without_usage(&db);
}

#[test]
fn generic_petg_hf_requires_a_choice_between_hs_and_hf_rolls_in_range() {
    let db = empty_inventory();
    insert_rolls(
        &db,
        [
            ESUN_PETG_HS_RED,
            stock_roll("nearby-hf", "PETG", "PETG HF", "#A30A0B"),
            stock_roll("plain", "PETG", "PETG", "#B40200"),
        ],
    );
    let state = receive(&db, petg_report("GFG96", "2", "B40200FF"), None, 2);
    assert_eq!(state.trays[0].candidate_spool_ids, ["red-hs", "nearby-hf"]);
    assert_eq!(state.trays[0].match_status.as_deref(), Some("ambiguous"));
    assert!(slot_spool(&db, A3).is_none());
}

#[test]
fn specialty_generic_profiles_require_the_specific_inventory_product() {
    for (preset, material, product) in [
        ("GFG98", "PETG-CF", "PETG-CF"),
        ("GFG96", "PETG", "PETG HF"),
    ] {
        let db = empty_inventory();
        insert_rolls(&db, [stock_roll("plain", "PETG", "PETG", "#929398")]);
        let unmatched = receive(&db, report(preset, material), None, 9);
        assert!(
            slot_spool(&db, A2).is_none(),
            "{preset} selected plain PETG"
        );

        // Inventory can store the modifier on the product and only the base polymer on the master.
        insert_rolls(&db, [stock_roll("specific", "PETG", product, "#A3A4A8")]);
        receive(&db, report(preset, material), Some(&unmatched), 2);
        assert_eq!(slot_spool(&db, A2).as_deref(), Some("specific"), "{preset}");
    }
}

#[test]
fn contradictory_or_unrecognized_ams_data_cannot_select_the_only_petg_spool() {
    for (field, value) in [
        ("tray_type", "PLA"),
        ("tray_info_idx", "GFGUNKNOWN"),
        ("tag_uid", "99887766"),
    ] {
        let db = empty_inventory();
        insert_rolls(&db, [stock_roll("petg", "PETG", "PETG", "#929398")]);
        let mut row = report("GFG99", "PETG");
        row[field] = json!(value);
        receive(&db, row, None, 2);
        assert!(slot_spool(&db, A2).is_none(), "{field}={value}");
    }
}

#[test]
fn generic_plate_and_ams_must_agree_on_explicit_petg_grades() {
    for (preset, file_profile, file_material, expected) in [
        ("GFG96", "Generic PETG @BBL P1S", "PETG", true),
        ("GFG96", "Generic PETG HF", "PETG", true),
        ("GFG99", "Generic PETG HF @BBL P1S", "PETG", false),
        ("GFG98", "Generic PETG HF", "PETG", false),
        ("GFG99", "Custom", "PETG-CF", false),
    ] {
        let db = empty_inventory();
        let state = packet_at(report(preset, "PETG"), None, seconds_ago(2));
        let tray = &state.trays[0];
        let file = BambuLiveFileFilament {
            profile: Some(file_profile.into()),
            material: Some(file_material.into()),
            vendor: Some("Generic".into()),
            color_hex: tray.color_hex.clone(),
        };
        let result = studio_suggestion_profile(
            &db,
            PRINTER,
            tray,
            &[],
            state.last_seen_at.as_deref(),
            Some(&file),
            crate::bambu_studio_filament_profiles::resolve,
        );
        assert_eq!(
            result.is_some(),
            expected,
            "{preset} with {file_profile} / {file_material}"
        );
    }
}
