use super::*;
use crate::bambu_live_observation::merge_idle_observation;
use crate::bambu_live_persistence::persist_observation;
use std::path::Path;

const A2: &str = "studio-printer_ams_1_slot_2";
const MATTE: &str = "P0000a01";

fn profile(id: &str) -> Option<StudioFilamentProfile> {
    let name = match id {
        MATTE => "eSUN PLA Matte",
        "GFL03" => "eSUN PLA+",
        _ => return None,
    };
    Some(StudioFilamentProfile {
        name: name.into(),
        vendor: "eSUN".into(),
        material: "PLA".into(),
    })
}

fn report(index: &str, color: &str, preset: &str) -> Value {
    json!({"id":index, "tray_info_idx":preset, "tray_type":"PLA", "tray_color":color,
        "tray_sub_brands":"", "tag_uid":"", "tray_uuid":"", "remain":-1, "tray_weight":"0"})
}

pub(super) fn inventory_at(path: &Path, beige_hex: &'static str) -> FilamentDatabase {
    let db = FilamentDatabase::open(path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams(PRINTER, "P1S", "Matte fixture", 1, 4)
        .unwrap();
    db.save_bambu_live_integration(
        PRINTER,
        &serde_json::from_value(json!({"enabled":true, "printer_serial":"fixture"})).unwrap(),
    )
    .unwrap();
    let rolls = [
        ("marble", "PLA-Marble", "Marble Grey", "#C0C0C0", 690),
        ("beige", "PLA+", "Beige", beige_hex, 926),
        ("khaki", "PLA-Matte", "Light Khaki", "#C6C0A8", 420),
        ("peach", "PLA-Matte", "Peach Pink", "#EEB9B3", 645),
        ("mint", "PLA-Matte", "Mint Green", "#69C296", 626),
    ];
    insert_rolls(
        &db,
        rolls.map(|(id, product, name, hex, grams)| {
            (id, "eSUN", "PLA", product, name, hex, "IN_STOCK", grams)
        }),
    );
    db
}

// Each report resumes from the last committed snapshot, including packets with only one tray.
fn receive(path: &Path, rows: Value, ago: i64) {
    receive_print(path, json!({"ams":{"ams":[{"id":"0","tray":rows}]}}), ago);
}

pub(super) fn receive_print(path: &Path, print: Value, ago: i64) -> BambuLiveObservedStateRow {
    receive_report(path, print, ago, false)
}

pub(super) fn receive_first_print(
    path: &Path,
    print: Value,
    ago: i64,
) -> BambuLiveObservedStateRow {
    receive_report(path, print, ago, true)
}

fn receive_report(path: &Path, print: Value, ago: i64, first: bool) -> BambuLiveObservedStateRow {
    let db = FilamentDatabase::open(path).unwrap();
    let entry = db.list_bambu_live_integrations().unwrap().pop().unwrap();
    let previous = entry.config.observed_state.as_ref();
    let mut next = BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        last_seen_at: Some(seconds_ago(ago)),
        ..default_offline_state()
    };
    if first && let Some(saved) = previous {
        crate::bambu_live_observation::carry_blank_profile_intervals(saved, &mut next);
    }
    let current_subscription = previous.filter(|_| !first);
    assert!(merge_poll_payload(
        &mut next,
        &json!({"print":print}),
        current_subscription
    ));
    let merged = merge_idle_observation(current_subscription, next);
    let enriched =
        crate::bambu_live_sync::enrich_with_studio_resolver(&db, PRINTER, merged, profile).unwrap();
    persist_observation(
        path.to_str().unwrap(),
        &entry,
        Some(enriched.clone()),
        None,
        None,
        previous,
        Some(&enriched),
    )
    .unwrap();
    enriched
}

