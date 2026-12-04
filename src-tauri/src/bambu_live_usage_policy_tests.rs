use super::four_slot_rfid_delta_fixture;
use crate::backend::filament_database::{BambuLiveObservedStateRow, FilamentDatabase};
use crate::bambu_live_observation::{
    default_offline_state, merge_idle_observation, merge_poll_payload,
};
use crate::bambu_live_sync::enrich_with_match_status;
use serde_json::{json, Value};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

const PRINTER: &str = "printer_delta";
const ROLL: &str = "synthetic-roll-1";

fn at(seconds_ago: i64) -> String {
    (OffsetDateTime::now_utc() - Duration::seconds(seconds_ago))
        .format(&Rfc3339)
        .unwrap()
}

fn packet(
    previous: Option<&BambuLiveObservedStateRow>,
    at: String,
    print: Value,
) -> BambuLiveObservedStateRow {
    let mut state = BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        last_seen_at: Some(at),
        ..default_offline_state()
    };
    assert!(merge_poll_payload(
        &mut state,
        &json!({"print": print}),
        previous
    ));
    merge_idle_observation(previous, state)
}

fn ams(remain: i64) -> Value {
    json!({"tray_now":"1","ams":[{"id":"0","tray":[
        {"id":"1","tray_uuid":"synthetic-rfid-1","tray_type":"PLA","tray_weight":1000,"remain":remain}
    ]}]})
}

