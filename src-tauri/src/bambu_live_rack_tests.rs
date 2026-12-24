use super::*;
use crate::backend::database_printer_models::PrintToolStatus::{Docked, Missing, Mounted};
use crate::bambu_live_usage::should_auto_clear_live_slot;

fn p3c() -> Value {
    let colors = ["FFFFFFFF", "C12E1FFF", "F4EE2AFF", "3F8E43FF", "000000FF"];
    let mut trays = Vec::new();
    let mut tools = Vec::new();
    for (i, color) in colors.iter().enumerate() {
        trays.push(
            json!({"id": i.to_string(), "state":283, "ctype":2, "tray_type":"PLA",
            "tray_color": color, "tray_info_idx":"GFA00", "tray_weight":"1000", "remain":34,
            "tray_uuid":format!("FACE000{}",i+1)}),
        );
        tools.push(
            json!({"id":16+i,"addr_id":i,"snow":8448+i,"stat":161,"diameter":"0.4",
            "wear":0, "sn":"never-forward-this"}),
        );
    }
    for i in [5, 6] {
        trays.push(
            json!({"id":i.to_string(),"state":27,"ctype":0,"tray_type":"",
            "tray_color":"00000000","tray_info_idx":"","tray_sub_brands":"","tray_weight":"-1",
            "remain":-1,"tray_uuid":"00000000","tag_uid":"00000000",
            "nozzle_temp_min":0,"nozzle_temp_max":0}),
        );
    }
    json!({
        "device":{
            "nozzle":{"exist":2031616,"hc":31,"info":tools},
            "extruder":{"state":1,"info":[{"id":0,"info":1547,"snow":8452}]}
        },
        "ams":{"tray_exist_bits":"fe000000000","tray_read_done_bits":"fe000000000",
            "tray_reading_bits":"0","tray_is_bbl_bits":"fe000000000","tray_now":"255",
            "csl":[8448,8449,8450,8451,8452],
            "ams":[{"id":"33","tray":trays,
                "zone_info":[{"zone_slots":[0,1,2,3,4,5,6],"temp":"29.4",
                    "humidity":"2","humidity_raw":"31","dry_time":0}]}]}
    })
}

fn p3c_with_sample(weight: Value) -> Value {
    let mut frame = p3c();
    let sample = &mut frame["ams"]["ams"][0]["tray"][3];
    sample["tray_type"] = json!("PLA-S");
    sample["tray_sub_brands"] = json!("Support for PLA");
    sample["tray_info_idx"] = json!("GFS02");
    sample["tray_color"] = json!("FFFFFFFF");
    sample["tray_weight"] = json!("250");
    sample["remain"] = json!(24);
    sample["remain_g"] = weight;
    frame
}

fn observe(
    previous: Option<&BambuLiveObservedStateRow>,
    at: &str,
    payload: Value,
) -> BambuLiveObservedStateRow {
    let mut state = poll();
    receive(&mut state, previous, at, payload);
    merge_idle_observation(previous, state)
}

fn assert_five_rolls(state: &BambuLiveObservedStateRow) {
    assert_eq!(state.ams_temperature_c, Some(29.4));
    assert_eq!(state.ams_humidity_percent, Some(31));
    assert_eq!(state.ams_humidity_index, Some(2));
    assert_eq!(state.trays.len(), 7);
    assert_eq!(state.trays.iter().filter(|t| t.loaded).count(), 5);
    assert_eq!(state.print_tools.len(), 7);
    assert_eq!(state.active_tray_index, Some(4));
    assert_eq!(tray(state, 33, 4).color_hex.as_deref(), Some("#000000"));
    for slot in 0..7 {
        let current = tray(state, 33, slot);
        let tool = &state.print_tools[slot as usize];
        assert_eq!(tool.tray_index, slot);
        assert_eq!(last_reported_tray_presence(state, current), Some(true));
        if slot < 5 {
            assert!(current.loaded && current.tray_uuid.is_some());
            assert_eq!(tool.status, Docked);
            assert_eq!(tool.diameter_mm, Some(0.4));
            assert_eq!(tool.wear, Some(0.0));
        } else {
            assert!(!current.loaded && current.color_hex.is_none());
            assert_eq!(tool.status, Missing);
            assert_eq!(tool.diameter_mm, None);
            assert_eq!(tool.wear, None);
            assert!(!should_auto_clear_live_slot(current, None));
            assert_eq!(confirmed_tray_absence_at(state, current), None);
            assert_eq!(first_unloaded_at(state, current), None);
        }
    }
}

