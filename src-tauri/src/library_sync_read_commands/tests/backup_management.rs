use super::{fake_health, fake_host_state, spawn_fake_host_with, FakeHostResponse};
use crate::automatic_backup::transport::{manage, CAPABILITY};
use crate::backend::filament_database::FilamentDatabase;
use crate::library_sync_target_guard::LibraryReadTarget;
use serde_json::{json, Value};

#[test]
fn automatic_backup_client_requires_capability_and_a_matching_receipt_without_replay() {
    let mut capable: Value = serde_json::from_str(&fake_health()).unwrap();
    capable["capabilities"] = json!([CAPABILITY]);
    let health = |body| FakeHostResponse {
        expected_request_prefix: "GET /api/v1/health ",
        status: "200 OK",
        body,
    };
    let wrong = json!({
        "accepted":{"library":"library-test","revision":"before","command":{"op":"copy_now"}},
        "report":{"library":"library-test","device_code":"DEVICE","management":{
            "revision":"after","enabled":true,"failed":false,"active":"disk","folders":[],"devices":[]
        }}
    });
    let mut stale = wrong.clone();
    stale["accepted"]["command"]["op"] = json!("disable");
    stale["report"]["management"]["revision"] = json!("before");
    let mut responses = vec![health(fake_health())];
    for (status, body) in [
        ("200 OK", String::new()),
        ("200 OK", wrong.to_string()),
        ("200 OK", stale.to_string()),
        ("503 Service Unavailable", String::new()),
        ("409 Conflict", String::new()),
    ] {
        responses.push(health(capable.to_string()));
        responses.push(FakeHostResponse {
            expected_request_prefix: "POST /api/v1/library/automatic-backup ",
            status,
            body,
        });
    }
    let (url, server) = spawn_fake_host_with(responses, |request| {
        if request.starts_with("POST ") {
            let headers = request.to_ascii_lowercase();
            assert!(headers.contains("x-csrf-token: csrf"));
            assert!(headers.contains("bfm_trusted_lan_device=device"));
        }
    });
    let (state, path) = fake_host_state(&url);
    let db = FilamentDatabase::open(&path).unwrap();
    let target = LibraryReadTarget {
        base_url: Some(url),
        target_generation: db.get_library_sync_page_status().unwrap().target_generation,
        expected_library_id: "library-test".into(),
    };
    let change = || {
        manage(
            &state,
            &target,
            serde_json::from_value(
                json!({"action":"change","revision":"before","command":{"op":"disable"}}),
            )
            .unwrap(),
        )
        .err()
        .unwrap()
    };
    assert_eq!(change(), "BACKUP_UPGRADE");
    for _ in 0..4 {
        assert_eq!(change(), "BACKUP_UNCONFIRMED");
    }
    assert_eq!(change(), "BACKUP_REJECTED");
    server.join().unwrap();
    assert!(db
        .get_setting("local_automatic_backup_v1")
        .unwrap()
        .is_none());
    drop(db);
    std::fs::remove_file(path).unwrap();
}
