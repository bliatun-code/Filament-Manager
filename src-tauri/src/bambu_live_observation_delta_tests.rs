use super::*;

#[path = "bambu_live_observation_blank_tests.rs"]
mod blank_tests;
#[path = "bambu_live_rack_tests.rs"]
mod rack_tests;

const FIRST: &str = "2026-11-30T15:00:00Z";
const EMPTY: &str = "2026-11-30T15:00:20Z";
const LATER: &str = "2026-11-30T15:00:40Z";

fn poll() -> BambuLiveObservedStateRow {
    BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        ..default_offline_state()
    }
}

fn receive(
    state: &mut BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
    at: &str,
    print: Value,
) {
    state.last_seen_at = Some(at.to_owned());
    assert!(merge_poll_payload(
        state,
        &json!({"print": print}),
        previous
    ));
}

#[test]
fn job_metadata_deltas_preserve_field_clocks_and_slicer_filament_positions() {
    let mut before = poll();
    receive(
        &mut before,
        None,
        FIRST,
        json!({
            "gcode_state":"RUNNING", "subtask_id":"123", "task_id":8, "project_id":4,
            "profile_id":"profile", "model_id":"model", "job_id":12, "gcode_start_time":"1700000100",
            "plate_idx":2, "gcode_file":"/data/Metadata/plate_2.gcode?private=1",
            "total_layer_num":300,"ams_mapping":[5,516,255,null]
        }),
    );
    let mut delta = poll();
    receive(&mut delta, Some(&before), EMPTY, json!({"layer_num":"12"}));
    let merged = merge_idle_observation(Some(&before), delta);
    let d = merged.job_details.as_ref().unwrap();
    assert_eq!(
        (d.current_layer, d.total_layers, d.plate_index),
        (Some(12), Some(300), Some(2))
    );
    assert_eq!(d.gcode_file.as_deref(), Some("plate_2.gcode"));
    assert_eq!(d.gcode_start_time, Some(1700000100));
    assert_eq!(
        [
            d.subtask_id.as_deref(),
            d.task_id.as_deref(),
            d.project_id.as_deref(),
            d.profile_id.as_deref(),
            d.model_id.as_deref(),
            d.job_id.as_deref()
        ],
        [
            Some("123"),
            Some("8"),
            Some("4"),
            Some("profile"),
            Some("model"),
            Some("12")
        ]
    );
    let m = serde_json::to_value(d.tray_mapping.as_ref().unwrap()).unwrap();
    assert_eq!(m["observed_at"], FIRST);
    assert_eq!(m["source"], "ams_mapping");
    assert_eq!(
        m["slots"][0],
        json!({"kind":"ams","raw":5,"ams_index":1,"tray_index":1})
    );
    assert_eq!(
        m["slots"][1],
        json!({"kind":"ams","raw":516,"ams_index":129,"tray_index":0})
    );
    assert_eq!(m["slots"][2]["kind"], "unknown");
    assert_eq!(m["slots"][3]["raw"], Value::Null);
    let clocks = &merged.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"]["job_details"];
    assert_eq!(clocks["current_layer"], EMPTY);
    for field in [
        "subtask_id",
        "gcode_file",
        "plate_index",
        "total_layers",
        "tray_mapping",
    ] {
        assert_eq!(clocks[field], FIRST);
    }
    assert!(merged.job_details_only);
    let mut next = poll();
    receive(
        &mut next,
        Some(&merged),
        LATER,
        json!({"mapping":[65535,65280,259,33024,1025],"ams_mapping":[0]}),
    );
    let mapping = serde_json::to_value(next.job_details.unwrap().tray_mapping.unwrap()).unwrap();
    assert_eq!(mapping["source"], "mapping");
    assert_eq!(mapping["slots"][0]["kind"], "unused");
    assert_eq!(mapping["slots"][1]["kind"], "external");
    assert_eq!(mapping["slots"][2]["ams_index"], 1);
    assert_eq!(mapping["slots"][2]["tray_index"], 3);
    assert_eq!(mapping["slots"][3]["ams_index"], 129);
    assert_eq!(mapping["slots"][4]["kind"], "unknown");
}

#[test]
fn late_anonymous_running_reports_keep_the_same_job_and_feeder_until_a_real_restart() {
    use crate::backend::filament_database::FilamentDatabase;
    use crate::bambu_live_sync::enrich_with_match_status;

    let dir = tempfile::tempdir().unwrap();
    let db = FilamentDatabase::open(dir.path().join("printer.db")).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p1s", "Bambu Lab P1S", "P1S", 1, 4)
        .unwrap();
    let burst = |previous: Option<&BambuLiveObservedStateRow>, at, print| {
        let mut next = poll();
        receive(&mut next, previous, at, print);
        merge_idle_observation(previous, next)
    };
    let mut current = burst(
        None,
        FIRST,
        json!({
            "gcode_state":"RUNNING","subtask_id":"0","subtask_name":"Tripod",
            "mc_percent":95,"mc_remaining_time":2,"ams":{"tray_now":"1"},
            "gcode_file":"tripod.gcode.3mf","plate_idx":2,"total_layer_num":286
        }),
    );
    enrich_with_match_status(&db, "p1s", current.clone()).unwrap();
    for (at, report) in [
        ("2026-11-30T15:00:01Z", json!({"nozzle_temper":220})),
        (
            "2026-11-30T15:00:02Z",
            json!({"gcode_state":"RUNNING","mc_percent":96}),
        ),
        (
            "2026-11-30T15:00:03Z",
            json!({"gcode_file_prepare_percent":100,"nozzle_temper":217}),
        ),
        (
            "2026-11-30T15:00:04Z",
            json!({"mc_percent":100,"mc_remaining_time":0}),
        ),
        ("2026-11-30T15:00:05Z", json!({"gcode_state":"FINISH"})),
        (
            "2026-11-30T15:00:06Z",
            json!({"gcode_state":"FINISH","nozzle_temper":210}),
        ),
    ] {
        current = burst(Some(&current), at, report);
        enrich_with_match_status(&db, "p1s", current.clone()).unwrap();
        assert_eq!(current.subtask_id.as_deref(), Some("0"), "{at}");
        assert_eq!(current.subtask_name.as_deref(), Some("Tripod"), "{at}");
        assert_eq!(
            (current.active_ams_index, current.active_tray_index),
            (Some(0), Some(1)),
            "{at}"
        );
        assert_eq!(
            current.job_details.as_ref().and_then(|job| job.plate_index),
            Some(2),
            "{at}"
        );
    }
    let reprint = burst(
        Some(&current),
        EMPTY,
        json!({
            "gcode_state":"RUNNING","mc_percent":0,"mc_remaining_time":42
        }),
    );
    assert!(reprint.subtask_id.is_none() && reprint.subtask_name.is_none());
    assert!(reprint.active_tray_index.is_none() && reprint.job_details.is_none());
    let local_reprint = burst(
        Some(&current),
        EMPTY,
        json!({
            "gcode_state":"RUNNING","subtask_id":"0","mc_percent":0,"mc_remaining_time":42
        }),
    );
    assert_eq!(local_reprint.subtask_id.as_deref(), Some("0"));
    assert!(local_reprint.subtask_name.is_none() && local_reprint.active_tray_index.is_none());
    assert!(local_reprint.job_details.is_none());
    enrich_with_match_status(&db, "p1s", local_reprint).unwrap();
    let mut sessions = db
        .connection()
        .prepare(
            "SELECT session_key,status FROM printer_live_usage_sessions ORDER BY started_at, id",
        )
        .unwrap();
    let sessions = sessions
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(
        sessions,
        [
            ("active-print".into(), "COMPLETED".into()),
            ("active-print#run2".into(), "RUNNING".into())
        ]
    );
    let next = burst(
        Some(&reprint),
        LATER,
        json!({
            "gcode_state":"RUNNING","subtask_id":"71","subtask_name":"Other job","ams":{"tray_now":"3"}
        }),
    );
    assert_eq!(next.subtask_name.as_deref(), Some("Other job"));
    assert_eq!(next.active_tray_index, Some(3));
    assert!(next
        .job_details
        .as_ref()
        .and_then(|job| job.plate_index)
        .is_none());
}

