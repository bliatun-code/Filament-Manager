use super::*;
use crate::bambu_live::plate_ftps::tests::printer;
use crate::bambu_live_observation::default_offline_state;

fn finished() -> BambuLiveObservedStateRow {
    let mut state = default_offline_state();
    state.online = true;
    state.gcode_state = Some("FINISH".into());
    state.progress_percent = Some(100);
    state.subtask_name = Some("Fixture_Mount_Pair".into());
    state.job_details = Some(
        serde_json::from_value(serde_json::json!({
            "gcode_file":"", "total_layers":60, "gcode_start_time":12345
        }))
        .unwrap(),
    );
    state
}

#[test]
fn internal_member_reuses_only_a_corresponding_completed_plate() {
    let mut state = finished();
    state.job_details.as_mut().unwrap().gcode_file = Some("plate_1.gcode".into());
    let mut last = CompletedPrintPreview {
        id: "finished".into(),
        name: state.subtask_name.clone(),
        subtask_id: None,
        file: Some("plate_1.gcode".into()),
        sha256: Some("previous".into()),
        plate: Some(1),
        layers: Some(60),
        started: Some(12345),
    };
    let digest = |row: &CompletedPrintPreview| from_observation(&state, Some(row)).unwrap().sha;
    assert_eq!(digest(&last), last.sha256);
    let idle = from_ledger(&last).unwrap();
    assert!(idle.inferred);
    assert_eq!(idle.layers, Some(60));
    last.layers = Some(61);
    assert_eq!(digest(&last), None);
    last.layers = Some(60);
    last.file = Some("plate_2.gcode".into());
    assert_eq!(digest(&last), None);
    last.file = Some("Fixture_Mount_Pair.3mf".into());
    last.plate = Some(2);
    assert_eq!(digest(&last), None);
    last.plate = Some(1);
    last.name = Some("Different print".into());
    assert_eq!(digest(&last), None);
}

#[test]
fn internal_member_uses_exact_task_and_never_a_conflicting_plate_or_path() {
    let mut state = finished();
    state.subtask_name = Some("Boat v2.324".into());
    let job = state.job_details.as_mut().unwrap();
    job.gcode_file = Some("plate_1.gcode".into());
    job.total_layers = Some(240);
    let req = PlateRequest::from_job(job, state.subtask_name.as_deref()).unwrap();
    assert_eq!(req.name, "Boat v2.324.3mf");
    assert_eq!(req.alternate().as_deref(), Some("Boat v2.324.gcode.3mf"));
    assert_eq!(req.index, Some(1));
    assert_eq!(req.total_layers, Some(240));
    assert!(req.inferred);
    assert_eq!(from_observation(&state, None).unwrap().file, req.name);
    for invalid in ["../Boat", "bad\nSIZE x", "/cache/file", "plate_2.gcode", ""] {
        state.subtask_name = Some(invalid.into());
        assert!(from_observation(&state, None).is_none());
    }
    state.subtask_name = Some("Boat".into());
    state.job_details.as_mut().unwrap().plate_index = Some(2);
    assert!(from_observation(&state, None).is_none());
    state.job_details.as_mut().unwrap().plate_index = Some(1);
    state.job_details.as_mut().unwrap().total_layers = None;
    assert!(from_observation(&state, None).is_none());
    state.job_details.as_mut().unwrap().total_layers = Some(240);
    for invalid in [
        "plate_0.gcode",
        "plate_01.gcode",
        "file.gcode",
        "plate_1.gcode.3mf?x",
    ] {
        state.job_details.as_mut().unwrap().gcode_file = Some(invalid.into());
        assert!(from_observation(&state, None).is_none());
    }
}