#[test]
fn h3c_multiple_zones_use_local_slots_and_merge_only_matching_readings() {
    let full = observe(
        None,
        FIRST,
        json!({
            "ams":{"ams":[{"id":"32","zone_info":[
                {"zone_id":2,"zone_slots":[7,"8"],"temp":"61.1","humidity_raw":"10"},
                {"zone_id":"1","zone_slots":[0,1,2,3,4,5,6],"temp":25,"humidity":"4","humidity_raw":"43"},
                {"zone_id":3,"zone_slots":[9,-1],"temp":55,"humidity_raw":20}
            ]}]},
            "device":{"nozzle":{"info":[{"id":24,"addr_id":8,"snow":8200,"diameter":0.6,"wear":12}],"exist":16777216,"hc":256}}
        }),
    );
    assert_eq!(full.ams_zones.len(), 2);
    assert_eq!(full.ams_temperature_c, Some(25.0));
    assert_eq!(full.ams_humidity_index, Some(4));
    assert_eq!(full.ams_humidity_percent, Some(43));
    assert_eq!(full.print_tools.len(), 9);
    assert_eq!(full.print_tools[8].status, Docked);
    let partial = observe(
        Some(&full),
        EMPTY,
        json!({
            "ams":{"ams":[{"id":32,"zone_info":[{"zone_id":"2","temp":"50.5"}]}]}
        }),
    );
    assert_eq!(partial.ams_temperature_c, Some(25.0));
    assert_eq!(partial.ams_zones[1].slots, [7, 8]);
    assert_eq!(partial.ams_zones[1].temperature_c, Some(50.5));
    assert_eq!(partial.ams_zones[1].humidity_percent, Some(10));
    let bad = observe(
        None,
        FIRST,
        json!({
            "ams":{"ams":[{"id":33,"zone_info":[{"zone_slots":[0,1,2],"temp":"NaN","humidity":6,"humidity_raw":101}]}]}
        }),
    );
    assert_eq!(bad.ams_temperature_c, None);
    assert_eq!(bad.ams_humidity_index, None);
    assert_eq!(bad.ams_humidity_percent, None);
}