#[test]
fn a_zero_counter_after_a_terminal_report_is_not_the_next_print() {
    for (terminal, percent) in [("FAILED", 50), ("FINISH", 100), ("IDLE", 0)] {
        let mut closed = poll();
        receive(
            &mut closed,
            None,
            FIRST,
            json!({
                "gcode_state":terminal, "mc_percent":percent, "mc_remaining_time":0,
                "subtask_id":"0", "subtask_name":"previous.3mf", "gcode_file":"previous.3mf",
                "ams":{"tray_now":"3"}
            }),
        );
        for counters in [
            json!({"mc_percent":0}),
            json!({"mc_percent":0,"mc_remaining_time":0}),
        ] {
            let mut next = poll();
            receive(&mut next, Some(&closed), EMPTY, counters.clone());
            let separate = merge_idle_observation(Some(&closed), next);
            let mut same_burst = closed.clone();
            receive(&mut same_burst, None, EMPTY, counters);
            for tail in [separate, same_burst] {
                assert!(!is_live_print_running(&tail), "{terminal}");
                assert_eq!(tail.gcode_state.as_deref(), Some(terminal));
                assert_eq!(tail.subtask_name.as_deref(), Some("previous.3mf"));
                let clocks = &tail.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"];
                assert_eq!(clocks["execution_boundary_at"], FIRST);
                assert!(clocks["execution_restart_at"].is_null());

                // The operator may immediately start the same file from the printer's history.
                let mut next = poll();
                receive(
                    &mut next,
                    Some(&tail),
                    LATER,
                    json!({
                        "gcode_state":"RUNNING", "subtask_id":"0", "gcode_file":"previous.3mf",
                        "layer_num":0, "mc_percent":0, "mc_remaining_time":42
                    }),
                );
                let new = merge_idle_observation(Some(&tail), next);
                assert!(is_live_print_running(&new));
                assert_eq!(
                    new.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"]
                        ["execution_restart_at"],
                    LATER
                );
                assert!(new.active_tray_index.is_none() && new.subtask_name.is_none());
            }
        }
    }
}

#[test]
fn a_fresh_subscription_can_observe_a_job_mid_print_but_idle_counters_are_insufficient() {
    for (report, running) in [
        (json!({"mc_percent":0}), false),
        (json!({"mc_remaining_time":0}), false),
        (json!({"mc_percent":0,"mc_remaining_time":0}), false),
        (json!({"mc_percent":45}), true),
        (json!({"mc_percent":0,"mc_remaining_time":42}), true),
        (
            json!({"gcode_state":"PREPARE","mc_percent":0,"mc_remaining_time":0}),
            true,
        ),
        (json!({"gcode_state":"RUNNING","mc_percent":0}), true),
    ] {
        let mut state = poll();
        receive(&mut state, None, FIRST, report.clone());
        assert_eq!(is_live_print_running(&state), running, "{report}");
        let mut display = state.clone();
        hide_finished_job_fields(&mut display, "2026-11-30T14:59:59Z");
        let counters = (display.progress_percent, display.remaining_minutes);
        if running {
            assert_eq!(counters, (state.progress_percent, state.remaining_minutes));
        } else {
            assert_eq!(counters, (None, None));
        }
        assert_eq!(display.raw_payload_json, state.raw_payload_json);
    }
}

#[test]
fn anonymous_percentage_needs_a_reset_to_separate_prints_even_when_eta_is_two_minutes() {
    let mut short = poll();
    receive(
        &mut short,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"0",
        "subtask_name":"Short print","mc_percent":4,"mc_remaining_time":2,"ams":{"tray_now":"1"},
        "gcode_file":"short.gcode.3mf","plate_idx":2}),
    );
    let mut sparse = poll();
    receive(&mut sparse, Some(&short), EMPTY, json!({"mc_percent":5}));
    let continuing = merge_idle_observation(Some(&short), sparse);
    assert_eq!(continuing.subtask_name, short.subtask_name);
    assert_eq!(continuing.active_tray_index, Some(1));

    let mut late = poll();
    receive(
        &mut late,
        Some(&continuing),
        LATER,
        json!({"mc_percent":98}),
    );
    let late = merge_idle_observation(Some(&continuing), late);
    let reset = json!({"gcode_state":"RUNNING","mc_percent":0,"layer_num":1});
    let mut next = poll();
    receive(
        &mut next,
        Some(&late),
        "2026-11-30T15:01:00Z",
        reset.clone(),
    );
    let separate = merge_idle_observation(Some(&late), next);
    let mut same_burst = late;
    receive(&mut same_burst, None, "2026-11-30T15:01:00Z", reset);
    for new in [separate, same_burst] {
        assert!(new.subtask_id.is_none() && new.subtask_name.is_none());
        assert!(new.active_tray_index.is_none() && new.remaining_minutes.is_none());
        let details = new.job_details.unwrap();
        assert_eq!(details.current_layer, Some(1));
        assert!(details.plate_index.is_none() && details.gcode_file.is_none());
        let clocks = &new.raw_payload_json.unwrap()["_bfm_observed_fields"];
        assert!(
            clocks["active_tray_index_at"].is_null()
                && clocks["job_details"]["plate_index"].is_null()
        );
    }
}

