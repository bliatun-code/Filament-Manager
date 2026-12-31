use super::*;
use crate::{
    backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase},
    companion_routes::build_router,
    credential_store::{CredentialKey, SecretValue},
    state::TrustedLanCompanionRuntime,
};
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use tower::ServiceExt;

const PRINTER: &str = "test-printer";
const BINDING: &str = "11111111111111111111111111111111";

#[test]
fn media_requests_fit_on_the_windows_dispatch_stack() {
    fn future_size<Args, F: Future>(_: impl FnOnce(Args) -> F) -> usize {
        size_of::<F>()
    }

    // Dispatch and spawn can each hold several copies before the request is polled.
    for (entry, bytes) in [
        (
            "desktop",
            future_size(|(app, state, id, kind, target)| {
                get_printer_media(app, state, id, kind, target, None, None)
            }),
        ),
        (
            "host",
            future_size(|(state, headers, query)| handle_printer_media(state, headers, query)),
        ),
    ] {
        assert!(
            bytes <= 16 * 1024,
            "{entry} media future uses {bytes} bytes"
        );
    }
}

struct Fixture {
    _dir: tempfile::TempDir,
    path: String,
    db: FilamentDatabase,
    credentials: CredentialStore,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("media.db").to_str().unwrap().to_owned();
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams(PRINTER, "Bambu Lab P1S", "Test printer", 1, 4)
            .unwrap();
        let credentials = CredentialStore::in_memory()
            .scoped_to_profile_id(&db.get_or_create_credential_store_profile_id().unwrap())
            .unwrap();
        credentials
            .set(
                &CredentialKey::bambu_access_code(PRINTER, BINDING).unwrap(),
                &SecretValue::from_utf8("test-code".into()),
            )
            .unwrap();
        let hash = "a".repeat(64);
        let config: BambuLiveIntegrationRow = serde_json::from_value(serde_json::json!({
            "enabled": true, "media_enabled": true, "host": "127.0.0.1", "printer_serial": "SERIAL", "access_code_configured": true, "access_code_binding_id": BINDING,
            "tls_identity": {"trusted_spki_sha256": hash, "trusted_certificate_sha256": hash, "trusted_at": "2026-01-01T00:00:00Z", "observed_spki_sha256": hash, "observed_certificate_sha256": hash, "observed_at": "2026-01-01T00:00:00Z"}
        })).unwrap();
        db.save_bambu_live_integration(PRINTER, &config).unwrap();
        Self {
            _dir: dir,
            path,
            db,
            credentials,
        }
    }

    fn observer(&self) -> PrinterObserver {
        let (authority, credentials, mut entries) =
            capture_bambu_live_poll_batch(&self.path, &self.credentials)
                .unwrap()
                .unwrap();
        PrinterObserver {
            db_path: self.path.clone(),
            credentials,
            authority,
            entry: entries.remove(0),
        }
    }
}

