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
        file: Some("cube.3mf".into()),
        sha256: Some("original".into()),
        plate: Some(1),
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
