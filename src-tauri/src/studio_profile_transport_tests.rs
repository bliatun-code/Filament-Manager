use super::*;
use crate::bambu_studio_filament_profiles::share_from;
use crate::library_sync_target_guard::LibraryReadTarget;
use crate::studio_profile_sharing::{run, Request};
use serde_json::{json, Value};

fn check_offline_host(db: &FilamentDatabase, host_db: &Path, expected_profiles: &Value) {
    use crate::backend::filament_database::ManualMasterInput;
    use crate::bambu_live_observation::{
        default_offline_state, merge_poll_payload, now_iso_string,
    };
    let host = app_state(
        host_db,
        TrustedLanCompanionRuntime::new(0).with_qa_mode(true),
    );
    let target = LibraryReadTarget {
        base_url: None,
        expected_library_id: HOST_LIBRARY_ID.into(),
        target_generation: db.get_library_sync_settings().unwrap().target_generation,
    };
    let view = run(&host, &target, Request::Status, || {
        panic!("host does not publish files")
    })
    .unwrap();
    assert_eq!(
        &serde_json::to_value(view).unwrap()["profiles"],
        expected_profiles
    );
    assert!(run(
        &host,
        &target,
        Request::Withdraw {
            revision: "invalid".into()
        },
        || panic!()
    )
    .is_err());

    // The Host has no Studio installation or running client. The two stock
    // colours are identical, so only the shared series can decide the slot.
    db.upsert_printer_with_ams("studio", "P1S", "Fixture", 1, 4)
        .unwrap();
    for (id, name) in [("rapid", "PETG+HS"), ("regular", "PETG Basic")] {
        let master = db
            .upsert_manual_master(ManualMasterInput {
                vendor: Some("eSUN"),
                material: "PETG",
                filament_name: name,
                color_name: "Test White",
                hex_color: Some("#E3E4D5"),
                product_url: None,
                default_weight: Some(1000),
            })
            .unwrap();
        db.connection().execute(
            "INSERT INTO filament_spools (id,master_id,status,initial_weight_g,current_weight_g,remaining_g)
             VALUES (?1,?2,'IN_STOCK',1000,746,746)",rusqlite::params![id,master]).unwrap();
    }
    let mut packet = default_offline_state();
    packet.online = true;
    packet.mqtt_connected = true;
    packet.last_seen_at = Some(now_iso_string());
    let tray = json!({"id":"0","tray_type":"PETG","tray_sub_brands":"","tray_info_idx":"Pa31fe42",
        "tray_color":"E3E4D5FF","tag_uid":"","tray_uuid":"","remain":-1,"tray_weight":"0"});
    assert!(merge_poll_payload(
        &mut packet,
        &json!({"print":{"ams":{"ams":[{"id":"0","tray":[tray]}]}}}),
        None
    ));
    crate::bambu_live_sync::enrich_with_match_status(db, "studio", packet).unwrap();
    let slots = db.get_printer_overview("studio").unwrap().unwrap().slots;
    let slot = slots
        .iter()
        .find(|s| s.slot_id == "studio_ams_1_slot_1")
        .unwrap();
    assert_eq!(slot.spool_id.as_deref(), Some("rapid"));
    assert!(slot.live_can_correct_estimated_assignment);
    assert_eq!(slot.spool_remaining_g, Some(746));
}

async fn exchange(
    client: &AppState,
    base: &str,
    generation: u64,
    root: &Path,
    request: Request,
) -> Result<Value, String> {
    let target = LibraryReadTarget {
        base_url: Some(base.into()),
        expected_library_id: HOST_LIBRARY_ID.into(),
        target_generation: generation,
    };
    let client = client.clone();
    let root = root.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let view = run(&client, &target, request, || share_from(&[root]))?;
        Ok(serde_json::to_value(view).unwrap())
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn paired_studio_snapshot_survives_host_restart_and_never_writes_to_the_client() {
    let _lock = RESILIENCE_PROCESS_TEST_LOCK.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let host_db = dir.path().join("host.db");
    let client_db = dir.path().join("client.db");
    seed_host(&host_db);
    let host = HostProcess::start(&host_db, 0, 1).await;
    let port = host.port();
    let base = format!("http://127.0.0.1:{port}");
    configure_client(&client_db, &base);
    let client = app_state(
        &client_db,
        TrustedLanCompanionRuntime::new(port).with_qa_mode(true),
    );
    let generation = pair_client_with_host(&client, &client_db, &base).await;
    let before = client_local_snapshot(&client_db);
    let root = dir.path().join("Library/Application Support/BambuStudio");
    let folder = root.join("user/private-account/filament/base");
    std::fs::create_dir_all(&folder).unwrap();
    let write = |name: &str| {
        for nozzle in ["0.2", "0.4"] {
            let data = json!({"name":format!("eSUN PETG {name} @Bambu Lab P1S {nozzle} nozzle"),
              "filament_id":"Pa31fe42","filament_vendor":["eSUN"],"filament_type":["PETG"],
              "setting_id":"not-shared","nozzle_temperature":["245"],"notes":"not-shared"});
            std::fs::write(folder.join(format!("{nozzle}.json")), data.to_string()).unwrap();
        }
    };
    write("+HS");
    let call = |action| exchange(&client, &base, generation, &root, action);
    let publish = |view: &Value| Request::Publish {
        revision: view["receipt"]["revision"].as_str().map(str::to_owned),
        digest: view["digest"].as_str().unwrap().to_owned(),
    };
    let preview = call(Request::Status).await.unwrap();
    assert_eq!(
        preview["profiles"],
        json!([{"id":"Pa31fe42","profile":{"name":"eSUN PETG +HS","vendor":"eSUN","material":"PETG"}}])
    );
    let db = FilamentDatabase::open(&host_db).unwrap();
    assert!(db.studio_profile_sources().unwrap().is_empty());
    assert!(
        exchange(&client, &base, generation + 1, &root, publish(&preview))
            .await
            .is_err()
    );
    write("Basic");
    assert_eq!(
        call(publish(&preview)).await.unwrap_err(),
        "STUDIO_SHARE_CHANGED"
    );
    assert!(db.studio_profile_sources().unwrap().is_empty());
    write("+HS");
    let saved = call(publish(&preview)).await.unwrap();
    assert_eq!(saved["receipt"]["count"], 1);
    assert_eq!(saved["receipt"]["digest"], preview["digest"]);
    let stored = db.studio_profile_sources().unwrap();
    assert_eq!(
        serde_json::to_value(&stored[0].entries).unwrap(),
        preview["profiles"]
    );
    assert!(call(publish(&preview)).await.is_err());
    host.stop().await;
    write("Basic");
    assert!(call(Request::Status).await.is_err());
    assert_eq!(client_local_snapshot(&client_db), before);
    check_offline_host(&db, &host_db, &preview["profiles"]);
    let host = HostProcess::start(&host_db, port, 2).await;
    let changed = call(Request::Status).await.unwrap();
    assert_eq!(changed["receipt"]["revision"], saved["receipt"]["revision"]);
    assert_ne!(changed["receipt"]["digest"], changed["digest"]);
    let updated = call(publish(&changed)).await.unwrap();
    assert_ne!(updated["receipt"]["revision"], saved["receipt"]["revision"]);
    assert_eq!(
        db.studio_profile_sources().unwrap()[0].entries[0]
            .profile
            .as_ref()
            .unwrap()
            .name,
        "eSUN PETG Basic"
    );
    let removed = call(Request::Withdraw {
        revision: updated["receipt"]["revision"].as_str().unwrap().into(),
    })
    .await
    .unwrap();
    assert_eq!(removed["receipt"]["count"], 0);
    assert!(db.studio_profile_sources().unwrap()[0].entries.is_empty());
    assert_eq!(client_local_snapshot(&client_db), before);
    let local = FilamentDatabase::open(&client_db).unwrap();
    let copies: i64 = local
        .connection()
        .query_row(
            "SELECT count(*) FROM settings WHERE key GLOB 'trusted_lan_studio_profiles:*'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(copies, 0);
    host.stop().await;
}
