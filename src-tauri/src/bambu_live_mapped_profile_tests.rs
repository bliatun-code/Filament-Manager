use super::*;
use crate::bambu_live::plate_lookup::bind_file_filaments;

fn mqtt(
    print: Value,
    previous: Option<&BambuLiveObservedStateRow>,
    age: i64,
) -> BambuLiveObservedStateRow {
    let mut state = BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        last_seen_at: Some(seconds_ago(age)),
        ..default_offline_state()
    };
    assert!(merge_poll_payload(
        &mut state,
        &json!({"print": print}),
        previous
    ));
    state
}

fn cube(
    tray_index: i64,
    preset: &str,
    hex: &str,
    file_profile: &str,
    file_vendor: &str,
    file_id: Option<&str>,
) -> BambuLiveObservedStateRow {
    let mut state = mqtt(
        json!({
            "gcode_state":"RUNNING","mc_percent":22,"layer_num":2,"total_layer_num":128,
            "gcode_file":"Cube.3mf","subtask_id":"123","plate_idx":1,"ams_mapping":[-1,tray_index],
            "ams":{"tray_now":tray_index.to_string(),"ams":[{"id":"0","tray":[{
                "id":tray_index.to_string(),"tray_info_idx":preset,"tray_type":"PLA",
                "tray_color":format!("{}FF", &hex[1..]),"tag_uid":"","tray_uuid":""
            }]}]}
        }),
        None,
        30,
    );
    state.job_details.as_mut().unwrap().print_plate = Some(serde_json::from_value(json!({
        "file_name":"Cube.3mf","content_sha256":"cube-slice","plate_index":1,"weight_g":6.50,
        "objects":[],"filaments":[{"filament_id":2,"material":"PLA","profile_name":file_profile,"profile_id":file_id,
            "vendor":file_vendor,"color":hex,"used_g":6.50}]
    })).unwrap());
    bind_file_filaments(&mut state, None);
    if file_id.is_none() {
        assert_eq!(
            state.trays[0]
                .file_filament
                .as_ref()
                .unwrap()
                .profile
                .as_deref(),
            Some(file_profile)
        );
    }
    state
}

fn receive(db: &FilamentDatabase, state: BambuLiveObservedStateRow) -> BambuLiveObservedStateRow {
    crate::bambu_live_sync::enrich_with_match_status(db, PRINTER, state).unwrap()
}

fn finish_a3_cube(db: &FilamentDatabase, running: &BambuLiveObservedStateRow) {
    let progress = mqtt(
        json!({"subtask_id":"123","gcode_state":"RUNNING","mc_percent":80,
        "layer_num":100,"ams":{"tray_now":"2"}}),
        Some(running),
        15,
    );
    let progress = receive(db, progress);
    let done = mqtt(
        json!({"subtask_id":"123","gcode_state":"FINISH","mc_percent":100,"ams":{"tray_now":"255"}}),
        Some(&progress),
        3,
    );
    receive(db, done.clone());
    receive(db, done);
}

