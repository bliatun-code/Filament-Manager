use super::*;
use crate::backend::database_printer_models::BambuLiveFileFilament;
use crate::backend::filament_database::ManualMasterInput;
use crate::bambu_live_observation::{default_offline_state, merge_poll_payload, now_iso_string};
use rusqlite::params;
use serde_json::{json, Value};

#[path = "bambu_live_generic_profile_tests.rs"]
mod generic_profile_tests;
#[path = "bambu_live_mapped_profile_tests.rs"]
mod mapped_profile_tests;
#[path = "bambu_live_matching_matte_tests.rs"]
mod matte_tests;
#[path = "bambu_live_studio_clear_tests.rs"]
mod studio_clear_tests;

const PRINTER: &str = "studio-printer";
const A3: &str = "studio-printer_ams_1_slot_3";
const A4: &str = "studio-printer_ams_1_slot_4";
const PRESET: &str = "Pa000bc2";

fn silk() -> StudioFilamentProfile {
    StudioFilamentProfile {
        name: "eSUN PLA Silk".into(),
        vendor: "eSUN".into(),
        material: "PLA".into(),
    }
}

type FixtureRoll = (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    i64,
);

const COPPER_AND_MAGIC: [FixtureRoll; 2] = [
    (
        "copper", "eSUN", "PLA", "PLA-Silk", "Copper", "#AA3D16", "IN_STOCK", 943,
    ),
    (
        "magic",
        "eSUN",
        "PLA",
        "PLA-Silk Magic",
        "Gold Silver",
        "multi(#DAA66A,#D4D0C7)",
        "IN_STOCK",
        793,
    ),
];

fn insert_rolls(db: &FilamentDatabase, rolls: impl IntoIterator<Item = FixtureRoll>) {
    for (id, vendor, material, name, color, hex, status, remaining) in rolls {
        let master = db
            .upsert_manual_master(ManualMasterInput {
                vendor: Some(vendor),
                material,
                filament_name: name,
                color_name: color,
                hex_color: Some(hex),
                product_url: None,
                default_weight: Some(1000),
            })
            .unwrap();
        db.connection()
            .execute(
                "INSERT INTO filament_spools
            (id,master_id,status,initial_weight_g,current_weight_g,remaining_g,rfid_tag)
            VALUES (?1,?2,?3,1000,?4,?4,?5)",
                params![
                    id,
                    master,
                    status,
                    remaining,
                    (id == "registered").then_some("example-tag")
                ],
            )
            .unwrap();
    }
}

fn field_inventory() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams(PRINTER, "P1S", "Studio test", 1, 4)
        .unwrap();
    insert_rolls(&db, COPPER_AND_MAGIC);
    db
}

fn inventory() -> FilamentDatabase {
    let db = field_inventory();
    insert_rolls(
        &db,
        [
            (
                "purple", "eSUN", "PLA", "PLA-Silk", "Purple", "#702792", "BORROWED", 700,
            ),
            (
                "other-vendor",
                "Other",
                "PLA",
                "PLA-Silk",
                "Test orange",
                "#F85E0B",
                "IN_STOCK",
                700,
            ),
            (
                "other-polymer",
                "eSUN",
                "ABS",
                "PLA-Silk",
                "Test orange",
                "#F85E0B",
                "IN_STOCK",
                700,
            ),
            (
                "empty",
                "eSUN",
                "PLA",
                "PLA-Silk",
                "Empty test orange",
                "#F85E0B",
                "IN_STOCK",
                0,
            ),
            (
                "far",
                "eSUN",
                "PLA",
                "PLA-Silk",
                "Distant test palette",
                "#1246F0",
                "IN_STOCK",
                750,
            ),
            (
                "already-loaded",
                "eSUN",
                "PLA",
                "PLA-Silk",
                "Test loaded orange",
                "#F85E0B",
                "IN_STOCK",
                700,
            ),
            (
                "registered",
                "eSUN",
                "PLA",
                "PLA-Silk",
                "Tag test orange",
                "#F85E0B",
                "IN_STOCK",
                700,
            ),
        ],
    );
    db.assign_spool_to_ams_slot(
        PRINTER,
        "studio-printer_ams_1_slot_1",
        Some("already-loaded"),
        None,
        None,
        false,
    )
    .unwrap();
    db
}

fn packet(row: Value, previous: Option<&BambuLiveObservedStateRow>) -> BambuLiveObservedStateRow {
    packet_at(row, previous, now_iso_string())
}

fn seconds_ago(seconds: i64) -> String {
    (time::OffsetDateTime::now_utc() - time::Duration::seconds(seconds))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap()
}

fn packet_at(
    row: Value,
    previous: Option<&BambuLiveObservedStateRow>,
    at: String,
) -> BambuLiveObservedStateRow {
    let mut state = BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        last_seen_at: Some(at),
        ..default_offline_state()
    };
    assert!(merge_poll_payload(
        &mut state,
        &json!({"print":{"ams":{"ams":[{"id":"0","tray":[row]}]}}}),
        previous
    ));
    state
}