fn totals(db: &FilamentDatabase) -> (i64, i64) {
    db.connection()
        .query_row(
            "SELECT count(*),coalesce(sum(total_used_g),0) FROM printer_live_usage_sessions",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
}

fn stock(db: &FilamentDatabase) -> Option<i64> {
    db.get_spool_by_id(ROLL).unwrap().unwrap().current_weight_g
}

#[test]
fn untagged_gray_profile_after_yellow_rfid_rebound_preserves_weight_and_manual_choices() {
    const SLOT: &str = "printer_delta_ams_1_slot_2";
    fn ams_row(row: Value) -> Value {
        json!({"ams":{"ams":[{"id":"0","tray":[row]}]}})
    }
    fn slot_roll(db: &FilamentDatabase) -> Option<String> {
        db.connection()
            .query_row("SELECT spool_id FROM ams_slots WHERE id=?1", [SLOT], |r| {
                r.get(0)
            })
            .unwrap()
    }
    for case in [
        "after removal",
        "explicit zero aliases",
        "persisted PLA with stale ABS name",
        "ordinary delta",
        "missing removal",
        "manual reselection",
        "running",
    ] {
        let (db, _) = four_slot_rfid_delta_fixture();
        db.connection().execute("UPDATE filament_master_list SET material='ABS',filament_name='ABS',color_name='Synthetic test yellow A2',hex_color='#FFC72C'
            WHERE id=(SELECT master_id FROM filament_spools WHERE id=?1)", [ROLL]).unwrap();
        db.update_spool_weight(ROLL, Some(500), Some(500)).unwrap();
        let yellow = ams_row(
            json!({"id":"1","tray_type":"ABS","tray_color":"FFC72CFF","tray_sub_brands":"ABS",
            "tray_uuid":"synthetic-rfid-1","tray_weight":1000,"remain":50}),
        );
        let mut observed =
            enrich_with_match_status(&db, PRINTER, packet(None, at(60), yellow.clone())).unwrap();
        assert_eq!(slot_roll(&db).as_deref(), Some(ROLL));
        if !matches!(case, "explicit zero aliases" | "missing removal") {
            observed = enrich_with_match_status(
                &db,
                PRINTER,
                packet(
                    Some(&observed),
                    at(50),
                    json!({"ams":{"tray_exist_bits":"d","ams":[{"id":"0","tray":[{"id":"1"}]}]}}),
                ),
            )
            .unwrap();
            assert!(slot_roll(&db).is_none());
            if case == "after removal" {
                // The operator may leave the slot empty for a long time before the reader rebounds.
                let emptied = at(30 * 60);
                observed
                    .trays
                    .iter_mut()
                    .find(|t| t.tray_index == 1)
                    .unwrap()
                    .last_empty_seen_at = Some(emptied.clone());
                db.connection().execute("UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.observed_at',?1)
                    WHERE event_type='LIVE_AUTO_SLOT_EMPTIED'", [&emptied]).unwrap();
            }
            observed =
                enrich_with_match_status(&db, PRINTER, packet(Some(&observed), at(40), yellow))
                    .unwrap();
            assert_eq!(slot_roll(&db).as_deref(), Some(ROLL), "{case}");
        }
        if case == "manual reselection" {
            db.assign_spool_to_ams_slot(PRINTER, SLOT, Some(ROLL), None, None, false)
                .unwrap();
            // The re-selection predates the profile but superseded the physical assignment.
            db.connection()
                .execute(
                    "UPDATE ams_slots SET last_seen_at=datetime('now','-35 seconds') WHERE id=?1",
                    [SLOT],
                )
                .unwrap();
        }
        let prior_rfid_report = observed.clone();
        let mut gray =
            json!({"id":"1","tray_type":"PLA","tray_color":"BCBCBCFF","tray_info_idx":"GFL99"});
        if case == "persisted PLA with stale ABS name" {
            // Older Desktop already saved the gray material/palette alongside the yellow name.
            observed = serde_json::from_value(serde_json::to_value(&observed).unwrap()).unwrap();
            let saved = observed
                .trays
                .iter_mut()
                .find(|t| t.tray_index == 1)
                .unwrap();
            saved.filament_type = Some("PLA".into());
            saved.color_hex = Some("#BCBCBC".into());
            saved.tray_info_idx = Some("GFL99".into());
            saved.tray_uuid = None;
            saved.last_identity_seen_at = None;
            assert_eq!(saved.filament_name.as_deref(), Some("ABS"));
            assert_eq!(saved.remaining_grams, Some(500));
            db.connection().execute(
                "UPDATE printer_live_events SET payload_json=json_remove(
                   json_set(payload_json,'$.rfid_tag',json_extract(payload_json,'$.observed_tray_uuid')),
                   '$.observed_tray_uuid','$.observed_tag_uid') WHERE event_type='LIVE_AUTO_SLOT_MATCHED'", []
            ).unwrap();
            gray["tray_sub_brands"] = json!("");
            gray["remain"] = json!(-1);
            gray["tag_uid"] = json!("");
            gray["tray_uuid"] = Value::Null;
        }
        if case == "ordinary delta" {
            gray = json!({"id":"1","tray_color":"FFC72CFF"});
        }
        if case == "explicit zero aliases" {
            gray["tag_uid"] = json!("00000000");
            gray["tray_uuid"] = json!("0000000000000000");
        }
        let mut report = ams_row(gray);
        if case == "running" {
            report["gcode_state"] = json!("RUNNING");
            report["subtask_id"] = json!("310");
            report["mc_percent"] = json!(20);
        }
        observed = enrich_with_match_status(&db, PRINTER, packet(Some(&observed), at(25), report))
            .unwrap();
        let tray = observed.trays.iter().find(|t| t.tray_index == 1).unwrap();
        let released = matches!(
            case,
            "after removal" | "explicit zero aliases" | "persisted PLA with stale ABS name"
        );
        assert_eq!(
            slot_roll(&db).as_deref(),
            (!released).then_some(ROLL),
            "{case}"
        );
        assert_eq!(stock(&db), Some(500), "{case}");
        if case == "ordinary delta" {
            assert_eq!(tray.filament_name.as_deref(), Some("ABS"));
            assert_eq!(tray.remaining_grams, Some(500));
        } else {
            assert_eq!(tray.filament_type.as_deref(), Some("PLA"));
            assert_eq!(tray.color_hex.as_deref(), Some("#BCBCBC"));
            assert!(
                tray.filament_name.is_none()
                    && tray.remaining_grams.is_none()
                    && tray.last_weight_seen_at.is_none()
            );
            assert!(tray.physical_rfids().next().is_none() && tray.last_identity_seen_at.is_none());
        }
        let heartbeat = packet(Some(&observed), at(15), json!({"bed_temper":29}));
        enrich_with_match_status(&db, PRINTER, heartbeat).unwrap();
        let clears: i64 = db.connection().query_row("SELECT count(*) FROM printer_live_events
            WHERE event_type='LIVE_AUTO_SLOT_EMPTIED' AND json_extract(payload_json,'$.reason')='untagged_profile_replaced_exact_rfid'",
            [], |r| r.get(0)).unwrap();
        assert_eq!(clears, i64::from(released), "{case}");
        if released {
            // A delayed snapshot from before the gray profile cannot put yellow back.
            enrich_with_match_status(&db, PRINTER, prior_rfid_report).unwrap();
            assert!(slot_roll(&db).is_none());
        }
        assert_eq!(
            db.get_spool_by_id(ROLL).unwrap().unwrap().status,
            if released { "IN_STOCK" } else { "ASSIGNED" }
        );
        assert_eq!(totals(&db).1, 0);
    }
}

#[test]
fn ams_and_temperature_reports_with_cached_running_state_cannot_open_a_session() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(460), Some(460)).unwrap();
    let cached = packet(
        None,
        at(30),
        json!({
            "gcode_state":"RUNNING","subtask_id":"140","mc_percent":50,"nozzle_temper":215
        }),
    );
    let weight = packet(Some(&cached), at(20), json!({"ams":ams(45)}));
    let weight = enrich_with_match_status(&db, PRINTER, weight).unwrap();
    let thermal = packet(Some(&weight), at(10), json!({"nozzle_temper":216}));
    enrich_with_match_status(&db, PRINTER, thermal).unwrap();
    assert_eq!(stock(&db), Some(450));
    assert_eq!(totals(&db), (0, 0));
    let idle = packet(
        Some(&cached),
        at(5),
        json!({"gcode_state":"IDLE","mc_percent":0,"mc_remaining_time":0,"ams":ams(45)}),
    );
    enrich_with_match_status(&db, PRINTER, idle).unwrap();
    assert_eq!(totals(&db), (0, 0));
}