#[test]
fn local_job_accepts_a_late_plate_index_across_sparse_reports_and_clears_it_on_reprint() {
    let burst = |previous: Option<&BambuLiveObservedStateRow>, at, print| {
        let mut next = poll();
        receive(&mut next, previous, at, print);
        merge_idle_observation(previous, next)
    };
    let start = burst(
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","print_type":"local","gcode_file":"tripod.gcode.3mf",
            "subtask_id":"0","total_layer_num":286}),
    );
    assert!(start.job_details.as_ref().unwrap().plate_index.is_none());
    let heat = burst(Some(&start), EMPTY, json!({"nozzle_temper":228}));
    let ams = burst(Some(&heat), LATER, json!({"ams":{"tray_now":"1"}}));
    let layer_at = "2026-11-30T15:01:00Z";
    let layer = burst(Some(&ams), layer_at, json!({"layer_num":2}));
    let index_at = "2026-11-30T15:01:15Z";
    let indexed = burst(Some(&layer), index_at, json!({"plate_idx":"2"}));
    let next_heat = burst(
        Some(&indexed),
        "2026-11-30T15:01:20Z",
        json!({"nozzle_temper":230}),
    );
    let details = next_heat.job_details.as_ref().unwrap();
    assert_eq!(details.gcode_file.as_deref(), Some("tripod.gcode.3mf"));
    assert_eq!(
        (
            details.plate_index,
            details.current_layer,
            details.total_layers
        ),
        (Some(2), Some(2), Some(286))
    );
    assert_eq!(next_heat.print_type.as_deref(), Some("local"));
    assert_eq!(next_heat.active_tray_index, Some(1));
    let raw = next_heat.raw_payload_json.as_ref().unwrap();
    let fields = &raw["_bfm_observed_fields"];
    assert_eq!(fields["gcode_state_at"], FIRST);
    assert_eq!(fields["active_tray_index_at"], LATER);
    assert_eq!(fields["job_details"]["gcode_file"], FIRST);
    assert_eq!(fields["job_details"]["total_layers"], FIRST);
    assert_eq!(fields["job_details"]["current_layer"], layer_at);
    assert_eq!(fields["job_details"]["plate_index"], index_at);
    assert_eq!(raw["_bfm_last_message"]["has_nozzle_temp"], true);
    assert!(raw.get("plate_idx").is_none());
    let stopped = burst(
        Some(&next_heat),
        "2026-11-30T15:01:30Z",
        json!({"gcode_state":"ABORTED"}),
    );
    let reprint = burst(
        Some(&stopped),
        "2026-11-30T15:01:40Z",
        json!({"gcode_state":"RUNNING","print_type":"local","gcode_file":"tripod.gcode.3mf","subtask_id":"0"}),
    );
    let details = reprint.job_details.as_ref().unwrap();
    assert!(details.plate_index.is_none() && details.total_layers.is_none());
    assert!(
        reprint.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"]["job_details"]
            .get("plate_index")
            .is_none()
    );
}

#[test]
fn a_fresh_layer_does_not_redate_an_old_file_after_a_closed_session() {
    let mut run = poll();
    receive(
        &mut run,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","gcode_file":"earlier.3mf",
        "plate_idx":1,"total_layer_num":100,"task_id":5}),
    );
    run.job_details.as_mut().unwrap().print_plate = Some(
        serde_json::from_value(json!({"file_name":"earlier.3mf","content_sha256":"fixture",
            "plate_index":1,"weight_g":11.39,"objects":[],"filaments":[]}))
        .unwrap(),
    );
    receive(
        &mut run,
        None,
        LATER,
        json!({"gcode_state":"RUNNING","layer_num":2}),
    );
    hide_finished_job_fields(&mut run, EMPTY);
    let details = run.job_details.unwrap();
    assert_eq!(details.current_layer, Some(2));
    assert!(details.gcode_file.is_none() && details.total_layers.is_none());
    assert!(details.plate_index.is_none() && details.task_id.is_none());
    assert!(details.print_plate.is_none() && details.planned_weight_g.is_none());
}

#[test]
fn a_fresh_filename_cannot_reuse_the_previous_runs_layer_match() {
    let mut run = poll();
    receive(
        &mut run,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING",
        "gcode_file":"same.3mf","total_layer_num":445}),
    );
    run.job_details.as_mut().unwrap().print_plate = Some(
        serde_json::from_value(json!({"file_name":"same.3mf","content_sha256":"digest",
            "plate_index":1,"weight_g":60.43,"objects":[],"filaments":[]}))
        .unwrap(),
    );
    receive(
        &mut run,
        None,
        LATER,
        json!({"gcode_state":"RUNNING","gcode_file":"same.3mf"}),
    );
    hide_finished_job_fields(&mut run, EMPTY);
    let job = run.job_details.unwrap();
    assert_eq!(job.gcode_file.as_deref(), Some("same.3mf"));
    assert!(job.total_layers.is_none() && job.print_plate.is_none());
}

#[test]
fn confirmed_new_running_subtask_cannot_carry_old_progress_or_feeder() {
    let mut old = poll();
    receive(
        &mut old,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"71",
        "subtask_name":"Earlier job","mc_percent":87,"mc_remaining_time":6,
        "ams":{"tray_now":"2"},"layer_num":80,"total_layer_num":100}),
    );
    let new_report = json!({"gcode_state":"RUNNING","subtask_id":"72","layer_num":1});
    let mut next = poll();
    receive(&mut next, Some(&old), EMPTY, new_report.clone());
    let next = merge_idle_observation(Some(&old), next);
    let mut burst = old.clone();
    receive(&mut burst, None, EMPTY, new_report);
    for state in [&next, &burst] {
        assert_eq!(state.subtask_id.as_deref(), Some("72"));
        assert!(state.subtask_name.is_none() && state.active_tray_index.is_none());
        assert!(state.progress_percent.is_none() && state.remaining_minutes.is_none());
        assert!(state.job_details.as_ref().unwrap().total_layers.is_none());
        let fields = &state.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"];
        for key in [
            "progress_percent_at",
            "remaining_minutes_at",
            "active_tray_index_at",
        ] {
            assert!(fields[key].is_null(), "{key}");
        }
    }
    let mut heat = poll();
    receive(&mut heat, Some(&old), EMPTY, json!({"nozzle_temper":215}));
    let heat = merge_idle_observation(Some(&old), heat);
    assert_eq!(heat.subtask_id, old.subtask_id);
    assert_eq!(heat.progress_percent, Some(87));
    assert_eq!(heat.remaining_minutes, Some(6));
    assert_eq!(heat.active_tray_index, Some(2));
}

