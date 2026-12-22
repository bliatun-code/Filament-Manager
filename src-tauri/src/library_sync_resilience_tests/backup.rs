use super::*;
use crate::automatic_backup::transport::{inspect, manage};
use crate::library_sync_target_guard::LibraryReadTarget;
use serde_json::{json, Value};

fn request(app: &AppState, target: &LibraryReadTarget, payload: Value) -> Result<Value, String> {
    let response = manage(app, target, serde_json::from_value(payload).unwrap())?;
    Ok(serde_json::to_value(response).unwrap())
}

fn status(app: &AppState, target: &LibraryReadTarget) -> Value {
    request(app, target, json!({"action":"status"})).unwrap()
}

fn edit(app: &AppState, target: &LibraryReadTarget, edit: Value) -> Value {
    let revision = &status(app, target)["management"]["revision"];
    request(
        app,
        target,
        json!({"action":"edit", "revision":revision, "edit":edit}),
    )
    .unwrap()
}

fn change(report: &Value, command: Value) -> Value {
    json!({"action":"change","revision":report["management"]["revision"],"command":command})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn automatic_backup_over_real_tcp_requires_a_host_grant_and_never_writes_to_the_client() {
    let dir = tempfile::tempdir().unwrap();
    let host_path = dir.path().join("host.db");
    let client_path = dir.path().join("client.db");
    let first = dir.path().join("first");
    let second = dir.path().join("second");
    std::fs::create_dir(&first).unwrap();
    std::fs::create_dir(&second).unwrap();
    seed_host(&host_path);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let base = format!("http://127.0.0.1:{port}");
    let host = app_state(
        &host_path,
        TrustedLanCompanionRuntime::new(port)
            .with_selected_interface("Backup loopback", "127.0.0.1")
            .with_enabled(true)
            .with_qa_mode(true),
    );
    start_trusted_lan_server_with_bound_listener(host.clone(), listener)
        .await
        .unwrap();
    configure_client(&client_path, &base);
    let client = app_state(
        &client_path,
        TrustedLanCompanionRuntime::new(port).with_qa_mode(true),
    );
    let generation = pair_client_with_host(&client, &client_path, &base).await;
    let server = host.clone();
    tokio::task::spawn_blocking(move || {
        let host_db = FilamentDatabase::open(&host_path).unwrap();
        let local = LibraryReadTarget {
            base_url: None,
            expected_library_id: HOST_LIBRARY_ID.into(),
            target_generation: host_db
                .get_library_sync_page_status()
                .unwrap()
                .target_generation,
        };
        let target = LibraryReadTarget {
            base_url: Some(base),
            expected_library_id: HOST_LIBRARY_ID.into(),
            target_generation: generation,
        };
        let before = client_local_snapshot(&client_path);
        let grant = |allow: bool, device: &Value| {
            edit(
                &server,
                &local,
                json!({"op":"permission","device":device,"allow":allow}),
            )
        };
        let local_view = edit(&server, &local, json!({"op":"add","path":first}));
        let desktop = &local_view["management"]["devices"][0];
        let blocked = status(&client, &target);
        assert!(blocked["management"].is_null());
        assert!(!blocked.to_string().contains("first"));
        assert!(desktop["id"].is_string());
        assert_eq!(blocked["device_code"], desktop["code"]);
        let destination = &local_view["management"]["folders"][0]["id"];
        let start = json!({"op":"enable","destination":destination});
        assert!(request(&client, &target, change(&local_view, start.clone())).is_err());
        assert!(request(
            &client,
            &target,
            json!({"action":"edit", "revision":"x", "edit":{"op":"add","path":second}})
        )
        .is_err());
        assert_eq!(std::fs::read_dir(&first).unwrap().count(), 0);
        grant(true, &desktop["id"]);
        let approved = status(&client, &target);
        assert_eq!(approved["management"]["devices"], json!([]));
        assert_eq!(approved["management"]["enabled"], false);
        assert!(request(
            &client,
            &target,
            change(
                &approved,
                json!({"op":"enable","destination":"../arbitrary"})
            )
        )
        .is_err());
        let enable = change(&approved, start);
        let active = request(&client, &target, enable.clone()).unwrap();
        assert_eq!(active["management"]["enabled"], true);
        assert_eq!(active["management"]["active"], *destination);
        assert!(
            request(&client, &target, enable).is_err(),
            "no stale replay"
        );
        let record = &active["management"]["folders"][0]["copies"][0];
        let id = record["id"].as_str().unwrap();
        assert!(record["available"].as_bool().unwrap());
        assert!(inspect(&client, &target, id, false)
            .unwrap()
            .content
            .is_none());
        let json = inspect(&client, &target, id, true)
            .unwrap()
            .content
            .unwrap();
        assert_eq!(json.len() as u64, record["size"]);
        assert!(json.contains(HOST_SPOOL_ID));
        assert!(!json.contains(CLIENT_DECOY_SPOOL_ID));
        assert!(!json.contains("local_automatic_backup_v1"));
        assert!(!json.contains(desktop["id"].as_str().unwrap()));
        assert!(inspect(&client, &target, "../../host.db", true).is_err());
        let file = std::fs::read_dir(&first)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let mut altered = std::fs::read(&file).unwrap();
        altered[0] ^= 1;
        std::fs::write(&file, &altered).unwrap();
        assert!(inspect(&client, &target, id, true).is_err());
        assert!(inspect(&client, &target, id, false).is_err());
        let copied = request(&client, &target, change(&active, json!({"op":"copy_now"}))).unwrap();
        assert_ne!(copied["management"]["folders"][0]["copies"][0]["id"], *id);
        assert_eq!(
            std::fs::read(file).unwrap(),
            altered,
            "unrecognized bytes preserved"
        );
        let new = edit(&server, &local, json!({"op":"add","path":second}));
        let destination2 = &new["management"]["folders"][1]["id"];
        let select = json!({"op":"enable", "destination":destination2});
        assert!(request(&client, &target, change(&copied, select.clone())).is_err());
        let latest = status(&client, &target);
        let switched = request(&client, &target, change(&latest, select)).unwrap();
        assert_eq!(switched["management"]["active"], *destination2);
        assert_eq!(
            switched["management"]["folders"][1]["copies"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let disable = change(&switched, json!({"op":"disable"}));
        let stale = LibraryReadTarget {
            target_generation: generation + 1,
            ..target.clone()
        };
        assert!(request(&client, &stale, disable.clone()).is_err());
        let shadow = LibraryReadTarget {
            base_url: None,
            ..target.clone()
        };
        assert!(request(&client, &shadow, disable.clone()).is_err());
        assert_eq!(status(&server, &local)["management"]["enabled"], true);
        let off = request(&client, &target, disable).unwrap();
        assert_eq!(off["management"]["enabled"], false);
        let manual = request(&client, &target, change(&off, json!({"op":"copy_now"}))).unwrap();
        assert_eq!(manual["management"]["enabled"], false);
        let latest_id = manual["management"]["folders"][0]["copies"][0]["id"]
            .as_str()
            .unwrap();
        grant(false, &desktop["id"]);
        assert!(inspect(&client, &target, latest_id, true).is_err());
        assert!(request(&client, &target, change(&manual, json!({"op":"copy_now"}))).is_err());
        assert!(status(&client, &target)["management"].is_null());
        assert_eq!(before, client_local_snapshot(&client_path));
        assert!(FilamentDatabase::open(client_path)
            .unwrap()
            .get_setting("local_automatic_backup_v1")
            .unwrap()
            .is_none());
    })
    .await
    .unwrap();
    shutdown_trusted_lan_server(&host).await;
}