#[test]
fn repeated_or_delayed_ams_samples_cannot_reverse_a_finished_plate_debit() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(460), Some(460)).unwrap();
    let running = active_plate();
    let running = enrich_with_match_status(&db, PRINTER, running).unwrap();
    assert_eq!(totals(&db), (1, 0));
    let rebound = packet(Some(&running), at(50), json!({"ams":ams(49)}));
    let rebound = enrich_with_match_status(&db, PRINTER, rebound).unwrap();
    assert_eq!(stock(&db), Some(460));
    let done = packet(
        Some(&rebound),
        at(40),
        json!({
            "gcode_state":"FINISH","mc_percent":100,"mc_remaining_time":0,"subtask_id":"31"
        }),
    );
    let done = enrich_with_match_status(&db, PRINTER, done).unwrap();
    assert_eq!(stock(&db), Some(452));
    assert_eq!(totals(&db), (1, 8));
    for (seconds, data) in [
        (30, json!({"nozzle_temper":40})),
        (20, json!({"ams":ams(49)})),
        (
            10,
            json!({"gcode_state":"FINISH","subtask_id":"31","mc_percent":100,"ams":ams(46)}),
        ),
    ] {
        let repeat = packet(Some(&done), at(seconds), data);
        enrich_with_match_status(&db, PRINTER, repeat).unwrap();
        assert_eq!(stock(&db), Some(452));
        assert_eq!(totals(&db), (1, 8));
    }
}

fn active_plate() -> BambuLiveObservedStateRow {
    let mut running = packet(
        None,
        at(60),
        json!({
            "gcode_state":"RUNNING","subtask_id":"31", "gcode_file":"test.3mf","plate_idx":2,
            "mc_percent":15,"mc_remaining_time":20,"nozzle_temper":215,"ams":ams(46)
        }),
    );
    running.job_details.as_mut().unwrap().print_plate = Some(
        serde_json::from_value(json!({
            "file_name":"test.3mf","content_sha256":"digest","plate_index":2,
            "weight_g":7.68,"objects":[],"filaments":[{"filament_id":1,"used_g":7.68}]
        }))
        .unwrap(),
    );
    running
}

#[test]
fn ten_small_mqtt_jobs_charge_four_grams_despite_repeated_finish_reports() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(500), Some(500)).unwrap();
    let mut plate = active_plate().job_details.unwrap().print_plate.unwrap();
    plate.weight_g = 0.4;
    plate.filaments[0].used_g = 0.4;
    let mut previous = None;
    for job in 1..=10 {
        let start_ago = 330 - job * 30;
        let id = job.to_string();
        let mut running = packet(
            previous.as_ref(),
            at(start_ago),
            json!({
                "gcode_state":"RUNNING","subtask_id":id,"gcode_file":"test.3mf","plate_idx":2,
                "mc_percent":25,"layer_num":1,"total_layer_num":4,"nozzle_temper":215,
                "ams":{"tray_now":"1","ams":[{"id":"0","tray":[
                    {"id":"1","tray_type":"PLA","tray_uuid":"synthetic-rfid-1"}]}]}
            }),
        );
        running.job_details.as_mut().unwrap().print_plate = Some(plate.clone());
        let mut observed = enrich_with_match_status(&db, PRINTER, running).unwrap();
        for elapsed in [10, 11] {
            let end = packet(
                Some(&observed),
                at(start_ago - elapsed),
                json!({
                    "gcode_state":"FINISH","subtask_id":id,"mc_percent":100,"mc_remaining_time":0
                }),
            );
            observed = enrich_with_match_status(&db, PRINTER, end).unwrap();
            assert_eq!(stock(&db), Some(500 - (400 * job + 500) / 1000));
        }
        previous = Some(observed);
    }
    let ledger: (i64, i64, i64, i64) = db.connection().query_row(
        "SELECT count(*), sum(plate_added_mg),
                (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_PLATE_USAGE_SETTLED'),
                (SELECT plate_rounding_remainder_mg FROM filament_spools WHERE id=?1)
         FROM printer_live_usage_session_spools WHERE spool_id=?1",
        [ROLL], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).unwrap();
    assert_eq!(ledger, (10, 4000, 10, 0));
}