#[test]
fn a_late_layer_for_another_subtask_cannot_relabel_the_active_plate_or_session() {
    let mut run = poll();
    receive(
        &mut run,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","gcode_file":"earlier.gcode",
        "plate_idx":1,"subtask_id":71}),
    );
    assert!(!merge_poll_payload(
        &mut run,
        &json!({"print":{"subtask_id":72,"layer_num":2}}),
        None
    ));
    let job = run.job_details.unwrap();
    assert_eq!(job.plate_index, Some(1));
    assert!(job.current_layer.is_none());
    assert_eq!(run.subtask_id.as_deref(), Some("71"));
}

#[test]
fn local_run_boundary_and_delayed_metadata_cannot_reuse_previous_plate() {
    let mut current = poll();
    receive(
        &mut current,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"0","task_id":"0","gcode_start_time":1700000000,"gcode_file":"reprint.3mf","plate_idx":1,"layer_num":70,"ams_mapping":[0]}),
    );
    let mut next = poll();
    receive(
        &mut next,
        Some(&current),
        EMPTY,
        json!({"gcode_state":"RUNNING","gcode_start_time":1700000100,"gcode_file":"reprint.3mf","layer_num":1}),
    );
    assert!(!merge_poll_payload(
        &mut next,
        &json!({"print":{"gcode_start_time":1700000000,"gcode_state":"FINISH","subtask_id":98,"layer_num":71,"ams_mapping":[3]}}),
        Some(&current)
    ));
    assert_eq!(next.gcode_state.as_deref(), Some("RUNNING"));
    assert_ne!(next.subtask_id.as_deref(), Some("98"));
    let d = next.job_details.as_ref().unwrap();
    assert_eq!(d.current_layer, Some(1));
    assert_eq!(d.gcode_start_time, Some(1700000100));
    assert!(d.plate_index.is_none() && d.tray_mapping.is_none() && d.task_id.is_none());
    let fields = &next.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"]["job_details"];
    assert_eq!(fields["current_layer"], EMPTY);
    assert!(fields.get("tray_mapping").is_none());
    receive(&mut next, None, LATER, json!({"gcode_state":"FINISH"}));
    let final_details = next.job_details.clone();
    receive(
        &mut next,
        None,
        LATER,
        json!({"layer_num":999,"gcode_file":"late_file.gcode"}),
    );
    assert_eq!(next.job_details, final_details);
    hide_finished_job_fields(&mut next, LATER);
    assert!(next.job_details.is_none());
}

#[test]
fn idle_start_mapping_requires_a_fresh_matching_positive_subtask() {
    let mut pending = poll();
    receive(
        &mut pending,
        None,
        FIRST,
        json!({"gcode_state":"IDLE","command":"project_file","subtask_id":123,"ams_mapping":[1]}),
    );
    assert!(pending.job_details.is_none());
    assert!(pending.job_details_only);
    assert!(pending.subtask_id.is_none());
    let clocks = &pending.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"];
    assert!(clocks.get("job_identity_at").is_none() && clocks.get("gcode_state_at").is_none());
    for (at, job_id, expected) in [
        (EMPTY, 123, true),
        (EMPTY, 321, false),
        ("2026-11-30T15:10:00Z", 123, false),
    ] {
        let mut active = poll();
        receive(
            &mut active,
            Some(&pending),
            at,
            json!({"gcode_state":"RUNNING","subtask_id":job_id,"layer_num":1}),
        );
        let mapping = active.job_details.unwrap().tray_mapping;
        assert_eq!(mapping.is_some(), expected);
        if let Some(mapping) = mapping {
            assert_eq!(mapping.observed_at.as_deref(), Some(FIRST));
            assert_eq!(
                active.raw_payload_json.unwrap()["_bfm_observed_fields"]["job_details"]
                    ["tray_mapping"],
                FIRST
            );
        }
    }
    let mut anonymous = poll();
    receive(
        &mut anonymous,
        None,
        FIRST,
        json!({"gcode_state":"IDLE","command":"project_file","subtask_id":0,"ams_mapping":[0]}),
    );
    receive(
        &mut anonymous,
        None,
        EMPTY,
        json!({"gcode_state":"RUNNING","subtask_id":8,"layer_num":1}),
    );
    assert!(anonymous.job_details.unwrap().tray_mapping.is_none());
}

#[test]
fn temperature_and_detached_file_metadata_cannot_revalidate_a_disconnected_run() {
    let mut current = poll();
    receive(
        &mut current,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"known","gcode_file":"old.3mf","ams_mapping":[0]}),
    );
    let mut next = poll();
    receive(
        &mut next,
        Some(&current),
        "2026-11-30T16:00:00Z",
        json!({"nozzle_temper":25}),
    );
    let previous = merge_idle_observation(Some(&current), next);
    assert!(previous.job_details.is_none());
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        "2026-11-30T16:00:05Z",
        json!({"layer_num":10,"plate_idx":2}),
    );
    assert!(next.job_details.is_none());
    assert!(next.job_details_only);
    assert!(next.subtask_id.is_none() && next.gcode_state.is_none());
}

#[test]
fn explicit_unloaded_tray_is_not_overwritten_by_the_previous_ams_coordinate() {
    let mut current = poll();
    receive(&mut current, None, FIRST, json!({"ams":{"tray_now":"5"}}));
    let mut delta = poll();
    receive(
        &mut delta,
        Some(&current),
        EMPTY,
        json!({"ams":{"tray_now":"255"}}),
    );
    let loaded = merge_idle_observation(Some(&current), delta);
    assert_eq!(
        (loaded.active_ams_index, loaded.active_tray_index),
        (None, Some(255))
    );
}