#[test]
fn p3c_slot_projection_survives_host_storage_and_does_not_leak_nozzle_serials() {
    use crate::app_services::CompanionService;
    use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tools.db");
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("rack", "Bambu Lab P3C", "Rack", 1, 7)
        .unwrap();
    let mut integration: BambuLiveIntegrationRow =
        serde_json::from_value(json!({"enabled":true})).unwrap();
    integration.observed_state = Some(observe(None, FIRST, p3c_with_sample(json!(247))));
    db.save_bambu_live_integration("rack", &integration)
        .unwrap();
    let service = CompanionService::new(path.to_string_lossy().into_owned());
    let rows = service.list_printer_overview().unwrap();
    // The paired client fetches both the slot list and a redacted live
    // integration. Neither response needs the nozzle's raw serial number.
    let settings = crate::printer_settings_commands::sanitized_bambu_live_integrations(
        crate::bambu_live_sync::printer_display_integrations(&db).unwrap(),
        &crate::credential_store::CredentialStore::in_memory(),
        true,
    )
    .unwrap();
    let live = settings[0].config.observed_state.as_ref().unwrap();
    assert!(live.raw_payload_json.is_none());
    assert_eq!(tray(live, 33, 3).remaining_grams, Some(247));
    assert_eq!(live.ams_humidity_percent, Some(31));
    assert_eq!(live.ams_temperature_c, Some(29.4));
    assert_eq!(live.trays.iter().filter(|tray| tray.loaded).count(), 5);
    assert_eq!(live.print_tools[6].status, Missing);
    assert!(!serde_json::to_string(&settings)
        .unwrap()
        .contains("never-forward-this"));
    let slots = &rows[0].slots;
    assert!(!serde_json::to_string(&rows)
        .unwrap()
        .contains("never-forward-this"));
    assert_eq!(
        slots.iter().filter(|s| s.live_loaded == Some(true)).count(),
        5
    );
    for slot in slots {
        if slot.ams_id.ends_with("_ext") {
            assert!(slot.live_print_tool.is_none() && slot.live_ams_humidity_percent.is_none());
            continue;
        }
        let tool = slot.live_print_tool.as_ref().unwrap();
        assert_eq!(tool.ams_index, 33);
        assert_eq!(tool.tray_index, slot.slot_index - 1);
        assert_eq!(slot.live_weight_is_direct, slot.slot_index == 4);
        if slot.slot_index == 4 {
            assert_eq!(slot.live_remaining_grams, Some(247));
            assert_eq!(slot.live_tray_weight_g, Some(250));
            assert_eq!(slot.live_remaining_percent, Some(24));
        }
        assert_eq!(slot.live_loaded, Some(slot.slot_index <= 5));
        assert_eq!(slot.live_ams_temperature_c, Some(29.4));
        assert_eq!(slot.live_ams_humidity_percent, Some(31));
    }
}

#[test]
fn p3c_uses_complete_tool_inventory_and_transparent_placeholder_without_removing_assignments() {
    let full = observe(None, FIRST, p3c());
    assert_five_rolls(&full);
    let persisted = serde_json::from_value(serde_json::to_value(&full).unwrap()).unwrap();
    let mask = observe(
        Some(&persisted),
        EMPTY,
        json!({"ams":{"tray_exist_bits":"fe000000000"}}),
    );
    assert_five_rolls(&mask);
    let heartbeat = observe(Some(&mask), LATER, json!({"bed_temper":29}));
    assert_five_rolls(&heartbeat);
    let real_removal = observe(
        Some(&mask),
        LATER,
        json!({"ams":{"tray_exist_bits":"3e000000000"}}),
    );
    assert_eq!(
        confirmed_tray_absence_at(&real_removal, tray(&real_removal, 33, 6)),
        Some(LATER)
    );
}