#[test]
fn cold_local_reprint_binds_async_plate_to_benchy_instead_of_yesterdays_tripod() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.assign_spool_to_ams_slot(
        PRINTER,
        "printer_delta_ams_1_slot_4",
        Some("synthetic-roll-3"),
        None,
        None,
        false,
    )
    .unwrap();
    db.update_spool_weight("synthetic-roll-3", Some(626), Some(626))
        .unwrap();
    let evidence = |running: bool| -> (String, String, Option<i64>, i64) {
        db.connection().query_row("SELECT id,started_at,json_extract(plate_evidence_json,'$.plan.total_mg'), total_used_g
            FROM printer_live_usage_sessions WHERE (status='RUNNING')=?1 ORDER BY started_at DESC LIMIT 1",
            [running], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap()
    };
    // Legacy, anonymous session with a plan and no terminal report.
    let prior = at(12 * 3600);
    let mut tripod = packet(
        None,
        prior.clone(),
        json!({"gcode_state":"RUNNING","gcode_file":"tripod.3mf",
        "mc_percent":99,"mc_remaining_time":2,"total_layer_num":286,"nozzle_temper":210}),
    );
    let mut plate = active_plate().job_details.unwrap().print_plate.unwrap();
    plate.file_name = "tripod.3mf".into();
    tripod.job_details.as_mut().unwrap().print_plate = Some(plate);
    enrich_with_match_status(&db, PRINTER, tripod).unwrap();
    let old = evidence(true);
    assert_eq!((old.1.as_str(), old.2), (prior.as_str(), Some(7680)));

    // Actual P1S start sequence, with sanitized filenames and inventory identifiers.
    let idle = packet(
        None,
        at(45),
        json!({"gcode_state":"IDLE","gcode_file":"benchy.3mf",
        "subtask_name":"benchy.3mf","subtask_id":"0"}),
    );
    let idle = enrich_with_match_status(&db, PRINTER, idle).unwrap();
    let cold = packet(
        Some(&idle),
        at(41),
        json!({"nozzle_temper":25.375,"total_layer_num":240}),
    );
    let cold = enrich_with_match_status(&db, PRINTER, cold).unwrap();
    let start = at(39);
    let first = packet(
        Some(&cold),
        start.clone(),
        json!({"gcode_state":"RUNNING","mc_percent":0,
        "layer_num":0,"mc_remaining_time":41,"nozzle_temper":33.56}),
    );
    let first = enrich_with_match_status(&db, PRINTER, first).unwrap();
    let new = evidence(true);
    assert_ne!(new.0, old.0);
    assert_eq!((new.1.as_str(), new.2), (start.as_str(), None));
    assert_eq!(evidence(false), old);

    let full = packet(
        Some(&first),
        at(38),
        json!({"gcode_state":"RUNNING","mc_percent":0,
        "layer_num":0,"mc_remaining_time":41,"total_layer_num":240,"subtask_id":"0",
        "gcode_file":"benchy.3mf","subtask_name":"benchy.3mf","nozzle_temper":34}),
    );
    let full = enrich_with_match_status(&db, PRINTER, full).unwrap();
    let mut tick = packet(Some(&full), at(22), json!({"nozzle_temper":77.1875}));
    assert_eq!(tick.gcode_state.as_deref(), Some("RUNNING"));
    let mut estimate = active_plate().job_details.unwrap().print_plate.unwrap();
    estimate.file_name = "benchy.3mf".into();
    estimate.plate_index = 1;
    estimate.content_sha256 = "benchy-slice".into();
    estimate.weight_g = 11.39;
    estimate.filaments[0].used_g = 11.39;
    tick.job_details.as_mut().unwrap().print_plate = Some(estimate);
    enrich_with_match_status(&db, PRINTER, tick).unwrap();
    assert_eq!(evidence(true), (new.0.clone(), start, Some(11390), 0));
    assert_eq!(evidence(false), old);
    // The captured mid-print status had a feeder and 70% progress, with no layer
    // number. The open run and its downloaded plate must also survive that gap.
    let active = packet(
        None,
        at(10),
        json!({"gcode_state":"RUNNING","mc_percent":70,
        "subtask_id":"0","ams":{"tray_now":"3"},"nozzle_temper":215}),
    );
    let active = enrich_with_match_status(&db, PRINTER, active).unwrap();
    let end = packet(
        Some(&active),
        at(1),
        json!({"gcode_state":"FINISH","subtask_id":"0",
        "mc_percent":100,"mc_remaining_time":0}),
    );
    enrich_with_match_status(&db, PRINTER, end.clone()).unwrap();
    enrich_with_match_status(&db, PRINTER, end).unwrap();
    assert_eq!(totals(&db), (2, 11));
    assert_eq!(
        db.get_spool_by_id("synthetic-roll-3")
            .unwrap()
            .unwrap()
            .remaining_g,
        Some(615)
    );
}

