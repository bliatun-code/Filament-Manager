use super::{bind_file_filaments, load_two_rolls, printer, FilamentDatabase, PendingReports};
use crate::backend::bambu_print_plate::BambuPrintPlate;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[test]
#[ignore = "requires the private, saved observations of a two-color print stopped on the first roll"]
fn saved_two_color_cube_stopped_before_the_switch_charges_only_the_first_roll() {
    let path = std::env::var_os("FM_CUBE_ABORT_OBSERVATIONS").expect("saved offline fixture path");
    let observations: Vec<Value> = BufReader::new(std::fs::File::open(path).unwrap())
        .lines()
        .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
        .collect();
    let first = &observations[0];
    let last = observations.last().unwrap();
    // The original capture came from the previous accounting rule. Its job total was
    // correct but no roll received an allocation. Replay only the inputs below.
    assert_eq!(last["jobs"][0]["plate_estimated_mg"], 4857);
    assert_eq!(last["jobs"][0]["allocation_rows"], json!([]));
    let start_balance = |slot| {
        first["slots"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["slot"].as_i64() == Some(slot))
            .unwrap()["balance_g"]
            .as_i64()
            .unwrap()
    };
    let (_temp, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    load_two_rolls(&db, start_balance(2), start_balance(3));
    let plan = &first["jobs"][0]["plan"];
    let recorded_mg = |id: &str| plan["filament_mg"][id].as_i64().unwrap();
    let plate: BambuPrintPlate = serde_json::from_value(json!({
        "file_name":"fixture.3mf","content_sha256":"offline-fixture","plate_index":plan["plate"],
        "weight_g":plan["total_mg"].as_i64().unwrap() as f64 / 1000.0, "objects":[],
        "filaments":[{"filament_id":2,"used_g":recorded_mg("2") as f64/1000.0},
                     {"filament_id":3,"used_g":recorded_mg("3") as f64/1000.0}]
    }))
    .unwrap();
    assert_eq!(first["jobs"][0]["mapped_slots"], json!({"2":"2","3":"3"}));
    let last_at = OffsetDateTime::parse(last["seen"].as_str().unwrap(), &Rfc3339).unwrap();
    let offset = OffsetDateTime::now_utc() - last_at;
    let (_sender, stop) = tokio::sync::watch::channel(false);
    let mut batch = PendingReports::new();
    for (index, observed) in observations.iter().enumerate() {
        let live = &observed["live"];
        // This capture contains merged state, not raw MQTT packets. Replay the observed
        // tray/layer/progress and intervals with synthetic, untagged tray identities.
        let mut report =
            json!({"command":"push_status","ams":{"tray_now":live["active_tray_index"]}});
        for (key, wire) in [
            ("gcode_state", "gcode_state"),
            ("layer", "layer_num"),
            ("layers", "total_layer_num"),
            ("remaining_minutes", "mc_remaining_time"),
            ("progress_percent", "mc_percent"),
        ] {
            if !live[key].is_null() {
                report[wire] = live[key].clone();
            }
        }
        if index == 0 {
            report["subtask_id"] = json!("fixture-job");
            report["gcode_file"] = json!("fixture.3mf");
            report["plate_idx"] = plan["plate"].clone();
            report["ams_mapping"] = json!([-1, 1, 2, -1]);
        }
        report["ams"]["ams"] = json!([{"id":"0","tray":[
            {"id":"1","tray_type":"PLA","tray_color":"D3C5A3FF","remain":-1},
            {"id":"2","tray_type":"PLA","tray_color":"E29072FF","remain":-1}
        ]}]);
        let received = OffsetDateTime::parse(observed["seen"].as_str().unwrap(), &Rfc3339).unwrap();
        let at = (received + offset).format(&Rfc3339).unwrap();
        let previous = observer.entry.config.observed_state.as_ref();
        if let Some(changed) = batch.merge(&json!({"print":report}), &at, previous) {
            batch.queue(changed);
        }
        let Some(mut state) = batch.take() else {
            continue;
        };
        if index == 0 {
            state.job_details.as_mut().unwrap().print_plate = Some(plate.clone());
        }
        bind_file_filaments(&mut state, previous);
        observer.entry.config.observed_state =
            Some(observer.save_report(state, &stop).unwrap().unwrap());
    }
    let sql = db.connection();
    let job: (i64, String, i64, String) = sql
        .query_row(
            "SELECT count(*), status, plate_estimated_mg, plate_usage_source
             FROM printer_live_usage_sessions",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(job, (1, "FAILED".into(), 4857, "plate_progress".into()));
    for (id, expected) in [("khaki", (1, 4857, 393, -143)), ("beige", (0, 0, 915, 0))] {
        let actual: (i64, i64, i64, i64) = sql
            .query_row(
                "SELECT count(us.id), coalesce(sum(us.plate_added_mg), 0),
                        f.remaining_g, f.plate_rounding_remainder_mg
                 FROM filament_spools f
                 LEFT JOIN printer_live_usage_session_spools us ON us.spool_id = f.id
                 WHERE f.id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(actual, expected, "{id}");
    }
    let settlement: (i64, i64, i64, i64) = sql
        .query_row(
            "SELECT count(*), json_extract(payload_json, '$.progress_percent'),
                    json_extract(payload_json, '$.inventory_debited_g'),
                    json_extract(payload_json, '$.unallocated_g')
             FROM printer_live_events WHERE event_type = 'LIVE_PLATE_USAGE_SETTLED'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(settlement, (1, 55, 5, 0));
}