#[tokio::test]
async fn media_http_requires_session_before_serving_any_image() {
    let fixture = Fixture::new();
    let mut settings = fixture.db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let host = fixture.db.save_library_sync_settings(&settings).unwrap();
    let runtime = TrustedLanCompanionRuntime::new(4278)
        .with_selected_interface("Test", "127.0.0.1")
        .with_enabled(true);
    runtime.mark_running();
    let router = build_router(CompanionApiState::new(
        fixture.path,
        runtime,
        fixture.credentials,
    ));
    for kind in [
        "plate",
        "camera",
        "camera&camera_cursor=start",
        "history&run_id=job",
        "usage&run_id=job",
    ] {
        let request = Request::builder()
            .uri(format!(
                "/api/v1/library/printer-media?kind={kind}&printer_id={PRINTER}&library_id={}",
                host.library_id
            ))
            .header("host", "127.0.0.1:4278")
            .body(Body::empty())
            .unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn media_command_refuses_disabled_media_or_an_earlier_library_target() {
    let fixture = Fixture::new();
    let observer = fixture.observer();
    let mut config = observer.entry.config.clone();
    config.media_enabled = false;
    fixture
        .db
        .save_bambu_live_integration(PRINTER, &config)
        .unwrap();
    for kind in [
        MediaKind::Plate,
        MediaKind::Camera,
        MediaKind::History,
        MediaKind::Usage,
    ] {
        let request = |id: String, generation| {
            fetch(
                fixture.path.clone(),
                fixture.credentials.clone(),
                generation,
                MediaQuery {
                    library_id: id,
                    printer_id: PRINTER.into(),
                    kind,
                    run_id: None,
                    camera_cursor: None,
                },
            )
        };
        let id = &observer.authority.library_id;
        let generation = observer.authority.target_generation;
        let disabled = request(id.clone(), generation).await.unwrap();
        assert_eq!(disabled.status, "disabled");
        assert!(disabled.data_url.is_none());
        assert!(request("earlier-library".into(), generation).await.is_err());
        assert!(request(id.clone(), generation + 1).await.is_err());
    }
}

#[test]
fn media_result_is_discarded_if_the_printer_binding_changes_during_a_read() {
    let fixture = Fixture::new();
    let observer = fixture.observer();
    let ready = || observer.with_media_binding(|_, _| Ok(b"picture")).unwrap();
    assert!(ready().is_some());
    let mut config = observer.entry.config.clone();
    config.access_code_binding_id = Some("22222222222222222222222222222222".into());
    fixture
        .db
        .save_bambu_live_integration(PRINTER, &config)
        .unwrap();
    assert!(ready().is_none());
}

#[test]
fn media_results_require_current_trust_and_opt_in_even_if_a_read_began_earlier() {
    let fixture = Fixture::new();
    let observer = fixture.observer();
    let assert_hidden = |config: &BambuLiveIntegrationRow| {
        fixture
            .db
            .save_bambu_live_integration(PRINTER, config)
            .unwrap();
        assert!(observer
            .with_media_binding(|_, _| Ok(b"picture"))
            .unwrap()
            .is_none());
    };
    let mut opt_out = observer.entry.config.clone();
    opt_out.media_enabled = false;
    assert_hidden(&opt_out);

    let mut changed = observer.entry.config.clone();
    changed.tls_identity.as_mut().unwrap().observed_spki_sha256 = "b".repeat(64);
    assert_hidden(&changed);
}

#[tokio::test]
async fn only_local_capture_can_resolve_a_running_plate_against_downloads() {
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipWriter};
    let fixture = Fixture::new();
    let observer = fixture.observer();
    fixture.db.set_project_capture(true).unwrap();
    let downloads = tempfile::tempdir().unwrap();
    let mut png = vec![];
    png::Encoder::new(&mut png, 1, 1)
        .write_header()
        .unwrap()
        .write_image_data(&[77])
        .unwrap();
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("3D/3dmodel.model", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(br#"<model><metadata name="DesignModelId">USacbd1234</metadata><metadata name="DesignProfileId">778899</metadata></model>"#).unwrap();
    zip.start_file(
        "Auxiliaries/.thumbnails/thumbnail_3mf.png",
        SimpleFileOptions::default(),
    )
    .unwrap();
    zip.write_all(&png).unwrap();
    let bytes = zip.finish().unwrap().into_inner();
    std::fs::write(downloads.path().join("original project.3mf"), &bytes).unwrap();
    let design = crate::makerworld_cover::identity(&bytes).unwrap();
    let digest = "a".repeat(64);
    let plate = serde_json::from_value(serde_json::json!({
        "file_name":"Sliced.3mf","content_sha256":digest,"plate_index":1,"weight_g":2.51,
        "objects":[],"filaments":[]
    }))
    .unwrap();
    fixture
        .db
        .archive_project_design(PRINTER, &plate, Some(&[1, 2, 3]), Some(&design))
        .unwrap();
    fixture.db.connection().execute("INSERT INTO printer_live_usage_sessions
        (id,printer_id,session_key,started_at,last_seen_at,status,source,plate_evidence_json)
        VALUES ('active',?1,'1','2026-12-12','2026-12-12','RUNNING','BAMBU_LIVE',json_object('plan',json_object('sha256',?2,'plate',1)))",
        [PRINTER,&digest]).unwrap();
    let request = |local| {
        fetch_from(
            fixture.path.clone(),
            fixture.credentials.clone(),
            observer.authority.target_generation,
            MediaQuery {
                library_id: observer.authority.library_id.clone(),
                printer_id: PRINTER.into(),
                kind: MediaKind::History,
                run_id: Some("active".into()),
                camera_cursor: None,
            },
            local,
        )
    };
    let local = || {
        Some(LocalCapture {
            downloads: Some(downloads.path().to_owned()),
        })
    };
    assert_eq!(request(None).await.unwrap().status, "unavailable");
    let image = request(local()).await.unwrap();
    assert_eq!(image.label.as_deref(), Some("active"));
    assert_eq!(
        image.data_url.as_deref(),
        Some("data:image/png;base64,AQID")
    );
    assert_eq!(image.cover, Some(STANDARD.encode(png)));
    let fallback = request(Some(LocalCapture { downloads: None }))
        .await
        .unwrap();
    assert_eq!(fallback.data_url, image.data_url);
    assert!(fallback.cover.is_none());
    fixture.db.set_project_capture(false).unwrap();
    assert_eq!(request(local()).await.unwrap().status, "unavailable");
}

#[tokio::test]
async fn host_history_serves_only_requested_verified_run_without_printer_or_cache() {
    let fixture = Fixture::new();
    let mut settings = fixture.db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    fixture.db.save_library_sync_settings(&settings).unwrap();
    let observer = fixture.observer();
    let digest = "b".repeat(64);
    fixture.db.set_project_capture(true).unwrap();
    let plate = serde_json::from_value(serde_json::json!({
        "file_name":"Snow.3mf","content_sha256":digest,"plate_index":2,"weight_g":3.5,
        "objects":[{"name":"/private/Snow.stl"}],"filaments":[]
    }))
    .unwrap();
    fixture
        .db
        .archive_project_plate(PRINTER, &plate, Some(&[1, 2, 3]))
        .unwrap();
    fixture.db.connection().execute("INSERT INTO printer_live_usage_sessions
        (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,plate_evidence_json)
        VALUES ('old',?1,'1','','','2026-12-12','COMPLETED',1,json_object('plan',json_object('sha256',?2,'plate',2))),
               ('new',?1,'2','','','2026-12-13','COMPLETED',1,NULL)",[PRINTER,&digest]).unwrap();
    let request = |id: &str| {
        fetch(
            fixture.path.clone(),
            fixture.credentials.clone(),
            observer.authority.target_generation,
            MediaQuery {
                library_id: observer.authority.library_id.clone(),
                printer_id: PRINTER.into(),
                kind: MediaKind::History,
                run_id: Some(id.to_string()),
                camera_cursor: None,
            },
        )
    };
    let saved = request("old").await.unwrap();
    assert_eq!(saved.label.as_deref(), Some("old"));
    assert_eq!(
        saved.data_url.as_deref(),
        Some("data:image/png;base64,AQID")
    );
    assert_eq!(
        saved.plate.unwrap().objects[0].name.as_deref(),
        Some("Snow.stl")
    );
    assert_eq!(request("new").await.unwrap().status, "unavailable");
}

#[test]
fn only_camera_reads_accept_a_bounded_stream_position_and_video_response() {
    let cursor = "00000000000000ff.0000000000000001";
    for input in ["start", cursor] {
        assert!(MediaKind::Camera.allows_cursor(Some(input)));
        assert!(!MediaKind::History.allows_cursor(Some(input)));
        assert!(!MediaKind::Plate.allows_cursor(Some(input)));
    }
    for input in [
        "",
        "START",
        "a.1",
        "start?",
        "0000000000000000.000000000000000g",
        &"1".repeat(1024),
    ] {
        assert!(!MediaKind::Camera.allows_cursor(Some(input)));
    }
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../test_fixtures/bambu_camera_h264.json")).unwrap();
    let mut response: PrinterMedia = serde_json::from_value(serde_json::json!({
        "status":"ready","captured_at":"2026-12-10T11:12:13Z",
        "video":{"width":96,"height":64,"cursor":cursor,"frames":[fixture["frames"][0]]}
    }))
    .unwrap();
    assert!(response.valid_video(MediaKind::Camera, Some("start")));
    assert!(!response.valid_video(MediaKind::History, None));
    response.data_url = Some("data:image/jpeg;base64,/9j/2Q==".into());
    assert!(!response.valid_video(MediaKind::Camera, None));
    response.video = None;
    assert!(!response.valid_video(MediaKind::Camera, Some("start")));
}