#[test]
#[ignore = "requires the private, previously saved local reprint observations"]
fn saved_cold_local_reprint_retains_download_on_temperature_only_reports() {
    use std::io::{BufRead, BufReader};
    let path = std::env::var_os("FM_COLD_REPRINT_OBSERVATIONS").expect("offline fixture path");
    let reader = BufReader::new(std::fs::File::open(path).unwrap());
    let (db, _) = four_slot_rfid_delta_fixture();
    let mut previous = None;
    let mut results = Vec::new();
    let startup = "2026-12-03T15:31:38".."2026-12-03T15:32:04";
    for line in reader.lines() {
        let saved: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let Some(at) = saved["last_seen_at"].as_str() else {
            continue;
        };
        if !startup.contains(&at) {
            continue;
        }
        // Replay only the recorded wire fields. Never trust the original merger's computed clocks or phase.
        let mut report = saved["raw_payload_json"].clone();
        report
            .as_object_mut()
            .unwrap()
            .retain(|key, _| !key.starts_with("_bfm_"));
        let mut next = packet(previous.as_ref(), at.into(), report);
        if let Some(plate) = saved
            .pointer("/job_details/print_plate")
            .filter(|v| v.is_object())
        {
            next.job_details.as_mut().unwrap().print_plate =
                Some(serde_json::from_value(plate.clone()).unwrap());
        }
        let next = enrich_with_match_status(&db, PRINTER, next).unwrap();
        let row: (i64, Option<i64>) = db
            .connection()
            .query_row(
                "SELECT count(*),max(json_extract(plate_evidence_json,'$.plan.total_mg'))
             FROM printer_live_usage_sessions WHERE status='RUNNING'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        results.push(row);
        previous = Some(next);
    }
    assert_eq!(
        results,
        [
            (0, None),
            (0, None),
            (1, None),
            (1, None),
            (1, Some(11390)),
            (1, Some(11390))
        ]
    );
    assert_eq!(previous.unwrap().gcode_state.as_deref(), Some("RUNNING"));
}

#[test]
fn local_print_keeps_its_file_and_session_after_a_long_pause_and_reconnect() {
    for (percent, layer) in [(0, 0), (42, 100)] {
        let (db, _) = four_slot_rfid_delta_fixture();
        let start = at(12 * 3600 + 5);
        let running = packet(
            None,
            start.clone(),
            json!({"gcode_state":"RUNNING","subtask_id":"0",
        "gcode_file":"paused.3mf","total_layer_num":240,"layer_num":layer,"mc_percent":percent,"nozzle_temper":215}),
        );
        let running = enrich_with_match_status(&db, PRINTER, running).unwrap();
        let paused = packet(
            Some(&running),
            at(12 * 3600),
            json!({"gcode_state":"PAUSE",
        "subtask_id":"0","mc_percent":percent,"nozzle_temper":210}),
        );
        enrich_with_match_status(&db, PRINTER, paused).unwrap();
        // A new subscription starts without old field clocks. A long pause alone is not a boundary.
        let resumed = packet(
            None,
            at(5),
            json!({"gcode_state":"RUNNING","subtask_id":"0",
        "gcode_file":"paused.3mf","total_layer_num":240,"layer_num":layer,"mc_percent":percent,"nozzle_temper":210}),
        );
        let resumed = enrich_with_match_status(&db, PRINTER, resumed).unwrap();
        let done = packet(
            Some(&resumed),
            at(1),
            json!({"gcode_state":"FINISH","subtask_id":"0",
        "mc_percent":100,"mc_remaining_time":0}),
        );
        enrich_with_match_status(&db, PRINTER, done).unwrap();
        let row: (i64, String, String) = db
            .connection()
            .query_row(
                "SELECT count(*),started_at,status FROM printer_live_usage_sessions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            row,
            (1, start, "COMPLETED".to_string()),
            "resumed at {percent}%"
        );
    }
}

#[test]
fn a_confirmed_offline_stock_gap_does_not_pay_for_the_next_plate() {
    check_offline_stock_gap_across_plates(7.68);
}

#[test]
fn an_offline_gap_that_becomes_a_plausible_drop_still_predates_the_next_plate() {
    check_offline_stock_gap_across_plates(260.0);
}

fn check_offline_stock_gap_across_plates(first_plate_g: f64) {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(800), Some(800)).unwrap();
    let plan = active_plate().job_details.unwrap().print_plate.unwrap();
    let start = |previous: Option<&BambuLiveObservedStateRow>, ago, id, remaining, planned_g| {
        let mut state = packet(
            previous,
            at(ago),
            json!({"gcode_state":"RUNNING","gcode_file":"test.3mf","subtask_name":"screws",
                   "subtask_id":id,"plate_idx":2,"mc_percent":1,"mc_remaining_time":61,
                   "nozzle_temper":215,"ams":ams(remaining)}),
        );
        let mut plate = plan.clone();
        plate.weight_g = planned_g;
        plate.filaments[0].used_g = planned_g;
        state.job_details.as_mut().unwrap().print_plate = Some(plate);
        enrich_with_match_status(&db, PRINTER, state).unwrap()
    };
    let finish = |previous: &BambuLiveObservedStateRow, ago, id| {
        let state = packet(
            Some(previous),
            at(ago),
            json!({"gcode_state":"FINISH","subtask_id":id,"mc_percent":100,
                   "mc_remaining_time":0,"ams":ams(49)}),
        );
        enrich_with_match_status(&db, PRINTER, state).unwrap()
    };

    let first = start(None, 180, "31", 80, first_plate_g);
    let first_end = finish(&first, 120, "31");
    assert_eq!(
        stock(&db),
        Some(800 - first_plate_g.round() as i64),
        "the first large AMS drop is unconfirmed"
    );
    assert_eq!(totals(&db), (1, first_plate_g.round() as i64));

    let second = start(Some(&first_end), 60, "32", 49, 7.68);
    assert_eq!(
        stock(&db),
        Some(490),
        "the next job independently confirms the gap"
    );
    let second_end = finish(&second, 5, "32");
    finish(&second_end, 1, "32");
    assert_eq!(
        stock(&db),
        Some(482),
        "the second print owes its full plate weight"
    );
    assert_eq!(totals(&db), (2, first_plate_g.round() as i64 + 8));
    let ledger: (i64, i64) = db.connection().query_row(
        "SELECT count(*), sum(plate_added_mg) FROM printer_live_usage_session_spools WHERE spool_id=?1",
        [ROLL], |r| Ok((r.get(0)?, r.get(1)?))
    ).unwrap();
    assert_eq!(ledger, (2, (first_plate_g * 1000.0).round() as i64 + 7680));
}

#[test]
fn fresh_feeder_stock_correction_covers_only_its_share_of_the_file_debit() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(460), Some(460)).unwrap();
    let running = enrich_with_match_status(&db, PRINTER, active_plate()).unwrap();
    let mut measurement = ams(48);
    measurement["ams"][0]["tray"][0]["tray_weight"] = json!(950);
    let weight = packet(Some(&running), at(30), json!({"ams":measurement}));
    let weight = enrich_with_match_status(&db, PRINTER, weight).unwrap();
    assert_eq!(stock(&db), Some(456));
    assert_eq!(totals(&db), (1, 0));
    let done = packet(
        Some(&weight),
        at(20),
        json!({
            "gcode_state":"FINISH","mc_percent":100,"mc_remaining_time":0,"subtask_id":"31"
        }),
    );
    enrich_with_match_status(&db, PRINTER, done).unwrap();
    assert_eq!(stock(&db), Some(452));
    assert_eq!(totals(&db), (1, 8));
}

