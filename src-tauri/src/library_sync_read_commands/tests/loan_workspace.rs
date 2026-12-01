use super::{
    fake_health, fake_host_state, spawn_fake_host, spawn_fake_host_with, FakeHostResponse,
};
use crate::backend::filament_database::FilamentDatabase;
use crate::companion_models::LOAN_WORKSPACE_COUNTS;
use crate::loan_workspace_commands::counts_blocking;
use serde_json::json;

#[test]
fn late_loan_snapshots_cannot_repopulate_caches_after_a_b_a() {
    use crate::library_sync_read_commands::fetch_loan_snapshot_blocking;
    for active_only in [false, true] {
        let request = if active_only {
            "GET /api/v1/library/loans?include_returned=false&direction=ALL&limit=2500 "
        } else {
            "GET /api/v1/library/loans?include_returned=true&direction=ALL&limit=2500 "
        };
        let (tx, rx) = std::sync::mpsc::channel::<std::path::PathBuf>();
        let (url, server) = spawn_fake_host_with(
            vec![
                FakeHostResponse {
                    expected_request_prefix: "GET /api/v1/health ",
                    status: "200 OK",
                    body: fake_health(),
                },
                FakeHostResponse {
                    expected_request_prefix: request,
                    status: "200 OK",
                    body: "[]".into(),
                },
            ],
            move |line| {
                if line.starts_with(request) {
                    let db = FilamentDatabase::open(rx.recv().unwrap()).unwrap();
                    let original = db.get_library_sync_settings().unwrap();
                    let mut other = original.clone();
                    other.library_id = "other".into();
                    db.save_library_sync_settings(&other).unwrap();
                    db.save_library_sync_settings(&original).unwrap();
                }
            },
        );
        let (state, path) = fake_host_state(&url);
        let db = FilamentDatabase::open(&path).unwrap();
        let generation = db.get_library_sync_page_status().unwrap().target_generation;
        let read = || {
            fetch_loan_snapshot_blocking(
                &state,
                crate::library_sync_command_support::library_sync_host_input(
                    &url,
                    Some("library-test"),
                ),
                Some(generation),
                active_only,
                2500,
            )
        };
        tx.send(path.clone()).unwrap();
        assert!(read().is_err());
        server.join().unwrap();
        assert!(db.get_library_sync_page_status().unwrap().target_generation > generation);
        assert!(read().err().unwrap().contains("common.invalid_request"));
        let settings = db.get_library_sync_settings().unwrap();
        assert!(settings.cached_loans.is_none());
        assert!(settings.cached_active_loans.is_none());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn loan_workspace_counts_keep_an_offline_copy_and_reject_a_b_a() {
    let mut health: serde_json::Value = serde_json::from_str(&fake_health()).unwrap();
    health["capabilities"] = json!([LOAN_WORKSPACE_COUNTS]);
    let get = "GET /api/v1/library/loan-workspace-counts ";
    let response = |prefix, body: serde_json::Value| FakeHostResponse {
        expected_request_prefix: prefix,
        status: "200 OK",
        body: body.to_string(),
    };
    let totals = json!({"stock":10000,"loans":4,"locations":3,"purchases":0});
    let (tx, rx) = std::sync::mpsc::channel::<Option<std::path::PathBuf>>();
    let (url, server) = spawn_fake_host_with(
        vec![
            response("GET /api/v1/health ", health.clone()),
            response(get, totals.clone()),
            response("GET /api/v1/health ", health),
            response(get, totals),
        ],
        move |request| {
            if request.starts_with(get)
                && let Some(path) = rx.recv().unwrap()
            {
                let db = FilamentDatabase::open(path).unwrap();
                let a = db.get_library_sync_settings().unwrap();
                let mut b = a.clone();
                b.library_id = "other".into();
                db.save_library_sync_settings(&b).unwrap();
                db.save_library_sync_settings(&a).unwrap();
            }
        },
    );
    let (state, path) = fake_host_state(&url);
    let db = FilamentDatabase::open(&path).unwrap();
    let generation = || db.get_library_sync_page_status().unwrap().target_generation;
    let read = |g| {
        counts_blocking(
            &state,
            serde_json::from_value(json!({
                "base_url":url, "expected_library_id":"library-test", "target_generation":g
            }))
            .unwrap(),
        )
    };
    let initial = generation();
    tx.send(None).unwrap();
    let live = read(initial).unwrap();
    assert_eq!(live.stock, Some(10000));
    assert_eq!(db.cached_loan_workspace_counts().unwrap(), live);
    tx.send(Some(path.clone())).unwrap();
    assert!(read(initial)
        .unwrap_err()
        .contains("common.invalid_request"));
    server.join().unwrap();
    assert_ne!(initial, generation());
    assert_eq!(read(generation()).unwrap().stock, None);
    db.save_loan_workspace_counts(&live).unwrap();
    assert_eq!(read(generation()).unwrap(), live);
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn legacy_loan_workspace_shows_only_counts_its_host_can_prove() {
    use crate::backend::statistics::InventoryOverview;
    for (total, expected_loans) in [(3, Some(2)), (4, None)] {
        let overview = InventoryOverview {
            total_spools: total,
            total_owned_spools: 2,
            total_borrowed_in_spools: 1,
            ..Default::default()
        };
        let reply = |expected_request_prefix, body| FakeHostResponse {
            expected_request_prefix,
            status: "200 OK",
            body,
        };
        let (url, server) = spawn_fake_host(vec![
            reply("GET /api/v1/health ", fake_health()),
            reply("GET /api/v1/library/snapshot ", json!({"ok":true,"device_name":"Host","sync_mode":"HOST",
                "library_id":"library-test","captured_at":"now","inventory":overview,"active_loans":1,"printers":0}).to_string()),
            reply("GET /api/v1/library/wishlist?limit=500 ", "[{}]".into()),
        ]);
        let (state, path) = fake_host_state(&url);
        let db = FilamentDatabase::open(&path).unwrap();
        let target = json!({"base_url":url,"expected_library_id":"library-test",
            "target_generation":db.get_library_sync_page_status().unwrap().target_generation});
        let counts = counts_blocking(&state, serde_json::from_value(target).unwrap()).unwrap();
        assert_eq!(
            (
                counts.stock,
                counts.loans,
                counts.locations,
                counts.purchases
            ),
            (Some(total), expected_loans, None, Some(1))
        );
        server.join().unwrap();
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn loan_history_csv_legacy_and_late_responses_remain_scoped_to_the_original_host() {
    use crate::companion_models::{LoanExportDirection, LOAN_HISTORY_CSV};
    use crate::loan_workspace_commands::host_loan_csv;
    let mut health: serde_json::Value = serde_json::from_str(&fake_health()).unwrap();
    health["capabilities"] = json!([LOAN_HISTORY_CSV]);
    let health_get = "GET /api/v1/health ";
    let csv_get = "GET /api/v1/library/loans/export?library_id=library-test&direction=INBOUND ";
    let reply = |prefix, body| FakeHostResponse {
        expected_request_prefix: prefix,
        status: "200 OK",
        body,
    };
    let (tx, rx) = std::sync::mpsc::channel::<Option<std::path::PathBuf>>();
    let (url, server) = spawn_fake_host_with(
        vec![
            reply(health_get, fake_health()),
            reply(health_get, health.to_string()),
            reply(csv_get, json!({"content":"CSV"}).to_string()),
            reply(health_get, health.to_string()),
            reply(csv_get, json!({"content":"obsolete"}).to_string()),
        ],
        move |request| {
            if request.starts_with(csv_get) {
                assert!(request.to_ascii_lowercase().contains("\r\ncookie:"));
                if let Some(path) = rx.recv().unwrap() {
                    let db = FilamentDatabase::open(path).unwrap();
                    let original = db.get_library_sync_settings().unwrap();
                    let mut other = original.clone();
                    other.library_id = "switched".into();
                    db.save_library_sync_settings(&other).unwrap();
                    db.save_library_sync_settings(&original).unwrap();
                }
            }
        },
    );
    let (state, path) = fake_host_state(&url);
    let db = FilamentDatabase::open(&path).unwrap();
    let generation = db.get_library_sync_page_status().unwrap().target_generation;
    let read = || {
        host_loan_csv(
            &state,
            serde_json::from_value(json!({"base_url":url,
        "expected_library_id":"library-test","target_generation":generation}))
            .unwrap(),
            LoanExportDirection::Inbound,
        )
    };
    assert_eq!(read().unwrap(), None);
    tx.send(None).unwrap();
    assert_eq!(read().unwrap().as_deref(), Some("CSV"));
    tx.send(Some(path.clone())).unwrap();
    assert!(read().is_err());
    server.join().unwrap();
    assert!(read().is_err());
    drop(db);
    std::fs::remove_file(path).unwrap();
}