#[tokio::test]
async fn missing_live_plate_fields_recover_only_the_open_execution_for_display() {
    use crate::backend::database_plate_usage::LivePlateObservation;
    use crate::backend::database_printer_usage_sessions::{
        LiveExecutionWitness, LiveUsageSessionInput,
    };
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let at = "2026-12-23T22:00:00Z";
    let input = LiveUsageSessionInput {
        printer_id: "fixture",
        session_key: "subtask:12",
        job_name: Some("test"),
        print_type: None,
        observed_at: Some(at),
    };
    let tracked = db
        .track_live_execution(
            input,
            LiveExecutionWitness {
                file_name: Some("test.3mf"),
                plate: Some(1),
                total_layers: Some(550),
                progress: Some((89, at)),
                start_time: Some(123),
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
    let mut plan = plate("digest", 1);
    plan.weight_g = 106.55;
    db.observe_live_plate_usage(
        "fixture",
        &tracked.session_key,
        LivePlateObservation {
            session_id: Some(&tracked.id),
            plate: Some(&plan),
            reported_plate_index: Some(1),
            total_layers: Some(550),
            ..Default::default()
        },
    )
    .unwrap();
    let mut state = default_offline_state();
    state.online = true;
    state.mqtt_connected = true;
    state.last_seen_at = Some(at.into());
    state.subtask_id = Some("12".into());
    state.subtask_name = Some("test".into());
    state.progress_percent = Some(89);
    state.gcode_state = Some("RUNNING".into());
    state.job_details =
        Some(serde_json::from_value(serde_json::json!({"current_layer":432})).unwrap());
    observer.entry.config.media_enabled = true;
    observer.entry.config.observed_state = Some(state.clone());
    db.save_bambu_live_integration("fixture", &observer.entry.config)
        .unwrap();
    cache_active_plate(observer.clone(), plan, Some(vec![8]))
        .await
        .unwrap();
    assert_eq!(get_plate_preview(&observer).await.unwrap().unwrap().0, [8]);
    let view = crate::bambu_live_sync::printer_display_integrations(&db)
        .unwrap()
        .remove(0);
    let job = view.config.observed_state.unwrap().job_details.unwrap();
    assert_eq!(job.gcode_file.as_deref(), Some("test.3mf"));
    assert_eq!(
        (job.plate_index, job.total_layers, job.current_layer),
        (Some(1), Some(550), Some(432))
    );
    assert_eq!(job.planned_weight_g, Some(106.55));
    assert!(job.print_plate.is_none());
    assert!(db
        .get_bambu_live_integration("fixture")
        .unwrap()
        .unwrap()
        .observed_state
        .unwrap()
        .job_details
        .unwrap()
        .gcode_file
        .is_none());
    for condition in 0..7 {
        let mut other = state.clone();
        match condition {
            0 => other.subtask_id = Some("13".into()),
            1 => other.subtask_name = Some("another".into()),
            2 => other.job_details.as_mut().unwrap().plate_index = Some(2),
            3 => other.job_details.as_mut().unwrap().gcode_start_time = Some(999),
            4 => other.last_seen_at = Some("2026-12-23T22:10:00Z".into()),
            5 => other.gcode_state = Some("PREPARE".into()),
            _ => other.job_details.as_mut().unwrap().current_layer = Some(0),
        }
        assert!(
            crate::bambu_live_usage::running_display_plate(&db, "fixture", &other)
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn finished_without_filename_uses_only_exact_safe_subtask() {
    let mut state = finished();
    let expected = from_observation(&state, None).unwrap();
    assert!(expected.finished);
    assert_eq!(expected.file, "Fixture_Mount_Pair.3mf");
    assert_eq!(expected.layers, Some(60));
    for name in ["../secret", "/cache/file", " spaced", "a\r\nSIZE x", "x?y"] {
        state.subtask_name = Some(name.into());
        assert!(from_observation(&state, None).is_none());
    }
    state = finished();
    state.job_details.as_mut().unwrap().gcode_file = Some("../old.3mf".into());
    assert!(from_observation(&state, None).is_none());
    state.job_details.as_mut().unwrap().gcode_file = Some("same.3mf".into());
    let t = from_observation(&state, None).unwrap();
    assert_eq!(t.file, "same.3mf");
    state.gcode_state = Some("FAILED".into());
    assert!(from_observation(&state, None).is_none());
}

#[test]
fn authenticated_completion_overrules_a_conflicting_plate_on_the_same_filename() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let cache = Cache::open(&observer, &db).unwrap();
    let mut state = finished();
    let job = state.job_details.as_mut().unwrap();
    job.gcode_file = Some("test.3mf".into());
    job.print_plate = Some(plate("previous", 1));
    state.raw_payload_json = Some(serde_json::json!({}));
    let packet = serde_json::json!({"print": {"gcode_state":"FINISH","mc_percent":100,
        "subtask_name":"Fixture_Mount_Pair","gcode_file":"test.3mf","plate_idx":2}});
    completion::observe(&mut state, None, &packet, "2026-12-07T09:20:00Z");
    observer.entry.config.observed_state = Some(state);
    let selected = target_for(&observer.entry.config, None, &cache)
        .unwrap()
        .unwrap();
    assert_eq!(selected.index, Some(2));
    assert!(selected.sha.is_none());
}

#[test]
fn a_different_observed_job_cannot_borrow_the_idle_ledger_cover() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let cache = Cache::open(&observer, &db).unwrap();
    let completed = CompletedPrintPreview {
        id: "completed".into(),
        name: Some("Cube".into()),
        subtask_id: None,
        file: Some("cube.3mf".into()),
        sha256: Some("original".into()),
        plate: Some(1),
        layers: None,
        started: None,
    };
    let mut state = default_offline_state();
    state.online = true;
    observer.entry.config.observed_state = Some(state.clone());
    assert!(target_for(&observer.entry.config, Some(&completed), &cache)
        .unwrap()
        .is_some());
    state.subtask_name = Some("Benchy".into());
    observer.entry.config.observed_state = Some(state);
    assert!(target_for(&observer.entry.config, Some(&completed), &cache)
        .unwrap()
        .is_none());
}

fn plate(digest: &str, index: i64) -> BambuPrintPlate {
    BambuPrintPlate {
        file_name: "test.3mf".into(),
        content_sha256: digest.into(),
        plate_index: index,
        prediction_seconds: None,
        weight_g: 7.68,
        objects: vec![],
        filaments: vec![],
    }
}

#[tokio::test]
async fn cached_success_survives_restart_and_cancellation_and_respects_binding_and_opt_out() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let cfg = &mut observer.entry.config;
    cfg.media_enabled = true;
    let mut state = finished();
    state.job_details.as_mut().unwrap().gcode_file = Some("test.3mf".into());
    state.job_details.as_mut().unwrap().print_plate = Some(plate("first", 1));
    state.online = false; // A cache hit must work without a printer socket.
    cfg.observed_state = Some(state.clone());
    db.save_bambu_live_integration("fixture", cfg).unwrap();
    cache_active_plate(observer.clone(), plate("first", 1), Some(vec![1]))
        .await
        .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = format!("{}.plate-previews.sqlite", observer.db_path);
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    cache_active_plate(observer.clone(), plate("first", 2), Some(vec![2]))
        .await
        .unwrap();
    let (png, time, label) = get_plate_preview(&observer).await.unwrap().unwrap();
    assert_eq!(png, [1]);
    assert!(!time.is_empty());
    assert_eq!(label, state.subtask_name.clone().unwrap());
    state.gcode_state = Some("FAILED".into());
    state.job_details.as_mut().unwrap().print_plate = None;
    let mut cfg = observer.entry.config.clone();
    cfg.observed_state = Some(state.clone());
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    cache_active_plate(observer.clone(), plate("failed", 1), Some(vec![9]))
        .await
        .unwrap();
    cache_active_plate(observer.clone(), plate("failed2", 1), Some(vec![7]))
        .await
        .unwrap();
    // New connections reload the sidecar. Many later unsuccessful prints cannot evict this success.
    assert_eq!(get_plate_preview(&observer).await.unwrap().unwrap().0, [1]);
    state.gcode_state = Some("RUNNING".into());
    state.progress_percent = Some(10);
    state.job_details.as_mut().unwrap().gcode_start_time = Some(54321);
    cfg.observed_state = Some(state);
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    assert!(get_plate_preview(&observer).await.unwrap().is_none());
    cfg.observed_state = None;
    cfg.media_enabled = false;
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    assert!(get_plate_preview(&observer).await.unwrap().is_none());
    cfg.media_enabled = true;
    cfg.host = Some("different.local".into());
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    assert!(get_plate_preview(&observer).await.unwrap().is_none());
    observer.entry.config = cfg;
    assert!(get_plate_preview(&observer).await.unwrap().is_none());
    assert_eq!(
        db.connection()
            .query_row(
                "SELECT count(*) FROM printer_live_usage_sessions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn recovered_internal_plate_only_populates_the_latest_success_in_the_current_media_binding() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let mut cfg = observer.entry.config.clone();
    cfg.observed_state = None;
    cfg.media_enabled = false;
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    let add = |id: &str, digest: &str, end: &str| {
        let evidence = serde_json::json!({"execution":{"file":"plate_1.gcode","plate":1,"layers":240},
            "plan":{"sha256":digest,"plate":1},"history_only":true});
        db.connection().execute("INSERT INTO printer_live_usage_sessions
            (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,job_name,plate_evidence_json)
            VALUES (?1,'fixture',?1,?2,?2,?2,'COMPLETED',1,'Boat',?3)",
            params![id, end, evidence.to_string()]).unwrap();
    };
    add("older", "first", "2026-01-01T00:01:00Z");
    add("newer", "second", "2026-01-01T00:02:00Z");
    let path = observer.db_path.clone();
    let save = |id: &str, digest: &str, index, png| {
        let mut p = plate(digest, index);
        p.file_name = "Boat.gcode.3mf".into();
        cache_recovered_plate(&path, &db, "fixture", id, &p, &[png]).unwrap();
    };
    save("newer", "second", 1, 1);
    cfg.media_enabled = true;
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    observer.entry.config = cfg.clone();
    save("older", "first", 1, 2);
    save("newer", "other", 1, 3);
    save("newer", "second", 2, 4);
    let cache = Cache::open(&observer, &db).unwrap();
    assert_eq!(
        cache
            .conn
            .query_row("SELECT count(*) FROM pictures", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    save("newer", "second", 1, 5);
    let (png, _, name) = get_plate_preview(&observer).await.unwrap().unwrap();
    assert_eq!(png, [5]);
    assert_eq!(name, "Boat");
    assert_eq!(completed_picture(&observer).unwrap().unwrap().2, "newer");
    cfg.host = Some("another.local".into());
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    observer.entry.config = cfg;
    assert!(get_plate_preview(&observer).await.unwrap().is_none());
}

#[tokio::test]
async fn finish_without_job_details_can_display_the_last_verified_picture_without_pinning_it() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let mut state = finished();
    state.job_details = None;
    state.subtask_id = Some("37".into());
    let mut cfg = observer.entry.config.clone();
    cfg.media_enabled = true;
    cfg.observed_state = Some(state.clone());
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    observer.entry.config = cfg.clone();
    let evidence = serde_json::json!({
        "execution":{"file":"plate_1.gcode","plate":1,"layers":625},
        "plan":{"sha256":"verified","plate":1},"history_only":true
    });
    db.connection().execute(
        "INSERT INTO printer_live_usage_sessions
         (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,job_name,plate_evidence_json)
         VALUES ('done','fixture','subtask:37#run2',?1,?1,?1,'COMPLETED',1,?2,?3)",
        params!["2026-01-01T00:01:00Z", state.subtask_name, evidence.to_string()],
    ).unwrap();
    let mut saved = plate("verified", 1);
    saved.file_name = "Fixture_Mount_Pair.gcode.3mf".into();
    cache_recovered_plate(&observer.db_path, &db, "fixture", "done", &saved, &[42]).unwrap();
    let cache = Cache::open(&observer, &db).unwrap();
    for task in [Some("37".to_owned()), None] {
        cfg.observed_state.as_mut().unwrap().subtask_id = task;
        db.save_bambu_live_integration("fixture", &cfg).unwrap();
        let (png, _, label) = get_plate_preview(&observer).await.unwrap().unwrap();
        assert_eq!(png, [42]);
        assert_eq!(label, state.subtask_name.clone().unwrap());
    }
    assert!(cache.completed(Some("done")).unwrap().is_none());

    for case in [
        "other name",
        "other task",
        "new start",
        "remembered finish",
        "printing",
        "incomplete",
    ] {
        let mut other = state.clone();
        other.online = false; // No printer fetch on a cache miss.
        match case {
            "other name" => other.subtask_name = Some("Other".into()),
            "other task" => other.subtask_id = Some("38".into()),
            "new start" => other.job_details = finished().job_details,
            "remembered finish" => {
                other.raw_payload_json = Some(serde_json::json!({}));
                let packet = serde_json::json!({"print":{
                    "gcode_state":"FINISH","mc_percent":100,"subtask_name":state.subtask_name,
                    "gcode_file":"plate_2.gcode","total_layer_num":625
                }});
                completion::observe(&mut other, None, &packet, "2026-01-02T00:00:00Z");
            }
            "printing" => {
                other.gcode_state = Some("RUNNING".into());
                other.progress_percent = Some(5);
            }
            "incomplete" => other.progress_percent = Some(99),
            _ => unreachable!(),
        }
        cfg.observed_state = Some(other);
        db.save_bambu_live_integration("fixture", &cfg).unwrap();
        assert!(
            get_plate_preview(&observer).await.unwrap().is_none(),
            "{case}"
        );
    }
    state.online = false;
    cfg.observed_state = Some(state);
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    db.connection().execute_batch(
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.conflict',1)"
    ).unwrap();
    assert!(get_plate_preview(&observer).await.unwrap().is_none());
}

#[tokio::test]
async fn idle_model_follows_the_latest_success_even_when_archive_names_are_reused() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let cfg = &mut observer.entry.config;
    cfg.media_enabled = true;
    cfg.observed_state = None;
    db.save_bambu_live_integration("fixture", cfg).unwrap();
    let add_completed = |id: &str, sha: &str, end: &str| {
        db.connection().execute("INSERT INTO printer_live_usage_sessions
         (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,job_name,plate_evidence_json)
         VALUES (?1,'fixture',?1,?2,?2,?2,'COMPLETED',1,'Cube',?3)",
         params![id,end,serde_json::json!({"execution":{"file":"test.3mf"},"plan":{"sha256":sha,"plate":1}}).to_string()]
        ).unwrap();
    };
    add_completed("old", "first", "2026-01-01T00:01:00Z");
    cache_active_plate(observer.clone(), plate("first", 1), Some(vec![1]))
        .await
        .unwrap();
    assert_eq!(get_plate_preview(&observer).await.unwrap().unwrap().0, [1]);
    assert_eq!(completed_picture(&observer).unwrap().unwrap().2, "old");
    add_completed("new", "second", "2026-01-01T00:02:00Z");
    assert!(get_plate_preview(&observer).await.unwrap().is_none());
    assert!(completed_picture(&observer).unwrap().is_none());
    cache_active_plate(observer.clone(), plate("second", 1), Some(vec![2]))
        .await
        .unwrap();
    assert_eq!(get_plate_preview(&observer).await.unwrap().unwrap().0, [2]);
    let (png, _, id) = completed_picture(&observer).unwrap().unwrap();
    assert_eq!((png, id.as_str()), (vec![2], "new"));
}

#[test]
fn heartbeat_after_member_completion_retains_only_the_verified_execution_picture() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let mut cache = Cache::open(&observer, &db).unwrap();
    let evidence = serde_json::json!({"execution":{"file":"plate_1.gcode","plate":1,"layers":240},
        "start_time":12345,"plan":{"sha256":"first","plate":1}});
    db.connection().execute("INSERT INTO printer_live_usage_sessions
        (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,job_name,plate_evidence_json)
        VALUES ('done','fixture','done',?1,?1,?1,'COMPLETED',1,'Boat',?2)",
        params!["2026-01-01T00:01:00Z", evidence.to_string()]).unwrap();
    let mut last = db
        .latest_completed_print_preview("fixture")
        .unwrap()
        .unwrap();
    let mut model = plate("first", 1);
    model.file_name = "Boat.gcode.3mf".into();
    cache.save(&model, &[42], Some(&last)).unwrap();
    let mut quiet = default_offline_state();
    quiet.online = true;
    quiet.raw_payload_json = Some(serde_json::json!({}));
    let mut baseline = quiet.clone();
    let packet = serde_json::json!({"print":{"gcode_state":"FINISH","mc_percent":100,
        "subtask_name":"Boat","gcode_file":"plate_1.gcode","total_layer_num":240,"gcode_start_time":12345}});
    completion::observe(&mut baseline, None, &packet, "2026-01-01T00:01:00Z");
    completion::observe(
        &mut quiet,
        Some(&baseline),
        &serde_json::json!({"bed_temper":25}),
        "2026-01-01T00:01:01Z",
    );
    observer.entry.config.observed_state = Some(quiet);
    let target = |row: &CompletedPrintPreview| {
        target_for(&observer.entry.config, Some(row), &cache)
            .unwrap()
            .unwrap()
    };
    let t = target(&last);
    assert_eq!(t.sha.as_deref(), Some("first"));
    assert_eq!(cache.read(&t, Some(&last), None).unwrap().unwrap().0, [42]);
    let writes = cache.conn.total_changes();
    assert!(cache.read(&t, Some(&last), None).unwrap().is_some());
    assert_eq!(cache.conn.total_changes(), writes);
    last.layers = Some(239);
    assert!(target(&last).sha.is_none());
    last.layers = Some(240);
    last.started = Some(54321);
    assert!(target(&last).sha.is_none());
    last.started = None;
    assert!(target(&last).sha.is_none());
}

#[test]
fn heartbeat_resolves_confirmed_model_and_never_certifies_name_only() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    observer.entry.config.media_enabled = true;
    let cache = Cache::open(&observer, &db).unwrap();
    let mut quiet = default_offline_state();
    quiet.online = true;
    quiet.subtask_name = Some("Fixture_Mount_Pair".into());
    quiet.subtask_id = Some("1000000042".into());
    quiet.raw_payload_json = Some(
        serde_json::json!({"_bfm_job":{"gcode_state":null}, "_bfm_observed_fields":{"gcode_state_at":"2026-12-07T03:00:01Z"}}),
    );
    observer.entry.config.observed_state = Some(quiet.clone());
    assert!(target_for(&observer.entry.config, None, &cache)
        .unwrap()
        .is_none());
    let mut baseline = quiet.clone();
    let packet = serde_json::json!({"print":{"gcode_state":"FINISH","mc_percent":100,"subtask_id":"1000000042","subtask_name":"Fixture_Mount_Pair","gcode_file":"","total_layer_num":60}});
    completion::observe(&mut baseline, None, &packet, "2026-12-07T03:00:01Z");
    completion::observe(
        &mut quiet,
        Some(&baseline),
        &serde_json::json!({"bed_temper":25}),
        "2026-12-07T03:02:38Z",
    );
    observer.entry.config.observed_state = Some(quiet);
    let t = target_for(&observer.entry.config, None, &cache)
        .unwrap()
        .unwrap();
    assert_eq!(t.file, "Fixture_Mount_Pair.3mf");
    assert_eq!(t.layers, Some(60));
    assert!(t.finished);
}

#[tokio::test]
async fn automatic_archive_respects_history_media_and_library_authority() {
    let (_dir, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let count = || {
        db.connection()
            .query_row("SELECT count(*) FROM project_plate_archive", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };
    let model = plate(&"a".repeat(64), 2);
    db.set_project_capture(true).unwrap();
    cache_active_plate(observer.clone(), model.clone(), Some(vec![1]))
        .await
        .unwrap();
    assert_eq!(count(), 0);
    observer.entry.config.media_enabled = true;
    db.save_bambu_live_integration("fixture", &observer.entry.config)
        .unwrap();
    db.set_project_capture(false).unwrap();
    cache_active_plate(observer.clone(), model.clone(), Some(vec![1]))
        .await
        .unwrap();
    assert_eq!(count(), 0);
    db.set_project_capture(true).unwrap();
    let mut stale = observer.clone();
    stale.authority.target_generation += 1;
    cache_active_plate(stale, model.clone(), Some(vec![1]))
        .await
        .unwrap();
    assert_eq!(count(), 0);
    cache_active_plate(observer.clone(), model.clone(), None)
        .await
        .unwrap();
    assert_eq!(count(), 1);
    cache_active_plate(observer, model, Some(vec![2]))
        .await
        .unwrap();
    assert_eq!(count(), 1);
    assert_eq!(
        db.connection()
            .query_row("SELECT picture FROM project_plate_archive", [], |r| r
                .get::<_, Vec<u8>>(0))
            .unwrap(),
        vec![2]
    );
}