#[test]
fn early_provisional_print_cannot_rebase_a_feeder_after_its_fresh_stock_decrease() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(460), Some(460)).unwrap();
    let start = packet(
        None,
        at(50),
        json!({
            "gcode_state":"RUNNING","mc_percent":20,"mc_remaining_time":30,"nozzle_temper":215,"ams":ams(46)
        }),
    );
    let start = enrich_with_match_status(&db, PRINTER, start).unwrap();
    let decreased = packet(Some(&start), at(40), json!({"ams":ams(45)}));
    let decreased = enrich_with_match_status(&db, PRINTER, decreased).unwrap();
    assert_eq!(stock(&db), Some(450));
    let increased = packet(
        Some(&decreased),
        at(30),
        json!({
            "gcode_state":"RUNNING","mc_percent":21,"ams":ams(49)
        }),
    );
    enrich_with_match_status(&db, PRINTER, increased).unwrap();
    assert_eq!(stock(&db), Some(450));
    assert_eq!(totals(&db), (1, 0));
}

#[test]
fn refused_measurement_is_not_retried_when_only_the_print_context_changes() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(500), Some(500)).unwrap();
    let idle = packet(None, at(50), json!({"gcode_state":"IDLE","ams":ams(40)}));
    let idle = enrich_with_match_status(&db, PRINTER, idle).unwrap();
    let thermal = packet(Some(&idle), at(40), json!({"nozzle_temper":215}));
    let thermal = enrich_with_match_status(&db, PRINTER, thermal).unwrap();
    let running = packet(
        Some(&thermal),
        at(30),
        json!({
            "gcode_state":"RUNNING","subtask_id":"13","mc_percent":40,"ams":{"tray_now":"1"}
        }),
    );
    let running = enrich_with_match_status(&db, PRINTER, running).unwrap();
    assert_eq!(stock(&db), Some(500));
    assert_eq!(totals(&db), (1, 0));
    let rejected: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_WEIGHT_REJECTED'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(rejected, 1);
    let confirmed = packet(Some(&running), at(20), json!({"ams":ams(40)}));
    enrich_with_match_status(&db, PRINTER, confirmed).unwrap();
    assert_eq!(stock(&db), Some(400));
    assert_eq!(totals(&db), (1, 0));
}

#[test]
fn a_completed_same_rfid_scan_confirms_prior_measurements_in_both_directions() {
    for before in [300, 800] {
        let (db, _) = four_slot_rfid_delta_fixture();
        db.update_spool_weight(ROLL, Some(before), Some(before))
            .unwrap();
        let observe = |prior: Option<&BambuLiveObservedStateRow>, ago, report| {
            let raw = packet(prior, at(ago), json!({"ams":report}));
            enrich_with_match_status(&db, PRINTER, raw).unwrap()
        };
        let first = observe(None, 90, ams(49));
        let mut full = ams(49);
        full["tray_read_done_bits"] = json!("f");
        full["tray_reading_bits"] = json!("0");
        let regular = observe(Some(&first), 75, full);
        assert_eq!(
            stock(&db),
            Some(before),
            "repeated full status is not a reread"
        );

        let scan = observe(
            Some(&regular),
            60,
            json!({"tray_reading_bits":"2","ams":[{"id":"0","tray":[{"id":"1"}]}]}),
        );
        assert!(
            !scan
                .trays
                .iter()
                .find(|t| t.tray_index == 1)
                .unwrap()
                .loaded
        );
        let reading = observe(Some(&scan), 55, json!({"tray_reading_bits":"2"}));
        // Recorded P1S order: the estimate returned at 49%, then 48%, while A2's bit was
        // still set. Only the final estimate survived the reader's transition to idle.
        let intermediate = observe(Some(&reading), 52, ams(49));
        let result = observe(Some(&intermediate), 50, ams(48));
        assert_eq!(stock(&db), Some(before), "reader is still busy");
        let finished = observe(Some(&result), 45, json!({"tray_reading_bits":"0"}));
        assert_eq!(
            stock(&db),
            Some(480),
            "same RFID and settled result returned"
        );
        observe(Some(&finished), 40, ams(48));
        let corrected:i64 = db.connection().query_row(
            "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_WEIGHT_REBASED'",
            [],|r|r.get(0)).unwrap();
        assert_eq!(corrected, 1);
        assert_eq!(totals(&db), (0, 0));
    }
}

#[test]
fn a_scan_cannot_confirm_its_own_weight_or_survive_a_subscription_break() {
    for disconnected in [false, true] {
        let (db, _) = four_slot_rfid_delta_fixture();
        db.update_spool_weight(ROLL, Some(800), Some(800)).unwrap();
        let observe = |prior: Option<&BambuLiveObservedStateRow>, ago, report| {
            enrich_with_match_status(&db, PRINTER, packet(prior, at(ago), json!({"ams":report})))
                .unwrap()
        };
        let mut first = ams(49);
        if !disconnected {
            // A scan without any previous physical weight has only one independent result.
            first["ams"][0]["tray"][0]
                .as_object_mut()
                .unwrap()
                .remove("remain");
        }
        let known = observe(None, 90, first);
        let scan = observe(Some(&known), 70, json!({"tray_reading_bits":"2"}));
        let result = observe(Some(&scan), 60, ams(49));
        let mut complete = ams(49);
        complete["tray_reading_bits"] = json!("0");
        let completed = observe((!disconnected).then_some(&result), 55, complete);
        observe(Some(&completed), 40, ams(49));
        assert_eq!(stock(&db), Some(800));
        assert_eq!(totals(&db), (0, 0));
    }
}