#[test]
fn p3c_placeholder_keeps_manual_assignment_rfid_weight_and_history_across_sync() {
    use crate::backend::filament_database::{FilamentDatabase, ManualMasterInput};
    use crate::bambu_live_persistence::persist_observation;
    use crate::bambu_live_sync::enrich_with_studio_resolver;
    use crate::bambu_studio_filament_profiles::Lookup;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("assignment.db");
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("rack", "Bambu Lab P3C", "Rack", 1, 7)
        .unwrap();
    db.save_bambu_live_integration(
        "rack",
        &serde_json::from_value(json!({"enabled":true})).unwrap(),
    )
    .unwrap();
    let master = db
        .upsert_manual_master(ManualMasterInput {
            vendor: Some("Test"),
            material: "TPU",
            filament_name: "Flexible",
            color_name: "Black",
            hex_color: Some("#000000"),
            product_url: None,
            default_weight: Some(1000),
        })
        .unwrap();
    db.connection()
        .execute(
            "INSERT INTO filament_spools
         (id,master_id,status,initial_weight_g,current_weight_g,remaining_g,rfid_tag)
         VALUES ('manual',?1,'IN_STOCK',1000,710,710,'retained-tag')",
            [master],
        )
        .unwrap();
    db.assign_spool_to_ams_slot(
        "rack",
        "rack_ams_34_slot_6",
        Some("manual"),
        None,
        None,
        false,
    )
    .unwrap();
    let snapshot = || {
        json!({
            "spool":db.get_spool_by_id("manual").unwrap().unwrap(),
            "history":db.list_spool_history_events("manual", 100).unwrap(),
        })
    };
    let before = snapshot();
    for message in [
        p3c(),
        json!({"ams":{"tray_exist_bits":"fe000000000"}}),
        p3c(),
    ] {
        let entry = db.list_bambu_live_integrations().unwrap().pop().unwrap();
        let prior = entry.config.observed_state.as_ref();
        let next = observe(prior, &now_iso_string(), message);
        let enriched = enrich_with_studio_resolver(&db, "rack", next, |_| Lookup::Missing).unwrap();
        assert!(!tray(&enriched, 33, 5).loaded);
        persist_observation(
            path.to_str().unwrap(),
            &entry,
            Some(enriched.clone()),
            None,
            None,
            prior,
            Some(&enriched),
        )
        .unwrap();
        let overview = db.get_printer_overview("rack").unwrap().unwrap();
        let manual = overview
            .slots
            .iter()
            .find(|s| s.slot_id == "rack_ams_34_slot_6")
            .unwrap();
        assert_eq!(manual.spool_id.as_deref(), Some("manual"));
        assert_eq!(snapshot(), before);
    }
}

#[test]
fn rack_placeholders_without_a_presence_mask_do_not_create_unload_events() {
    let mut message = p3c();
    message["ams"]
        .as_object_mut()
        .unwrap()
        .remove("tray_exist_bits");
    let first = observe(None, FIRST, message.clone());
    let repeated = observe(Some(&first), EMPTY, message);
    for state in [&first, &repeated] {
        let empty = tray(state, 33, 6);
        assert!(!empty.loaded);
        assert_eq!(first_unloaded_at(state, empty), None);
        assert_eq!(confirmed_tray_absence_at(state, empty), None);
        assert!(!should_auto_clear_live_slot(empty, None));
    }
}

#[test]
fn a_rack_delta_can_identify_generic_tpu_without_an_actual_colour_or_rfid() {
    let full = observe(None, FIRST, p3c());
    let update = observe(
        Some(&full),
        EMPTY,
        json!({
            "ams":{"ams":[{"id":33,"tray":[
                {"id":5,"tray_type":"TPU","tray_color":"00000000","tray_info_idx":"GENERIC"},
                {"id":6,"tray_type":"TPU","tray_color":"000000FF","tray_info_idx":"GENERIC"}
            ]}]}
        }),
    );
    for i in [5, 6] {
        assert!(tray(&update, 33, i).loaded);
        assert_eq!(tray(&update, 33, i).filament_type.as_deref(), Some("TPU"));
    }
    assert_eq!(tray(&update, 33, 5).color_hex, None);
    assert_eq!(tray(&update, 33, 6).color_hex.as_deref(), Some("#000000"));
}

#[test]
fn job_detail_updates_retain_the_climate_and_tool_inventory() {
    let mut report = p3c();
    report["gcode_state"] = json!("RUNNING");
    report["subtask_id"] = json!("42");
    report["total_layer_num"] = json!(100);
    let first = observe(None, FIRST, report);
    let details = observe(Some(&first), EMPTY, json!({"layer_num":5}));
    assert!(details.job_details_only);
    assert_five_rolls(&details);
}