#[test]
fn public_tray_metadata_time_survives_temperature_reports_and_clears_on_removal() {
    use crate::bambu_live_observation::project_tray_metadata_clocks;
    let mut state = poll();
    let start = "2026-12-03T16:10:00Z";
    receive(
        &mut state,
        None,
        start,
        json!({"ams":{"ams":[{"id":"0","tray":[
            {"id":"3","tray_type":"PLA","tray_color":"0EE2A0FF","tray_info_idx":"P0000a01"}
        ]}]}}),
    );
    receive(
        &mut state,
        None,
        "2026-12-03T16:19:55Z",
        json!({"nozzle_temper":30}),
    );
    project_tray_metadata_clocks(&mut state);
    let projected = tray(&state, 0, 3);
    assert_eq!(projected.last_metadata_seen_at.as_deref(), Some(start));
    assert!(projected.last_identity_seen_at.is_none());
    let mut display = state.clone();
    display.raw_payload_json = None;
    let public = serde_json::to_value(display).unwrap();
    assert_eq!(public["trays"][0]["last_metadata_seen_at"], start);
    receive(
        &mut state,
        None,
        "2026-12-03T16:20:02Z",
        json!({"ams":{"tray_exist_bits":"0"}}),
    );
    project_tray_metadata_clocks(&mut state);
    assert!(tray(&state, 0, 3).last_metadata_seen_at.is_none());
}

#[test]
fn closed_job_fields_stay_hidden_on_refresh_and_restart_despite_new_mqtt_reports() {
    use crate::backend::database_printer_usage_sessions::LiveUsageSessionInput;
    use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
    use crate::bambu_live_sync::printer_display_integrations;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("printer.db");
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p1s", "Bambu Lab P1S", "Test printer", 1, 4)
        .unwrap();
    let session = LiveUsageSessionInput {
        printer_id: "p1s",
        session_key: "subtask:1",
        job_name: Some("Completed plate"),
        print_type: Some("cloud"),
        observed_at: Some("2026-12-02T13:04:24+01:00"),
    };
    db.touch_live_usage_session(session).unwrap();
    let mut job = poll();
    receive(
        &mut job,
        None,
        "2026-12-02T13:04:24+01:00",
        json!({"gcode_state":"PREPARE","print_type":"cloud"}),
    );
    receive(
        &mut job,
        None,
        "2026-12-02T14:03:27+01:00",
        json!({"mc_percent":92}),
    );
    receive(
        &mut job,
        None,
        "2026-12-02T14:05:22+01:00",
        json!({"mc_remaining_time":2}),
    );
    db.finish_live_usage_session("p1s", "subtask:1", Some("2026-12-02T14:10:26+01:00"), true)
        .unwrap();
    let mut delta = poll();
    receive(
        &mut delta,
        Some(&job),
        "2026-12-02T22:42:47+01:00",
        json!({"command":"push_status","nozzle_temper":25.84}),
    );
    let merged = merge_idle_observation(Some(&job), delta);
    assert_eq!(merged.gcode_state.as_deref(), Some("PREPARE"));
    let mut config: BambuLiveIntegrationRow =
        serde_json::from_value(json!({"enabled":true})).unwrap();
    config.observed_state = Some(merged.clone());
    db.save_bambu_live_integration("p1s", &config).unwrap();
    let display = |db: &FilamentDatabase| {
        db.with_read_transaction(printer_display_integrations)
            .unwrap()
            .remove(0)
            .config
            .observed_state
            .unwrap()
    };
    let assert_closed = |db: &FilamentDatabase| {
        let observed = display(db);
        assert_eq!(
            (
                observed.gcode_state,
                observed.progress_percent,
                observed.remaining_minutes
            ),
            (None, None, None)
        );
        assert!(observed.online && observed.mqtt_connected);
        assert_eq!(observed.nozzle_temp_c, Some(25.84));
        assert_eq!(observed.last_seen_at, merged.last_seen_at);
    };
    assert_closed(&db);
    drop(db);
    let db = FilamentDatabase::open(&path).unwrap();
    assert_closed(&db);
    assert_eq!(
        db.list_bambu_live_integrations().unwrap()[0]
            .config
            .observed_state
            .as_ref(),
        Some(&merged)
    );

    // A new job can report just its phase first, before it creates a usage session.
    let mut previous = merged;
    for (phase, at) in [
        ("RUNNING", "2026-12-02T23:00:00+01:00"),
        ("PAUSE", "2026-12-02T23:01:00+01:00"),
    ] {
        let mut delta = poll();
        receive(
            &mut delta,
            Some(&previous),
            at,
            json!({"gcode_state":phase}),
        );
        previous = merge_idle_observation(Some(&previous), delta);
        config.observed_state = Some(previous.clone());
        db.save_bambu_live_integration("p1s", &config).unwrap();
        let observed = display(&db);
        assert_eq!(observed.gcode_state.as_deref(), Some(phase));
        assert_eq!(
            (observed.progress_percent, observed.remaining_minutes),
            (None, None)
        );
    }

    // Rolling over a session can close the previous job and open its successor at the same instant.
    db.touch_live_usage_session(LiveUsageSessionInput {
        printer_id: "p1s",
        session_key: "subtask:2",
        job_name: None,
        print_type: None,
        observed_at: Some("2026-12-02T23:01:00+01:00"),
    })
    .unwrap();
    assert_eq!(db.last_closed_print_at_if_idle("p1s").unwrap(), None);
    assert_eq!(display(&db).gcode_state.as_deref(), Some("PAUSE"));
}

#[test]
fn running_and_paused_job_evidence_survives_unrelated_deltas_between_updates() {
    for phase in ["RUNNING", "PAUSE"] {
        let mut job = poll();
        receive(
            &mut job,
            None,
            FIRST,
            json!({"gcode_state":phase,"mc_percent":42,"mc_remaining_time":17}),
        );
        let mut delta = poll();
        receive(
            &mut delta,
            Some(&job),
            "2026-11-30T15:20:00Z",
            json!({"hms":[]}),
        );
        let mut shown = merge_idle_observation(Some(&job), delta);
        hide_finished_job_fields(&mut shown, "2026-11-30T14:00:00Z");
        assert_eq!(shown.gcode_state.as_deref(), Some(phase));
        assert_eq!(
            (shown.progress_percent, shown.remaining_minutes),
            (Some(42), Some(17))
        );
    }
}

#[test]
fn a_late_progress_report_cannot_revive_a_terminal_job() {
    let mut job = poll();
    receive(&mut job, None, FIRST, json!({"gcode_state":"FINISH"}));
    receive(&mut job, None, LATER, json!({"mc_percent":100}));
    hide_finished_job_fields(&mut job, EMPTY);
    assert_eq!(job.gcode_state.as_deref(), Some("FINISH"));
}