#[test]
fn repeated_full_status_during_other_feeder_jobs_cannot_confirm_an_idle_tray() {
    for remain in [49, 65] {
        let (db, _) = four_slot_rfid_delta_fixture();
        db.update_spool_weight(ROLL, Some(800), Some(800)).unwrap();
        let mut report = ams(remain);
        report["tray_now"] = json!("0");
        let mut previous = None;
        for (ago, phase, id, percent) in [
            (50, "RUNNING", "81", 10),
            (40, "FINISH", "81", 100),
            (25, "RUNNING", "82", 10),
        ] {
            let current = packet(
                previous.as_ref(),
                at(ago),
                json!({
                    "gcode_state":phase,"subtask_id":id,"mc_percent":percent,"nozzle_temper":215,"ams":report
                }),
            );
            previous = Some(enrich_with_match_status(&db, PRINTER, current).unwrap());
            assert_eq!(stock(&db), Some(800));
        }
    }
}

#[test]
fn a_scan_needs_the_original_roll_and_a_fresh_weight_and_identity_after_start() {
    use crate::bambu_live_observation::{tray_weight_read, TrayWeightRead};
    let started = packet(None, at(60), json!({"ams":ams(49)}));
    let scan = packet(
        Some(&started),
        at(50),
        json!({"ams":{"tray_reading_bits":"2"}}),
    );
    let stop = packet(
        Some(&scan),
        at(40),
        json!({"ams":{"tray_reading_bits":"0"}}),
    );
    let fresh_remain = packet(
        Some(&stop),
        at(35),
        json!({"ams":{"ams":[{"id":"0","tray":[{"id":"1","remain":49}]}]}}),
    );
    let reading = |s: &BambuLiveObservedStateRow| {
        matches!(
            tray_weight_read(s, s.trays.iter().find(|t| t.tray_index == 1).unwrap()),
            TrayWeightRead::Completed(_, _)
        )
    };
    assert!(!reading(&fresh_remain));
    let identity = packet(
        Some(&fresh_remain),
        at(30),
        json!({"ams":{"ams":[{"id":"0","tray":[{"id":"1","tray_uuid":"synthetic-rfid-1"}]}]}}),
    );
    assert!(
        reading(&identity),
        "weight and RFID may arrive after the reader stopped"
    );
    let later = packet(Some(&identity), at(25), json!({"ams":ams(49)}));
    assert!(
        !reading(&later),
        "only the first weight in the cycle is a reread result"
    );

    let mut replacement = ams(49);
    replacement["ams"][0]["tray"][0]["tray_uuid"] = json!("another-physical-rfid");
    for invalidator in [json!({"tray_exist_bits":"0"}), replacement] {
        let intervening = packet(Some(&scan), at(40), json!({"ams":invalidator}));
        let mut returned = ams(49);
        returned["tray_reading_bits"] = json!("0");
        let returned = packet(Some(&intervening), at(35), json!({"ams":returned}));
        assert!(
            !reading(&returned),
            "a confirmed removal or different RFID invalidates the reading"
        );
    }
}

#[test]
fn a_deliberate_scan_can_restore_the_same_percentage_after_a_small_plate_debit() {
    let (db, _) = four_slot_rfid_delta_fixture();
    db.update_spool_weight(ROLL, Some(460), Some(460)).unwrap();
    let start = enrich_with_match_status(&db, PRINTER, active_plate()).unwrap();
    let mut state = start;
    for (ago, print, expected) in [
        (
            50,
            json!({"gcode_state":"FINISH","subtask_id":"31","mc_percent":100}),
            452,
        ),
        (40, json!({"ams":ams(46)}), 452),
        (35, json!({"ams":{"tray_reading_bits":"2"}}), 452),
        (30, json!({"ams":ams(46)}), 452),
        (25, json!({"ams":{"tray_reading_bits":"0"}}), 460),
        (20, json!({"ams":ams(46)}), 460),
    ] {
        state =
            enrich_with_match_status(&db, PRINTER, packet(Some(&state), at(ago), print)).unwrap();
        assert_eq!(stock(&db), Some(expected), "at {ago} seconds before now");
        assert_eq!(totals(&db), (1, 8));
    }
}

