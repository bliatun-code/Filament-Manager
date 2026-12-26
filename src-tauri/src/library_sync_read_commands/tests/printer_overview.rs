use super::super::fetch_library_sync_printer_overview_blocking;
use super::{fake_health, fake_host_state, spawn_fake_host_with, FakeHostResponse};
use crate::backend::filament_database::{FilamentDatabase, PrinterOverviewRow};
use crate::library_sync_command_support::library_sync_host_input;
use serde_json::json;

fn printers(name: &str) -> Vec<PrinterOverviewRow> {
    serde_json::from_value(json!([{
        "printer": {"id":"printer-1", "name":name, "model":"P1S", "created_at":"", "updated_at":""},
        "usage": {"total_jobs":0, "successful_jobs":0, "failed_jobs":0, "total_used_g":0},
        "slots":[]
    }]))
    .unwrap()
}

#[test]
fn throttled_dashboard_read_preserves_pairing_and_skips_publication() {
    let (url, server) = super::spawn_fake_host(vec![
        FakeHostResponse {
            expected_request_prefix: "GET /api/v1/health ",
            status: "200 OK",
            body: fake_health(),
        },
        FakeHostResponse {
            expected_request_prefix: "GET /api/v1/library/printers ",
            status: "429 Too Many Requests\r\nRetry-After: 3",
            body: r#"{"code":"common.unauthorized","diagnostic_id":"private","retry_after_seconds":45}"#.into(),
        },
    ]);
    let (state, path) = fake_host_state(&url);
    let db = FilamentDatabase::open(&path).unwrap();
    let generation = db.get_library_sync_page_status().unwrap().target_generation;
    let error = fetch_library_sync_printer_overview_blocking(
        &state,
        library_sync_host_input(&url, Some("library-test")),
        Some(generation),
    )
    .unwrap_err();
    server.join().unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&error).unwrap(),
        json!({"code":"common.unavailable","safe_detail":null,"diagnostic_id":null,"retry_after_seconds":3})
    );
    assert!(state.library_sync_auth.current().unwrap().is_some());
    assert!(db
        .get_library_sync_settings()
        .unwrap()
        .cached_printers
        .is_none());
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn delayed_printer_overviews_follow_the_last_successful_publication_for_the_same_pairing() {
    let route = "GET /api/v1/library/printers ";
    for (switch_target, publish, expected) in [
        (false, false, "First"),
        (false, true, "Updated"),
        (true, true, "Updated"),
    ] {
        let (tx, rx) = std::sync::mpsc::channel::<std::path::PathBuf>();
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
                    body: serde_json::to_string(&printers("First")).unwrap(),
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
                    let next = db.begin_printer_request().unwrap();
                    if publish {
                        db.finish_printer_request(printers("Updated"), next)
                            .unwrap();
                    }
                }
            },
        );
        let (state, path) = fake_host_state(&url);
        let db = FilamentDatabase::open(&path).unwrap();
        let generation = db.get_library_sync_page_status().unwrap().target_generation;
        tx.send(path.clone()).unwrap();
        let live = fetch_library_sync_printer_overview_blocking(
            &state,
            library_sync_host_input(&url, Some("library-test")),
            Some(generation),
        );
        server.join().unwrap();
        if switch_target {
            assert!(live.unwrap_err().contains("common.invalid_request"));
        } else {
            assert_eq!(live.unwrap()[0].printer.name, expected);
        }
        let offline = db
            .get_library_sync_settings()
            .unwrap()
            .cached_printers
            .unwrap();
        assert_eq!(offline.rows[0].printer.name, expected);
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}
