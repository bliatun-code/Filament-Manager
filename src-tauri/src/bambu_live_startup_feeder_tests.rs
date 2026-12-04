use super::{printer, FilamentDatabase, PendingReports};
use crate::backend::filament_database::ManualMasterInput;
use crate::bambu_live::plate_lookup::bind_file_filaments;
use serde_json::{json, Value};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

const A2: u8 = 1;
const A3: u8 = 2;
const FILE: &str = "one-filament-benchy.3mf";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Mapping {
    AtStart(u8),
    DuringPrint(u8),
    Absent,
}

#[derive(Clone, Copy, PartialEq)]
enum FieldRun {
    Complete,
    CompleteWithOnlyAnIdleTrayReport,
    StopAtFifteenPercent,
}

#[path = "bambu_live_cube_replay_tests.rs"]
mod cube_replay_tests;

fn load_two_rolls(library: &FilamentDatabase, khaki_g: i64, beige_g: i64) {
    library
        .upsert_printer_with_ams("p", "Bambu Lab P1S", "Test", 1, 4)
        .unwrap();
    for (slot, roll, series, color, hex, grams) in [
        (
            "p_ams_1_slot_2",
            "khaki",
            "PLA-Matte",
            "Light Khaki",
            "#D3C5A3",
            khaki_g,
        ),
        (
            "p_ams_1_slot_3",
            "beige",
            "PLA+",
            "Beige",
            "#E29072",
            beige_g,
        ),
    ] {
        let master = library
            .upsert_manual_master(ManualMasterInput {
                material: "PLA",
                filament_name: series,
                color_name: color,
                hex_color: Some(hex),
                product_url: None,
                vendor: Some("eSUN"),
                default_weight: Some(1000),
            })
            .unwrap();
        library
            .connection()
            .execute(
                "INSERT INTO filament_spools(id, master_id, status, remaining_g, current_weight_g)
             VALUES (?1, ?2, 'IN_STOCK', ?3, ?3)",
                rusqlite::params![roll, master, grams],
            )
            .unwrap();
        library
            .assign_spool_to_ams_slot("p", slot, Some(roll), None, None, false)
            .unwrap();
    }
}