fn plate_charges(db: &FilamentDatabase) -> Vec<(String, i64)> {
    db.connection()
        .prepare("SELECT spool_id, plate_added_mg FROM printer_live_usage_session_spools WHERE plate_added_mg > 0")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn running_cube_uses_the_physical_product_for_the_roll_and_the_slice_for_grams() {
    for (id, hex, file_name, file_vendor, file_id, winner) in [
        ("GFL03", "#FDC094", "Generic PLA", "Generic", None, "beige"),
        (
            "GFL96",
            "#AA3D16",
            "P1S custom quality",
            "eSUN",
            None,
            "copper",
        ),
        // A generic slicer preset may carry its own system ID even when the AMS has a specific one.
        (
            "GFL03",
            "#FDC094",
            "Generic PLA",
            "Generic",
            Some("GFL99"),
            "beige",
        ),
    ] {
        let db = field_inventory();
        insert_rolls(
            &db,
            [
                (
                    "beige", "eSUN", "PLA", "PLA+", "Beige", "#FDC094", "IN_STOCK", 926,
                ),
                (
                    "decoy",
                    "eSUN",
                    "PLA",
                    "PLA-Matte",
                    "Test color",
                    hex,
                    "IN_STOCK",
                    800,
                ),
                // A free-form eSUN name can be weak on series while still specifying a brand.
                (
                    "other-silk",
                    "Other",
                    "PLA",
                    "PLA-Silk",
                    "Polished Copper",
                    "#AA3D16",
                    "IN_STOCK",
                    700,
                ),
            ],
        );
        db.insert_printer_live_event(
            PRINTER,
            "LIVE_PRINT_FINISHED",
            &json!({"job_details":{
                "gcode_file":"previous.3mf","print_plate":{
                    "file_name":"previous.3mf","plate_index":1,"content_sha256":"previous-slice",
                    "filaments":[{"used_g":3.0,"profile_id":id,"material":"PLA","color":hex,
                        "vendor":file_vendor,"profile_name":file_name}]
                }
            }}),
        )
        .unwrap();
        db.connection().execute(
            "UPDATE printer_live_events SET created_at=datetime('now','-1 hour') WHERE event_type='LIVE_PRINT_FINISHED'", [],
        ).unwrap();
        let remaining = |roll| {
            db.get_spool_by_id(roll)
                .unwrap()
                .unwrap()
                .remaining_g
                .unwrap()
        };
        let before = remaining(winner);
        let start = cube(2, id, hex, file_name, file_vendor, file_id);
        let original_plate = start.job_details.as_ref().unwrap().print_plate.clone();
        let original_file = start.trays[0].file_filament.clone();
        let running = receive(&db, start);
        let tray = &running.trays[0];
        assert_eq!(
            tray.matched_inventory_spool_id.as_deref(),
            Some(winner),
            "{id}: status {:?}, candidates {:?}",
            tray.match_status,
            tray.candidate_spool_ids
        );
        assert_eq!(tray.file_filament, original_file);
        assert_eq!(
            running.job_details.as_ref().unwrap().print_plate,
            original_plate
        );
        finish_a3_cube(&db, &running);
        assert_eq!(plate_charges(&db), [(winner.to_owned(), 6500)], "{id}");
        assert_eq!(remaining(winner), before - 7);
        assert_eq!(remaining("decoy"), 800);
    }
}

#[test]
fn another_printer_model_resolves_the_sunlu_product_without_a_local_studio_preset() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams(PRINTER, "A1", "Studio test", 1, 4)
        .unwrap();
    insert_rolls(
        &db,
        [
            (
                "plus-2", "SUNLU", "PLA", "PLA+ 2.0", "Plum", "#501234", "IN_STOCK", 820,
            ),
            (
                "plus", "SUNLU", "PLA", "PLA+", "Plum", "#501234", "IN_STOCK", 730,
            ),
        ],
    );
    let running = receive(
        &db,
        cube(2, "GFSNL04", "#501234", "Generic PLA", "Generic", None),
    );
    assert_eq!(
        running.trays[0].matched_inventory_spool_id.as_deref(),
        Some("plus-2")
    );
    let printer = db.get_printer_overview(PRINTER).unwrap().unwrap();
    let a3 = printer
        .slots
        .iter()
        .find(|slot| slot.slot_id == A3)
        .unwrap();
    assert_eq!(a3.spool_id.as_deref(), Some("plus-2"));
}