#[test]
fn ambient_climate_does_not_borrow_humidity_from_a_dryer_or_another_unit() {
    let climate = observe(
        None,
        FIRST,
        json!({
            "ams":{"ams":[{"id":32,"zone_info":[
                {"zone_id":1,"zone_slots":[0,1,2,3,4,5,6],"temp":"28.4","humidity":2},
                {"zone_id":2,"zone_slots":[7,8],"temp":"57","humidity_raw":9}
            ]},{"id":33,"temp":"22","humidity_raw":55}]}
        }),
    );
    assert_eq!(climate.ams_temperature_c, Some(28.4));
    assert_eq!(climate.ams_humidity_index, Some(2));
    assert_eq!(climate.ams_humidity_percent, None);
}

#[test]
fn p3c_sparse_reports_do_not_invent_missing_tools_or_overwrite_real_filament() {
    let mut report = p3c();
    let tools = report["device"]["nozzle"].take();
    let before = observe(None, FIRST, report);
    assert!(tray(&before, 33, 5).loaded);
    assert!(tray(&before, 33, 5).color_hex.is_none());
    let full = observe(Some(&before), EMPTY, json!({"device":{"nozzle":tools}}));
    assert_five_rolls(&full);
    let delta = observe(
        Some(&full),
        LATER,
        json!({
            "device":{"nozzle":{"info":[{"addr_id":4,"id":0,"wear":0.25}]}},
            "ams":{"ams":[{"id":33,"tray":[
                {"id":5,"tray_color":"000000FF","tray_type":"TPU","tray_info_idx":"GENERIC"},
                {"id":6,"tag_uid":"ABCDEF01"}
            ]}]}
        }),
    );
    assert_eq!(delta.print_tools[4].status, Mounted);
    assert_eq!(delta.print_tools[4].diameter_mm, Some(0.4));
    assert_eq!(delta.print_tools[4].wear, Some(0.25));
    assert_eq!(delta.print_tools[0].status, Docked);
    assert!(tray(&delta, 33, 5).loaded);
    assert!(tray(&delta, 33, 6).loaded);
    let weak = observe(Some(&delta), LATER, p3c());
    assert_eq!(tray(&weak, 33, 5).filament_type.as_deref(), Some("TPU"));
    assert_eq!(tray(&weak, 33, 5).color_hex.as_deref(), Some("#000000"));
    assert_eq!(
        tray(&weak, 33, 6).observed_rfid_tag.as_deref(),
        Some("ABCDEF01")
    );
    assert!(tray(&weak, 33, 6).loaded);
}

#[test]
fn p3c_ambiguous_or_contradictory_reports_cannot_imply_an_empty_slot() {
    for (field, value) in [
        ("/device/nozzle/exist", json!(0)),
        ("/device/nozzle/hc", json!(127)),
        ("/device/nozzle/info/1/addr_id", json!(0)),
        ("/device/nozzle/info/1/snow", json!(8453)),
        ("/ams/csl", json!([8453])),
        ("/ams/tray_reading_bits", json!("40000000000")),
        ("/ams/ams/0/tray/5/tray_type", json!("TPU")),
        ("/ams/ams/0/tray/5/tray_color", json!("000000FF")),
        ("/ams/ams/0/tray/5/tray_weight", json!(1000)),
        ("/ams/ams/0/tray/5/tag_uid", json!("F00D1234")),
    ] {
        let mut data = p3c();
        *data.pointer_mut(field).unwrap() = value;
        assert!(tray(&observe(None, FIRST, data), 33, 5).loaded, "{field}");
    }
}