/// `None` means that this delta contains no `ams.tray_now` field.
fn verify_print(
    mapping: Mapping,
    before_first_layer: Option<u8>,
    during_first_layer: Option<u8>,
    later_feed_changes: &[u8],
    charged_roll: Option<&str>,
    run: FieldRun,
) {
    let (_temp, mut observer) = printer();
    let library = FilamentDatabase::open(&observer.db_path).unwrap();
    load_two_rolls(&library, 401, 926);
    let mut batch = PendingReports::new();
    let (_sender, stop) = tokio::sync::watch::channel(false);
    let start_time = OffsetDateTime::now_utc() - Duration::minutes(2);
    let weight_g = match run {
        FieldRun::Complete | FieldRun::CompleteWithOnlyAnIdleTrayReport => 8.22,
        FieldRun::StopAtFifteenPercent => 11.39,
    };
    let mut save = |seconds: i64, mut print: Value, add_slice: bool| {
        let previous = observer.entry.config.observed_state.as_ref();
        let at = (start_time + Duration::seconds(seconds))
            .format(&Rfc3339)
            .unwrap();
        let layer_only = print == json!({"layer_num":1});
        print["command"] = json!("push_status");
        if let Some(changed) = batch.merge(&json!({"print":print}), &at, previous) {
            batch.queue(changed);
        }
        let mut state = batch.take().unwrap();
        if layer_only {
            assert!(state.job_details_only);
            assert!(state
                .raw_payload_json
                .as_ref()
                .unwrap()
                .pointer("/_bfm_capture/job_report_at")
                .unwrap()
                .is_null());
        }
        if add_slice {
            state.job_details.as_mut().unwrap().print_plate = Some(serde_json::from_value(json!({
                "file_name":FILE,"content_sha256":"one-filament-slice","plate_index":1,"weight_g":weight_g,
                "objects":[],"filaments":[{"filament_id":3,"material":"PLA","used_g":weight_g}]
            })).unwrap());
        }
        bind_file_filaments(&mut state, previous);
        observer.entry.config.observed_state =
            Some(observer.save_report(state, &stop).unwrap().unwrap());
    };
    let mut start = json!({"gcode_state":"RUNNING","subtask_id":"0","gcode_file":FILE,"plate_idx":1,
        "print_type":"local","mc_percent":0,"layer_num":0,"total_layer_num":20,"mc_remaining_time":7,
        "ams":{"tray_now":"1","tray_exist_bits":"6","ams":[{"id":"0","tray":[
            {"id":"1","tray_type":"PLA","tray_color":"D3C5A3FF","remain":-1},
            {"id":"2","tray_type":"PLA","tray_color":"E29072FF","remain":-1}]}]}});
    if let Mapping::AtStart(tray) = mapping {
        start["ams_mapping"] = json!([-1, -1, tray, -1]);
    }
    if run == FieldRun::CompleteWithOnlyAnIdleTrayReport {
        let idle_tray = start.as_object_mut().unwrap().remove("ams").unwrap();
        save(-5, json!({"gcode_state":"IDLE","ams":idle_tray}), false);
    }
    save(0, start, run != FieldRun::StopAtFifteenPercent);
    if let Some(tray) = before_first_layer {
        save(
            10,
            json!({"layer_num":0,"mc_percent":0,"ams":{"tray_now":tray.to_string()}}),
            false,
        );
    }
    let mut first_layer = json!({"layer_num":1,"mc_percent":1});
    if let Some(tray) = during_first_layer {
        first_layer["ams"] = json!({"tray_now":tray.to_string()});
    }
    match run {
        FieldRun::StopAtFifteenPercent => {
            // A2 last reported 36 s before the first positive layer. The selected plate
            // arrived with the 15% report; the layer delta arrived on its own.
            let job_feeders = || {
                let text: String = library
                    .connection()
                    .query_row(
                        "SELECT json_extract(plate_evidence_json,'$.feeders')
                     FROM printer_live_usage_sessions WHERE finished_at IS NULL",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                serde_json::from_str::<Value>(&text).unwrap()
            };
            save(30, json!({"mc_percent":15,"mc_remaining_time":2}), true);
            assert_eq!(job_feeders(), json!({}), "15% progress on layer zero");
            save(36, json!({"layer_num":1}), false);
            assert_eq!(
                job_feeders(),
                json!({"p_ams_1_slot_2":["khaki"]}),
                "isolated layer report"
            );
            save(
                43,
                json!({"gcode_state":"FAILED","ams":{"tray_now":"255"}}),
                false,
            );
        }
        FieldRun::Complete | FieldRun::CompleteWithOnlyAnIdleTrayReport => {
            // In the sparse case, the change to A3 at t=10 is 55 s before this layer.
            save(65, first_layer, false);
            let mut halfway = json!({"layer_num":10,"mc_percent":50});
            if let Mapping::DuringPrint(tray) = mapping {
                halfway["ams_mapping"] = json!([-1, -1, tray, -1]);
            }
            save(75, halfway, false);
            for (i, tray) in later_feed_changes.iter().enumerate() {
                save(
                    80 + i as i64,
                    json!({"layer_num":12+i,"mc_percent":60+i,"ams":{"tray_now":tray.to_string()}}),
                    false,
                );
            }
            save(
                110,
                json!({"gcode_state":"FINISH","layer_num":20,"mc_percent":100,"ams":{"tray_now":"255"}}),
                false,
            );
        }
    }

    let db = library.connection();
    let job: (i64, String, i64, i64) = db
        .query_row(
            "SELECT count(*), status, plate_estimated_mg, total_used_g FROM printer_live_usage_sessions", [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    let (status, estimated_mg, job_g) = match run {
        FieldRun::Complete | FieldRun::CompleteWithOnlyAnIdleTrayReport => ("COMPLETED", 8220, 8),
        FieldRun::StopAtFifteenPercent => ("FAILED", 1709, 2),
    };
    assert_eq!(job, (1, status.to_string(), estimated_mg, job_g));
    let evidence: String = db
        .query_row(
            "SELECT plate_evidence_json FROM printer_live_usage_sessions",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let evidence: Value = serde_json::from_str(&evidence).unwrap();
    if run == FieldRun::StopAtFifteenPercent {
        let first_layer_at = (start_time + Duration::seconds(36))
            .format(&Rfc3339)
            .unwrap();
        assert_eq!(
            evidence["first_feeder_at"]["p_ams_1_slot_2"]["khaki"],
            first_layer_at
        );
    }
    let expected_map = match mapping {
        Mapping::AtStart(tray) | Mapping::DuringPrint(tray) => {
            json!({"3":format!("p_ams_1_slot_{}", tray+1)})
        }
        Mapping::Absent => json!({}),
    };
    assert_eq!(evidence["mapped_slots"], expected_map);
    let settlement: (i64, i64, i64) = db
        .query_row(
            "SELECT count(*), json_extract(payload_json,'$.inventory_debited_g'),
                    json_extract(payload_json,'$.unallocated_g')
             FROM printer_live_events WHERE event_type='LIVE_PLATE_USAGE_SETTLED'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    let debit = if charged_roll.is_some() { job_g } else { 0 };
    assert_eq!(
        settlement,
        (1, debit, job_g - debit),
        "{mapping:?}, first-layer tray {during_first_layer:?}"
    );
    for (id, starting_weight) in [("khaki", 401), ("beige", 926)] {
        let charged = charged_roll == Some(id);
        let receipt: (i64, i64) = db
            .query_row(
                "SELECT count(*), coalesce(sum(plate_added_mg),0)
                 FROM printer_live_usage_session_spools WHERE spool_id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            receipt,
            if charged { (1, estimated_mg) } else { (0, 0) },
            "{id}"
        );
        assert_eq!(
            library.get_spool_by_id(id).unwrap().unwrap().remaining_g,
            Some(starting_weight - if charged { job_g } else { 0 }),
            "{id}"
        );
    }
}

#[test]
fn startup_feeder_replaced_before_first_layer_is_not_charged_with_a_map_at_start() {
    verify_print(
        Mapping::AtStart(A3),
        Some(A3),
        Some(A3),
        &[],
        Some("beige"),
        FieldRun::Complete,
    );
}

#[test]
fn startup_feeder_replaced_before_first_layer_is_not_charged_with_a_late_map() {
    verify_print(
        Mapping::DuringPrint(A3),
        Some(A3),
        None,
        &[],
        Some("beige"),
        FieldRun::Complete,
    );
}

#[test]
fn startup_feeder_replaced_before_first_layer_is_not_charged_without_a_map() {
    verify_print(
        Mapping::Absent,
        Some(A3),
        Some(A3),
        &[],
        Some("beige"),
        FieldRun::Complete,
    );
}

#[test]
fn startup_feeder_still_engaged_at_first_layer_can_supply_the_plate_without_a_tray_delta() {
    verify_print(
        Mapping::AtStart(A2),
        None,
        None,
        &[],
        Some("khaki"),
        FieldRun::Complete,
    );
}

#[test]
fn startup_feeder_still_engaged_at_first_layer_is_not_ignored_when_the_map_excludes_it() {
    verify_print(
        Mapping::AtStart(A3),
        None,
        None,
        &[A3],
        None,
        FieldRun::Complete,
    );
}

#[test]
fn startup_feeder_reloaded_after_production_started_preserves_the_extra_feeder_guard() {
    verify_print(
        Mapping::AtStart(A3),
        Some(A3),
        Some(A3),
        &[A2, A3],
        None,
        FieldRun::Complete,
    );
}

#[test]
fn startup_feeder_at_first_layer_and_a_delayed_plate_survive_a_stop_seven_seconds_later() {
    verify_print(
        Mapping::AtStart(A2),
        None,
        None,
        &[],
        Some("khaki"),
        FieldRun::StopAtFifteenPercent,
    );
}

#[test]
fn startup_feeder_seen_only_before_the_job_cannot_supply_a_completed_plate() {
    verify_print(
        Mapping::AtStart(A2),
        None,
        None,
        &[],
        None,
        FieldRun::CompleteWithOnlyAnIdleTrayReport,
    );
}
