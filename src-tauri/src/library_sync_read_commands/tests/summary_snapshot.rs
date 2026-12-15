use super::{fake_health, fake_host_state, spawn_fake_host_with, FakeHostResponse};
use crate::backend::database_library_sync_models::LibrarySyncCachedSnapshotRow;
use crate::backend::filament_database::FilamentDatabase;
use crate::backend::statistics::InventoryOverview;
use crate::library_sync_command_support::library_sync_host_input;
use crate::library_sync_snapshot_commands::fetch_library_sync_snapshot_blocking;
use serde_json::json;

#[test]
fn delayed_summary_returns_the_committed_rows_and_rejects_an_old_pairing() {
    let route = "GET /api/v1/library/snapshot ";
    for switch_target in [false, true] {
        let (tx, rx) = std::sync::mpsc::channel::<std::path::PathBuf>();
        let later = LibrarySyncCachedSnapshotRow {
            client_request: None,
            dashboard_stock: None,
            captured_at: "2026-12-01 12:00:00".into(),
            app_version: None,
            build_number: None,
            library_id: "library-test".into(),
            device_name: "Host".into(),
            sync_mode: "HOST".into(),
            inventory: InventoryOverview::default(),
            total_spools: 0,
            in_use: 0,
            low_stock: 0,
            active_loans: 8,
            printers: 2,
        };
        let mut earlier = json!(later);
        earlier["ok"] = json!(true);
        earlier["active_loans"] = json!(3);
        let (url, server) = spawn_fake_host_with(
            vec![
                FakeHostResponse {
                    expected_request_prefix: "GET /api/v1/health ",
                    status: "200 OK",
                    body: fake_health(),
                },
                FakeHostResponse {
                    expected_request_prefix: route,
                    status: "200 OK",
                    body: earlier.to_string(),
                },
            ],
            move |request| {
                if request.starts_with(route) {
                    let db = FilamentDatabase::open(rx.recv().unwrap()).unwrap();
                    if switch_target {
                        let original = db.get_library_sync_settings().unwrap();
                        let mut replacement = original.clone();
                        replacement.library_id = "other".into();
                        db.save_library_sync_settings(&replacement).unwrap();
                        db.save_library_sync_settings(&original).unwrap();
                    }
                    let next = db.begin_summary_request().unwrap();
                    db.finish_summary_request(later.clone(), false, next)
                        .unwrap();
                }
            },
        );
        let (state, path) = fake_host_state(&url);
        let db = FilamentDatabase::open(&path).unwrap();
        let generation = db.get_library_sync_page_status().unwrap().target_generation;
        tx.send(path.clone()).unwrap();
        let live = fetch_library_sync_snapshot_blocking(
            &state,
            library_sync_host_input(&url, Some("library-test")),
            false,
            Some(generation),
        );
        server.join().unwrap();
        let cached = db
            .get_library_sync_settings()
            .unwrap()
            .cached_snapshot
            .unwrap();
        assert_eq!(cached.active_loans, 8);
        if switch_target {
            assert!(live.unwrap_err().contains("common.invalid_request"));
        } else {
            assert_eq!(live.unwrap(), cached);
        }
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}