#[test]
fn p3c_legacy_sample_percentage_cannot_be_projected_or_synced_as_grams() {
    use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
    use crate::bambu_live_sync::{enrich_with_studio_resolver, printer_display_integrations};
    use crate::bambu_studio_filament_profiles::Lookup;

    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("rack", "Bambu Lab P3C", "Rack", 1, 7)
        .unwrap();
    // A previous Host could persist 24% × 250 g before seeing a direct reading.
    let mut old = observe(None, FIRST, p3c_with_sample(Value::Null));
    let sample = old.trays.iter_mut().find(|t| t.tray_index == 3).unwrap();
    sample.remaining_grams = Some(60);
    sample.last_weight_seen_at = Some(FIRST.into());
    let settings: BambuLiveIntegrationRow =
        serde_json::from_value(json!({"enabled":true, "observed_state":old})).unwrap();
    db.save_bambu_live_integration("rack", &settings).unwrap();
    let entries = printer_display_integrations(&db).unwrap();
    let display = entries[0].config.observed_state.as_ref().unwrap();
    let synced = enrich_with_studio_resolver(&db, "rack", old, |_| Lookup::Missing).unwrap();
    for state in [display, &synced] {
        let sample = tray(state, 33, 3);
        assert_eq!(sample.remaining_grams, None);
        assert_eq!(sample.last_weight_seen_at, None);
        assert_eq!(sample.remaining_percent, Some(24));
        assert_eq!(tray(state, 33, 1).remaining_grams, Some(340));
    }
}

#[test]
fn p3c_sample_uses_direct_weight_without_scaling_the_raw_percentage() {
    let first = observe(None, FIRST, p3c_with_sample(json!(247)));
    let sample = tray(&first, 33, 3);
    assert!(sample.has_direct_weight(&first));
    assert_eq!(sample.remaining_grams, Some(247));
    assert_eq!(sample.remaining_percent, Some(24));
    assert_eq!(sample.tray_weight_g, Some(250));
    let percent_only = observe(Some(&first), EMPTY, p3c_with_sample(Value::Null));
    let partial = tray(&percent_only, 33, 3);
    assert_eq!(partial.remaining_grams, Some(247));
    assert_eq!(partial.last_weight_seen_at.as_deref(), Some(FIRST));
    assert!(partial.has_direct_weight(&percent_only));
    let mut replacement = p3c_with_sample(Value::Null);
    replacement["ams"]["ams"][0]["tray"][3]["tray_uuid"] = json!("FACE0042");
    let next = observe(Some(&percent_only), LATER, replacement);
    assert_eq!(tray(&next, 33, 3).remaining_grams, None);
    assert!(!tray(&next, 33, 3).has_direct_weight(&next));
    for bad in [Value::Null, json!(0), json!(-1), json!(251)] {
        let state = observe(None, FIRST, p3c_with_sample(bad));
        let missing = tray(&state, 33, 3);
        assert!(!missing.has_direct_weight(&state));
        assert_eq!(missing.remaining_grams, None);
    }
}