fn initial_trays() -> BambuLiveObservedStateRow {
    let mut state = poll();
    receive(
        &mut state,
        None,
        FIRST,
        json!({"ams": {"ams": [
            {"id": "0", "tray": [
                {"id": "1", "tag_uid": "SOURCE", "tray_uuid": "SOURCE_UUID", "chip_id": "CHIP", "tray_weight": "1000", "remain": 1},
                {"id": "2", "tag_uid": "BACKUP", "tray_weight": "1000", "remain": 93}
            ]},
            {"id": "1", "tray": [{"id": "1", "tag_uid": "SECOND_UNIT"}]}
        ]}}),
    );
    state
}

fn tray(state: &BambuLiveObservedStateRow, unit: i64, slot: i64) -> &BambuLiveObservedTrayRow {
    state
        .trays
        .iter()
        .find(|row| row.ams_index == Some(unit) && row.tray_index == slot)
        .unwrap()
}

#[test]
fn integrated_ams_packed_and_local_masks_keep_the_last_tray_and_its_rfid() {
    for (unit, last, base) in [(32, 8, 28), (33, 6, 37)] {
        let mask = format!("{:x}", 1u64 << (base + last));
        let local = format!("{:x}", 1u64 << last);
        let mut state = poll();
        receive(
            &mut state,
            None,
            FIRST,
            json!({
                "gcode_state":"RUNNING", "subtask_id": "job",
                "mapping": [(unit << 8) | last, (unit << 8) | (last+1)],
                "ams": { "tray_exist_bits":mask, "tray_now":last, "tray_reading_bits":mask,
                "ams":[{"id":unit.to_string(), "tray":[{"id":0}, {"id":last.to_string(),"tray_type":"PLA","tray_uuid":"AAAABBBB","tray_color":"ABCDEF00"}, {"id":last+1}]}] }
            }),
        );
        assert_eq!(state.trays.len(), 2);
        assert_eq!(
            (state.active_ams_index, state.active_tray_index),
            (Some(unit), Some(last))
        );
        let mapped = serde_json::to_value(
            state
                .job_details
                .as_ref()
                .unwrap()
                .tray_mapping
                .as_ref()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(mapped["slots"][0]["ams_index"], unit);
        assert_eq!(mapped["slots"][0]["tray_index"], last);
        assert_eq!(mapped["slots"][1]["kind"], "unknown");
        assert!(!tray(&state, unit, 0).loaded);
        let source = tray(&state, unit, last);
        assert!(source.loaded);
        assert_eq!(last_reported_tray_presence(&state, source), Some(true));
        assert!(reading_physical_rfid(&state, source));
        let busy = state
            .raw_payload_json
            .as_ref()
            .unwrap()
            .pointer("/_bfm_observed_fields/rfid_read_busy")
            .unwrap();
        assert_eq!(busy.as_object().unwrap().len(), 1);
        assert_eq!(busy[unit.to_string()], 1 << last);
        assert_eq!(source.tray_uuid.as_deref(), Some("AAAABBBB"));
        let mut delta = poll();
        receive(
            &mut delta,
            Some(&state),
            EMPTY,
            json!({"ams":{
                "ams":[{"id":unit,"tray_exist_bits":local,"tray_reading_bits":"0"}], "tray_now":base+last
            }}),
        );
        let current = tray(&delta, unit, last);
        assert!(!reading_physical_rfid(&delta, current));
        assert_eq!(last_reported_tray_presence(&delta, current), Some(true));
        assert_eq!(current.tray_uuid.as_deref(), Some("AAAABBBB"));
        assert_eq!(delta.active_tray_index, Some(last));
        let mut cleared = poll();
        receive(
            &mut cleared,
            Some(&delta),
            LATER,
            json!({"ams":{
                "tray_exist_bits":"1", "tray_now":255
            }}),
        );
        let absent = tray(&cleared, unit, last);
        assert_eq!(last_reported_tray_presence(&cleared, absent), Some(false));
        assert!(!absent.loaded && absent.tray_uuid.is_none());
        assert_eq!(cleared.active_ams_index, None);
    }
}

#[test]
fn integrated_ams_flat_job_mapping_and_ambiguous_active_slot() {
    let mut state = poll();
    receive(
        &mut state,
        None,
        FIRST,
        json!({
            "gcode_state":"RUNNING", "subtask_id":"mixed", "ams_mapping":[28,36,37,43,44],
            "ams":{"tray_now":"0","ams":[{"id":"0"},{"id":"33"}]}
        }),
    );
    assert_eq!(
        (state.active_ams_index, state.active_tray_index),
        (None, None)
    );
    let mapping = serde_json::to_value(state.job_details.unwrap().tray_mapping.unwrap()).unwrap();
    for (i, unit, tray) in [(0, 32, 0), (1, 32, 8), (2, 33, 0), (3, 33, 6)] {
        assert_eq!(mapping["slots"][i]["ams_index"], unit);
        assert_eq!(mapping["slots"][i]["tray_index"], tray);
    }
    assert_eq!(mapping["slots"][4]["kind"], "unknown");
}

#[test]
fn global_mask_only_clears_the_source_and_preserves_other_rfids_and_timestamps() {
    let previous = initial_trays();
    let mut next = poll();
    // Unit 1/slot 2 is bit 5. Unit 0/slot 3 is bit 2.
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams": {"tray_exist_bits": "24"}}),
    );
    // A sparse array later in this burst reports only the other AMS.
    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams": {"ams": [{"id":"1","tray":[{"id":"1","tray_type":"PLA"}]}]}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    assert_eq!(next.trays.len(), 3);
    let source = tray(&next, 0, 1);
    assert!(!source.loaded);
    assert!(
        source.observed_rfid_tag.is_none()
            && source.tray_uuid.is_none()
            && source.chip_id.is_none()
    );
    assert!(source.remaining_grams.is_none() && source.last_weight_seen_at.is_none());
    assert_eq!(confirmed_tray_absence_at(&next, source), Some(EMPTY));
    assert_eq!(source.empty_observation_count, Some(1));
    let backup = tray(&next, 0, 2);
    assert_eq!(backup.observed_rfid_tag.as_deref(), Some("BACKUP"));
    assert_eq!(backup.remaining_grams, Some(930));
    assert_eq!(backup.last_identity_seen_at.as_deref(), Some(FIRST));
    assert_eq!(backup.last_weight_seen_at.as_deref(), Some(FIRST));
    assert_eq!(
        tray(&next, 1, 1).observed_rfid_tag.as_deref(),
        Some("SECOND_UNIT")
    );

    let mut heartbeat = poll();
    receive(&mut heartbeat, Some(&next), LATER, json!({"bed_temper":40}));
    let heartbeat = merge_idle_observation(Some(&next), heartbeat);
    let silent = merge_idle_observation(Some(&heartbeat), poll());
    for state in [&heartbeat, &silent] {
        let source = tray(state, 0, 1);
        assert_eq!(source.empty_observation_count, Some(1));
        assert_eq!(confirmed_tray_absence_at(state, source), Some(EMPTY));
        assert_eq!(source.last_empty_seen_at.as_deref(), Some(EMPTY));
    }
}

