use super::{fake_health, fake_host_state, spawn_fake_host_with, FakeHostResponse};
use crate::backend::database_tables::FULL_BACKUP_TABLES;
use crate::backend::filament_database::FilamentDatabase;
use crate::document_commands::export_validated_backup_blocking;
use crate::library_sync_target_guard::LibraryReadTarget;
use serde_json::{json, Map, Value};

#[test]
fn reviewed_backup_export_validates_legacy_payload_and_rejects_invalid_or_stale_target() {
    let mut tables: Map<String, Value> = FULL_BACKUP_TABLES
        .iter()
        .map(|name| (name.to_string(), json!([])))
        .collect();
    tables.insert(
        "settings".into(),
        json!([{"key":"theme_mode","value":"dark"}]),
    );
    let content = json!({"format":"filament-manager-backup-v1","tables":tables}).to_string();
    let mut responses = Vec::new();
    for body in [&content[..], "{}", &content] {
        responses.push(FakeHostResponse {
            expected_request_prefix: "GET /api/v1/health ",
            status: "200 OK",
            body: fake_health(),
        });
        responses.push(FakeHostResponse {
            expected_request_prefix: "GET /api/v1/backup/full ",
            status: "200 OK",
            body: json!({"content":body}).to_string(),
        });
    }
    let (tx, rx) = std::sync::mpsc::channel::<std::path::PathBuf>();
    let mut reads = 0;
    let (url, server) = spawn_fake_host_with(responses, move |request| {
        if request.starts_with("GET /api/v1/backup/full ") {
            assert!(request.to_ascii_lowercase().contains("\r\ncookie:"));
            reads += 1;
            if reads == 3 {
                let db = FilamentDatabase::open(rx.recv().unwrap()).unwrap();
                let original = db.get_library_sync_settings().unwrap();
                let mut other = original.clone();
                other.library_id = "other".into();
                db.save_library_sync_settings(&other).unwrap();
                db.save_library_sync_settings(&original).unwrap();
            }
        }
    });
    let (state, path) = fake_host_state(&url);
    tx.send(path.clone()).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let generation = db.get_library_sync_page_status().unwrap().target_generation;
    let target = |base_url, target_generation| LibraryReadTarget {
        base_url,
        target_generation,
        expected_library_id: "library-test".into(),
    };
    assert!(export_validated_backup_blocking(&state, target(None, generation)).is_err());
    assert!(
        export_validated_backup_blocking(&state, target(Some(url.clone()), generation + 1))
            .is_err()
    );
    let read = || export_validated_backup_blocking(&state, target(Some(url.clone()), generation));
    let first = read().unwrap();
    assert_eq!(first.content, content);
    assert_eq!(first.validation.total_rows, 1);
    assert!(read().is_err());
    assert!(read().is_err());
    server.join().unwrap();

    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "STANDALONE".into();
    settings.host_base_url = None;
    db.save_library_sync_settings(&settings).unwrap();
    let local = db.get_library_sync_page_status().unwrap();
    let exported = export_validated_backup_blocking(
        &state,
        LibraryReadTarget {
            base_url: None,
            expected_library_id: local.library_id,
            target_generation: local.target_generation,
        },
    )
    .unwrap();
    assert!(exported.validation.total_rows > 1);
    assert_eq!(
        exported.validation.total_rows,
        db.validate_full_backup_json(&exported.content)
            .unwrap()
            .total_rows
    );
    drop(db);
    std::fs::remove_file(path).unwrap();
}