#[test]
fn p3c_direct_grams_above_inventory_cover_the_correct_roll_after_a_tool_change() {
    use crate::backend::bambu_print_plate::{BambuPrintPlate, BambuPrintPlateFilament};
    use crate::backend::filament_database::FilamentDatabase;
    use crate::bambu_live_sync::enrich_with_studio_resolver;
    use crate::bambu_studio_filament_profiles::Lookup;
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p", "Bambu Lab P3C", "Test", 1, 7)
        .unwrap();
    db.connection().execute_batch(
        "INSERT INTO filament_master_list (id,material,filament_name,color_name,vendor,hex_color)
         VALUES ('black','PLA','Matte','Black','Bambu','#000000'),('green','PLA','Basic','Green','Bambu','#3F8E43');
         INSERT INTO filament_spools(id,master_id,status,current_weight_g,remaining_g,rfid_tag)
         VALUES ('fifth','black','IN_STOCK',330,330,'FACE0005'),('fourth','green','IN_STOCK',949,949,'FACE0004');"
    ).unwrap();
    for (index, spool) in [(5, "fifth"), (4, "fourth")] {
        db.assign_spool_to_ams_slot(
            "p",
            &format!("p_ams_34_slot_{index}"),
            Some(spool),
            None,
            None,
            false,
        )
        .unwrap();
    }
    let plan = BambuPrintPlate {
        file_name: "Test Boat.3mf".into(),
        content_sha256: "a".repeat(64),
        plate_index: 1,
        prediction_seconds: None,
        weight_g: 21.96,
        objects: vec![],
        filaments: [6.35, 15.61]
            .into_iter()
            .enumerate()
            .map(|(i, used_g)| BambuPrintPlateFilament {
                filament_id: i as i64 + 1,
                used_g,
                used_m: None,
                material: Some("PLA".into()),
                profile_id: None,
                profile_name: None,
                vendor: None,
                color: None,
            })
            .collect(),
    };
    let start = OffsetDateTime::now_utc() - TimeDuration::minutes(2);
    let mut previous = None;
    for (second, tool, g, progress, expected) in [
        (0, 4, 350, 8, 330), // Coarse percentage cannot seed the gram baseline.
        (5, 4, 340, 10, 330),
        (10, 4, 339, 15, 329),
        (15, 4, 330, 17, 329), // A rounded 33% is not a 9 g drop.
        (20, 4, 339, 20, 329),
        (30, 3, 337, 30, 327),
        (40, 4, 338, 37, 327),
        (50, 3, 333, 80, 323),
        (60, 3, 333, 100, 323),
        (70, 3, 333, 100, 323),
    ] {
        let mut frame = p3c();
        let direct = second != 0 && second != 15;
        if direct {
            frame["ams"]["ams"][0]["tray"][4]["remain_g"] = json!(g);
        } else {
            frame["ams"]["ams"][0]["tray"][4]["remain"] = json!(g / 10);
        }
        frame["ams"]["ams"][0]["tray"][3]["remain_g"] = json!(949);
        frame["ams"]["tray_now"] = json!(tool);
        frame["ams"]["csl"] = json!([8448 + tool]);
        frame["device"]["extruder"]["info"][0]["snow"] = json!(8448 + tool);
        frame["device"]["nozzle"]["exist"] = json!((0x1f0000 ^ (1 << (16 + tool))) | 1);
        frame["device"]["nozzle"]["info"][tool as usize]["id"] = json!(0);
        frame.as_object_mut().unwrap().extend(
            json!({
                "gcode_state":if progress==100{"FINISH"}else{"RUNNING"},"layer_num":progress,
                "total_layer_num":100,"mc_percent":progress,"nozzle_temper":215,
                "subtask_name":"Test Boat","subtask_id":"12","gcode_file":"plate_1.gcode",
                "plate_idx":1,"mapping":[8452,8451]
            })
            .as_object()
            .unwrap()
            .clone(),
        );
        let at = (start + TimeDuration::seconds(second))
            .format(&Rfc3339)
            .unwrap();
        let mut next = observe(previous.as_ref(), &at, frame);
        assert_eq!(next.active_tray_index, Some(tool));
        assert_eq!(next.trays.iter().filter(|t| t.loaded).count(), 5);
        assert_eq!(next.print_tools[tool as usize].status, Mounted);
        assert_eq!(tray(&next, 33, 4).remaining_grams, Some(g));
        assert_eq!(tray(&next, 33, 4).has_direct_weight(&next), direct);
        next.job_details.as_mut().unwrap().print_plate = Some(plan.clone());
        previous = Some(enrich_with_studio_resolver(&db, "p", next, |_| Lookup::Missing).unwrap());
        assert_eq!(
            db.get_spool_by_id("fifth").unwrap().unwrap().remaining_g,
            Some(expected),
            "second {second}"
        );
    }
    let runs = db.recent_project_runs("p").unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].grams, Some(21.96));
    assert_eq!(
        db.get_spool_by_id("fourth").unwrap().unwrap().remaining_g,
        Some(933)
    );
    let debit:i64=db.connection().query_row("SELECT json_extract(plate_evidence_json,'$.ams_net_decrease_g.fifth') FROM printer_live_usage_sessions WHERE status='COMPLETED'",[],|r|r.get(0)).unwrap();
    assert_eq!(debit, 7);
}