#[test]
fn a_first_load_under_a_unit_busy_bit_cannot_vote_or_change_stock_until_idle() {
    for remain in [49, 75] {
        let (db, _) = four_slot_rfid_delta_fixture();
        db.update_spool_weight(ROLL, Some(800), Some(800)).unwrap();
        db.update_spool_weight("synthetic-roll-0", Some(500), Some(500))
            .unwrap();
        let apply = |prior: Option<&BambuLiveObservedStateRow>, ago, ams| {
            enrich_with_match_status(&db, PRINTER, packet(prior, at(ago), json!({"ams":ams})))
                .unwrap()
        };
        if remain == 49 {
            // There was an earlier matching, unconfirmed sample on the previous connection.
            apply(None, 120, ams(49));
        }
        let unit_mask = |bits| json!({"ams":[{"id":"0","tray_reading_bits":bits}]});
        // The very first frame knows about a busy reader and has not reported any trays yet.
        let started = apply(None, 100, unit_mask("2"));
        let mut samples = ams(remain);
        samples["ams"][0]["tray"].as_array_mut().unwrap().push(json!({
            "id":"0","tray_uuid":"synthetic-rfid-0","tray_type":"PLA","tray_weight":1000,"remain":47
        }));
        let loaded = apply(Some(&started), 80, samples.clone());
        assert_eq!(stock(&db), Some(800));
        assert_eq!(
            db.get_spool_by_id("synthetic-roll-0")
                .unwrap()
                .unwrap()
                .current_weight_g,
            Some(470)
        );
        // An ongoing busy bit must not create a start edge using the newly learned RFID.
        let still_reading = apply(Some(&loaded), 65, unit_mask("2"));
        let result = apply(Some(&still_reading), 50, samples);
        assert_eq!(stock(&db), Some(800));
        apply(Some(&result), 45, unit_mask("0"));
        assert_eq!(stock(&db), Some(if remain == 49 { 800 } else { 750 }));
        assert_eq!(totals(&db), (0, 0));
    }
}

#[test]
fn p1s_empty_tray_before_reread_restores_only_the_same_rolls_settled_weight() {
    for negative_presence_bit in [false, true] {
        let (db, _) = four_slot_rfid_delta_fixture();
        db.update_spool_weight(ROLL, Some(480), Some(480)).unwrap();
        let observe = |prior, ago, ams| {
            enrich_with_match_status(&db, PRINTER, packet(prior, at(ago), json!({"ams":ams})))
                .unwrap()
        };
        let mut first = ams(48);
        first["tray_exist_bits"] = json!("f");
        first["tray_reading_bits"] = json!("0");
        let known = observe(None, 56, first);
        let mut empty = json!({"ams":[{"id":"0","tray":[{"id":"1"}]}]});
        if negative_presence_bit {
            empty["tray_exist_bits"] = json!("d");
            empty["tray_reading_bits"] = json!("0");
        }
        let removed = observe(Some(&known), 48, empty);
        let row = removed.trays.iter().find(|t| t.tray_index == 1).unwrap();
        assert!(!row.loaded && row.remaining_grams.is_none() && row.tray_uuid.is_none());
        let mut busy = json!({"tray_reading_bits":"2","ams":[{"id":"0","tray":[{"id":"1"}]}]});
        if negative_presence_bit {
            busy["tray_exist_bits"] = json!("d");
        }
        let reading = observe(Some(&removed), 44, busy);
        let mut back = ams(48);
        back["tray_exist_bits"] = json!("f");
        let returned = observe(Some(&reading), 20, back);
        assert_eq!(stock(&db), Some(480));
        let mut result = ams(49);
        result["tray_reading_bits"] = json!("0");
        let settled = observe(Some(&returned), 5, result);
        let row = settled.trays.iter().find(|t| t.tray_index == 1).unwrap();
        assert!(matches!(
            crate::bambu_live_observation::tray_weight_read(&settled, row),
            crate::bambu_live_observation::TrayWeightRead::Completed(_, _)
        ));
        assert_eq!(stock(&db), Some(490));
        assert_eq!(totals(&db), (0, 0));
    }
}

#[test]
fn an_empty_tray_cannot_pass_a_reread_to_a_replacement_or_across_a_gap() {
    use crate::bambu_live_observation::{tray_weight_read, TrayWeightRead};
    for case in ["timeout", "reconnect", "other_roll", "manual"] {
        let (db, _) = four_slot_rfid_delta_fixture();
        db.update_spool_weight(ROLL, Some(480), Some(480)).unwrap();
        let observe = |prior, ago, ams| {
            enrich_with_match_status(&db, PRINTER, packet(prior, at(ago), json!({"ams":ams})))
                .unwrap()
        };
        let before = observe(None, 90, ams(48));
        let missing = observe(
            Some(&before),
            80,
            json!({"tray_exist_bits":"d","tray_reading_bits":"0","ams":[{"id":"0","tray":[{"id":"1"}]}]}),
        );
        let scan = observe(
            (case != "reconnect").then_some(&missing),
            if case == "timeout" { 60 } else { 76 },
            json!({"tray_reading_bits":"2"}),
        );
        if case == "manual" {
            db.assign_spool_to_ams_slot(
                PRINTER,
                "printer_delta_ams_1_slot_2",
                None,
                None,
                None,
                true,
            )
            .unwrap();
        }
        let mut during = ams(48);
        during["tray_exist_bits"] = json!("f");
        if case == "other_roll" {
            during["ams"][0]["tray"][0]["tray_uuid"] = json!("a-different-physical-roll");
        }
        let during = observe(Some(&scan), 53, during);
        let mut done = ams(49);
        done["tray_reading_bits"] = json!("0");
        let done = observe(Some(&during), 45, done);
        if case != "manual" {
            let tray = done.trays.iter().find(|t| t.tray_index == 1).unwrap();
            assert!(
                !matches!(
                    tray_weight_read(&done, tray),
                    TrayWeightRead::Completed(_, _)
                ),
                "{case}"
            );
        }
        assert_eq!(stock(&db), Some(480), "{case}");
    }
}
