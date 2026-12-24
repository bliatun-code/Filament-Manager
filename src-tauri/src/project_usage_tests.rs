use super::*;
use crate::project_library::{READ, WRITE};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;

#[tokio::test]
async fn project_library_uses_only_the_paired_hosts_archive_parser_and_historical_spools() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("usage.db");
    seed_db(&path).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let library = db.save_library_sync_settings(&settings).unwrap().library_id;
    let router = build_router(test_state(&path));
    let (session, device) = pair_test_device(&router, &path).await.unwrap();
    let csrf = &session.csrf_token;
    let send = |route: &str, request: serde_json::Value, key: &str, csrf: &str, library: &str| {
        router.clone().oneshot(paired_project_request(
            route,
            request,
            &session.session_cookie,
            key,
            csrf,
            library,
        ))
    };
    let evidence = json!({
        "execution":{"file":"plate_1.gcode","plate":1,"layers":240},
        "feeders":{"printer_1_ams_1_slot_1":["spool_1"]},
        "feeder_history_from_start":true,
        "mapped_slots":{"4":"printer_1_ams_1_slot_1"}
    });
    db.connection().execute(
        "INSERT INTO printer_live_usage_sessions (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,source,job_name,plate_evidence_json)
         VALUES ('boat-job','printer_1','s1','2026-01-01','2026-01-02','2026-01-02','COMPLETED',1,'BAMBU_LIVE','Boat',?1)",
         [evidence.to_string()]
    ).unwrap();
    let bytes = crate::bambu_live::plate_archive::tests::sliced_example();
    let digest = crate::bambu_live::tls_identity::sha256_hex(&bytes);
    let source = json!({"name":"Boat.gcode.3mf","bytes":STANDARD.encode(bytes)}).to_string();
    let request = json!({"op":"record_print_usage","printer":"printer_1","session":"boat-job","plate":1,"layers":240,"source":source,"digest":digest});
    for (route, key, token, lib, expected) in [
        (
            READ,
            device.as_str(),
            csrf.as_str(),
            library.as_str(),
            StatusCode::BAD_REQUEST,
        ),
        (WRITE, "bad", csrf, &library, StatusCode::FORBIDDEN),
        (WRITE, &device, "bad", &library, StatusCode::FORBIDDEN),
        (WRITE, &device, csrf, "wrong", StatusCode::CONFLICT),
    ] {
        assert_eq!(
            send(route, request.clone(), key, token, lib)
                .await
                .unwrap()
                .status(),
            expected
        );
    }
    for (field, value) in [
        ("layers", json!(239)),
        ("plate", json!(2)),
        ("digest", json!("changed")),
        ("grams", json!(44)),
        ("spool_id", json!("spool_2")),
        ("rfid_tag", json!("client-tag")),
        ("source", json!("invalid")),
        ("session", json!("other")),
    ] {
        let mut bad = request.clone();
        bad[field] = value;
        assert_eq!(
            send(WRITE, bad, &device, csrf, &library)
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST,
            "{field}"
        );
    }
    let snapshot = || db.get_spool_by_id("spool_1").unwrap().unwrap().remaining_g;
    let weight = snapshot();
    assert_eq!(
        db.recent_project_runs("printer_1").unwrap()[0].recovery_layers,
        Some(240)
    );
    for _ in 0..2 {
        let response = send(WRITE, request.clone(), &device, csrf, &library)
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let result: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(result["recorded_usage"], "boat-job");
        let runs = db.recent_project_runs("printer_1").unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].grams, Some(11.39));
        assert_eq!(runs[0].recovery_layers, None);
        assert_eq!(snapshot(), weight);
    }
}

#[tokio::test]
async fn paired_usage_rechecks_registration_ownership_on_the_host() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("usage.db");
    seed_db(&path).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let library = db.save_library_sync_settings(&settings).unwrap().library_id;
    let router = build_router(test_state(&path));
    let (session, device) = pair_test_device(&router, &path).await.unwrap();
    let evidence = json!({
        "execution":{"file":"plate_1.gcode","plate":1,"layers":240},
        "feeders":{"printer_1_ams_1_slot_1":["temporary","spool_1"]},
        "feeder_history_from_start":true
    });
    let conn = db.connection();
    conn.execute("UPDATE filament_spools SET rfid_tag='sample-tag',created_at='2025-12-01 00:00:00' WHERE id='spool_1'",[]).unwrap();
    conn.execute(
        "INSERT INTO printer_live_usage_sessions (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,source,job_name,plate_evidence_json)
         VALUES ('relinked','printer_1','s2','2026-01-01T00:00:00Z','2026-01-01T01:00:00Z','2026-01-01T01:00:00Z','COMPLETED',1,'BAMBU_LIVE','Boat',?1)",
         [evidence.to_string()]
    ).unwrap();
    for (roll, at) in [
        ("temporary", "2026-01-01T00:01:00Z"),
        ("spool_1", "2026-01-01T00:04:00Z"),
    ] {
        let event = json!({
            "reason":"exact_rfid","observed_at":at,"slot_id":"printer_1_ams_1_slot_1",
            "spool_id":roll,"observed_tag_uid":"sample-tag"
        });
        conn.execute(
            "INSERT INTO printer_live_events(id,printer_id,event_type,payload_json,created_at)
            VALUES(?1,'printer_1','LIVE_AUTO_SLOT_MATCHED',?2,datetime(?3))",
            [roll, &event.to_string(), at],
        )
        .unwrap();
    }
    let run = serde_json::to_value(&db.recent_project_runs("printer_1").unwrap()[0]).unwrap();
    assert_eq!(run["recovery_layers"], 240);
    for private in ["sample-tag", "temporary", "spool_1"] {
        assert!(!run.to_string().contains(private));
    }
    let bytes = crate::bambu_live::plate_archive::tests::sliced_example();
    let request = json!({
        "op":"record_print_usage","printer":"printer_1","session":"relinked","plate":1,"layers":240,
        "digest":crate::bambu_live::tls_identity::sha256_hex(&bytes),
        "source":json!({"name":"Boat.gcode.3mf","bytes":STANDARD.encode(bytes)}).to_string()
    });
    let send = || {
        router.clone().oneshot(paired_project_request(
            WRITE,
            request.clone(),
            &session.session_cookie,
            &device,
            &session.csrf_token,
            &library,
        ))
    };
    let grams = || db.get_spool_by_id("spool_1").unwrap().unwrap().remaining_g;
    let before = grams();
    conn.execute(
        "UPDATE filament_spools SET rfid_tag='sample-tag' WHERE id='spool_2'",
        [],
    )
    .unwrap();
    assert_eq!(send().await.unwrap().status(), StatusCode::BAD_REQUEST);
    conn.execute(
        "UPDATE filament_spools SET rfid_tag=NULL WHERE id='spool_2'",
        [],
    )
    .unwrap();
    for _ in 0..2 {
        assert_eq!(send().await.unwrap().status(), StatusCode::OK);
        assert_eq!(grams(), before);
        assert_eq!(
            db.recent_project_runs("printer_1").unwrap()[0].grams,
            Some(11.39)
        );
    }
}