#[test]
fn unit_mask_only_applies_to_that_unit_and_overrides_its_packed_bits() {
    let previous = initial_trays();
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams": {"ams": [{"id":"1","tray_exist_bits":"0"}]}}),
    );
    assert_eq!(tray(&next, 0, 1).remaining_grams, Some(10));
    assert_eq!(
        confirmed_tray_absence_at(&next, tray(&next, 1, 1)),
        Some(EMPTY)
    );

    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams": {
            "tray_exist_bits":"20","ams":[{"id":"0","tray_exist_bits":"6"}]
        }}),
    );
    assert_eq!(
        tray(&next, 0, 1).observed_rfid_tag.as_deref(),
        Some("SOURCE")
    );
    let reloaded = tray(&next, 1, 1);
    assert!(reloaded.loaded);
    assert!(reloaded.observed_rfid_tag.is_none());
    assert_eq!(confirmed_tray_absence_at(&next, reloaded), None);
}

#[test]
fn remove_and_reinsert_within_one_poll_does_not_restore_previous_identity() {
    let previous = initial_trays();
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams":{"tray_exist_bits":"26"}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    let reloaded = tray(&next, 0, 1);
    assert!(reloaded.loaded);
    assert!(reloaded.observed_rfid_tag.is_none() && reloaded.remaining_grams.is_none());
    assert_eq!(confirmed_tray_absence_at(&next, reloaded), None);
}

#[test]
fn id_only_and_invalid_masks_cannot_confirm_a_runout() {
    let previous = initial_trays();
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_exist_bits":"bad mask", "ams":[{"id":"0","tray":[{"id":"1"}]}]}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    let source = tray(&next, 0, 1);
    assert!(!source.loaded);
    assert_eq!(confirmed_tray_absence_at(&next, source), None);
    assert_eq!(first_unloaded_at(&next, source), Some(EMPTY));
    let mut confirmation = poll();
    receive(
        &mut confirmation,
        Some(&next),
        LATER,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    let source = tray(&confirmation, 0, 1);
    assert_eq!(first_unloaded_at(&confirmation, source), Some(EMPTY));
    assert_eq!(
        confirmed_tray_absence_at(&confirmation, source),
        Some(LATER)
    );
}

#[test]
fn confirmed_absence_keeps_its_first_time_until_positive_presence() {
    let previous = initial_trays();
    let mut first = poll();
    receive(
        &mut first,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    let first = merge_idle_observation(Some(&previous), first);
    let mut repeat = poll();
    receive(
        &mut repeat,
        Some(&first),
        LATER,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    assert_eq!(
        confirmed_tray_absence_at(&repeat, tray(&repeat, 0, 1)),
        Some(EMPTY)
    );
    assert_eq!(
        tray(&repeat, 0, 1).last_empty_seen_at.as_deref(),
        Some(LATER)
    );
    receive(
        &mut repeat,
        Some(&first),
        LATER,
        json!({"ams":{"tray_exist_bits":"26"}}),
    );
    receive(
        &mut repeat,
        Some(&first),
        LATER,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    assert_eq!(
        confirmed_tray_absence_at(&repeat, tray(&repeat, 0, 1)),
        Some(LATER)
    );
}

#[test]
fn feeder_handover_survives_neutral_and_repeated_reports_but_stops_at_job_and_external_boundaries()
{
    let mut previous = poll();
    receive(
        &mut previous,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"1","ams":{"tray_now":"1"}}),
    );
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_now":"255", "tray_tar":"2"}}),
    );
    assert_eq!(observed_feeder_handover(&next), None);
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_now":"2"}}),
    );
    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams":{"tray_now":"2"}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    assert_eq!(observed_feeder_handover(&next), Some((1, 2, EMPTY)));

    let mut heartbeat = poll();
    receive(&mut heartbeat, Some(&next), LATER, json!({"bed_temper":40}));
    let heartbeat = merge_idle_observation(Some(&next), heartbeat);
    assert_eq!(observed_feeder_handover(&heartbeat), Some((1, 2, EMPTY)));

    for boundary in [
        json!({"ams":{"tray_now":"254"}}),
        json!({"gcode_state":"IDLE"}),
        json!({"subtask_id":"2"}),
    ] {
        let mut after_boundary = poll();
        receive(&mut after_boundary, Some(&heartbeat), LATER, boundary);
        receive(
            &mut after_boundary,
            Some(&heartbeat),
            LATER,
            json!({"gcode_state":"RUNNING", "ams":{"tray_now":"3"}}),
        );
        assert_eq!(observed_feeder_handover(&after_boundary), None);
    }
}

#[test]
fn first_tray_after_an_unobserved_period_starts_a_new_feeder_history() {
    let mut previous = poll();
    receive(
        &mut previous,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_name":"repeat","ams":{"tray_now":"1"}}),
    );
    for (connected, at) in [(false, EMPTY), (true, "2026-11-30T16:00:00Z")] {
        previous.mqtt_connected = connected;
        let mut next = poll();
        receive(
            &mut next,
            Some(&previous),
            at,
            json!({"gcode_state":"RUNNING","subtask_name":"repeat","ams":{"tray_now":"2"}}),
        );
        let next = merge_idle_observation(Some(&previous), next);
        assert_eq!(observed_feeder_handover(&next), None);
    }
}