fn orange() -> BambuLiveObservedStateRow {
    packet(
        json!({"id":"2","tray_type":"PLA","tray_sub_brands":"","tray_info_idx":PRESET,
        "tray_color":"F85E0BFF","tag_uid":"","tray_uuid":"","remain":98,"tray_weight":"0"}),
        None,
    )
}

fn incoming_a4() -> Value {
    // A distinct Copper palette for tests of assignment, unlike the ambiguous field sample #F85E0B.
    a4_report(PRESET, "AE3E18FF")
}

fn a4_report(preset: &str, rgba: &str) -> Value {
    json!({"id":"3","tray_type":"PLA","tray_sub_brands":"","tray_info_idx":preset,
        "tray_color":rgba,"tag_uid":"","tray_uuid":"","remain":98,"tray_weight":"0"})
}

fn with_mint() -> FilamentDatabase {
    let db = inventory();
    let master = db
        .upsert_manual_master(ManualMasterInput {
            vendor: Some("eSUN"),
            material: "PLA",
            filament_name: "PLA-Matte",
            color_name: "Mint Green",
            hex_color: Some("#69C296"),
            default_weight: Some(1000),
            product_url: None,
        })
        .unwrap();
    db.connection().execute("INSERT INTO filament_spools(id,master_id,status,initial_weight_g,current_weight_g,remaining_g)
        VALUES('mint',?1,'IN_STOCK',1000,626,626)",[master]).unwrap();
    db.assign_spool_to_ams_slot(PRINTER, A4, Some("mint"), None, None, false)
        .unwrap();
    db.connection()
        .execute(
            "UPDATE ams_slots SET last_seen_at=datetime('now','-2 hours') WHERE id=?1",
            [A4],
        )
        .unwrap();
    db
}

fn observe(db: &FilamentDatabase, state: BambuLiveObservedStateRow) -> BambuLiveObservedStateRow {
    crate::bambu_live_sync::enrich_with_studio_resolver(db, PRINTER, state, |id| match id {
        PRESET => Some(silk()),
        "GFL96" => Some(StudioFilamentProfile {
            name: "Generic PLA Silk".into(),
            vendor: "Generic".into(),
            material: "PLA".into(),
        }),
        _ => None,
    })
    .unwrap()
}

fn a4_slot(db: &FilamentDatabase) -> crate::backend::database_printer_models::PrinterAmsSlotRow {
    db.get_printer_overview(PRINTER)
        .unwrap()
        .unwrap()
        .slots
        .into_iter()
        .find(|s| s.slot_id == A4)
        .unwrap()
}

#[test]
fn a4_replaces_estimated_copper_with_the_same_gold_silver_spool_for_either_physical_swatch() {
    for (preset, rgba, other_swatch) in [
        (PRESET, "E27943FF", "CCCCCCFF"),
        (PRESET, "CCCCCCFF", "E27943FF"),
        ("GFL96", "E27943FF", "CCCCCCFF"),
        ("GFL96", "CCCCCCFF", "E27943FF"),
        // Exact gold and silver components selected from the exported inventory palette.
        (PRESET, "DAA66AFF", "D4D0C7FF"),
        (PRESET, "D4D0C7FF", "DAA66AFF"),
        ("GFL96", "DAA66AFF", "D4D0C7FF"),
        ("GFL96", "D4D0C7FF", "DAA66AFF"),
    ] {
        let db = field_inventory();
        let before = observe(&db, packet_at(incoming_a4(), None, seconds_ago(40)));
        let slot = a4_slot(&db);
        assert_eq!(slot.spool_id.as_deref(), Some("copper"));
        assert!(slot.live_can_correct_estimated_assignment);
        let mut after = before;
        for (color, age) in [(rgba, 20), (other_swatch, 10), (other_swatch, 5)] {
            after = observe(
                &db,
                packet_at(a4_report(preset, color), Some(&after), seconds_ago(age)),
            );
            assert_eq!(
                a4_slot(&db).spool_id.as_deref(),
                Some("magic"),
                "{preset} {rgba}"
            );
            let tray = &after.trays[0];
            assert_eq!(tray.matched_inventory_spool_id.as_deref(), Some("magic"));
            assert_eq!(
                tray.matched_inventory_mode.as_deref(),
                Some("configured_metadata")
            );
            assert!(tray.file_filament.is_none() && live_tray_identity_text(tray).is_none());
        }
        for (id, status, grams) in [("copper", "IN_STOCK", 943), ("magic", "ASSIGNED", 793)] {
            let roll = db.get_spool_by_id(id).unwrap().unwrap();
            assert_eq!(
                (roll.status.as_str(), roll.remaining_g),
                (status, Some(grams))
            );
        }
        let counts: (i64, i64, i64, i64) = db.connection().query_row(
            "SELECT (SELECT count(*) FROM printer_live_events WHERE payload_json ->> '$.reason'='physical_studio_profile'),
                    (SELECT count(*) FROM weight_readings), (SELECT count(*) FROM print_jobs),
                    (SELECT count(*) FROM printer_live_usage_sessions)", [],
            |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
        ).unwrap();
        assert_eq!(counts, (2, 0, 0, 0));
    }
}

#[test]
fn the_field_orange_is_ambiguous_and_cannot_displace_a_compatible_copper_assignment() {
    let row = a4_report(PRESET, "F85E0BFF");
    for had_copper in [false, true] {
        let db = field_inventory();
        let before =
            had_copper.then(|| observe(&db, packet_at(incoming_a4(), None, seconds_ago(40))));
        let after = observe(&db, packet_at(row.clone(), before.as_ref(), seconds_ago(5)));
        let tray = &after.trays[0];
        if had_copper {
            assert_eq!(a4_slot(&db).spool_id.as_deref(), Some("copper"));
            assert!(tray.candidate_spool_ids.iter().any(|id| id == "magic"));
            assert_ne!(tray.matched_inventory_spool_id.as_deref(), Some("magic"));
        } else {
            assert!(a4_slot(&db).spool_id.is_none());
            assert_eq!(tray.match_status.as_deref(), Some("ambiguous"));
            assert_eq!(tray.candidate_spool_ids, ["magic", "copper"]);
            assert!(tray.matched_inventory_spool_id.is_none());
        }
    }
}

#[test]
fn a_matching_firmware_silk_label_corroborates_the_preset_and_the_neutral_shortlist_stays_close() {
    for (id, name) in [(PRESET, "eSUN PLA Silk"), ("GFL96", "Generic PLA Silk")] {
        let db = field_inventory();
        let mut row = a4_report(id, "E27943FF");
        row["tray_sub_brands"] = json!(name);
        let mut state = packet(row, None);
        assert_eq!(state.trays[0].filament_name.as_deref(), Some(name));
        check(&db, &mut state, |preset| {
            assert_eq!(preset, id);
            Some(StudioFilamentProfile {
                name: name.into(),
                vendor: if id == PRESET { "eSUN" } else { "Generic" }.into(),
                material: "PLA".into(),
            })
        });
        let suggestions = &state.trays[0].candidate_spool_ids;
        assert_eq!(suggestions.first().map(String::as_str), Some("magic"));
        assert_eq!(
            suggestions.iter().any(|spool| spool == "copper"),
            id == PRESET
        );
        observe(&db, state);
        assert_eq!(a4_slot(&db).spool_id.as_deref(), Some("magic"));
    }
}

#[test]
fn a_mapped_file_silk_family_can_identify_gold_silver_but_generic_pla_cannot() {
    for (name, vendor) in [
        ("Generic PLA Silk", "Generic"),
        ("eSUN PLA Silk", "eSUN"),
        ("PLA Silk", "eSUN"),
        ("Generic PLA", "Generic"),
    ] {
        let db = field_inventory();
        let mut state = packet(a4_report("GFL99", "CCCCCCFF"), None);
        state.trays[0].file_filament = Some(BambuLiveFileFilament {
            profile: Some(name.into()),
            vendor: Some(vendor.into()),
            material: Some("PLA".into()),
            color_hex: Some("#CCCCCC".into()),
        });
        check(&db, &mut state, |id| {
            assert_eq!(id, "GFL99");
            None
        });
        let tray = &state.trays[0];
        if name == "Generic PLA" {
            assert!(tray.matched_inventory_spool_id.is_none());
            observe(&db, state);
            assert!(a4_slot(&db).spool_id.is_none());
        } else {
            assert_eq!(
                tray.matched_inventory_spool_id.as_deref(),
                Some("magic"),
                "{name}/{vendor}"
            );
        }
    }
}

#[test]
fn generic_silk_keeps_the_roll_unassigned_when_a_close_runner_is_beyond_the_visible_palette_limit()
{
    let db = field_inventory();
    // Gold Silver is 10.21 OKLab points away. This second roll is 13.41 away and still within four points of it.
    insert_rolls(
        &db,
        [(
            "runner",
            "Other",
            "PLA",
            "PLA-Silk",
            "Champagne",
            "#C8B273",
            "IN_STOCK",
            800,
        )],
    );
    let state = observe(&db, packet(a4_report("GFL96", "E27943FF"), None));
    assert_eq!(state.trays[0].candidate_spool_ids, ["magic"]);
    assert!(state.trays[0].matched_inventory_spool_id.is_none());
    assert!(a4_slot(&db).spool_id.is_none());
}

#[test]
fn shared_silver_leaves_a_choice_and_respects_the_manual_roll_for_that_palette() {
    for (preset, vendor) in [(PRESET, "eSUN"), ("GFL96", "Other")] {
        let db = field_inventory();
        insert_rolls(
            &db,
            [(
                "second-silver",
                vendor,
                "PLA",
                "PLA-Silk",
                "Silver",
                "#D4D0C7",
                "IN_STOCK",
                735,
            )],
        );
        let row = a4_report(preset, "CCCCCCFF");
        let before = observe(&db, packet_at(row.clone(), None, seconds_ago(30)));
        assert!(a4_slot(&db).spool_id.is_none(), "{preset}");
        let tray = &before.trays[0];
        assert_eq!(tray.match_status.as_deref(), Some("ambiguous"));
        let mut choices = tray.candidate_spool_ids.clone();
        choices.sort();
        assert_eq!(choices, ["magic", "second-silver"]);
        assert!(tray.matched_inventory_spool_id.is_none());
        if vendor == "Other" {
            let mut branded = packet(a4_report(PRESET, "CCCCCCFF"), Some(&before));
            check(&db, &mut branded, |_| Some(silk()));
            assert_eq!(branded.trays[0].candidate_spool_ids, ["magic"]);
        }
        db.assign_spool_to_ams_slot(
            PRINTER,
            A4,
            Some("second-silver"),
            None,
            Some("#CCCCCC"),
            false,
        )
        .unwrap();
        db.connection()
            .execute(
                "UPDATE ams_slots SET last_seen_at=?2 WHERE id=?1",
                params![A4, seconds_ago(20)],
            )
            .unwrap();
        // Even a later, branded profile cannot displace the operator's specific choice for this palette.
        observe(
            &db,
            packet_at(
                a4_report(PRESET, "CCCCCCFF"),
                Some(&before),
                seconds_ago(10),
            ),
        );
        let slot = a4_slot(&db);
        assert_eq!(slot.spool_id.as_deref(), Some("second-silver"));
        assert!(!slot.live_can_correct_estimated_assignment);
        assert_eq!(
            db.get_spool_by_id("second-silver")
                .unwrap()
                .unwrap()
                .remaining_g,
            Some(735)
        );
    }
}

#[test]
fn a3_uses_the_gfl03_system_product_to_assign_beige_ahead_of_closer_gold_silver() {
    let db = inventory();
    for (id, vendor, name, color, hex, grams) in [
        ("beige", "eSUN", "PLA+", "Beige", "#FDC094", 926),
        ("khaki", "eSUN", "PLA-Matte", "Light Khaki", "#C6C0A8", 420),
        ("peach", "eSUN", "PLA-Matte", "Peach Pink", "#EEB9B3", 645),
        (
            "silver",
            "Generic",
            "Metal Silver",
            "Metal Silver",
            "#C0C0C0",
            592,
        ),
    ] {
        let master = db
            .upsert_manual_master(ManualMasterInput {
                vendor: Some(vendor),
                material: "PLA",
                filament_name: name,
                color_name: color,
                hex_color: Some(hex),
                default_weight: Some(1000),
                product_url: None,
            })
            .unwrap();
        db.connection()
            .execute(
                "INSERT INTO filament_spools(id,master_id,status,initial_weight_g,remaining_g)
             VALUES(?1,?2,'IN_STOCK',1000,?3)",
                params![id, master, grams],
            )
            .unwrap();
    }
    let report = json!({"id":"2","tray_info_idx":"GFL03","tray_type":"PLA","tray_color":"E2AC71FF",
        "tray_sub_brands":"","tag_uid":"","tray_uuid":"","nozzle_temp_min":"190","nozzle_temp_max":"240"});
    let assigned = || {
        db.get_printer_overview(PRINTER)
            .unwrap()
            .unwrap()
            .slots
            .into_iter()
            .find(|slot| slot.slot_id == A3)
            .unwrap()
            .spool_id
    };
    assert!(assigned().is_none());
    let receive = |state, profile: Option<StudioFilamentProfile>| {
        crate::bambu_live_sync::enrich_with_studio_resolver(&db, PRINTER, state, |id| {
            assert_eq!(id, "GFL03");
            profile.clone()
        })
        .unwrap()
    };
    let mut state = receive(packet(report.clone(), None), None);
    for profile in [
        None,
        Some(StudioFilamentProfile {
            name: "Generic PLA".into(),
            vendor: "Generic".into(),
            material: "PLA".into(),
        }),
    ] {
        state = receive(packet(report.clone(), Some(&state)), profile);
        assert_eq!(state.trays[0].candidate_spool_ids[0], "magic");
        assert!(state.trays[0]
            .candidate_spool_ids
            .iter()
            .any(|id| id == "beige"));
        assert!(state.trays[0].matched_inventory_spool_id.is_none() && assigned().is_none());
    }
    let profile = StudioFilamentProfile {
        name: "eSUN PLA+".into(),
        vendor: "eSUN".into(),
        material: "PLA".into(),
    };
    db.connection().execute(
        "INSERT INTO filament_spools(id,master_id,status,initial_weight_g,remaining_g)
         SELECT 'other-beige',master_id,'IN_STOCK',initial_weight_g,remaining_g FROM filament_spools WHERE id='beige'",
        [],
    ).unwrap();
    state = receive(packet(report.clone(), Some(&state)), Some(profile.clone()));
    assert_eq!(state.trays[0].match_status.as_deref(), Some("ambiguous"));
    assert_eq!(state.trays[0].candidate_spool_ids, ["beige", "other-beige"]);
    assert!(assigned().is_none());
    db.assign_spool_to_ams_slot(PRINTER, A4, Some("other-beige"), None, None, false)
        .unwrap();
    for _ in 0..2 {
        state = receive(packet(report.clone(), Some(&state)), Some(profile.clone()));
        let tray = &state.trays[0];
        assert_eq!(assigned().as_deref(), Some("beige"));
        assert_eq!(tray.match_status.as_deref(), Some("clear_match"));
        assert_eq!(
            tray.matched_inventory_mode.as_deref(),
            Some("configured_metadata")
        );
        assert_eq!(tray.matched_inventory_spool_id.as_deref(), Some("beige"));
        assert!(tray.file_filament.is_none() && live_tray_identity_text(tray).is_none());
    }
    let roll = db.get_spool_by_id("beige").unwrap().unwrap();
    assert_eq!(
        (roll.status.as_str(), roll.remaining_g),
        ("ASSIGNED", Some(926))
    );
    let counts: (i64, i64, i64) = db.connection().query_row(
        "SELECT (SELECT count(*) FROM printer_live_events WHERE payload_json ->> '$.reason'='physical_studio_profile'),
                (SELECT count(*) FROM weight_readings), (SELECT count(*) FROM printer_live_usage_sessions)",
        [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(counts, (1, 0, 0));
}

#[test]
fn fresh_studio_profile_replaces_mint_with_copper_and_confirms_the_stored_roll_on_restart() {
    let db = with_mint();
    // An incoming loan has the right catalogue product and palette too, but cannot be auto-assigned.
    db.connection().execute(
        "INSERT INTO filament_spools(id,master_id,status,ownership_type,initial_weight_g,remaining_g)
         SELECT 'loan-copper',master_id,'IN_STOCK','BORROWED_IN',1000,880 FROM filament_spools WHERE id='copper'", [],
    ).unwrap();
    let row = incoming_a4();
    let mut state = observe(&db, packet(row.clone(), None));
    let mut slot = a4_slot(&db);
    assert_eq!(slot.spool_id.as_deref(), Some("copper"));
    assert!(slot.live_can_correct_estimated_assignment);
    let copper = db.get_spool_by_id("copper").unwrap().unwrap();
    assert_eq!(
        (copper.status.as_str(), copper.remaining_g),
        ("ASSIGNED", Some(943))
    );
    let mint = db.get_spool_by_id("mint").unwrap().unwrap();
    assert_eq!(
        (mint.status.as_str(), mint.remaining_g),
        ("IN_STOCK", Some(626))
    );
    for _ in 0..2 {
        let tray = &state.trays[0];
        assert_eq!(tray.match_status.as_deref(), Some("clear_match"));
        assert_eq!(
            tray.matched_inventory_mode.as_deref(),
            Some("configured_metadata")
        );
        assert_eq!(tray.matched_inventory_spool_id.as_deref(), Some("copper"));
        assert!(tray.file_filament.is_none() && tray.last_identity_seen_at.is_none());
        state = serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
        // The Host read path rebuilds the match from a persisted tray; then the next ordinary profile arrives.
        check(&db, &mut state, |_| Some(silk()));
        assert_eq!(
            state.trays[0].matched_inventory_spool_id.as_deref(),
            Some("copper")
        );
        state = observe(&db, packet(row.clone(), Some(&state)));
    }
    let counts:(i64,i64,i64,i64)=db.connection().query_row("SELECT
        (SELECT count(*) FROM printer_live_events WHERE payload_json ->> '$.reason'='physical_studio_profile'),
        (SELECT count(*) FROM weight_readings),(SELECT count(*) FROM print_jobs),(SELECT count(*) FROM printer_live_usage_sessions)",
        [],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
    assert_eq!(counts, (1, 0, 0, 0));
    // A positive, physically different tag can still release the estimate for legitimate registration.
    let mut other = row;
    other["tag_uid"] = json!("replaced-estimated-copper");
    observe(&db, packet(other, Some(&state)));
    slot = a4_slot(&db);
    assert!(slot.spool_id.is_none() && !slot.live_can_correct_estimated_assignment);
    assert_eq!(
        db.get_spool_by_id("copper").unwrap().unwrap().remaining_g,
        Some(943)
    );
}

#[test]
fn fresh_studio_profile_clears_conflicting_mint_without_a_unique_target_and_later_resolves_empty_a4(
) {
    for case in ["none", "tie", "elsewhere", "same_palette"] {
        let db = with_mint();
        match case {
            "none" => {
                db.connection()
                    .execute(
                        "UPDATE filament_spools SET remaining_g=0 WHERE id='copper'",
                        [],
                    )
                    .unwrap();
            }
            "tie" => {
                db.connection().execute("INSERT INTO filament_spools(id,master_id,status,initial_weight_g,remaining_g)
                    SELECT 'second-copper',master_id,'IN_STOCK',1000,900 FROM filament_spools WHERE id='copper'",[]).unwrap();
            }
            "elsewhere" => {
                db.assign_spool_to_ams_slot(PRINTER, A3, Some("copper"), None, None, false)
                    .unwrap();
            }
            "same_palette" => {
                db.connection().execute("UPDATE filament_master_list SET hex_color='#AE3E18' WHERE id=(SELECT master_id FROM filament_spools WHERE id='mint')",[]).unwrap();
            }
            _ => unreachable!(),
        }
        let state = observe(&db, packet_at(incoming_a4(), None, seconds_ago(4)));
        let slot = a4_slot(&db);
        if case == "same_palette" {
            // The physical preset identifies Silk and one eligible roll; color alone could not distinguish Matte.
            assert_eq!(slot.spool_id.as_deref(), Some("copper"));
        } else {
            assert!(slot.spool_id.is_none(), "{case}");
        }
        assert_eq!(
            db.get_spool_by_id("mint").unwrap().unwrap().remaining_g,
            Some(626)
        );
        if case == "tie" {
            assert_eq!(state.trays[0].match_status.as_deref(), Some("ambiguous"));
            db.connection()
                .execute(
                    "UPDATE filament_spools SET status='BORROWED' WHERE id='second-copper'",
                    [],
                )
                .unwrap();
            let again = observe(&db, packet(incoming_a4(), Some(&state)));
            assert_eq!(a4_slot(&db).spool_id.as_deref(), Some("copper"));
            assert_eq!(again.trays[0].match_status.as_deref(), Some("clear_match"));
        }
        if case == "elsewhere" {
            assert_eq!(
                db.get_printer_overview(PRINTER)
                    .unwrap()
                    .unwrap()
                    .slots
                    .iter()
                    .find(|s| s.slot_id == A3)
                    .unwrap()
                    .spool_id
                    .as_deref(),
                Some("copper")
            );
        }
    }
}

#[test]
fn missing_or_carried_studio_proof_and_a_manual_choice_for_this_palette_cannot_unassign_mint() {
    for case in [
        "manual",
        "weak",
        "missing_alias",
        "absent",
        "stale",
        "heartbeat",
        "reconnect",
        "generic",
        "same_color_ambiguous",
        "printing",
    ] {
        let db = with_mint();
        let row = incoming_a4();
        let full = packet(row.clone(), None);
        let mut state = match case {
            "manual" => {
                db.assign_spool_to_ams_slot(
                    PRINTER,
                    A4,
                    Some("mint"),
                    None,
                    Some("#AE3E18"),
                    false,
                )
                .unwrap();
                db.connection()
                    .execute(
                        "UPDATE ams_slots SET last_seen_at=datetime('now','-1 hour') WHERE id=?1",
                        [A4],
                    )
                    .unwrap();
                full
            }
            "weak" => {
                let mut partial = row.clone();
                partial.as_object_mut().unwrap().remove("tray_info_idx");
                packet(partial, Some(&full))
            }
            "missing_alias" => {
                let mut partial = row.clone();
                partial.as_object_mut().unwrap().remove("tag_uid");
                packet(partial, Some(&full))
            }
            "absent" => {
                let mut state = BambuLiveObservedStateRow {
                    online: true,
                    mqtt_connected: true,
                    last_seen_at: Some(now_iso_string()),
                    ..default_offline_state()
                };
                assert!(merge_poll_payload(
                    &mut state,
                    &json!({"print":{"ams":{
                    "tray_exist_bits":"7", "ams":[{"id":"0","tray":[row.clone()]}]}}}),
                    Some(&full)
                ));
                state
            }
            "heartbeat" | "reconnect" => {
                let mut previous = full;
                previous.online = case != "reconnect";
                previous.mqtt_connected = case != "reconnect";
                let mut state = BambuLiveObservedStateRow {
                    online: true,
                    mqtt_connected: true,
                    last_seen_at: Some(now_iso_string()),
                    ..default_offline_state()
                };
                assert!(merge_poll_payload(
                    &mut state,
                    &json!({"print":{"bed_temper":29}}),
                    Some(&previous)
                ));
                crate::bambu_live_observation::merge_idle_observation(Some(&previous), state)
            }
            "generic" => {
                let mut generic = row.clone();
                generic["tray_info_idx"] = json!("GFL99");
                packet(generic, None)
            }
            "same_color_ambiguous" => {
                db.connection().execute("UPDATE filament_master_list SET hex_color='#AE3E18' WHERE id=(SELECT master_id FROM filament_spools WHERE id='mint')",[]).unwrap();
                db.connection()
                    .execute(
                        "UPDATE filament_spools SET remaining_g=0 WHERE id='copper'",
                        [],
                    )
                    .unwrap();
                full
            }
            "printing" => {
                let mut state = full;
                state.gcode_state = Some("RUNNING".into());
                state
            }
            "stale" => {
                let mut stale = full;
                let old = "2025-01-01T00:00:00Z";
                stale.last_seen_at = Some(old.into());
                for key in ["metadata", "untagged_profile", "untagged_preset"] {
                    stale.raw_payload_json.as_mut().unwrap()["_bfm_observed_fields"]
                        [format!("ams_0_tray_3_{key}_at")] = json!(old);
                }
                stale
            }
            _ => unreachable!(),
        };
        state = observe(&db, state);
        if case == "same_color_ambiguous" {
            // A matching catalog swatch is not an operator's explicit choice for this palette.
            assert!(a4_slot(&db).spool_id.is_none());
            assert!(state.trays[0].matched_inventory_spool_id.is_none());
        } else {
            assert_eq!(a4_slot(&db).spool_id.as_deref(), Some("mint"), "{case}");
        }
        if case == "reconnect" {
            state = observe(&db, packet(row, Some(&state)));
            assert_eq!(
                state.trays[0].matched_inventory_spool_id.as_deref(),
                Some("copper")
            );
        }
    }
}

#[test]
fn manual_empty_persists_through_studio_repeats_and_reconnect_until_physical_change() {
    for change in ["reinsert", "new_palette"] {
        let db = with_mint();
        let row = incoming_a4();
        let before = observe(&db, packet_at(row.clone(), None, seconds_ago(10)));
        assert_eq!(a4_slot(&db).spool_id.as_deref(), Some("copper"));
        db.assign_spool_to_ams_slot(PRINTER, A4, None, None, None, true)
            .unwrap();
        // Move the manual SQL clock to between the two original reports without sleeping.
        db.connection()
            .execute(
                "UPDATE ams_slots SET last_seen_at=?2,live_cache_cleared_at=?2 WHERE id=?1",
                params![A4, seconds_ago(7)],
            )
            .unwrap();
        let repeated = observe(&db, packet_at(row.clone(), Some(&before), seconds_ago(5)));
        assert!(a4_slot(&db).spool_id.is_none());
        let reconnect = observe(&db, packet_at(row.clone(), None, seconds_ago(4)));
        assert!(a4_slot(&db).spool_id.is_none());
        assert_eq!(
            db.get_spool_by_id("copper").unwrap().unwrap().remaining_g,
            Some(943)
        );
        if change == "reinsert" {
            let mut empty = BambuLiveObservedStateRow {
                online: true,
                mqtt_connected: true,
                last_seen_at: Some(seconds_ago(2)),
                ..default_offline_state()
            };
            assert!(merge_poll_payload(
                &mut empty,
                &json!({"print":{"ams":{"tray_exist_bits":"7"}}}),
                Some(&reconnect)
            ));
            let empty = observe(&db, empty);
            assert!(a4_slot(&db).spool_id.is_none());
            observe(&db, packet(row, Some(&empty)));
        } else {
            let mut new = row;
            new["tray_color"] = json!("C75014FF");
            observe(&db, packet(new, Some(&repeated)));
        }
        assert_eq!(a4_slot(&db).spool_id.as_deref(), Some("copper"), "{change}");
    }
}

fn check(
    db: &FilamentDatabase,
    state: &mut BambuLiveObservedStateRow,
    resolve: impl Fn(&str) -> Option<StudioFilamentProfile>,
) {
    let overview = db.get_printer_overview(PRINTER).unwrap().unwrap();
    match_with_studio_profiles(db, &overview, state, resolve).unwrap();
}

#[test]
fn studio_display_separates_both_orange_candidates_without_assigning_or_recording_an_observation() {
    let db = inventory();
    let mut state = orange();
    let at = state.last_seen_at.clone();
    let raw = state.raw_payload_json.clone();
    for _ in 0..2 {
        // Both MQTT processing and the display projection re-evaluate the same persisted tray.
        check(&db, &mut state, |id| {
            assert_eq!(id, PRESET);
            Some(silk())
        });
        let tray = &state.trays[0];
        assert_eq!(tray.candidate_spool_ids, ["magic", "copper"]);
        assert_eq!(tray.match_status.as_deref(), Some("ambiguous"));
        assert!(tray.matched_inventory_spool_id.is_none() && tray.matched_inventory_mode.is_none());
        assert!(
            tray.file_filament.is_none()
                && tray.filament_name.is_none()
                && tray.last_identity_seen_at.is_none()
        );
        assert_eq!(raw, state.raw_payload_json);
        assert_eq!(at, state.last_seen_at);
        state = serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
    }
    let slot = db
        .get_printer_overview(PRINTER)
        .unwrap()
        .unwrap()
        .slots
        .into_iter()
        .find(|s| s.slot_id == A3)
        .unwrap();
    assert!(slot.spool_id.is_none());
    assert_eq!(
        db.get_spool_by_id("copper").unwrap().unwrap().remaining_g,
        Some(943)
    );
    let jobs: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM printer_live_usage_sessions",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(jobs, 0);

    // Without an inventory mutation even an exact palette remains a display suggestion.
    db.connection().execute("UPDATE filament_master_list SET hex_color='#F85E0B' WHERE id=(SELECT master_id FROM filament_spools WHERE id='copper')",[]).unwrap();
    check(&db, &mut state, |_| Some(silk()));
    assert_eq!(
        state.trays[0]
            .candidate_spool_ids
            .first()
            .map(String::as_str),
        Some("copper")
    );
    assert!(state.trays[0].matched_inventory_spool_id.is_none());
    assert!(db
        .get_printer_overview(PRINTER)
        .unwrap()
        .unwrap()
        .slots
        .iter()
        .find(|s| s.slot_id == A3)
        .unwrap()
        .spool_id
        .is_none());

    db.connection().execute("INSERT INTO filament_spools (id,master_id,status,remaining_g) SELECT 'second',master_id,'IN_STOCK',800 FROM filament_spools WHERE id='copper'",[]).unwrap();
    check(&db, &mut state, |_| Some(silk()));
    assert!(state.trays[0]
        .candidate_spool_ids
        .starts_with(&["copper".into(), "second".into()]));
    assert_eq!(state.trays[0].match_status.as_deref(), Some("ambiguous"));
}

#[test]
fn studio_profile_falls_back_for_generic_unknown_conflicting_and_cleared_presets() {
    let db = inventory();
    let mut base = orange();
    check(&db, &mut base, |_| None);
    assert!(!base.trays[0]
        .candidate_spool_ids
        .contains(&"copper".to_string()));
    for profile in [
        StudioFilamentProfile {
            material: "ABS".into(),
            ..silk()
        },
        StudioFilamentProfile {
            name: "Generic PLA".into(),
            vendor: "Generic".into(),
            ..silk()
        },
        StudioFilamentProfile {
            name: "eSUN PLA".into(),
            ..silk()
        },
    ] {
        let mut state = base.clone();
        check(&db, &mut state, |_| Some(profile.clone()));
        assert_eq!(state.trays[0], base.trays[0]);
    }
    let mut generic = base.clone();
    generic.trays[0].tray_info_idx = Some("GFL99".into());
    check(&db, &mut generic, |id| {
        assert_eq!(id, "GFL99");
        None
    });
    assert_eq!(
        generic.trays[0].candidate_spool_ids,
        base.trays[0].candidate_spool_ids
    );
    let mut clear = packet(
        json!({"id":"2","tray_info_idx":"","tray_type":"","tray_color":"FFFFFF00"}),
        Some(&base),
    );
    check(&db, &mut clear, |_| {
        panic!("cleared A3 must not resolve its old preset")
    });
    assert!(clear.trays[0].tray_info_idx.is_none());
    // A preset can also be explicitly cleared by itself after a same-color update.
    let partial = packet(json!({"id":"2","tray_info_idx":""}), Some(&base));
    assert!(partial.trays[0].tray_info_idx.is_none());
    let mut moved = packet(
        json!({"id":"3","tray_type":"PLA","tray_color":"F85E0BFF","tray_info_idx":PRESET,
        "tray_sub_brands":"","tag_uid":"","tray_uuid":""}),
        Some(&clear),
    );
    check(&db, &mut moved, |id| (id == PRESET).then(silk));
    let a3 = moved.trays.iter().find(|t| t.tray_index == 2).unwrap();
    let a4 = moved.trays.iter().find(|t| t.tray_index == 3).unwrap();
    assert!(!a3.candidate_spool_ids.iter().any(|id| id == "copper"));
    assert_eq!(a4.candidate_spool_ids, ["magic", "copper"]);
    assert!(a4.file_filament.is_none() && a4.matched_inventory_spool_id.is_none());
}

#[test]
fn file_and_physical_identity_precede_local_studio_profile_and_archive_conflicts_block_it() {
    let db = inventory();
    let mut tagged = orange();
    tagged.trays[0].observed_rfid_tag = Some("example-tag".into());
    check(&db, &mut tagged, |_| {
        panic!("positive physical RFID must not resolve a Studio suggestion")
    });
    assert_eq!(
        tagged.trays[0].matched_inventory_spool_id.as_deref(),
        Some("registered")
    );
    assert_eq!(
        tagged.trays[0].matched_inventory_mode.as_deref(),
        Some("exact_rfid")
    );
    let mut file = orange();
    file.trays[0].file_filament = Some(BambuLiveFileFilament {
        profile: Some("eSUN PLA Silk Magic".into()),
        vendor: Some("eSUN".into()),
        material: Some("PLA".into()),
        color_hex: Some("#F85E0B".into()),
    });
    check(&db, &mut file, |_| {
        panic!("mapped plate must take precedence")
    });
    assert_eq!(file.trays[0].candidate_spool_ids, ["magic"]);
    let mut named = packet(
        json!({"id":"2","tray_type":"PLA","tray_sub_brands":"eSUN PLA Silk Magic",
        "tray_info_idx":PRESET,"tray_color":"F85E0BFF","tray_uuid":"","tag_uid":""}),
        None,
    );
    let mut physical_only = named.clone();
    check(&db, &mut physical_only, |_| None);
    let overview = db.get_printer_overview(PRINTER).unwrap().unwrap();
    let applied = match_with_studio_profiles(&db, &overview, &mut named, |_| Some(silk())).unwrap();
    assert!(applied.is_empty());
    assert_eq!(
        named.trays[0].candidate_spool_ids,
        physical_only.trays[0].candidate_spool_ids
    );
    assert_eq!(
        named.trays[0]
            .candidate_spool_ids
            .first()
            .map(String::as_str),
        Some("magic")
    );
    let mut base = orange();
    check(&db, &mut base, |_| None);
    for name in ["eSUN PLA Silk Magic", "eSUN PLA Silk"] {
        db.insert_printer_live_event(PRINTER,"LIVE_PRINT_FINISHED",&json!({"job_details":{
            "gcode_file":"test.3mf","print_plate":{"file_name":"test.3mf","plate_index":1,"content_sha256":"test-sha",
                "filaments":[{"used_g":4,"profile_id":PRESET,"material":"PLA","color":"#F85E0B","vendor":"eSUN","profile_name":name}]}
        }})).unwrap();
        db.connection()
            .execute(
                "UPDATE printer_live_events SET created_at=datetime('now','-1 hour')",
                [],
            )
            .unwrap();
        let mut state = base.clone();
        check(&db, &mut state, |_| Some(silk()));
        assert_eq!(
            state.trays[0], base.trays[0],
            "conflicting or ambiguous archive"
        );
    }
}