fn check_occupied_a3(duplicate_beige: bool, manual_override: bool, expected: Option<&str>) {
    let db = field_inventory();
    let hex = "#FDC094";
    insert_rolls(
        &db,
        [
            (
                "matte",
                "eSUN",
                "PLA",
                "PLA-Matte",
                "Sand",
                hex,
                "IN_STOCK",
                800,
            ),
            (
                "beige", "eSUN", "PLA", "PLA+", "Beige", hex, "IN_STOCK", 930,
            ),
        ],
    );
    if duplicate_beige {
        insert_rolls(
            &db,
            [(
                "second-beige",
                "eSUN",
                "PLA",
                "PLA+",
                "Beige",
                hex,
                "IN_STOCK",
                750,
            )],
        );
    }
    db.assign_spool_to_ams_slot(
        PRINTER,
        A3,
        Some("matte"),
        None,
        manual_override.then_some(hex),
        false,
    )
    .unwrap();
    db.connection()
        .execute(
            "UPDATE ams_slots SET last_seen_at=datetime('now','-2 hours') WHERE id=?1",
            [A3],
        )
        .unwrap();

    let start = cube(2, "GFL03", hex, "Generic PLA", "Generic", None);
    let mut warmup = mqtt(
        json!({
            "subtask_id":"123","gcode_file":"Cube.3mf","gcode_state":"RUNNING","mc_percent":10,
            "layer_num":0,"total_layer_num":128,"plate_idx":1,"ams_mapping":[-1,2],
            "ams":{"tray_now":"2","ams":[{"id":"0","tray":[{"id":"2","tray_info_idx":"GFL03",
                "tray_type":"PLA","tray_color":"FDC094FF","tag_uid":"","tray_uuid":""}]}]}
        }),
        None,
        75,
    );
    warmup.job_details.as_mut().unwrap().print_plate =
        start.job_details.as_ref().unwrap().print_plate.clone();
    bind_file_filaments(&mut warmup, None);
    receive(&db, warmup);
    let assignment = || {
        db.get_printer_overview(PRINTER)
            .unwrap()
            .unwrap()
            .slots
            .into_iter()
            .find(|slot| slot.slot_id == A3)
            .unwrap()
            .spool_id
    };
    assert_eq!(
        assignment().as_deref(),
        Some("matte"),
        "the retained feeder at layer zero is not production evidence"
    );

    // The feeder can be reported first, while the inventory still has the previous roll in A3.
    receive(
        &db,
        mqtt(
            json!({
                "subtask_id":"123","gcode_file":"Cube.3mf","gcode_state":"RUNNING","mc_percent":15,
                "layer_num":1,"total_layer_num":128,"ams":{"tray_now":"2"}
            }),
            None,
            60,
        ),
    );
    let running = receive(&db, start);
    assert_eq!(assignment().as_deref(), expected);
    if duplicate_beige {
        let tray = &running.trays[0];
        assert_eq!(tray.match_status.as_deref(), Some("ambiguous"));
        assert!(["beige", "second-beige"].iter().all(|id| tray
            .candidate_spool_ids
            .iter()
            .any(|candidate| candidate == id)));
    }
    finish_a3_cube(&db, &running);
    assert_eq!(
        plate_charges(&db),
        expected
            .map(|roll| (roll.to_owned(), 6500))
            .into_iter()
            .collect::<Vec<_>>()
    );
    for (roll, weight) in [("matte", 800), ("beige", 930), ("second-beige", 750)] {
        if roll == "second-beige" && !duplicate_beige {
            continue;
        }
        let current = db.get_spool_by_id(roll).unwrap().unwrap().remaining_g;
        assert_eq!(
            current,
            Some(if expected == Some(roll) {
                weight - 7
            } else {
                weight
            }),
            "{roll}"
        );
    }
}

#[test]
fn active_gfl03_replaces_a_same_color_matte_before_charging_the_unique_plus_roll() {
    check_occupied_a3(false, false, Some("beige"));
}

#[test]
fn active_gfl03_clears_a_same_color_matte_without_charging_any_of_the_tied_plus_rolls() {
    check_occupied_a3(true, false, None);
}

#[test]
fn active_gfl03_keeps_the_roll_explicitly_chosen_for_this_palette() {
    check_occupied_a3(false, true, Some("matte"));
}

#[test]
fn a_new_gfl03_color_replaces_an_estimated_roll_from_the_same_series() {
    let db = field_inventory();
    insert_rolls(
        &db,
        [
            (
                "old", "eSUN", "PLA", "PLA+", "Green", "#00A030", "IN_STOCK", 800,
            ),
            (
                "beige", "eSUN", "PLA", "PLA+", "Beige", "#FDC094", "IN_STOCK", 930,
            ),
        ],
    );
    db.assign_spool_to_ams_slot(PRINTER, A3, Some("old"), None, None, false)
        .unwrap();
    db.connection()
        .execute(
            "UPDATE ams_slots SET last_seen_at=datetime('now','-2 hours') WHERE id=?1",
            [A3],
        )
        .unwrap();
    db.connection()
        .execute(
            "INSERT INTO bambu_estimated_slot_assignments(slot_id,spool_id,estimated_at)
        SELECT id,spool_id,last_seen_at FROM ams_slots WHERE id=?1",
            [A3],
        )
        .unwrap();
    let running = receive(
        &db,
        cube(2, "GFL03", "#FDC094", "Generic PLA", "Generic", None),
    );
    assert_eq!(
        running.trays[0].matched_inventory_spool_id.as_deref(),
        Some("beige")
    );
    let overview = db.get_printer_overview(PRINTER).unwrap().unwrap();
    assert_eq!(
        overview
            .slots
            .iter()
            .find(|slot| slot.slot_id == A3)
            .unwrap()
            .spool_id
            .as_deref(),
        Some("beige")
    );
    finish_a3_cube(&db, &running);
    assert_eq!(plate_charges(&db), [("beige".into(), 6500)]);
    assert_eq!(
        db.get_spool_by_id("old").unwrap().unwrap().remaining_g,
        Some(800)
    );
}