#[test]
fn weak_reports_use_the_last_effective_mask_for_their_own_ams_unit() {
    let mut baseline = initial_trays();
    receive(
        &mut baseline,
        None,
        FIRST,
        json!({"ams":{
            "tray_exist_bits":"06", "ams":[{"id":"1","tray_exist_bits":"2"}]
        }}),
    );
    let mut weak = poll();
    receive(
        &mut weak,
        Some(&baseline),
        EMPTY,
        json!({"ams":{
            "tray_exist_bits":"unknown", "ams":[{"id":"1","tray":[{"id":"1"}]}]
        }}),
    );
    let weak = merge_idle_observation(Some(&baseline), weak);
    let row = tray(&weak, 1, 1);
    assert!(!row.loaded && row.observed_rfid_tag.is_none());
    assert_eq!(last_reported_tray_presence(&weak, row), Some(true));
    assert_eq!(
        last_reported_tray_presence(&weak, tray(&weak, 0, 1)),
        Some(true)
    );

    let mut cleared = poll();
    receive(
        &mut cleared,
        Some(&weak),
        LATER,
        json!({"ams":{"tray_exist_bits":"06"}}),
    );
    assert_eq!(
        last_reported_tray_presence(&cleared, tray(&cleared, 1, 1)),
        Some(false)
    );
    assert_eq!(
        last_reported_tray_presence(&cleared, tray(&cleared, 0, 1)),
        Some(true)
    );
    let unknown = initial_trays();
    assert_eq!(
        last_reported_tray_presence(&unknown, tray(&unknown, 0, 1)),
        None
    );
}

#[test]
fn hms_auto_refill_requires_a_new_slot_specific_notification_in_the_same_job() {
    let switched = json!({"attr":0x07002100_u32,"code":0x00030002_u32});
    let waiting = json!({"attr":0x07002100_u32,"code":0x00030001_u32});
    let other = json!({"attr":0x07012200_u32,"code":0x00030002_u32});
    let mut baseline = poll();
    receive(
        &mut baseline,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"1","hms":[switched]}),
    );
    assert_eq!(observed_auto_refill_at(&baseline, 1), None);

    let mut next = poll();
    receive(
        &mut next,
        Some(&baseline),
        EMPTY,
        json!({"hms":[waiting, other]}),
    );
    assert_eq!(observed_auto_refill_at(&next, 1), None);
    assert_eq!(observed_auto_refill_at(&next, 6), Some(EMPTY));
    receive(&mut next, Some(&baseline), EMPTY, json!({"hms":[switched]}));
    receive(&mut next, Some(&baseline), LATER, json!({"hms":[switched]}));
    assert_eq!(observed_auto_refill_at(&next, 1), Some(EMPTY));
    let next = merge_idle_observation(Some(&baseline), next);

    let mut newest = poll();
    receive(
        &mut newest,
        Some(&next),
        LATER,
        json!({"subtask_id":"new","hms":[switched]}),
    );
    assert_eq!(observed_auto_refill_at(&newest, 1), None);
    receive(&mut newest, Some(&next), LATER, json!({"hms":[switched]}));
    assert_eq!(observed_auto_refill_at(&newest, 1), None);

    let mut reconnected = poll();
    receive(
        &mut reconnected,
        Some(&next),
        "2026-11-30T16:00:00Z",
        json!({"hms":[switched]}),
    );
    assert_eq!(observed_auto_refill_at(&reconnected, 1), None);
}

#[test]
fn integrated_ams_uses_the_reported_extruder_before_a_legacy_tray_hint() {
    let mut state = poll();
    receive(
        &mut state,
        None,
        FIRST,
        json!({
            "ams":{"tray_now":"0","ams":[{"id":"33","tray":[
              {"id":"6","tray_type":"PLA","tray_uuid":"RACK7","tray_weight":"1000","remain":70,"remain_g":698.3}
            ]}]},
            "device":{"extruder":{"state":1,"info":[
                {"id":1,"snow":8448,"info":2},{"id":0,"snow":8454,"info":2}
            ]}}
        }),
    );
    assert_eq!(
        (state.active_ams_index, state.active_tray_index),
        (Some(33), Some(6))
    );
    let last = tray(&state, 33, 6);
    assert_eq!(last.remaining_grams, Some(698));
    assert_eq!(last.last_weight_seen_at.as_deref(), Some(FIRST));
    let mut thermal = poll();
    receive(&mut thermal, Some(&state), FIRST, json!({"bed_temper":55}));
    let state = merge_idle_observation(Some(&state), thermal);
    assert_eq!(
        (state.active_ams_index, state.active_tray_index),
        (Some(33), Some(6))
    );
    let mut switching = poll();
    receive(
        &mut switching,
        Some(&state),
        EMPTY,
        json!({"device":{"extruder":{"state":241}}}),
    );
    let next = merge_idle_observation(Some(&state), switching);
    assert_eq!(
        (next.active_ams_index, next.active_tray_index),
        (None, None)
    );
    let mut unloaded = poll();
    receive(
        &mut unloaded,
        Some(&next),
        LATER,
        json!({
            "device":{"extruder":{"state":1,"info":[{"id":0,"snow":8454,"info":0}]}}
        }),
    );
    assert_eq!(
        (unloaded.active_ams_index, unloaded.active_tray_index),
        (None, Some(255))
    );
    assert_eq!(
        unloaded.raw_payload_json.unwrap()["_bfm_observed_fields"]["active_tray_index_at"],
        LATER
    );
}

#[test]
fn integrated_ams_does_not_reassign_a_tray_to_another_roll_from_a_weight_delta() {
    let mut state = poll();
    receive(
        &mut state,
        None,
        FIRST,
        json!({
            "ams":{"ams":[{"id":32,"tray":[{"id":"8","tray_uuid":"AABBCCDD","tray_weight":"1000","remain":70,"remain_g":-1}]}]}
        }),
    );
    assert_eq!(tray(&state, 32, 8).remaining_grams, Some(700));
    let mut delta = poll();
    receive(
        &mut delta,
        Some(&state),
        EMPTY,
        json!({
            "ams":{"ams":[{"id":32,"tray":[{"id":"8","remain_g":"693"}]}]}
        }),
    );
    let last = tray(&delta, 32, 8);
    assert_eq!(last.remaining_grams, Some(693));
    assert_eq!(last.last_weight_seen_at.as_deref(), Some(EMPTY));
    assert_eq!(last.tray_uuid.as_deref(), Some("AABBCCDD"));
    assert_eq!(last.last_identity_seen_at.as_deref(), Some(FIRST));
    for sample in [0, -1, 23456] {
        let mut invalid = poll();
        receive(
            &mut invalid,
            Some(&delta),
            LATER,
            json!({"ams":{"ams":[{"id":32,"tray":[{"id":"8","remain_g":sample}]}]}}),
        );
        assert_eq!(tray(&invalid, 32, 8).remaining_grams, Some(693));
        assert_eq!(
            tray(&invalid, 32, 8).last_weight_seen_at.as_deref(),
            Some(EMPTY)
        );
    }
}