#[test]
fn matte_switch_releases_both_old_products_and_repeats_only_the_ranked_suggestions_after_resume() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("inventory.sqlite");
    let db = inventory_at(&path, "#FDC094");
    db.assign_spool_to_ams_slot(PRINTER, A2, Some("marble"), None, Some("#BCBCBC"), true)
        .unwrap();
    db.connection()
        .execute(
            "UPDATE ams_slots SET last_seen_at=?2,live_cache_cleared_at=?2 WHERE id=?1",
            params![A2, seconds_ago(90)],
        )
        .unwrap();
    receive(
        &path,
        json!([
            report("1", "BCBCBCFF", "GFL99"),
            report("2", "E2AC71FF", "GFL03")
        ]),
        80,
    );
    let slots = || db.get_printer_overview(PRINTER).unwrap().unwrap().slots;
    let assigned = slots();
    assert!(assigned.iter().any(|s| s.slot_id == A2
        && s.spool_id.as_deref() == Some("marble")
        && !s.live_can_correct_estimated_assignment));
    assert!(assigned.iter().any(|s| s.slot_id == A3
        && s.spool_id.as_deref() == Some("beige")
        && s.live_can_correct_estimated_assignment));

    receive(
        &path,
        json!([{"id":"1", "tray_color":"D3C5A3FF"}, {"id":"2","tray_color":"E29072FF"}]),
        60,
    );
    assert!(slots()
        .iter()
        .filter(|s| s.slot_id == A2 || s.slot_id == A3)
        .all(|s| s.spool_id.is_some()));
    let a2 = report("1", "D3C5A3FF", MATTE);
    let a3 = report("2", "E29072FF", MATTE);
    receive(&path, json!([a2]), 45);
    assert!(slots()
        .iter()
        .any(|s| s.slot_id == A2 && s.spool_id.is_none()));
    assert!(slots()
        .iter()
        .any(|s| s.slot_id == A3 && s.spool_id.as_deref() == Some("beige")));
    receive(&path, json!([a3]), 40);
    receive(&path, json!([a2, a3]), 30);
    let mut resumed = db
        .list_bambu_live_integrations()
        .unwrap()
        .pop()
        .unwrap()
        .config
        .observed_state
        .unwrap();
    // Both winner margins, 3.34 in A2 and 0.68 in A3, fall below the four-point requirement.
    for _ in 0..2 {
        for (index, candidates) in [
            (1, ["khaki", "peach", "mint"]),
            (2, ["peach", "khaki", "mint"]),
        ] {
            let tray = resumed
                .trays
                .iter()
                .find(|t| t.tray_index == index)
                .unwrap();
            assert_eq!(tray.candidate_spool_ids, candidates);
            assert_eq!(tray.match_status.as_deref(), Some("ambiguous"));
            assert!(
                tray.matched_inventory_spool_id.is_none() && tray.matched_inventory_mode.is_none()
            );
        }
        check(&db, &mut resumed, profile);
    }
    assert!(slots()
        .iter()
        .filter(|s| s.slot_id == A2 || s.slot_id == A3)
        .all(|s| s.spool_id.is_none()));
    for (id, grams) in [
        ("marble", 690),
        ("beige", 926),
        ("khaki", 420),
        ("peach", 645),
        ("mint", 626),
    ] {
        let spool = db.get_spool_by_id(id).unwrap().unwrap();
        assert_eq!(
            (spool.status.as_str(), spool.remaining_g),
            ("IN_STOCK", Some(grams)),
            "{id}"
        );
    }
    for slot_id in [A2, A3] {
        let cleared: i64 = db
            .connection()
            .query_row(
                "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_EMPTIED'
             AND payload_json ->> '$.reason'='physical_studio_profile'
             AND payload_json ->> '$.slot_id'=?1",
                [slot_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cleared, 1, "{slot_id}");
    }
    let counts: (i64,i64,i64,i64) = db.connection().query_row(
        "SELECT (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_METADATA_MATCHED'),
                (SELECT count(*) FROM weight_readings), (SELECT count(*) FROM print_jobs),
                (SELECT count(*) FROM printer_live_usage_sessions)",
        [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))
    ).unwrap();
    assert_eq!(counts, (1, 0, 0, 0)); // The single assignment is Beige in the preceding report.
}

#[test]
fn matte_shortlist_requires_four_points_before_assigning_the_leading_roll() {
    let db = inventory_at(Path::new(":memory:"), "#FDC094");
    // Light Khaki leads Peach Pink by 3.982, then 4.020 after a two-step change in green.
    let close = packet_at(report("1", "D0C3A5FF", MATTE), None, seconds_ago(10));
    let close =
        crate::bambu_live_sync::enrich_with_studio_resolver(&db, PRINTER, close, profile).unwrap();
    assert_eq!(close.trays[0].match_status.as_deref(), Some("ambiguous"));
    assert_eq!(&close.trays[0].candidate_spool_ids[..2], ["khaki", "peach"]);
    assert!(close.trays[0].matched_inventory_spool_id.is_none());
    let clear = packet_at(report("1", "D0C1A5FF", MATTE), Some(&close), seconds_ago(5));
    let clear =
        crate::bambu_live_sync::enrich_with_studio_resolver(&db, PRINTER, clear, profile).unwrap();
    assert_eq!(
        clear.trays[0].matched_inventory_spool_id.as_deref(),
        Some("khaki")
    );
    let khaki = db.get_spool_by_id("khaki").unwrap().unwrap();
    assert_eq!(
        (khaki.status.as_str(), khaki.remaining_g),
        ("ASSIGNED", Some(420))
    );
}

#[test]
fn matte_product_conflict_beats_a_same_swatch_legacy_score_but_honors_the_reviewed_palette() {
    for (manual_choice, physical_name) in [
        (false, ""),
        (false, "eSUN PLA Matte"),
        (true, "eSUN PLA Matte"),
    ] {
        let db = inventory_at(Path::new(":memory:"), "#E29072");
        db.assign_spool_to_ams_slot(
            PRINTER,
            A3,
            Some("beige"),
            None,
            manual_choice.then_some("#E29072"),
            manual_choice,
        )
        .unwrap();
        db.connection().execute("UPDATE ams_slots SET last_seen_at=?2,live_cache_cleared_at=CASE WHEN live_cache_cleared_at IS NOT NULL THEN ?2 END WHERE id=?1",
            params![A3, seconds_ago(70)]).unwrap();
        let mut row = report("2", "E29072FF", MATTE);
        row["tray_sub_brands"] = json!(physical_name);
        let mut state = packet(row, None);
        // The display endpoint can read this snapshot before the MQTT writer reconciles the slot.
        check(&db, &mut state, profile);
        let tray = &state.trays[0];
        if manual_choice {
            assert_eq!(tray.matched_inventory_spool_id.as_deref(), Some("beige"));
        } else {
            assert!(
                tray.matched_inventory_spool_id.is_none() && tray.matched_inventory_mode.is_none()
            );
            assert_eq!(tray.match_status.as_deref(), Some("ambiguous"));
            assert_eq!(tray.candidate_spool_ids, ["peach", "khaki", "mint"]);
        }
        crate::bambu_live_sync::enrich_with_studio_resolver(&db, PRINTER, state, profile).unwrap();
        let slot = db
            .get_printer_overview(PRINTER)
            .unwrap()
            .unwrap()
            .slots
            .into_iter()
            .find(|s| s.slot_id == A3)
            .unwrap();
        assert_eq!(slot.spool_id.as_deref(), manual_choice.then_some("beige"));
    }
}