#[test]
fn a_specific_file_series_missing_from_inventory_cannot_charge_a_different_ams_series() {
    for (preset, file, only_roll, hex) in [
        (
            "GFL96",
            "eSUN PLA Silk Magic",
            ("PLA-Silk", "Copper"),
            "#AA3D16",
        ),
        ("GFL03", "eSUN PLA Matte", ("PLA+", "Beige"), "#FDC094"),
    ] {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams(PRINTER, "P1S", "Studio test", 1, 4)
            .unwrap();
        let (series, color) = only_roll;
        insert_rolls(
            &db,
            [(
                "only-roll",
                "eSUN",
                "PLA",
                series,
                color,
                hex,
                "IN_STOCK",
                800,
            )],
        );
        let running = receive(&db, cube(2, preset, hex, file, "eSUN", None));
        assert!(
            running.trays[0].matched_inventory_spool_id.is_none(),
            "{file}"
        );
        let overview = db.get_printer_overview(PRINTER).unwrap().unwrap();
        assert!(
            overview
                .slots
                .iter()
                .find(|slot| slot.slot_id == A3)
                .unwrap()
                .spool_id
                .is_none(),
            "{file}"
        );
        finish_a3_cube(&db, &running);
        assert!(plate_charges(&db).is_empty(), "{file}");
        assert_eq!(
            db.get_spool_by_id("only-roll")
                .unwrap()
                .unwrap()
                .remaining_g,
            Some(800),
            "{file}"
        );
    }
}

#[test]
fn cube_in_a2_keeps_marble_and_metal_silver_for_manual_choice() {
    let db = field_inventory();
    insert_rolls(
        &db,
        [
            (
                "marble",
                "eSUN",
                "PLA",
                "PLA-Marble",
                "Grey",
                "#C0C0C0",
                "IN_STOCK",
                800,
            ),
            (
                "metal",
                "Generic",
                "PLA",
                "Metal Silver",
                "Metal Silver",
                "#C0C0C0",
                "IN_STOCK",
                592,
            ),
        ],
    );
    let state = cube(
        1,
        "GFL99",
        "#C0C0C0",
        "P1S  eSUN PLA-Basic Filament",
        "Generic",
        None,
    );
    let running = receive(&db, state);
    let tray = &running.trays[0];
    assert!(tray
        .candidate_spool_ids
        .starts_with(&["marble".to_owned(), "metal".to_owned()]));
    assert_eq!(tray.match_status.as_deref(), Some("ambiguous"));
    assert!(tray.matched_inventory_spool_id.is_none());
    let overview = db.get_printer_overview(PRINTER).unwrap().unwrap();
    let a2 = overview
        .slots
        .iter()
        .find(|s| s.slot_id == "studio-printer_ams_1_slot_2")
        .unwrap();
    assert!(a2.spool_id.is_none());
    let done = mqtt(
        json!({"subtask_id":"123","gcode_state":"FINISH","mc_percent":100,"ams":{"tray_now":"255"}}),
        Some(&running),
        3,
    );
    receive(&db, done);
    assert_eq!(
        db.get_spool_by_id("marble").unwrap().unwrap().remaining_g,
        Some(800)
    );
    assert_eq!(
        db.get_spool_by_id("metal").unwrap().unwrap().remaining_g,
        Some(592)
    );
}
