use super::{
    companion_browser_assets, companion_service_instance_name, hash_secret,
    require_companion_session, shutdown_trusted_lan_server, CompanionApiState,
};
use crate::app_services::CompanionService;
use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
use crate::backend::inventory_engine::{
    CreateManualSpoolInput, CreatePrinterInput, InventoryEngine, LendSpoolInput,
};
use crate::bambu_live_observation::{default_offline_state, merge_tray_payload};
use crate::companion_http::{
    CompanionHttpSecurityConfig, COMPANION_CSRF_HEADER, COMPANION_REQUEST_BODY_LIMIT_BYTES,
};
use crate::companion_payload::{build_companion_spool_qr_payload, build_qr_svg};
use crate::companion_routes::{build_router, build_router_for_test};
use crate::companion_session::{COMPANION_SESSION_COOKIE, COMPANION_TRUSTED_LAN_DEVICE_COOKIE};
use crate::credential_store::{CredentialKey, CredentialStore, SecretValue};
use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
use crate::state::{AppState, CompanionRuntimeState, TrustedLanCompanionRuntime};
use axum::body::{to_bytes, Body};
use axum::extract::ConnectInfo;
use axum::http::{header::SET_COOKIE, HeaderMap, Request, StatusCode};
use axum::{middleware, routing::get, Router};
use flate2::read::GzDecoder;
use std::collections::HashMap;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

#[path = "companion_server_lifecycle_tests.rs"]
mod companion_server_lifecycle_tests;

#[path = "project_usage_tests.rs"]
mod project_usage_tests;

#[path = "automatic_backup/http_tests.rs"]
mod automatic_backup_http_tests;

#[path = "companion_borrowed_catalog_create_tests.rs"]
mod companion_borrowed_catalog_create_tests;

#[path = "companion_access_recovery_tests.rs"]
mod companion_access_recovery_tests;
#[path = "companion_catalog_batch_tests.rs"]
mod companion_catalog_batch_tests;
#[path = "companion_catalog_brand_tests.rs"]
mod companion_catalog_brand_tests;
#[path = "companion_catalog_swatch_tests.rs"]
mod companion_catalog_swatch_tests;
#[path = "companion_read_only_tests.rs"]
mod companion_read_only_tests;

#[path = "companion_studio_profile_tests.rs"]
mod companion_studio_profile_tests;

#[path = "companion_wishlist_receipt_retry_tests.rs"]
mod companion_wishlist_receipt_retry_tests;

fn temp_db_path(test_name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "filament-manager-companion-api-{test_name}-{nanos}.db"
    ))
}

fn companion_browser_relative_imports(content: &str) -> Vec<String> {
    let mut imports = Vec::new();
    for (needle, terminator) in [
        ("from \"./", '"'),
        ("from './", '\''),
        ("import(\"./", '"'),
        ("import('./", '\''),
    ] {
        for tail in content.split(needle).skip(1) {
            if let Some(end_index) = tail.find(terminator) {
                let import_path = &tail[..end_index];
                if import_path.ends_with(".js") {
                    imports.push(import_path.to_string());
                }
            }
        }
    }
    imports
}

fn seed_db(db_path: &Path) -> Result<(), String> {
    let db = FilamentDatabase::open(db_path).map_err(|error| error.to_string())?;
    db.apply_schema().map_err(|error| error.to_string())?;
    let engine = InventoryEngine::new(db);
    engine
        .create_manual_spool(CreateManualSpoolInput {
            id: "spool_1".to_string(),
            material: "PLA".to_string(),
            filament_name: "Basic".to_string(),
            color_name: "White".to_string(),
            hex_color: Some("#ffffff".to_string()),
            product_url: None,
            vendor: Some("Manual".to_string()),
            default_weight_g: Some(1000),
            qr_code: Some("qr-1".to_string()),
            status: Some("IN_STOCK".to_string()),
            ownership_type: Some("OWNED".to_string()),
            owner_name: None,
            owner_contact: None,
            ownership_note: None,
            initial_weight_g: Some(1000),
            location: Some("Shelf".to_string()),
        })
        .map_err(|error| error.to_string())?;
    engine
        .create_manual_spool(CreateManualSpoolInput {
            id: "spool_2".to_string(),
            material: "PLA".to_string(),
            filament_name: "Matte".to_string(),
            color_name: "Black".to_string(),
            hex_color: Some("#111111".to_string()),
            product_url: None,
            vendor: Some("Manual".to_string()),
            default_weight_g: Some(1000),
            qr_code: Some("qr-2".to_string()),
            status: Some("IN_STOCK".to_string()),
            ownership_type: Some("OWNED".to_string()),
            owner_name: None,
            owner_contact: None,
            ownership_note: None,
            initial_weight_g: Some(1000),
            location: Some("Shelf".to_string()),
        })
        .map_err(|error| error.to_string())?;
    engine
        .create_printer(CreatePrinterInput {
            id: "printer_1".to_string(),
            model: "Bambu X1C".to_string(),
            name: "Bench Printer".to_string(),
            ams_units: Some(1),
            slots_per_ams: Some(1),
        })
        .map_err(|error| error.to_string())
}

fn seed_acceptable_ams_weight(db_path: &Path) -> Result<String, String> {
    let db = FilamentDatabase::open(db_path).map_err(|error| error.to_string())?;
    db.update_spool_rfid_tag("spool_1", Some("companion-ams-rfid"), None)
        .map_err(|error| error.to_string())?;
    db.assign_spool_to_ams_slot(
        "printer_1",
        "printer_1_ams_1_slot_1",
        Some("spool_1"),
        None,
        None,
        false,
    )
    .map_err(|error| error.to_string())?;
    let observed_at: String = db
        .connection()
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+1 second')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let mut tray = merge_tray_payload(
        None,
        Some(0),
        0,
        &serde_json::json!({
            "id": 0,
            "tray_uuid": "companion-ams-rfid",
            "tag_uid": "companion-ams-rfid",
            "tray_weight": "1000",
            "remain": 30
        }),
        &observed_at,
        Some(true),
    );
    tray.matched_inventory_spool_id = Some("spool_1".to_string());
    tray.matched_inventory_mode = Some("exact_rfid".to_string());
    tray.match_status = Some("clear_match".to_string());
    let mut observed = default_offline_state();
    observed.online = true;
    observed.mqtt_connected = true;
    observed.last_seen_at = Some(observed_at.clone());
    observed.trays = vec![tray];
    db.save_bambu_live_integration(
        "printer_1",
        &BambuLiveIntegrationRow {
            enabled: true,
            media_enabled: false,
            host: Some("192.168.1.10".to_string()),
            access_code: None,
            access_code_configured: true,
            access_code_binding_id: Some("companion-test-binding".to_string()),
            access_code_stale_binding_ids: Vec::new(),
            printer_serial: Some("COMPANION-AMS-SERIAL".to_string()),
            last_error: None,
            tls_identity: None,
            observed_state: Some(observed),
        },
    )
    .map_err(|error| error.to_string())?;
    Ok(observed_at)
}

fn trusted_lan_runtime_for_address(address: &str) -> TrustedLanCompanionRuntime {
    let runtime = TrustedLanCompanionRuntime::new(4278)
        .with_selected_interface("Test interface", address)
        .with_enabled(true);
    runtime.mark_running();
    runtime
}

#[tokio::test]
async fn trusted_lan_shutdown_signals_and_removes_the_server_handle() {
    let runtime = trusted_lan_runtime_for_address("127.0.0.1");
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel();
    let (observed_tx, observed_rx) = tokio::sync::oneshot::channel();
    let server_task = tauri::async_runtime::spawn(async move {
        let _ = shutdown_rx.await;
        let _ = observed_tx.send(());
    });
    runtime.install_server_handle(shutdown_tx, server_task);
    let state = AppState {
        db_path: "unused-shutdown-test.db".to_string(),
        companion: CompanionRuntimeState::new(runtime),
        credentials: CredentialStore::in_memory(),
        library_sync_auth: LibrarySyncRuntimeAuth::new(),
    };

    shutdown_trusted_lan_server(&state).await;

    tokio::time::timeout(std::time::Duration::from_secs(1), observed_rx)
        .await
        .expect("the server should observe shutdown promptly")
        .expect("the shutdown observation channel should stay open");
    assert!(state.companion.trusted_lan.shutting_down());
    assert!(!state.companion.trusted_lan.snapshot().running);
    assert!(state.companion.trusted_lan.take_server_handle().is_none());
}

#[test]
fn companion_service_instance_name_is_unique_without_exposing_the_library_id() {
    assert_eq!(
        companion_service_instance_name("fm-7k3m9pwx.local"),
        "Filament Manager 7k3m9pwx"
    );
}

fn test_state(db_path: &Path) -> CompanionApiState {
    CompanionApiState::new(
        db_path.to_string_lossy().to_string(),
        trusted_lan_runtime_for_address("127.0.0.1"),
        CredentialStore::in_memory(),
    )
}

fn stable_name_test_state(db_path: &Path) -> CompanionApiState {
    let runtime =
        trusted_lan_runtime_for_address("127.0.0.1").with_advertised_hostname("fm-7k3m9pwx.local");
    runtime.mark_local_name_running();
    CompanionApiState::new(
        db_path.to_string_lossy().to_string(),
        runtime,
        CredentialStore::in_memory(),
    )
}

fn qa_test_state(db_path: &Path) -> CompanionApiState {
    CompanionApiState::new(
        db_path.to_string_lossy().to_string(),
        trusted_lan_runtime_for_address("127.0.0.1").with_qa_mode(true),
        CredentialStore::in_memory(),
    )
}

fn trusted_lan_test_state(db_path: &Path) -> CompanionApiState {
    CompanionApiState::new(
        db_path.to_string_lossy().to_string(),
        trusted_lan_runtime_for_address("192.168.1.50"),
        CredentialStore::in_memory(),
    )
}

fn extract_cookie_value(set_cookie: &str) -> Result<String, String> {
    let cookie_pair = set_cookie
        .split(';')
        .next()
        .ok_or_else(|| "missing cookie pair".to_string())?;
    let (_, value) = cookie_pair
        .split_once('=')
        .ok_or_else(|| "missing cookie value".to_string())?;
    Ok(value.to_string())
}

fn extract_named_cookie(headers: &HeaderMap, cookie_name: &str) -> Result<String, String> {
    for header_value in headers.get_all(SET_COOKIE).iter() {
        let set_cookie = header_value
            .to_str()
            .map_err(|error| format!("invalid Set-Cookie header: {error}"))?;
        let cookie_pair = set_cookie
            .split(';')
            .next()
            .ok_or_else(|| "missing cookie pair".to_string())?;
        let (name, _) = cookie_pair
            .split_once('=')
            .ok_or_else(|| "missing cookie value".to_string())?;
        if name == cookie_name {
            return extract_cookie_value(set_cookie);
        }
    }

    Err(format!("missing {cookie_name} cookie"))
}

fn assert_no_store(headers: &HeaderMap) {
    let cache_control = headers
        .get(axum::http::header::CACHE_CONTROL)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(
        cache_control.contains("no-store"),
        "expected no-store, got {cache_control:?}"
    );
    assert_eq!(
        headers
            .get(axum::http::header::PRAGMA)
            .and_then(|value| value.to_str().ok()),
        Some("no-cache")
    );
}

fn assert_security_headers(headers: &HeaderMap) {
    let csp = headers
        .get(axum::http::header::CONTENT_SECURITY_POLICY)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(csp.contains("default-src 'self'"), "unexpected CSP: {csp}");
    assert!(csp.contains("script-src 'self'"), "unexpected CSP: {csp}");
    assert!(
        !csp.contains("script-src 'self' 'unsafe-inline'"),
        "inline scripts must remain blocked: {csp}"
    );
    assert!(
        csp.contains("style-src 'self' 'unsafe-inline'"),
        "dynamic swatch styles must remain supported: {csp}"
    );
    assert!(
        csp.contains("frame-ancestors 'none'"),
        "unexpected CSP: {csp}"
    );
    assert_eq!(
        headers
            .get(axum::http::header::X_CONTENT_TYPE_OPTIONS)
            .and_then(|value| value.to_str().ok()),
        Some("nosniff")
    );
    assert_eq!(
        headers
            .get(axum::http::header::X_FRAME_OPTIONS)
            .and_then(|value| value.to_str().ok()),
        Some("DENY")
    );
    assert_eq!(
        headers
            .get(axum::http::header::REFERRER_POLICY)
            .and_then(|value| value.to_str().ok()),
        Some("no-referrer")
    );
    assert_eq!(
        headers
            .get("cross-origin-resource-policy")
            .and_then(|value| value.to_str().ok()),
        Some("same-origin")
    );
    assert!(headers.get("permissions-policy").is_some());
}

struct AuthenticatedTestSession {
    session_cookie: String,
    csrf_token: String,
}

async fn pair_test_session(
    router: &axum::Router,
    db_path: &Path,
) -> Result<AuthenticatedTestSession, String> {
    pair_test_device(router, db_path).await.map(|pair| pair.0)
}

async fn pair_test_device(
    router: &axum::Router,
    db_path: &Path,
) -> Result<(AuthenticatedTestSession, String), String> {
    let db = FilamentDatabase::open(db_path).map_err(|error| error.to_string())?;
    let pairing_token = format!("pairing-{}", crate::companion_session::random_hex_token(16));
    db.create_trusted_lan_pairing(Some("Test Browser"), &hash_secret(&pairing_token), 600)
        .map_err(|error| error.to_string())?;

    let pair = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/pair")
                .header("content-type", "application/json")
                .header("host", "127.0.0.1:4278")
                .header("origin", "http://127.0.0.1:4278")
                .body(Body::from(format!(
                    r#"{{"pairing_token":"{pairing_token}"}}"#
                )))
                .map_err(|error| error.to_string())?,
        )
        .await
        .expect("the Companion router is infallible");
    assert_eq!(pair.status(), StatusCode::OK);
    assert_no_store(pair.headers());

    let session_cookie = extract_named_cookie(pair.headers(), COMPANION_SESSION_COOKIE)?;
    let device_cookie = extract_named_cookie(pair.headers(), COMPANION_TRUSTED_LAN_DEVICE_COOKIE)?;
    let pair_body = to_bytes(pair.into_body(), usize::MAX)
        .await
        .map_err(|error| error.to_string())?;
    let pair_body_text =
        String::from_utf8(pair_body.to_vec()).map_err(|error| error.to_string())?;
    let csrf_token = extract_csrf_token(&pair_body_text)?;

    Ok((
        AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        },
        device_cookie,
    ))
}

fn extract_csrf_token(body_text: &str) -> Result<String, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    parsed
        .get("csrf_token")
        .and_then(|value| value.as_str())
        .map(|value| value.to_string())
        .ok_or_else(|| "missing csrf_token".to_string())
}

fn extract_first_slot_id(body_text: &str) -> Result<String, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    parsed
        .get(0)
        .and_then(|printer| printer.get("slots"))
        .and_then(|slots| slots.get(0))
        .and_then(|slot| slot.get("slot_id"))
        .and_then(|value| value.as_str())
        .map(|value| value.to_string())
        .ok_or_else(|| "missing slot_id".to_string())
}

fn extract_loan_id(body_text: &str) -> Result<String, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    parsed
        .get("loan")
        .and_then(|loan| loan.get("id"))
        .and_then(|value| value.as_str())
        .map(|value| value.to_string())
        .ok_or_else(|| "missing loan.id".to_string())
}

fn extract_active_loan_id_from_spool_detail(body_text: &str) -> Result<Option<String>, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    Ok(parsed
        .get("active_loan")
        .and_then(|loan| loan.get("loan"))
        .and_then(|loan| loan.get("id"))
        .and_then(|value| value.as_str())
        .map(|value| value.to_string()))
}

fn extract_active_loan_ids(body_text: &str) -> Result<Vec<String>, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    let rows = parsed
        .as_array()
        .ok_or_else(|| "active loans response was not an array".to_string())?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            row.get("loan")
                .and_then(|loan| loan.get("id"))
                .and_then(|value| value.as_str())
                .map(|value| value.to_string())
        })
        .collect())
}

fn extract_loan_statuses(body_text: &str) -> Result<Vec<String>, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    let rows = parsed
        .as_array()
        .ok_or_else(|| "loan response was not an array".to_string())?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            row.get("loan")
                .and_then(|loan| loan.get("loan_status"))
                .and_then(|value| value.as_str())
                .map(|value| value.to_string())
        })
        .collect())
}

fn extract_loan_directions(body_text: &str) -> Result<Vec<String>, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    let rows = parsed
        .as_array()
        .ok_or_else(|| "loan response was not an array".to_string())?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            row.get("loan")
                .and_then(|loan| loan.get("loan_direction"))
                .and_then(|value| value.as_str())
                .map(|value| value.to_string())
        })
        .collect())
}

fn extract_spool_id(body_text: &str) -> Result<String, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    parsed
        .get("spool_id")
        .and_then(|value| value.as_str())
        .map(|value| value.to_string())
        .ok_or_else(|| "missing spool_id".to_string())
}

fn extract_wishlist_item_id(body_text: &str, filament_name: &str) -> Result<String, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(body_text).map_err(|error| error.to_string())?;
    let rows = parsed
        .as_array()
        .ok_or_else(|| "wishlist response was not an array".to_string())?;
    rows.iter()
        .find(|row| {
            row.get("filament_name")
                .and_then(|value| value.as_str())
                .map(|value| value == filament_name)
                .unwrap_or(false)
        })
        .and_then(|row| row.get("id"))
        .and_then(|value| value.as_str())
        .map(|value| value.to_string())
        .ok_or_else(|| "missing wishlist item id".to_string())
}

#[tokio::test]
async fn companion_http_applies_security_headers_to_successes_and_errors() {
    let db_path = temp_db_path("security-headers");
    let router = build_router(test_state(&db_path));

    let shell = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/companion")
                .header("host", "127.0.0.1:4278")
                .body(Body::empty())
                .expect("build shell request"),
        )
        .await
        .expect("serve companion shell");
    assert_eq!(shell.status(), StatusCode::OK);
    assert_security_headers(shell.headers());

    let rejected_host = router
        .oneshot(
            Request::builder()
                .uri("/companion")
                .header("host", "attacker.invalid:4278")
                .body(Body::empty())
                .expect("build rejected host request"),
        )
        .await
        .expect("reject companion host");
    assert_eq!(rejected_host.status(), StatusCode::FORBIDDEN);
    assert_security_headers(rejected_host.headers());
    assert_no_store(rejected_host.headers());
}

#[tokio::test]
async fn companion_http_rejects_request_bodies_above_the_explicit_limit() {
    let db_path = temp_db_path("body-limit");
    let router = build_router(test_state(&db_path));
    let oversized_body = vec![b' '; COMPANION_REQUEST_BODY_LIMIT_BYTES + 1];

    let response = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/pair")
                .header("content-type", "application/json")
                .header("host", "127.0.0.1:4278")
                .header("origin", "http://127.0.0.1:4278")
                .body(Body::from(oversized_body))
                .expect("build oversized request"),
        )
        .await
        .expect("reject oversized request");
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_security_headers(response.headers());
    assert_no_store(response.headers());
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("read body-limit response");
    assert!(String::from_utf8_lossy(&body).contains("\"code\":\"common.invalid_request\""));
}

#[tokio::test]
async fn companion_http_rate_limits_each_tcp_peer_independently() {
    let db_path = temp_db_path("rate-limit");
    let security_config = CompanionHttpSecurityConfig::for_test(
        COMPANION_REQUEST_BODY_LIMIT_BYTES,
        Duration::from_secs(1),
        Duration::from_secs(60),
        2,
        10,
    );
    let router = build_router_for_test(test_state(&db_path), security_config);
    let first_peer = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)), 51000);
    let second_peer = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 11)), 51001);

    for expected_status in [
        StatusCode::OK,
        StatusCode::OK,
        StatusCode::TOO_MANY_REQUESTS,
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion")
                    .header("host", "127.0.0.1:4278")
                    .extension(ConnectInfo(first_peer))
                    .body(Body::empty())
                    .expect("build rate-limit request"),
            )
            .await
            .expect("serve rate-limit request");
        assert_eq!(response.status(), expected_status);
        if expected_status == StatusCode::TOO_MANY_REQUESTS {
            assert!(response
                .headers()
                .get(axum::http::header::RETRY_AFTER)
                .is_some());
            assert_security_headers(response.headers());
            assert_no_store(response.headers());
        }
    }

    let other_peer = router
        .oneshot(
            Request::builder()
                .uri("/companion")
                .header("host", "127.0.0.1:4278")
                .extension(ConnectInfo(second_peer))
                .body(Body::empty())
                .expect("build second-peer request"),
        )
        .await
        .expect("serve second-peer request");
    assert_eq!(other_peer.status(), StatusCode::OK);
}

/// Every file one page load fetches: the shell's own references and the whole
/// static module graph, which the browser must have before anything runs.
fn companion_page_load_assets() -> Vec<String> {
    let served: HashMap<&str, _> = companion_browser_assets().collect();
    let mut pending: Vec<String> = crate::companion_assets::COMPANION_BROWSER_HTML
        .split("\"/companion/")
        .skip(1)
        .filter_map(|tail| tail.split('"').next())
        .map(str::to_string)
        .collect();
    let mut assets = Vec::new();
    while let Some(asset) = pending.pop() {
        if assets.contains(&asset) {
            continue;
        }
        if let Some(module) = served
            .get(asset.as_str())
            .filter(|_| asset.ends_with(".js"))
        {
            pending.extend(companion_browser_relative_imports(module.content));
        }
        assets.push(asset);
    }
    assets
}

async fn get_from_peer(router: &Router, uri: &str, peer: SocketAddr) -> axum::response::Response {
    router
        .clone()
        .oneshot(
            Request::builder()
                .uri(uri)
                .header("host", "127.0.0.1:4278")
                .extension(ConnectInfo(peer))
                .body(Body::empty())
                .expect("build peer request"),
        )
        .await
        .expect("the Companion router is infallible")
}

#[tokio::test]
async fn companion_http_serves_every_module_across_quick_page_reloads() {
    let db_path = temp_db_path("page-reloads");
    let router = build_router(test_state(&db_path));
    let peer = SocketAddr::from(([192, 0, 2, 1], 51003));
    let assets = companion_page_load_assets();
    assert!(assets.iter().any(|asset| asset == "message_format.js"));

    for reload in 1..=12 {
        let shell = get_from_peer(&router, "/companion", peer).await;
        assert_eq!(shell.status(), StatusCode::OK, "shell, load {reload}");
        for asset in &assets {
            let response = get_from_peer(&router, &format!("/companion/{asset}"), peer).await;
            assert_eq!(
                response.status(),
                StatusCode::OK,
                "{asset}, load {reload} of {} files",
                assets.len()
            );
        }
    }
}

#[tokio::test]
async fn companion_http_bounds_asset_reads_without_spending_the_library_budget() {
    let db_path = temp_db_path("asset-budget");
    seed_db(&db_path).unwrap();
    let config = CompanionHttpSecurityConfig::for_test(
        COMPANION_REQUEST_BODY_LIMIT_BYTES,
        Duration::from_secs(5),
        Duration::from_secs(60),
        2,
        1,
    );
    let router = build_router_for_test(test_state(&db_path), config);
    let peer = SocketAddr::from(([192, 0, 2, 1], 51004));
    for (uri, expected) in [
        ("/companion/app.js", StatusCode::OK),
        ("/companion/icon-dark.png", StatusCode::OK),
        ("/companion/app.css", StatusCode::TOO_MANY_REQUESTS),
        // The load-failure script and unknown names spend the ordinary budget.
        ("/companion/companion_load_fallback.js", StatusCode::OK),
        ("/companion/missing.js", StatusCode::NOT_FOUND),
        ("/companion", StatusCode::TOO_MANY_REQUESTS),
        ("/api/v1/auth/session", StatusCode::TOO_MANY_REQUESTS),
        ("/api/v1/health", StatusCode::OK),
    ] {
        let response = get_from_peer(&router, uri, peer).await;
        assert_eq!(response.status(), expected, "{uri}");
        if expected == StatusCode::TOO_MANY_REQUESTS {
            assert!(response
                .headers()
                .get(axum::http::header::RETRY_AFTER)
                .is_some());
            assert_security_headers(response.headers());
            assert_no_store(response.headers());
        }
    }

    let other_peer = SocketAddr::from(([192, 0, 2, 2], 51004));
    let response = get_from_peer(&router, "/companion/app.css", other_peer).await;
    assert_eq!(response.status(), StatusCode::OK);
    let _ = std::fs::remove_file(db_path);
}

#[tokio::test]
async fn companion_http_isolates_camera_reads_without_bypassing_pairing_or_health_limits() {
    let db_path = temp_db_path("camera-budget");
    seed_db(&db_path).unwrap();
    let config = CompanionHttpSecurityConfig::for_test(
        COMPANION_REQUEST_BODY_LIMIT_BYTES,
        Duration::from_secs(5),
        Duration::from_secs(60),
        1,
        1,
    );
    let router = build_router_for_test(test_state(&db_path), config);
    let peer = SocketAddr::from(([192, 0, 2, 1], 51002));
    let camera = "/api/v1/library/printer-media?kind=camera&library_id=test&printer_id=a";
    for (uri, expected) in [
        (camera, StatusCode::UNAUTHORIZED),
        ("/api/v1/library/printer-media?printer_id=b&library_id=test&kind=%63amera&camera_cursor=start", StatusCode::TOO_MANY_REQUESTS),
        ("/api/v1/health", StatusCode::OK),
        ("/api/v1/health", StatusCode::TOO_MANY_REQUESTS),
        ("/api/v1/library/printer-media?printer_id=a&library_id=test&kind=plate&run_id=kind=camera", StatusCode::UNAUTHORIZED),
        ("/companion", StatusCode::TOO_MANY_REQUESTS),
        (camera, StatusCode::TOO_MANY_REQUESTS),
    ] {
        let response = router.clone().oneshot(
            Request::builder()
                .uri(uri)
                .header("host", "127.0.0.1:4278")
                .extension(ConnectInfo(peer))
                .body(Body::empty())
                .unwrap(),
        ).await.unwrap();
        assert_eq!(response.status(), expected, "{uri}");
        if expected == StatusCode::TOO_MANY_REQUESTS {
            assert!(response.headers()[axum::http::header::RETRY_AFTER].to_str().unwrap().parse::<u64>().unwrap() > 0);
            assert_security_headers(response.headers());
            assert_no_store(response.headers());
        }
    }
    let _ = std::fs::remove_file(db_path);
}

#[tokio::test]
async fn companion_http_applies_a_stricter_limit_to_authentication_attempts() {
    let db_path = temp_db_path("auth-rate-limit");
    let security_config = CompanionHttpSecurityConfig::for_test(
        COMPANION_REQUEST_BODY_LIMIT_BYTES,
        Duration::from_secs(1),
        Duration::from_secs(60),
        10,
        1,
    );
    let router = build_router_for_test(test_state(&db_path), security_config);
    let peer = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 12)), 51002);

    let first_attempt = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/pair")
                .header("content-type", "application/json")
                .header("host", "127.0.0.1:4278")
                .header("origin", "http://127.0.0.1:4278")
                .extension(ConnectInfo(peer))
                .body(Body::from(r#"{"pairing_token":""}"#))
                .expect("build first auth request"),
        )
        .await
        .expect("serve first auth request");
    assert_eq!(first_attempt.status(), StatusCode::BAD_REQUEST);

    let limited_attempt = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/pair")
                .header("content-type", "application/json")
                .header("host", "127.0.0.1:4278")
                .header("origin", "http://127.0.0.1:4278")
                .extension(ConnectInfo(peer))
                .body(Body::from(r#"{"pairing_token":""}"#))
                .expect("build limited auth request"),
        )
        .await
        .expect("rate limit auth request");
    assert_eq!(limited_attempt.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn companion_http_times_out_slow_requests_with_the_api_error_contract() {
    let db_path = temp_db_path("request-timeout");
    let result = async {
        seed_db(&db_path)?;
        let state = qa_test_state(&db_path);
        let pairing_router = build_router(state.clone());
        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&pairing_router, &db_path).await?;
        let security_config = CompanionHttpSecurityConfig::for_test(
            COMPANION_REQUEST_BODY_LIMIT_BYTES,
            Duration::from_millis(10),
            Duration::from_secs(60),
            100,
            10,
        );
        let timeout_router = build_router_for_test(state, security_config);

        let response = timeout_router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1?history_limit=4&usage_limit=4")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header("x-companion-qa-delay-ms", "40")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(response.status(), StatusCode::REQUEST_TIMEOUT);
        assert_security_headers(response.headers());
        assert_no_store(response.headers());
        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        assert!(String::from_utf8_lossy(&body).contains("\"code\":\"common.unavailable\""));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_http_times_out_slow_requests_with_the_api_error_contract: {message}");
    }
}

#[tokio::test]
async fn companion_api_pairs_session_and_requires_csrf_for_writes() {
    let db_path = temp_db_path("paired-session");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let unauthorized = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let authorized_read = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(authorized_read.status(), StatusCode::OK);

        let initial_history = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans?include_returned=true")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(initial_history.status(), StatusCode::OK);
        let initial_history_body = to_bytes(initial_history.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let initial_history_text =
            String::from_utf8(initial_history_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(extract_loan_statuses(&initial_history_text)?.is_empty());

        let printer_overview = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/printers/overview")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(printer_overview.status(), StatusCode::OK);
        let printer_body = to_bytes(printer_overview.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let printer_text =
            String::from_utf8(printer_body.to_vec()).map_err(|error| error.to_string())?;
        let slot_id = extract_first_slot_id(&printer_text)?;

        let active_loans_before_lend = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans/active")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(active_loans_before_lend.status(), StatusCode::OK);
        let active_loans_before_lend_body =
            to_bytes(active_loans_before_lend.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?;
        let active_loans_before_lend_text =
            String::from_utf8(active_loans_before_lend_body.to_vec())
                .map_err(|error| error.to_string())?;
        assert!(extract_active_loan_ids(&active_loans_before_lend_text)?.is_empty());

        let forbidden_write = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/weight")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::from(r#"{"grams":740}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(forbidden_write.status(), StatusCode::FORBIDDEN);

        let successful_write = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/weight")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"grams":740}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(successful_write.status(), StatusCode::OK);

        let assign_slot = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/printers/printer_1/slots/{slot_id}/assignment"
                    ))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"spool_id":"spool_1"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(assign_slot.status(), StatusCode::OK);

        let replace_slot = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/printers/printer_1/slots/{slot_id}/assignment"
                    ))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"spool_id":"spool_2"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(replace_slot.status(), StatusCode::BAD_REQUEST);

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"remaining_g\":740"));
        assert!(detail_text.contains("\"status\":\"ASSIGNED\""));

        let clear_slot = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/printers/printer_1/slots/{slot_id}/assignment"
                    ))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"spool_id":null}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(clear_slot.status(), StatusCode::OK);

        let invalid_lend_date = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/lend")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"borrower_name":"Alice","grams_out":690,"expected_return_at":"2026-02-29"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(invalid_lend_date.status(), StatusCode::BAD_REQUEST);
        let invalid_lend_date_body = to_bytes(invalid_lend_date.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let invalid_lend_date_json: serde_json::Value =
            serde_json::from_slice(&invalid_lend_date_body).map_err(|error| error.to_string())?;
        assert_eq!(
            invalid_lend_date_json.get("code").and_then(|value| value.as_str()),
            Some("loans.expected_return_invalid")
        );

        let lend_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/lend")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"borrower_name":"Alice","counterparty_contact":"alice@example.test","grams_out":690,"note":"Prototype batch","expected_return_at":"2026-09-05"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(lend_spool.status(), StatusCode::OK);

        let lend_body = to_bytes(lend_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let lend_text = String::from_utf8(lend_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(lend_text.contains("\"message\":\"Spool loan created\""));
        assert!(lend_text.contains("\"borrower_name\":\"Alice\""));
        assert!(lend_text.contains("\"counterparty_contact\":\"alice@example.test\""));
        assert!(lend_text.contains("\"grams_out\":690"));
        assert!(lend_text.contains("\"expected_return_at\":\"2026-09-05\""));
        let loan_id = extract_loan_id(&lend_text)?;

        let active_loans_after_lend = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans/active")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(active_loans_after_lend.status(), StatusCode::OK);
        let active_loans_after_lend_body =
            to_bytes(active_loans_after_lend.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?;
        let active_loans_after_lend_text = String::from_utf8(active_loans_after_lend_body.to_vec())
            .map_err(|error| error.to_string())?;
        assert_eq!(
            extract_active_loan_ids(&active_loans_after_lend_text)?,
            vec![loan_id.clone()]
        );
        assert!(active_loans_after_lend_text
            .contains("\"counterparty_contact\":\"alice@example.test\""));
        assert!(active_loans_after_lend_text
            .contains("\"expected_return_at\":\"2026-09-05\""));

        let history_after_lend = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans?include_returned=true")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(history_after_lend.status(), StatusCode::OK);
        let history_after_lend_body = to_bytes(history_after_lend.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let history_after_lend_text = String::from_utf8(history_after_lend_body.to_vec())
            .map_err(|error| error.to_string())?;
        assert_eq!(
            extract_loan_statuses(&history_after_lend_text)?,
            vec!["ACTIVE".to_string()]
        );
        assert!(history_after_lend_text
            .contains("\"counterparty_contact\":\"alice@example.test\""));
        assert!(history_after_lend_text
            .contains("\"expected_return_at\":\"2026-09-05\""));

        let borrowed_detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(borrowed_detail.status(), StatusCode::OK);
        let borrowed_detail_body = to_bytes(borrowed_detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let borrowed_detail_text =
            String::from_utf8(borrowed_detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(borrowed_detail_text.contains("\"status\":\"BORROWED\""));
        assert_eq!(
            extract_active_loan_id_from_spool_detail(&borrowed_detail_text)?,
            Some(loan_id.clone())
        );

        let return_loan = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/loans/{loan_id}/return"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"returned_grams":660,"note":"Returned after prototype"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(return_loan.status(), StatusCode::OK);
        let return_body = to_bytes(return_loan.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let return_text =
            String::from_utf8(return_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(return_text.contains("\"message\":\"Spool loan returned\""));
        assert!(return_text.contains("\"returned_grams\":660"));

        let repeated_return = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/loans/{loan_id}/return"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"returned_grams":660,"note":"Returned after prototype"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(repeated_return.status(), StatusCode::OK);

        let conflicting_return = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/loans/{loan_id}/return"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"returned_grams":659,"note":"Returned after prototype"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(conflicting_return.status(), StatusCode::BAD_REQUEST);
        let conflicting_return_body = to_bytes(conflicting_return.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let conflicting_return_json: serde_json::Value =
            serde_json::from_slice(&conflicting_return_body).map_err(|error| error.to_string())?;
        assert_eq!(
            conflicting_return_json
                .get("code")
                .and_then(|value| value.as_str()),
            Some("loans.already_returned")
        );

        let returned_detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(returned_detail.status(), StatusCode::OK);
        let returned_detail_body = to_bytes(returned_detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let returned_detail_text =
            String::from_utf8(returned_detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(returned_detail_text.contains("\"status\":\"IN_STOCK\""));
        assert!(returned_detail_text.contains("\"remaining_g\":660"));
        assert_eq!(
            extract_active_loan_id_from_spool_detail(&returned_detail_text)?,
            None
        );

        let active_loans_after_return = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans/active")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(active_loans_after_return.status(), StatusCode::OK);
        let active_loans_after_return_body =
            to_bytes(active_loans_after_return.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?;
        let active_loans_after_return_text =
            String::from_utf8(active_loans_after_return_body.to_vec())
                .map_err(|error| error.to_string())?;
        assert!(extract_active_loan_ids(&active_loans_after_return_text)?.is_empty());

        let history_after_return = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans?include_returned=true")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(history_after_return.status(), StatusCode::OK);
        let history_after_return_body = to_bytes(history_after_return.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let history_after_return_text = String::from_utf8(history_after_return_body.to_vec())
            .map_err(|error| error.to_string())?;
        assert_eq!(
            extract_loan_statuses(&history_after_return_text)?,
            vec!["RETURNED".to_string()]
        );
        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        assert_eq!(
            service
                .list_spool_history("spool_1", 100)
                .map_err(|error| error.to_string())?
                .into_iter()
                .filter(|row| row.event_type == "LOAN_RETURNED")
                .count(),
            1
        );

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_pairs_session_and_requires_csrf_for_writes failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_printer_slot_operation_places_links_and_clears_without_weights() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("weightless.db");
    seed_db(&path).unwrap();
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();
    let slot = "printer_1_ams_1_slot_1";
    let db = FilamentDatabase::open(&path).unwrap();
    db.connection().execute("UPDATE filament_master_list SET vendor='eSUN' WHERE id IN (SELECT master_id FROM filament_spools)",[]).unwrap();
    db.connection()
        .execute(
            "UPDATE filament_spools SET current_weight_g=574,remaining_g=574 WHERE id='spool_1'",
            [],
        )
        .unwrap();
    db.connection()
        .execute(
            "UPDATE filament_spools SET current_weight_g=NULL,remaining_g=NULL WHERE id='spool_2'",
            [],
        )
        .unwrap();
    let counts = || {
        db.connection()
            .query_row(
                "SELECT (SELECT count(*) FROM print_jobs),(SELECT count(*) FROM weight_readings)",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .unwrap()
    };
    let before = counts();
    for (from, to) in [
        (None, Some("spool_1")),
        (Some("spool_1"), Some("spool_2")),
        (Some("spool_2"), None),
    ] {
        let body = serde_json::json!({"expected_current_spool_id":from,"target_spool_id":to});
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/printers/printer_1/slots/{slot}/operation"))
            .header("content-type", "application/json")
            .header("host", "127.0.0.1:4278")
            .header("origin", "http://127.0.0.1:4278")
            .header(
                "cookie",
                format!("bfm_companion_session={}", session.session_cookie),
            )
            .header(COMPANION_CSRF_HEADER, &session.csrf_token)
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let placed: Option<String> = db
            .connection()
            .query_row("SELECT spool_id FROM ams_slots WHERE id=?1", [slot], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(placed.as_deref(), to);
        for (id, weight) in [("spool_1", Some(574)), ("spool_2", None)] {
            let row = db.get_spool_by_id(id).unwrap().unwrap();
            assert_eq!((row.current_weight_g, row.remaining_g), (weight, weight));
        }
        assert_eq!(counts(), before);
    }
}

#[tokio::test]
async fn companion_api_printer_slot_operation_requires_expectation_and_replaces_atomically() {
    let db_path = temp_db_path("printer-slot-operation");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        } = pair_test_session(&router, &db_path).await?;
        let slot_id = "printer_1_ams_1_slot_1";

        let missing_expectation = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/printers/printer_1/slots/{slot_id}/operation"
                    ))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"target_spool_id":"spool_1","incoming_measured_total_g":900}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(missing_expectation.status(), StatusCode::BAD_REQUEST);

        let load_empty_slot = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/printers/printer_1/slots/{slot_id}/operation"
                    ))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{
                            "expected_current_spool_id":null,
                            "target_spool_id":"spool_1",
                            "outgoing_measured_total_g":null,
                            "incoming_measured_total_g":1000
                        }"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(load_empty_slot.status(), StatusCode::OK);

        let replace_slot = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/printers/printer_1/slots/{slot_id}/operation"
                    ))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{
                            "expected_current_spool_id":"spool_1",
                            "target_spool_id":"spool_2",
                            "outgoing_measured_total_g":750,
                            "incoming_measured_total_g":900
                        }"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(replace_slot.status(), StatusCode::OK);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let slot_spool_id: Option<String> = db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id = ?1",
                [slot_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let outgoing = db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing outgoing spool".to_string())?;
        let incoming = db
            .get_spool_by_id("spool_2")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing incoming spool".to_string())?;
        let used_grams: i64 = db
            .connection()
            .query_row(
                "SELECT material_used_g FROM print_jobs
                 WHERE printer_id = 'printer_1' AND spool_id = 'spool_1'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(slot_spool_id.as_deref(), Some("spool_2"));
        assert_eq!(outgoing.remaining_g, Some(750));
        assert_eq!(outgoing.status, "IN_STOCK");
        assert_eq!(incoming.remaining_g, Some(900));
        assert_eq!(incoming.status, "ASSIGNED");
        assert_eq!(used_grams, 250);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_printer_slot_operation_requires_expectation_and_replaces_atomically failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_client_role_rejects_protected_reads_and_writes_without_mutating_local_shadow_data(
) {
    let db_path = temp_db_path("client-role-authority-gate");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        } = pair_test_session(&router, &db_path).await?;

        let before = {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            let spool = db
                .get_spool_by_id("spool_1")
                .map_err(|error| error.to_string())?
                .ok_or_else(|| "spool_1 missing before Client-role request".to_string())?;
            db.set_setting("library_sync_mode", "CLIENT")
                .map_err(|error| error.to_string())?;
            db.create_trusted_lan_pairing(
                Some("Rejected Client browser"),
                &hash_secret("client-role-pairing"),
                600,
            )
            .map_err(|error| error.to_string())?;
            (spool.current_weight_g, spool.remaining_g)
        };

        let health = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(health.status(), StatusCode::OK);

        let rejected_pair = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/pair")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .body(Body::from(r#"{"pairing_token":"client-role-pairing"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(rejected_pair.status(), StatusCode::SERVICE_UNAVAILABLE);

        let rejected_read = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(rejected_read.status(), StatusCode::SERVICE_UNAVAILABLE);
        let rejected_read_body = to_bytes(rejected_read.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        assert!(String::from_utf8_lossy(&rejected_read_body)
            .contains("\"code\":\"common.unavailable\""));

        let rejected_write = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/weight")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, csrf_token)
                    .body(Body::from(r#"{"grams":123}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(rejected_write.status(), StatusCode::SERVICE_UNAVAILABLE);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let after = db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after rejected Client-role write".to_string())?;
        assert_eq!((after.current_weight_g, after.remaining_g), before);
        assert!(
            db.consume_trusted_lan_pairing_and_create_browser(
                &hash_secret("client-role-pairing"),
                &hash_secret("post-rejection-device"),
                None,
            )
            .map_err(|error| error.to_string())?
            .is_some(),
            "rejected Client-role pairing must not consume its token"
        );

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_client_role_rejects_protected_reads_and_writes_without_mutating_local_shadow_data failed: {message}"
        );
    }
}

#[tokio::test]
async fn in_flight_companion_get_discards_local_response_after_host_becomes_client() {
    let db_path = temp_db_path("in-flight-client-role-read");
    let result = async {
        seed_db(&db_path)?;
        let state = test_state(&db_path);
        let pairing_router = build_router(state.clone());
        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&pairing_router, &db_path).await?;

        let handler_entered = Arc::new(tokio::sync::Notify::new());
        let release_handler = Arc::new(tokio::sync::Notify::new());
        let entered_for_handler = handler_entered.clone();
        let release_for_handler = release_handler.clone();
        let protected_router = Router::new()
            .route(
                "/slow-local-read",
                get(move || {
                    let entered = entered_for_handler.clone();
                    let release = release_for_handler.clone();
                    async move {
                        entered.notify_one();
                        release.notified().await;
                        "local-shadow-data"
                    }
                }),
            )
            .route_layer(middleware::from_fn_with_state(
                state,
                require_companion_session,
            ));

        let request = Request::builder()
            .uri("/slow-local-read")
            .header("host", "127.0.0.1:4278")
            .header("cookie", format!("bfm_companion_session={session_cookie}"))
            .body(Body::empty())
            .map_err(|error| error.to_string())?;
        let response_task = tokio::spawn(protected_router.oneshot(request));
        handler_entered.notified().await;

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.set_setting("library_sync_mode", "CLIENT")
            .map_err(|error| error.to_string())?;
        drop(db);
        release_handler.notify_one();

        let response = response_task
            .await
            .map_err(|error| error.to_string())?
            .expect("the Companion router is infallible");
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let body_text = String::from_utf8_lossy(&body);
        assert!(body_text.contains("\"code\":\"common.unavailable\""));
        assert!(!body_text.contains("local-shadow-data"));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "in_flight_companion_get_discards_local_response_after_host_becomes_client failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_accepts_current_ams_weight_only_through_protected_write_route() {
    let db_path = temp_db_path("accepted-ams-weight-route");
    let result = async {
        seed_db(&db_path)?;
        let observed_at = seed_acceptable_ams_weight(&db_path)?;
        let router = build_router(test_state(&db_path));
        let path = "/api/v1/printers/printer_1/slots/printer_1_ams_1_slot_1/spools/spool_1/bambu-live-weight-estimate/accept";
        let body = serde_json::json!({
            "expected_weight_seen_at": observed_at,
            "expected_remaining_grams": 300,
            "expected_current_grams": 1000,
        })
        .to_string();

        let unauthorized = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(path)
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .body(Body::from(body.clone()))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        } = pair_test_session(&router, &db_path).await?;
        let missing_csrf = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(path)
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::from(body.clone()))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(missing_csrf.status(), StatusCode::FORBIDDEN);

        let accepted = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(path)
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, csrf_token)
                    .body(Body::from(body))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(accepted.status(), StatusCode::OK);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let spool = db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected accepted spool".to_string())?;
        assert_eq!(spool.current_weight_g, Some(300));
        assert_eq!(spool.remaining_g, Some(300));
        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_accepts_current_ams_weight_only_through_protected_write_route failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_trusted_lan_requires_exact_host_and_pairing() {
    let db_path = temp_db_path("trusted-lan-session-status");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let session_status = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/session")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(session_status.status(), StatusCode::OK);
        let session_status_body = to_bytes(session_status.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let session_status_text =
            String::from_utf8(session_status_body.to_vec()).map_err(|error| error.to_string())?;
        let session_status_json: serde_json::Value =
            serde_json::from_str(&session_status_text).map_err(|error| error.to_string())?;
        assert_eq!(
            session_status_json
                .get("auth_mode")
                .and_then(|value| value.as_str()),
            Some("pairing-session")
        );
        assert_eq!(
            session_status_json
                .get("access_mode")
                .and_then(|value| value.as_str()),
            Some("trusted-lan")
        );
        assert_eq!(
            session_status_json
                .get("authenticated")
                .and_then(|value| value.as_bool()),
            Some(false)
        );
        assert_eq!(
            session_status_json
                .get("can_renew")
                .and_then(|value| value.as_bool()),
            Some(false)
        );

        let protected_read = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools")
                    .header("host", "192.168.1.50:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(protected_read.status(), StatusCode::FORBIDDEN);

        let localhost_health = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("host", "localhost:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(localhost_health.status(), StatusCode::FORBIDDEN);

        let missing_host_health = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(missing_host_health.status(), StatusCode::FORBIDDEN);

        let localhost_pair = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/pair")
                    .header("content-type", "application/json")
                    .header("host", "localhost:4278")
                    .header("origin", "http://localhost:4278")
                    .body(Body::from(r#"{"pairing_token":"unused-token"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(localhost_pair.status(), StatusCode::FORBIDDEN);

        let host_health = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(host_health.status(), StatusCode::OK);
        let host_health_body = to_bytes(host_health.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let host_health_text =
            String::from_utf8(host_health_body.to_vec()).map_err(|error| error.to_string())?;
        let host_health_json: serde_json::Value =
            serde_json::from_str(&host_health_text).map_err(|error| error.to_string())?;
        assert_eq!(
            host_health_json
                .get("access_mode")
                .and_then(|value| value.as_str()),
            Some("trusted-lan")
        );
        assert!(host_health_json
            .get("library_id")
            .and_then(|value| value.as_str())
            .is_some());
        assert!(host_health_json
            .get("device_name")
            .and_then(|value| value.as_str())
            .is_some());
        assert!(host_health_json
            .get("capabilities")
            .and_then(|value| value.as_array())
            .is_some_and(|values| values
                .iter()
                .any(|value| { value.as_str() == Some("loan-contact-and-expected-return") })));
        assert!(host_health_json
            .get("capabilities")
            .and_then(|value| value.as_array())
            .is_some_and(|values| values
                .iter()
                .any(|value| { value.as_str() == Some("inventory-bulk-mutations") })));
        assert!(host_health_json
            .get("capabilities")
            .and_then(|value| value.as_array())
            .is_some_and(|values| values
                .iter()
                .any(|value| { value.as_str() == Some("spool-common-details-v2") })));
        assert!(host_health_json
            .get("capabilities")
            .and_then(|value| value.as_array())
            .is_some_and(|values| values
                .iter()
                .any(|value| { value.as_str() == Some("purchase-receipt-metadata") })));
        assert!(host_health_json["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|value| value.as_str() == Some("wishlist-receipt-location-v1")));
        assert!(host_health_json["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|value| value.as_str() == Some("printer-slot-operations-v1")));
        assert!(host_health_json
            .get("capabilities")
            .and_then(|value| value.as_array())
            .is_some_and(|values| values
                .iter()
                .any(|value| { value.as_str() == Some("statistics-value-cost-report") })));
        assert!(host_health_json
            .get("capabilities")
            .and_then(|value| value.as_array())
            .is_some_and(|values| values
                .iter()
                .any(|value| { value.as_str() == Some("filament-price-standards-v1") })));
        assert!(host_health_json
            .get("capabilities")
            .and_then(|value| value.as_array())
            .is_some_and(|values| values
                .iter()
                .any(|value| { value.as_str() == Some("vendor-catalog-discovery-v1") })));

        let removed_bootstrap_route = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/bootstrap")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .body(Body::from("{}"))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(removed_bootstrap_route.status(), StatusCode::NOT_FOUND);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_trusted_lan_requires_exact_host_and_pairing failed: {message}");
    }
}

#[tokio::test]
async fn stable_companion_name_is_required_outside_the_direct_health_probe() {
    let db_path = temp_db_path("stable-host-only");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(stable_name_test_state(&db_path));

        let direct_health = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(direct_health.status(), StatusCode::OK);

        let direct_shell = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(direct_shell.status(), StatusCode::FORBIDDEN);

        let stable_root = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header("host", "fm-7k3m9pwx.local:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(stable_root.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(
            stable_root
                .headers()
                .get(axum::http::header::LOCATION)
                .and_then(|value| value.to_str().ok()),
            Some("/companion")
        );

        let stable_shell = router
            .oneshot(
                Request::builder()
                    .uri("/companion")
                    .header("host", "fm-7k3m9pwx.local:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(stable_shell.status(), StatusCode::OK);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "stable_companion_name_is_required_outside_the_direct_health_probe failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_library_reads_require_an_active_session() {
    let db_path = temp_db_path("trusted-lan-library-read-auth");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let library_paths = [
            "/api/v1/library/revisions",
            "/api/v1/library/snapshot",
            "/api/v1/library/spools?limit=10&offset=0",
            "/api/v1/library/printers",
            "/api/v1/library/printer-settings",
            "/api/v1/library/filament-standards",
            "/api/v1/library/default-purchase-currency",
            "/api/v1/library/loans?limit=10",
            "/api/v1/library/statistics/filament-consumption?limit=10",
            "/api/v1/library/statistics/period-report?start_at_utc=2026-08-01T00%3A00%3A00Z&end_at_utc=2026-08-02T00%3A00%3A00Z",
            "/api/v1/library/catalog/masters?limit=10",
            "/api/v1/library/wishlist?limit=10",
        ];

        let health = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(health.status(), StatusCode::OK);

        for path in library_paths {
            let missing_session = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header("host", "127.0.0.1:4278")
                        .body(Body::empty())
                        .map_err(|error| error.to_string())?,
                )
                .await
                .expect("the Companion router is infallible");
            assert_eq!(
                missing_session.status(),
                StatusCode::UNAUTHORIZED,
                "{path} must reject requests without a session"
            );

            let invalid_session = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header("host", "127.0.0.1:4278")
                        .header("cookie", "bfm_companion_session=invalid-session")
                        .body(Body::empty())
                        .map_err(|error| error.to_string())?,
                )
                .await
                .expect("the Companion router is infallible");
            assert_eq!(
                invalid_session.status(),
                StatusCode::UNAUTHORIZED,
                "{path} must reject invalid sessions"
            );
        }

        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;
        for path in library_paths {
            let valid_session = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header("host", "127.0.0.1:4278")
                        .header("cookie", format!("bfm_companion_session={session_cookie}"))
                        .body(Body::empty())
                        .map_err(|error| error.to_string())?,
                )
                .await
                .expect("the Companion router is infallible");
            assert_eq!(
                valid_session.status(),
                StatusCode::OK,
                "{path} must accept an active session"
            );
        }

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_library_reads_require_an_active_session failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_statistics_period_report_validates_and_echoes_half_open_contract() {
    let db_path = temp_db_path("statistics-period-report");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let valid = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/statistics/period-report?start_at_utc=2026-08-01T00%3A00%3A00Z&end_at_utc=2026-08-02T00%3A00%3A00Z")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(valid.status(), StatusCode::OK);
        assert_no_store(valid.headers());
        let body = to_bytes(valid.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let report: serde_json::Value =
            serde_json::from_slice(&body).map_err(|error| error.to_string())?;
        assert_eq!(
            report["period"]["start_at_utc"],
            "2026-08-01T00:00:00Z"
        );
        assert_eq!(
            report["period"]["end_at_utc"],
            "2026-08-02T00:00:00Z"
        );
        assert_eq!(report["total_used_g"], 0);
        assert_eq!(report["printer_usage"].as_array().map(Vec::len), Some(1));
        let value_cost = report
            .get("value_cost")
            .expect("a modern Host must include the value/cost report");
        assert!(value_cost.is_object());
        assert!(value_cost["inventory_value"]["coverage"]["missing_reasons"].is_array());
        assert!(value_cost["material_cost"]["coverage"]["missing_reasons"].is_array());
        assert!(value_cost["inventory_trace"].is_array());
        assert!(value_cost["material_cost_trace"].is_array());

        let compact = router.clone().oneshot(Request::builder()
            .uri("/api/v1/library/statistics/period-report?start_at_utc=2026-08-01T00%3A00%3A00Z&end_at_utc=2026-08-02T00%3A00%3A00Z&trace=summary")
            .header("host", "127.0.0.1:4278")
            .header("cookie", format!("bfm_companion_session={session_cookie}"))
            .body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(compact.status(), StatusCode::OK);
        let compact: serde_json::Value = serde_json::from_slice(&to_bytes(compact.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(compact["value_cost"]["trace"], "summary");
        assert_eq!(compact["value_cost"]["inventory_trace"], serde_json::json!([]));
        assert_eq!(compact["value_cost"]["inventory_value"]["totals"], value_cost["inventory_value"]["totals"]);

        let reversed = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/statistics/period-report?start_at_utc=2026-08-02T00%3A00%3A00Z&end_at_utc=2026-08-01T00%3A00%3A00Z")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(reversed.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(reversed.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let error: serde_json::Value =
            serde_json::from_slice(&body).map_err(|error| error.to_string())?;
        assert_eq!(error["code"], "common.invalid_request");

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_statistics_period_report_validates_and_echoes_half_open_contract failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_library_revisions_require_auth_and_advance_after_writes() {
    let db_path = temp_db_path("library-revisions");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let unauthorized = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/revisions")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
        assert_no_store(unauthorized.headers());

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        } = pair_test_session(&router, &db_path).await?;
        let initial = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/revisions")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(initial.status(), StatusCode::OK);
        assert_no_store(initial.headers());
        let initial_body = to_bytes(initial.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let initial_revisions: serde_json::Value =
            serde_json::from_slice(&initial_body).map_err(|error| error.to_string())?;
        assert!(initial_revisions["library_id"].as_str().is_some());
        let initial_inventory = initial_revisions["inventory"]
            .as_i64()
            .ok_or_else(|| "inventory revision missing".to_string())?;

        let write = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/weight")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, csrf_token)
                    .body(Body::from(r#"{"grams":825}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(write.status(), StatusCode::OK);

        let current = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/revisions")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(current.status(), StatusCode::OK);
        assert_no_store(current.headers());
        let current_body = to_bytes(current.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let current_revisions: serde_json::Value =
            serde_json::from_slice(&current_body).map_err(|error| error.to_string())?;
        assert!(current_revisions["inventory"].as_i64().unwrap_or_default() > initial_inventory);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_library_revisions_require_auth_and_advance_after_writes failed: {message}");
    }
}

#[tokio::test]
async fn host_health_and_summary_are_independent_of_client_settings_and_detail_rows() {
    let path = temp_db_path("host-summary-counts");
    seed_db(&path).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();
    let library_id = db.get_library_sync_library_id().unwrap();
    db.set_setting("library_sync_device_name", "  Test host  ")
        .unwrap();
    db.connection().execute_batch("
        INSERT INTO filament_spools(id,master_id,status,deleted_at)
        SELECT 'deleted',master_id,'LOANED',datetime('now') FROM filament_spools WHERE id='spool_1';
        INSERT INTO spool_loans(id,spool_id,borrower_name,grams_out,loan_direction,loan_status,returned_at)
        VALUES ('out','spool_1','First',100,' out-bound ','active',NULL),
               ('in','spool_2','Second',100,'in-bound','active',NULL),
               ('closed','spool_1','First',100,'OUTBOUND','ACTIVE',datetime('now')),
               ('deleted','deleted','Third',100,'OUTBOUND','ACTIVE',NULL);
    ").unwrap();
    assert_eq!(db.list_active_spool_loans().unwrap().len(), 1);
    assert_eq!(db.list_printer_overview().unwrap().len(), 1);
    // None of these detail fields is part of a health or summary response.
    db.connection().execute_batch("
        INSERT OR REPLACE INTO settings(key,value) VALUES ('library_sync_last_validation_message',X'ff');
        UPDATE printers SET name=X'ff';
        UPDATE spool_loans SET borrower_name=X'ff' WHERE id='out';
    ").unwrap();
    for route in [
        "/api/v1/health",
        "/api/v1/library/snapshot",
        "/api/v1/library/snapshot?dashboard=true",
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(route)
                    .header("host", "127.0.0.1:4278")
                    .header(
                        "cookie",
                        format!("bfm_companion_session={}", session.session_cookie),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{route}");
        let body: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(body["library_id"], library_id);
        assert_eq!(body["device_name"], "Test host");
        assert_eq!(body["build_number"], env!("FILAMENT_MANAGER_BUILD_NUMBER"));
        if route == "/api/v1/health" {
            assert_eq!(
                body["build_kind"],
                crate::desktop_build::BuildKind::current().as_header()
            );
        } else {
            assert!(body.get("build_kind").is_none());
        }
        assert!(body.get("backup").is_none());
        assert!(body.get("counts").is_none());
        assert_eq!(body["sync_mode"], "STANDALONE");
        if route.contains("snapshot") {
            assert_eq!(body["active_loans"], 1);
            assert_eq!(body["printers"], 1);
            assert_eq!(
                body.get("dashboard_stock").is_some(),
                route.ends_with("dashboard=true")
            );
        }
    }
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn companion_api_library_snapshot_exposes_host_summary() {
    let db_path = temp_db_path("trusted-lan-library-snapshot");
    let result = async {
        seed_db(&db_path)?;
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.set_setting(
            "low_stock_policy_json",
            r#"{"default_threshold_g":225,"material_overrides":[{"material_key":"ignored","material":" pla ","threshold_g":300}]}"#,
        )
        .map_err(|error| error.to_string())?;
        db.update_spool_weight("spool_1", Some(300), Some(300))
            .map_err(|error| error.to_string())?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let snapshot_response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/snapshot")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(snapshot_response.status(), StatusCode::OK);

        let snapshot_body = to_bytes(snapshot_response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let snapshot_text =
            String::from_utf8(snapshot_body.to_vec()).map_err(|error| error.to_string())?;
        let snapshot_json: serde_json::Value =
            serde_json::from_str(&snapshot_text).map_err(|error| error.to_string())?;
        assert_eq!(snapshot_json["app_version"], env!("CARGO_PKG_VERSION"));
        assert!(snapshot_json.get("dashboard_stock").is_none());
        let response = router.clone().oneshot(Request::builder()
            .uri("/api/v1/library/snapshot?dashboard=true")
            .header("host", "127.0.0.1:4278")
            .header("cookie", format!("bfm_companion_session={session_cookie}"))
            .body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let compact: serde_json::Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(compact["inventory"], snapshot_json["inventory"]);
        let stock = &compact["dashboard_stock"];
        assert_eq!(stock["metrics"]["thresholds"], serde_json::json!([300]));
        assert_eq!(stock["metrics"]["onHandOwned"], 2);
        assert_eq!(stock["metrics"]["healthySpools"], 1);
        assert_eq!(stock["preview"][0]["spoolId"], "spool_1");
        assert_eq!(stock["groups"][0]["thresholdG"], 300);
        assert_eq!(stock["groups"][0]["lowestRemainingG"], 300);
        assert_eq!(stock["groups"][0]["spoolCount"], 1);


        assert_eq!(
            snapshot_json.get("ok").and_then(|value| value.as_bool()),
            Some(true)
        );
        assert!(snapshot_json
            .get("captured_at")
            .and_then(|value| value.as_str())
            .is_some());
        assert!(snapshot_json
            .get("library_id")
            .and_then(|value| value.as_str())
            .is_some());
        assert!(snapshot_json
            .get("device_name")
            .and_then(|value| value.as_str())
            .is_some());
        assert_eq!(
            snapshot_json
                .get("sync_mode")
                .and_then(|value| value.as_str()),
            Some("STANDALONE")
        );
        assert_eq!(
            snapshot_json
                .get("active_loans")
                .and_then(|value| value.as_i64()),
            Some(0)
        );
        assert_eq!(
            snapshot_json
                .get("printers")
                .and_then(|value| value.as_i64()),
            Some(1)
        );
        assert_eq!(
            snapshot_json
                .get("inventory")
                .and_then(|value| value.get("total_spools"))
                .and_then(|value| value.as_i64()),
            Some(2)
        );
        assert_eq!(
            snapshot_json
                .get("inventory")
                .and_then(|value| value.get("low_stock"))
                .and_then(|value| value.as_i64()),
            Some(1)
        );
        assert_eq!(
            snapshot_json
                .get("inventory")
                .and_then(|value| value.get("low_stock_policy"))
                .and_then(|value| value.get("default_threshold_g"))
                .and_then(|value| value.as_i64()),
            Some(225)
        );
        assert_eq!(
            snapshot_json
                .get("inventory")
                .and_then(|value| value.get("low_stock_policy"))
                .and_then(|value| value.get("material_overrides"))
                .and_then(|value| value.get(0))
                .and_then(|value| value.get("material_key"))
                .and_then(|value| value.as_str()),
            Some("PLA")
        );

        let inventory_response = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools?limit=10&offset=0")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(inventory_response.status(), StatusCode::OK);
        let inventory_body = to_bytes(inventory_response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let inventory_json: serde_json::Value =
            serde_json::from_slice(&inventory_body).map_err(|error| error.to_string())?;
        assert!(inventory_json
            .as_array()
            .is_some_and(|rows| rows.iter().all(|row| {
                row.get("low_stock_threshold_g")
                    .and_then(|value| value.as_i64())
                    == Some(300)
            })));
        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_library_snapshot_exposes_host_summary failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_trusted_lan_pairs_renews_and_revokes_browser_sessions() {
    let db_path = temp_db_path("trusted-lan-pair-renew-revoke");
    let result = async {
        seed_db(&db_path)?;
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let pairing_token = "trusted-lan-pairing-token";
        db.create_trusted_lan_pairing(
            Some("Safari on iPad"),
            &hash_secret(pairing_token),
            600,
        )
        .map_err(|error| error.to_string())?;

        let state = trusted_lan_test_state(&db_path);
        let router = build_router(state.clone());

        let pair = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/pair")
                    .header("content-type", "application/json")
                    .header("host", "192.168.1.50:4278")
                    .header("origin", "http://192.168.1.50:4278")
                    .body(Body::from(format!(
                        r#"{{"pairing_token":"{pairing_token}"}}"#
                    )))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(pair.status(), StatusCode::OK);
        let session_cookie = extract_named_cookie(pair.headers(), COMPANION_SESSION_COOKIE)?;
        let device_cookie =
            extract_named_cookie(pair.headers(), COMPANION_TRUSTED_LAN_DEVICE_COOKIE)?;
        let pair_body = to_bytes(pair.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let pair_body_text =
            String::from_utf8(pair_body.to_vec()).map_err(|error| error.to_string())?;
        let initial_csrf_token = extract_csrf_token(&pair_body_text)?;

        let second_pair = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/pair")
                    .header("content-type", "application/json")
                    .header("host", "192.168.1.50:4278")
                    .header("origin", "http://192.168.1.50:4278")
                    .body(Body::from(format!(
                        r#"{{"pairing_token":"{pairing_token}"}}"#
                    )))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(second_pair.status(), StatusCode::UNAUTHORIZED);

        let authenticated_status = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/session")
                    .header("host", "192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_SESSION_COOKIE}={session_cookie}; {COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(authenticated_status.status(), StatusCode::OK);
        let authenticated_status_body =
            to_bytes(authenticated_status.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?;
        let authenticated_status_text =
            String::from_utf8(authenticated_status_body.to_vec())
                .map_err(|error| error.to_string())?;
        let authenticated_status_json: serde_json::Value =
            serde_json::from_str(&authenticated_status_text)
                .map_err(|error| error.to_string())?;
        assert_eq!(
            authenticated_status_json
                .get("authenticated")
                .and_then(|value| value.as_bool()),
            Some(true)
        );
        assert_eq!(
            authenticated_status_json
                .get("access_mode")
                .and_then(|value| value.as_str()),
            Some("trusted-lan")
        );

        let paired_browsers = db
            .list_trusted_lan_paired_browsers()
            .map_err(|error| error.to_string())?;
        assert_eq!(paired_browsers.len(), 1);
        assert_eq!(
            paired_browsers[0].display_name.as_deref(),
            Some("Safari on iPad")
        );
        assert_eq!(
            paired_browsers[0].last_origin.as_deref(),
            Some("http://192.168.1.50:4278")
        );
        let paired_browser_id = paired_browsers[0].id.clone();

        state
            .sessions
            .clear()
            .map_err(|_| "Failed to clear session state".to_string())?;

        let renewable_status = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/session")
                    .header("host", "192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(renewable_status.status(), StatusCode::OK);
        let renewable_status_body = to_bytes(renewable_status.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let renewable_status_text = String::from_utf8(renewable_status_body.to_vec())
            .map_err(|error| error.to_string())?;
        let renewable_status_json: serde_json::Value =
            serde_json::from_str(&renewable_status_text).map_err(|error| error.to_string())?;
        assert_eq!(
            renewable_status_json
                .get("authenticated")
                .and_then(|value| value.as_bool()),
            Some(false)
        );
        assert_eq!(
            renewable_status_json
                .get("can_renew")
                .and_then(|value| value.as_bool()),
            Some(true)
        );

        let renew = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/renew")
                    .header("host", "192.168.1.50:4278")
                    .header("origin", "http://192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(renew.status(), StatusCode::OK);
        let renewed_session_cookie =
            extract_named_cookie(renew.headers(), COMPANION_SESSION_COOKIE)?;
        let renew_body = to_bytes(renew.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let renew_body_text =
            String::from_utf8(renew_body.to_vec()).map_err(|error| error.to_string())?;
        let renewed_csrf_token = extract_csrf_token(&renew_body_text)?;
        assert_ne!(renewed_csrf_token, initial_csrf_token);

        let renewed_write = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/weight")
                    .header("content-type", "application/json")
                    .header("host", "192.168.1.50:4278")
                    .header("origin", "http://192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_SESSION_COOKIE}={renewed_session_cookie}; {COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .header(COMPANION_CSRF_HEADER, &renewed_csrf_token)
                    .body(Body::from(r#"{"grams":735}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(renewed_write.status(), StatusCode::OK);

        db.revoke_trusted_lan_paired_browser(&paired_browser_id)
            .map_err(|error| error.to_string())?;

        let revoked_active_session_read = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/snapshot")
                    .header("host", "192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_SESSION_COOKIE}={renewed_session_cookie}; {COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(
            revoked_active_session_read.status(),
            StatusCode::UNAUTHORIZED
        );

        state
            .sessions
            .clear()
            .map_err(|_| "Failed to clear session state".to_string())?;

        let revoked_status = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/session")
                    .header("host", "192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(revoked_status.status(), StatusCode::OK);
        let revoked_status_body = to_bytes(revoked_status.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let revoked_status_text = String::from_utf8(revoked_status_body.to_vec())
            .map_err(|error| error.to_string())?;
        let revoked_status_json: serde_json::Value =
            serde_json::from_str(&revoked_status_text).map_err(|error| error.to_string())?;
        assert_eq!(
            revoked_status_json
                .get("authenticated")
                .and_then(|value| value.as_bool()),
            Some(false)
        );
        assert_eq!(
            revoked_status_json
                .get("can_renew")
                .and_then(|value| value.as_bool()),
            Some(false)
        );

        let denied_renew = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/renew")
                    .header("host", "192.168.1.50:4278")
                    .header("origin", "http://192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(denied_renew.status(), StatusCode::UNAUTHORIZED);

        let revoked_session_read = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/snapshot")
                    .header("host", "192.168.1.50:4278")
                    .header(
                        "cookie",
                        format!(
                            "{COMPANION_SESSION_COOKIE}={renewed_session_cookie}; {COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device_cookie}"
                        ),
                    )
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(revoked_session_read.status(), StatusCode::UNAUTHORIZED);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_trusted_lan_pairs_renews_and_revokes_browser_sessions failed: {message}"
        );
    }
}

#[tokio::test]
async fn loan_history_csv_exports_all_rows_and_checks_session_library_and_direction() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("loan-history-export.sqlite");
    seed_db(&path).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let library = db.get_library_sync_page_status().unwrap().library_id;
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();
    let request = |library: &str, direction: &str, authenticated: bool| {
        let mut request = Request::builder()
            .uri(format!(
                "/api/v1/library/loans/export?library_id={library}&direction={direction}"
            ))
            .header("host", "127.0.0.1:4278");
        if authenticated {
            request = request.header(
                "cookie",
                format!("bfm_companion_session={}", session.session_cookie),
            );
        }
        router.clone().oneshot(request.body(Body::empty()).unwrap())
    };
    assert_eq!(
        request(&library, "ALL", false).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert!(!request("other", "ALL", true)
        .await
        .unwrap()
        .status()
        .is_success());
    assert!(!request(&library, "UNKNOWN", true)
        .await
        .unwrap()
        .status()
        .is_success());
    for size in [0, 10_000] {
        if size > 0 {
            db.connection().execute_batch("WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i < 10000)
                INSERT INTO spool_loans(id, spool_id, borrower_name, grams_out, loan_direction, loan_status, returned_at)
                SELECT printf('loan-%05d', i), 'spool_1', 'Customer', 100,
                       CASE WHEN i%2=0 THEN 'INBOUND' ELSE 'OUTBOUND' END, 'RETURNED', datetime('now') FROM seq").unwrap();
        }
        for (direction, count) in [("ALL", size), ("INBOUND", size / 2), ("OUTBOUND", size / 2)] {
            let response = request(&library, direction, true).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let csv: crate::inventory_command_support::ExportPayload =
                serde_json::from_slice(&bytes).unwrap();
            assert_eq!(csv.content.lines().count(), count + 1);
            assert_eq!(
                csv.content,
                db.export_loans_csv_for_direction(true, Some(direction))
                    .unwrap()
            );
        }
    }
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "CLIENT".into();
    db.save_library_sync_settings(&settings).unwrap();
    assert!(!request(&library, "ALL", true)
        .await
        .unwrap()
        .status()
        .is_success());
}

#[tokio::test]
async fn companion_api_exports_full_backup_from_protected_route() {
    let db_path = temp_db_path("protected-full-backup");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let unauthorized = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/backup/full")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

        let (AuthenticatedTestSession { session_cookie, .. }, device) =
            pair_test_device(&router, &db_path).await?;
        let browser = router.clone().oneshot(
            Request::builder().uri("/api/v1/backup/full")
                .header("host", "127.0.0.1:4278")
                .header("cookie", format!("bfm_companion_session={session_cookie}"))
                .body(Body::empty()).unwrap()
        ).await.unwrap();
        assert_eq!(browser.status(), StatusCode::FORBIDDEN);
        let backup = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/backup/full")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}; bfm_trusted_lan_device={device}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(backup.status(), StatusCode::OK);

        let body = to_bytes(backup.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let body_text = String::from_utf8(body.to_vec()).map_err(|error| error.to_string())?;
        let parsed: serde_json::Value =
            serde_json::from_str(&body_text).map_err(|error| error.to_string())?;
        let backup_content = parsed
            .get("content")
            .and_then(|value| value.as_str())
            .ok_or_else(|| "missing backup content".to_string())?;
        assert!(backup_content.contains("\"filament_spools\""));
        assert!(backup_content.contains("\"spool_1\""));
        assert!(backup_content.contains("\"printer_1\""));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_exports_full_backup_from_protected_route failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_qa_route_can_expire_sessions() {
    let db_path = temp_db_path("qa-expire-session");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(qa_test_state(&db_path));

        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let library_snapshot_before = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/snapshot")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(library_snapshot_before.status(), StatusCode::OK);

        let expire = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/qa/expire-session")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(expire.status(), StatusCode::OK);

        let library_snapshot_after = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/snapshot")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(library_snapshot_after.status(), StatusCode::UNAUTHORIZED);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_qa_route_can_expire_sessions failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_qa_session_bootstraps_protected_access_only_in_qa_mode() {
    let db_path = temp_db_path("qa-session-bootstrap");
    let result = async {
        seed_db(&db_path)?;

        let regular_router = build_router(test_state(&db_path));
        let unavailable = regular_router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/qa/session")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unavailable.status(), StatusCode::NOT_FOUND);

        let router = build_router(qa_test_state(&db_path));
        let session = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/qa/session")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(session.status(), StatusCode::OK);
        let session_cookie = extract_named_cookie(session.headers(), COMPANION_SESSION_COOKIE)?;
        assert!(
            extract_named_cookie(session.headers(), COMPANION_TRUSTED_LAN_DEVICE_COOKIE).is_err(),
            "QA session should not persist a trusted-LAN browser device"
        );

        let session_status = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/session")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(session_status.status(), StatusCode::OK);
        let status_body = to_bytes(session_status.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let status_text =
            String::from_utf8(status_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(status_text.contains("\"authenticated\":true"));

        let inventory = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools?limit=10&offset=0")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(inventory.status(), StatusCode::OK);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_qa_session_bootstraps_protected_access_only_in_qa_mode failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_qa_delay_header_keeps_detail_route_working() {
    let db_path = temp_db_path("qa-delay-detail");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(qa_test_state(&db_path));

        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let started_at = tokio::time::Instant::now();
        let detail = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1?history_limit=4&usage_limit=4")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header("x-companion-qa-delay-ms", "40")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);
        assert!(started_at.elapsed() >= std::time::Duration::from_millis(30));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_qa_delay_header_keeps_detail_route_working failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_serves_authenticated_spool_qr_svg() {
    let db_path = temp_db_path("spool-qr-svg");
    let result = async {
        seed_db(&db_path)?;
        let state = test_state(&db_path);
        let expected_payload = build_companion_spool_qr_payload(&state.runtime, "spool_1")
            .map_err(|error| format!("{error:?}"))?;
        let expected_svg = build_qr_svg(&expected_payload).map_err(|error| format!("{error:?}"))?;
        let router = build_router(state);

        let unauthenticated = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1/qr-image.svg")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unauthenticated.status(), StatusCode::UNAUTHORIZED);

        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let qr_image = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1/qr-image.svg")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(qr_image.status(), StatusCode::OK);
        assert_eq!(
            qr_image
                .headers()
                .get(axum::http::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok()),
            Some("image/svg+xml; charset=utf-8")
        );

        let qr_body = to_bytes(qr_image.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let qr_text = String::from_utf8(qr_body.to_vec()).map_err(|error| error.to_string())?;
        assert_eq!(qr_text, expected_svg);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_serves_authenticated_spool_qr_svg failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_registers_owned_manual_spool() {
    let db_path = temp_db_path("owned-manual");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let create_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/manual")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r##"{"material":"PLA","filament_name":"Basic","color_name":"Red","vendor":"Bambu","initial_weight_g":1000,"qr_code":"QR-22","location":"Shelf A","hex_color":"#DC2626"}"##,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_spool.status(), StatusCode::OK);

        let create_body = to_bytes(create_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let create_text =
            String::from_utf8(create_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(create_text.contains("\"message\":\"Filament added\""));
        let spool_id = extract_spool_id(&create_text)?;

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/spools/{spool_id}"))
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"ownership_type\":\"OWNED\""));
        assert!(detail_text.contains("\"hex_color\":\"#DC2626\""));

        Ok::<(), String>(())
    }
    .await;

    if let Err(error) = result {
        panic!("companion_api_registers_owned_manual_spool failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_lists_catalog_and_wishlist_items() {
    let db_path = temp_db_path("catalog-wishlist-list");
    let result = async {
        seed_db(&db_path)?;
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let masters = db
            .list_master_catalog(10, None)
            .map_err(|error| error.to_string())?;
        let master_id = masters
            .first()
            .map(|row| row.id.clone())
            .ok_or_else(|| "missing master catalog seed".to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_wishlist_item(crate::backend::inventory_engine::CreateWishlistItemInput {
                id: "wish_seed_1".to_string(),
                master_id: Some(master_id),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                vendor: Some("Manual".to_string()),
                quantity: Some(2),
                note: Some("Restock".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let catalog = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/catalog/masters?limit=200&search=Basic")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(catalog.status(), StatusCode::OK);
        let catalog_body = to_bytes(catalog.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let catalog_text =
            String::from_utf8(catalog_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(catalog_text.contains("\"filament_name\":\"Basic\""));

        let wishlist = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/wishlist?limit=10")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(wishlist.status(), StatusCode::OK);
        let wishlist_body = to_bytes(wishlist.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let wishlist_text =
            String::from_utf8(wishlist_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(wishlist_text.contains("\"id\":\"wish_seed_1\""));
        assert!(wishlist_text.contains("\"status\":\"WISHLIST\""));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_lists_catalog_and_wishlist_items failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_updates_master_catalog_entry() {
    let db_path = temp_db_path("catalog-master-update");
    let result = async {
        seed_db(&db_path)?;
        let master = FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .list_master_catalog(20, Some("Basic"))
            .map_err(|error| error.to_string())?
            .into_iter()
            .next()
            .ok_or_else(|| "missing master catalog seed".to_string())?;

        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let update = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/catalog/masters/{}/details", master.id))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r##"{"vendor":"eSUN","material":"PLA","filament_name":"PLA+","color_name":"Deep Purple","hex_color":" #4B3290 ","product_url":" https://example.com/pla ","default_weight":750}"##,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update.status(), StatusCode::OK);

        let updated = FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .list_master_catalog(20, Some("Deep Purple"))
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|row| row.id == master.id)
            .ok_or_else(|| "updated master catalog row not found".to_string())?;
        assert_eq!(updated.vendor, "eSUN");
        assert_eq!(updated.material, "PLA");
        assert_eq!(updated.filament_name, "PLA+");
        assert_eq!(updated.color_name, "Deep Purple");
        assert_eq!(updated.hex_color.as_deref(), Some("#4B3290"));
        assert_eq!(updated.product_url.as_deref(), Some("https://example.com/pla"));
        assert_eq!(updated.default_weight, 750);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_updates_master_catalog_entry failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_rejects_invalid_catalog_refresh_vendor() {
    let db_path = temp_db_path("catalog-refresh-invalid-vendor");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/catalog/refresh")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"vendor":"Other","material_types":[]}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_rejects_invalid_catalog_refresh_vendor failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_requires_exactly_one_catalog_refresh_material() {
    let db_path = temp_db_path("catalog-refresh-one-material");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        for body in [
            r#"{"vendor":"Bambu","material_types":[]}"#,
            r#"{"vendor":"eSUN","material_types":["PLA","PETG"]}"#,
        ] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/catalog/refresh")
                        .header("content-type", "application/json")
                        .header("host", "127.0.0.1:4278")
                        .header("origin", "http://127.0.0.1:4278")
                        .header("cookie", format!("bfm_companion_session={session_cookie}"))
                        .header(COMPANION_CSRF_HEADER, &csrf_token)
                        .body(Body::from(body))
                        .map_err(|error| error.to_string())?,
                )
                .await
                .expect("the Companion router is infallible");
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        }

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_requires_exactly_one_catalog_refresh_material failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_registers_owned_catalog_spool() {
    let db_path = temp_db_path("owned-catalog");
    let result = async {
        seed_db(&db_path)?;
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "seed_catalog_spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Blue Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#2563EB".to_string()),
                product_url: None,
                vendor: Some("Bambu".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: None,
            })
            .map_err(|error| error.to_string())?;

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let master_id = db
            .list_master_catalog(50, Some("Blue Basic"))
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|row| row.vendor == "Bambu")
            .map(|row| row.id)
            .ok_or_else(|| "missing bambu catalog master".to_string())?;

        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let create_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/owned")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(format!(
                        r#"{{"master_id":"{master_id}","initial_weight_g":900,"location":"Shelf B","qr_code":"QR-CAT-1"}}"#
                    )))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_spool.status(), StatusCode::OK);

        let create_body = to_bytes(create_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let create_text =
            String::from_utf8(create_body.to_vec()).map_err(|error| error.to_string())?;
        let spool_id = extract_spool_id(&create_text)?;

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/spools/{spool_id}"))
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"ownership_type\":\"OWNED\""));
        assert!(detail_text.contains("\"location_name\":\"Shelf B\""));
        assert!(detail_text.contains("\"remaining_g\":900"));
        assert!(detail_text.contains("\"qr_code\":\"QR-CAT-1\""));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_registers_owned_catalog_spool failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_creates_and_updates_wishlist_item() {
    let db_path = temp_db_path("wishlist-create-update");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let create_item = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/wishlist")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"material":"PETG","filament_name":"Solid","color_name":"Blue","vendor":"Bambu","quantity":3,"note":"Order soon"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_item.status(), StatusCode::OK);

        let wishlist = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/wishlist?limit=10")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(wishlist.status(), StatusCode::OK);
        let wishlist_body = to_bytes(wishlist.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let wishlist_text =
            String::from_utf8(wishlist_body.to_vec()).map_err(|error| error.to_string())?;
        let item_id = extract_wishlist_item_id(&wishlist_text, "Solid")?;

        let update_item = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/wishlist/{item_id}/status"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"status":"ON_ORDER"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update_item.status(), StatusCode::OK);

        let wishlist = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/wishlist?limit=10")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        let wishlist_body = to_bytes(wishlist.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let wishlist_text =
            String::from_utf8(wishlist_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(wishlist_text.contains(format!("\"id\":\"{item_id}\"").as_str()));
        assert!(wishlist_text.contains("\"status\":\"ON_ORDER\""));

        let receive_partial = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/wishlist/{item_id}/receive"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"quantity":2}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(receive_partial.status(), StatusCode::OK);
        let receive_partial_body = to_bytes(receive_partial.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let receive_partial_json: serde_json::Value = serde_json::from_slice(&receive_partial_body)
            .map_err(|error| error.to_string())?;
        assert_eq!(
            receive_partial_json
                .get("spool_ids")
                .and_then(|value| value.as_array())
                .map(Vec::len),
            Some(2)
        );
        assert_eq!(
            receive_partial_json
                .get("remaining_quantity")
                .and_then(|value| value.as_i64()),
            Some(1)
        );
        assert_eq!(
            receive_partial_json.get("status").and_then(|value| value.as_str()),
            Some("ON_ORDER")
        );

        let receive_too_many = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/wishlist/{item_id}/receive"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"quantity":2}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(receive_too_many.status(), StatusCode::BAD_REQUEST);

        let receive_final = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/wishlist/{item_id}/receive"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"quantity":1}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(receive_final.status(), StatusCode::OK);
        let receive_final_body = to_bytes(receive_final.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let receive_final_json: serde_json::Value = serde_json::from_slice(&receive_final_body)
            .map_err(|error| error.to_string())?;
        assert_eq!(
            receive_final_json
                .get("remaining_quantity")
                .and_then(|value| value.as_i64()),
            Some(0)
        );
        assert_eq!(
            receive_final_json.get("status").and_then(|value| value.as_str()),
            Some("RECEIVED")
        );

        let spools = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools?limit=20")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        let spools_body = to_bytes(spools.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let spools_json: serde_json::Value =
            serde_json::from_slice(&spools_body).map_err(|error| error.to_string())?;
        assert_eq!(spools_json.as_array().map(Vec::len), Some(5));

        let wishlist = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/wishlist?limit=10")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        let wishlist_body = to_bytes(wishlist.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let wishlist_json: serde_json::Value =
            serde_json::from_slice(&wishlist_body).map_err(|error| error.to_string())?;
        let received_row = wishlist_json
            .as_array()
            .and_then(|rows| {
                rows.iter().find(|row| {
                    row.get("id").and_then(|value| value.as_str()) == Some(item_id.as_str())
                })
            })
            .ok_or_else(|| "received wishlist row missing".to_string())?;
        assert_eq!(received_row.get("quantity").and_then(|value| value.as_i64()), Some(0));
        assert_eq!(
            received_row.get("status").and_then(|value| value.as_str()),
            Some("RECEIVED")
        );

        let delete_item = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/wishlist/{item_id}/delete"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from("{}"))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(delete_item.status(), StatusCode::OK);

        let wishlist = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/wishlist?limit=10")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        let wishlist_body = to_bytes(wishlist.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let wishlist_text =
            String::from_utf8(wishlist_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(!wishlist_text.contains(format!("\"id\":\"{item_id}\"").as_str()));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_creates_and_updates_wishlist_item failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_applies_receipt_metadata_to_every_received_spool() {
    let db_path = temp_db_path("wishlist-receipt-metadata");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        } = pair_test_session(&router, &db_path).await?;

        let create_item = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/wishlist")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"material":"PETG","filament_name":"Receipt metadata","color_name":"Blue","vendor":"Bambu","quantity":2}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_item.status(), StatusCode::OK);

        let wishlist = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/wishlist?limit=20")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        let wishlist_body = to_bytes(wishlist.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let wishlist_text =
            String::from_utf8(wishlist_body.to_vec()).map_err(|error| error.to_string())?;
        let item_id = extract_wishlist_item_id(&wishlist_text, "Receipt metadata")?;

        let invalid = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/wishlist/{item_id}/receive"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"quantity":1,"purchase_metadata":{"purchase_price":249.5}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
        let invalid_body = to_bytes(invalid.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let invalid_json: serde_json::Value =
            serde_json::from_slice(&invalid_body).map_err(|error| error.to_string())?;
        assert_eq!(
            invalid_json.get("code").and_then(|value| value.as_str()),
            Some("purchase_metadata.currency_required")
        );

        let receive = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/wishlist/{item_id}/receive"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"quantity":2,"home_location":"  Receipt box  ","purchase_metadata":{"purchase_price":249.5,"purchase_currency":"nok","purchase_date":"2026-08-21","batch_code":" batch-7 ","supplier_reference":" po-19 "}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(receive.status(), StatusCode::OK);
        let receive_body = to_bytes(receive.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let receipt: serde_json::Value =
            serde_json::from_slice(&receive_body).map_err(|error| error.to_string())?;
        let spool_ids = receipt
            .get("spool_ids")
            .and_then(|value| value.as_array())
            .ok_or_else(|| "receipt spool_ids missing".to_string())?;
        assert_eq!(spool_ids.len(), 2);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        for spool_id in spool_ids {
            let spool_id = spool_id
                .as_str()
                .ok_or_else(|| "receipt spool id was not a string".to_string())?;
            let spool = db
                .get_spool_by_id(spool_id)
                .map_err(|error| error.to_string())?
                .ok_or_else(|| format!("received spool {spool_id} missing"))?;
            assert_eq!(spool.purchase_price, Some(249.5));
            assert_eq!(spool.purchase_currency.as_deref(), Some("NOK"));
            assert_eq!(spool.purchase_date.as_deref(), Some("2026-08-21"));
            assert_eq!(spool.batch_code.as_deref(), Some("batch-7"));
            assert_eq!(spool.supplier_reference.as_deref(), Some("po-19"));
            let location = db.list_inventory_locations(false).map_err(|error| error.to_string())?
                .into_iter().find(|location| location.name == "Receipt box")
                .ok_or_else(|| "receipt home location missing".to_string())?;
            assert_eq!(spool.home_location_id.as_deref(), Some(location.id.as_str()));
            assert_eq!(spool.location_id, spool.home_location_id);
        }

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_applies_receipt_metadata_to_every_received_spool failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_creates_and_deletes_printer() {
    let db_path = temp_db_path("printer-create-delete");
    let result = async {
        seed_db(&db_path)?;
        let credential_key = CredentialKey::bambu_access_code(
            "printer_sync_test",
            "11111111111111111111111111111111",
        )
        .map_err(|error| error.to_string())?;
        let mut state = test_state(&db_path);
        state.credentials = CredentialStore::in_memory_retaining_one_delete(&credential_key);
        let credentials = state.credentials.clone();
        let router = build_router(state);

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let create_printer = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/printers")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"id":"printer_sync_test","model":"Bambu Lab P1S","name":"Sync Test Printer","ams_units":1,"slots_per_ams":4}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_printer.status(), StatusCode::OK);

        let overview = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/printers/overview")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(overview.status(), StatusCode::OK);
        let overview_body = to_bytes(overview.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let overview_text =
            String::from_utf8(overview_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(overview_text.contains("\"id\":\"printer_sync_test\""));
        assert!(overview_text.contains("\"name\":\"Sync Test Printer\""));

        FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .save_bambu_live_integration(
                "printer_sync_test",
                &BambuLiveIntegrationRow {
                    enabled: true,
                    media_enabled: false,
                    host: Some("192.168.1.42".to_string()),
                    access_code: None,
                    access_code_configured: true,
                    access_code_binding_id: Some(
                        "11111111111111111111111111111111".to_string(),
                    ),
                    access_code_stale_binding_ids: Vec::new(),
                    printer_serial: Some("TEST-SERIAL".to_string()),
                    last_error: None,
                    tls_identity: None,
                    observed_state: None,
                },
            )
            .map_err(|error| error.to_string())?;
        credentials
            .set(
                &credential_key,
                &SecretValue::from_utf8("test-access-code".to_string()),
            )
            .map_err(|error| error.to_string())?;

        for expected in [StatusCode::INTERNAL_SERVER_ERROR, StatusCode::OK] {
        let delete_printer = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/printers/printer_sync_test/delete")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from("{}"))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
            assert_eq!(delete_printer.status(), expected);
            if expected == StatusCode::INTERNAL_SERVER_ERROR {
                assert!(FilamentDatabase::open(&db_path).unwrap().printer_exists("printer_sync_test").unwrap());
                assert!(credentials.get(&credential_key).unwrap().is_some());
            }
        }

        let overview = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/printers/overview")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        let overview_body = to_bytes(overview.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let overview_text =
            String::from_utf8(overview_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(!overview_text.contains("\"id\":\"printer_sync_test\""));

        let live_integrations = FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .list_bambu_live_integrations()
            .map_err(|error| error.to_string())?;
        assert!(!live_integrations
            .iter()
            .any(|entry| entry.printer_id == "printer_sync_test"));
        assert!(credentials
            .get(&credential_key)
            .map_err(|error| error.to_string())?
            .is_none());

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_creates_and_deletes_printer failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_blocks_bambu_credential_and_trust_mutations() {
    let db_path = temp_db_path("printer-bambu-live");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let save_live = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/printers/printer_1/bambu-live")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"enabled":true,"host":" 192.168.1.42 ","access_code":" access-code ","printer_serial":" TEST-SERIAL "}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(save_live.status(), StatusCode::FORBIDDEN);

        let integrations = FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .list_bambu_live_integrations()
            .map_err(|error| error.to_string())?;
        assert!(integrations.is_empty());

        let delete_live = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/printers/printer_1/bambu-live/delete")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from("{}"))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(delete_live.status(), StatusCode::FORBIDDEN);

        let integrations = FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .list_bambu_live_integrations()
            .map_err(|error| error.to_string())?;
        assert!(!integrations
            .iter()
            .any(|entry| entry.printer_id == "printer_1"));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_blocks_bambu_credential_and_trust_mutations failed: {error}");
    }
}

#[tokio::test]
async fn companion_printer_settings_never_return_bambu_access_code() {
    let db_path = temp_db_path("printer-settings-secret-redaction");
    let result = async {
        seed_db(&db_path)?;
        FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .save_bambu_live_integration(
                "printer_1",
                &BambuLiveIntegrationRow {
                    enabled: false,
                    media_enabled: false,
                    host: Some("192.168.1.42".to_string()),
                    access_code: Some("legacy-secret".to_string()),
                    access_code_configured: true,
                    access_code_binding_id: Some("11111111111111111111111111111111".to_string()),
                    access_code_stale_binding_ids: Vec::new(),
                    printer_serial: Some("TEST-SERIAL".to_string()),
                    last_error: None,
                    tls_identity: None,
                    observed_state: None,
                },
            )
            .map_err(|error| error.to_string())?;

        let state = test_state(&db_path);
        let credentials = state.credentials.clone();
        let credential_key =
            CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
                .map_err(|error| error.to_string())?;
        credentials
            .set(
                &credential_key,
                &SecretValue::from_utf8("stored-secret".to_string()),
            )
            .map_err(|error| error.to_string())?;
        let router = build_router(state);
        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let history = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/printer-settings?history_printer=printer_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(history.status(), StatusCode::OK);
        let history_body = to_bytes(history.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let history_json: serde_json::Value =
            serde_json::from_slice(&history_body).map_err(|error| error.to_string())?;
        assert_eq!(history_json["project_runs"], serde_json::json!([]));
        let response = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/printer-settings")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let payload: serde_json::Value =
            serde_json::from_slice(&body).map_err(|error| error.to_string())?;
        assert!(payload.get("project_runs").is_none());
        let config = payload["bambu_live_integrations"][0]["config"]
            .as_object()
            .ok_or_else(|| "missing sanitized Bambu integration config".to_string())?;

        assert!(config.get("access_code").is_none());
        assert_eq!(
            config
                .get("access_code_configured")
                .and_then(serde_json::Value::as_bool),
            Some(true)
        );
        assert!(config.get("host").is_some_and(serde_json::Value::is_null));
        assert!(config
            .get("printer_serial")
            .is_some_and(serde_json::Value::is_null));
        let payload_text = String::from_utf8(body.to_vec()).map_err(|error| error.to_string())?;
        assert!(!payload_text.contains("legacy-secret"));
        assert!(!payload_text.contains("stored-secret"));
        assert!(!payload_text.contains("192.168.1.42"));
        assert!(!payload_text.contains("TEST-SERIAL"));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_printer_settings_never_return_bambu_access_code failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_rejects_spool_delete_with_active_loan() {
    let db_path = temp_db_path("delete-spool-active-loan");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        CompanionService::new(db_path.to_string_lossy().to_string())
            .lend_spool(LendSpoolInput {
                spool_id: "spool_1".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: None,
                grams_out: Some(800),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;

        let delete_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/delete")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from("{}"))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(delete_spool.status(), StatusCode::BAD_REQUEST);
        let delete_body = to_bytes(delete_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let delete_text =
            String::from_utf8(delete_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(delete_text.contains("\"code\":\"inventory.spool.active_loan\""));
        assert!(!delete_text.contains("return it before deleting"));

        let active_loans = CompanionService::new(db_path.to_string_lossy().to_string())
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active_loans.len(), 1);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(error) = result {
        panic!("companion_api_rejects_spool_delete_with_active_loan failed: {error}");
    }
}

#[tokio::test]
async fn companion_api_registers_borrowed_in_spool() {
    let db_path = temp_db_path("borrowed-in");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let create_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/borrowed-in")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"owner_name":"Carla","owner_contact":"carla@example.com","ownership_note":"Return after fit-checks","material":"PETG","filament_name":"Prototype","color_name":"Blue","vendor":"Generic","initial_weight_g":860,"location":"Borrowed Shelf"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_spool.status(), StatusCode::OK);

        let create_body = to_bytes(create_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let create_text =
            String::from_utf8(create_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(create_text.contains("\"message\":\"Borrowed-in spool registered\""));
        let spool_id = extract_spool_id(&create_text)?;

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/spools/{spool_id}"))
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"ownership_type\":\"BORROWED_IN\""));
        assert!(detail_text.contains("\"owner_name\":\"Carla\""));
        assert!(detail_text.contains("\"remaining_g\":860"));
        assert!(detail_text.contains("\"loan_direction\":\"INBOUND\""));
        assert!(detail_text.contains("\"location_name\":\"Borrowed Shelf\""));

        let default_loans = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans?include_returned=true")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(default_loans.status(), StatusCode::OK);
        let default_loans_body = to_bytes(default_loans.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let default_loans_text = String::from_utf8(default_loans_body.to_vec())
            .map_err(|error| error.to_string())?;
        assert!(extract_loan_directions(&default_loans_text)?.is_empty());

        let all_loans = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/loans?include_returned=true&direction=ALL")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(all_loans.status(), StatusCode::OK);
        let all_loans_body = to_bytes(all_loans.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let all_loans_text =
            String::from_utf8(all_loans_body.to_vec()).map_err(|error| error.to_string())?;
        assert_eq!(
            extract_loan_directions(&all_loans_text)?,
            vec!["INBOUND".to_string()]
        );

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_registers_borrowed_in_spool failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_finds_spool_by_qr() {
    let db_path = temp_db_path("find-by-qr");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession { session_cookie, .. } =
            pair_test_session(&router, &db_path).await?;

        let lookup = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/by-qr?qr_code=qr-1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(lookup.status(), StatusCode::OK);

        let lookup_body = to_bytes(lookup.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let lookup_text =
            String::from_utf8(lookup_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(lookup_text.contains("\"id\":\"spool_1\""));
        assert!(lookup_text.contains("\"qr_code\":\"qr-1\""));
        assert!(lookup_text.contains("\"filament_name\":\"Basic\""));

        let lookup_by_spool_id = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/by-qr?qr_code=spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(lookup_by_spool_id.status(), StatusCode::OK);

        let lookup_by_spool_id_body = to_bytes(lookup_by_spool_id.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let lookup_by_spool_id_text = String::from_utf8(lookup_by_spool_id_body.to_vec())
            .map_err(|error| error.to_string())?;
        assert!(lookup_by_spool_id_text.contains("\"id\":\"spool_1\""));

        let missing = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/by-qr?qr_code=missing")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_finds_spool_by_qr failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_updates_borrowed_in_spool_metadata() {
    let db_path = temp_db_path("borrowed-in-update");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let create_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/borrowed-in")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"owner_name":"Carla","owner_contact":"carla@example.com","ownership_note":"Original owner note","material":"PETG","filament_name":"Prototype","color_name":"Blue","vendor":"Generic","initial_weight_g":860,"location":"Borrowed Shelf"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_spool.status(), StatusCode::OK);

        let create_body = to_bytes(create_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let create_text =
            String::from_utf8(create_body.to_vec()).map_err(|error| error.to_string())?;
        let spool_id = extract_spool_id(&create_text)?;

        let update_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/spools/{spool_id}/borrowed-in"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"owner_name":"Nora","owner_contact":"nora@example.com","ownership_note":"Return after finishing the sample set"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update_spool.status(), StatusCode::OK);

        let update_body = to_bytes(update_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let update_text =
            String::from_utf8(update_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(update_text.contains("\"message\":\"Borrowed-in spool details updated\""));

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/spools/{spool_id}"))
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"owner_name\":\"Nora\""));
        assert!(detail_text.contains("\"owner_contact\":\"nora@example.com\""));
        assert!(
            detail_text.contains(
                "\"ownership_note\":\"Return after finishing the sample set\""
            )
        );
        assert!(detail_text.contains("\"counterparty_name\":\"Nora\""));
        assert!(detail_text.contains("\"counterparty_contact\":\"nora@example.com\""));
        assert!(
            detail_text.contains(
                "\"counterparty_note\":\"Return after finishing the sample set\""
            )
        );
        assert!(detail_text.contains("\"event_type\":\"DETAILS_UPDATED\""));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_updates_borrowed_in_spool_metadata failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_updates_spool_status_and_location() {
    let db_path = temp_db_path("spool-details-update");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let update = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"qr_code":"qr-host-updated","status":"LOST","location":"Archive Bin","home_location":"Shelf C","spool_tare_weight_g":245,"ownership":{"ownership_type":"OWNED"},"purchase_price_batch_locked":true}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update.status(), StatusCode::OK);

        let update_body = to_bytes(update.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let update_text =
            String::from_utf8(update_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(update_text.contains("\"message\":\"Spool details updated\""));

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"status\":\"LOST\""));
        assert!(detail_text.contains("\"location_name\":\"Archive Bin\""));
        assert!(detail_text.contains("\"home_location_name\":\"Shelf C\""));
        assert!(detail_text.contains("\"spool_tare_weight_g\":245"));
        assert!(detail_text.contains("\"ownership_type\":\"OWNED\""));
        assert!(detail_text.contains("\"purchase_price_batch_locked\":true"));
        assert!(detail_text.contains("\"qr_code\":\"qr-host-updated\""));
        assert!(detail_text.contains("\"event_type\":\"DETAILS_UPDATED\""));

        let clear_qr = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"qr_code":null,"status":"LOST","location":"Archive Bin","home_location":"Shelf C"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(clear_qr.status(), StatusCode::OK);
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let cleared = db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after QR clear".to_string())?;
        assert_eq!(cleared.qr_code, None);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_updates_spool_status_and_location failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_updates_and_explicitly_clears_spool_receipt_metadata() {
    let db_path = temp_db_path("spool-receipt-metadata");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        } = pair_test_session(&router, &db_path).await?;

        let update = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"status":"IN_STOCK","purchase_metadata":{"purchase_price":199.0,"purchase_currency":"eur","purchase_date":"2026-08-20","batch_code":"lot-4","supplier_reference":"invoice-8"}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update.status(), StatusCode::OK);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let spool = db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after metadata update".to_string())?;
        assert_eq!(spool.qr_code.as_deref(), Some("qr-1"));
        assert_eq!(spool.purchase_price, Some(199.0));
        assert_eq!(spool.purchase_currency.as_deref(), Some("EUR"));
        assert_eq!(spool.purchase_date.as_deref(), Some("2026-08-20"));
        assert_eq!(spool.batch_code.as_deref(), Some("lot-4"));
        assert_eq!(spool.supplier_reference.as_deref(), Some("invoice-8"));
        drop(db);

        let invalid = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"status":"IN_STOCK","purchase_metadata":{"purchase_price":200.0}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
        let invalid_body = to_bytes(invalid.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let invalid_json: serde_json::Value =
            serde_json::from_slice(&invalid_body).map_err(|error| error.to_string())?;
        assert_eq!(
            invalid_json.get("code").and_then(|value| value.as_str()),
            Some("purchase_metadata.currency_required")
        );

        let clear = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"status":"IN_STOCK","purchase_metadata":{"purchase_price":null,"purchase_currency":null,"purchase_date":null,"batch_code":null,"supplier_reference":null}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(clear.status(), StatusCode::OK);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let spool = db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after metadata clear".to_string())?;
        assert_eq!(spool.purchase_price, None);
        assert_eq!(spool.purchase_currency, None);
        assert_eq!(spool.purchase_date, None);
        assert_eq!(spool.batch_code, None);
        assert_eq!(spool.supplier_reference, None);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_updates_and_explicitly_clears_spool_receipt_metadata failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_edits_borrowed_receipt_without_mutating_loan_or_placement() {
    let db_path = temp_db_path("borrowed-spool-receipt-only");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
        } = pair_test_session(&router, &db_path).await?;
        let service = CompanionService::new(db_path.to_string_lossy().to_string());

        service
            .lend_spool(LendSpoolInput {
                spool_id: "spool_1".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: Some("alice@example.test".to_string()),
                grams_out: Some(800),
                note: Some("Prototype run".to_string()),
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;

        let baseline_spool = service
            .get_spool("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after lend".to_string())?
            .spool;
        assert_eq!(baseline_spool.status, "BORROWED");
        let baseline_loans = service
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(baseline_loans.len(), 1);
        let baseline_loan = serde_json::to_value(&baseline_loans[0].loan)
            .map_err(|error| error.to_string())?;

        let update = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        serde_json::json!({
                            "status": "BORROWED",
                            "location": baseline_spool.location_id.clone(),
                            "home_location": baseline_spool.home_location_id.clone(),
                            "purchase_metadata": {
                                "purchase_price": 249.5,
                                "purchase_currency": "nok",
                                "purchase_date": "2026-08-21",
                                "batch_code": "LOT-7",
                                "supplier_reference": "PO-42"
                            }
                        })
                        .to_string(),
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update.status(), StatusCode::OK);

        let updated_spool = service
            .get_spool("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after receipt update".to_string())?
            .spool;
        assert_eq!(updated_spool.status, baseline_spool.status);
        assert_eq!(updated_spool.location_id, baseline_spool.location_id);
        assert_eq!(updated_spool.home_location_id, baseline_spool.home_location_id);
        assert_eq!(
            updated_spool.spool_tare_weight_g,
            baseline_spool.spool_tare_weight_g
        );
        assert_eq!(updated_spool.ownership_type, baseline_spool.ownership_type);
        assert_eq!(updated_spool.owner_name, baseline_spool.owner_name);
        assert_eq!(updated_spool.owner_contact, baseline_spool.owner_contact);
        assert_eq!(updated_spool.ownership_note, baseline_spool.ownership_note);
        assert_eq!(updated_spool.purchase_price, Some(249.5));
        assert_eq!(updated_spool.purchase_currency.as_deref(), Some("NOK"));
        assert_eq!(updated_spool.purchase_date.as_deref(), Some("2026-08-21"));
        assert_eq!(updated_spool.batch_code.as_deref(), Some("LOT-7"));
        assert_eq!(updated_spool.supplier_reference.as_deref(), Some("PO-42"));
        let updated_loans = service
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(updated_loans.len(), 1);
        assert_eq!(
            serde_json::to_value(&updated_loans[0].loan)
                .map_err(|error| error.to_string())?,
            baseline_loan
        );

        let update_safe_nonplacement_details = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        serde_json::json!({
                            "status": "BORROWED",
                            "location": baseline_spool.location_id.clone(),
                            "home_location": baseline_spool.home_location_id.clone(),
                            "spool_tare_weight_g": 245,
                            "purchase_metadata": {
                                "purchase_price": 249.5,
                                "purchase_currency": "NOK",
                                "purchase_date": "2026-08-21",
                                "batch_code": "LOT-7",
                                "supplier_reference": "PO-42"
                            },
                            "purchase_price_batch_locked": true
                        })
                        .to_string(),
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update_safe_nonplacement_details.status(), StatusCode::OK);

        let details_updated_spool = service
            .get_spool("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after non-placement update".to_string())?
            .spool;
        assert_eq!(details_updated_spool.status, baseline_spool.status);
        assert_eq!(
            details_updated_spool.location_id,
            baseline_spool.location_id
        );
        assert_eq!(
            details_updated_spool.home_location_id,
            baseline_spool.home_location_id
        );
        assert_eq!(details_updated_spool.spool_tare_weight_g, Some(245));
        assert_eq!(
            details_updated_spool.ownership_type,
            baseline_spool.ownership_type
        );
        assert_eq!(details_updated_spool.owner_name, baseline_spool.owner_name);
        assert_eq!(details_updated_spool.owner_contact, baseline_spool.owner_contact);
        assert_eq!(details_updated_spool.ownership_note, baseline_spool.ownership_note);
        assert_eq!(details_updated_spool.purchase_price, Some(249.5));
        assert_eq!(
            details_updated_spool.purchase_currency.as_deref(),
            Some("NOK")
        );
        assert_eq!(
            details_updated_spool.purchase_date.as_deref(),
            Some("2026-08-21")
        );
        assert_eq!(details_updated_spool.batch_code.as_deref(), Some("LOT-7"));
        assert_eq!(
            details_updated_spool.supplier_reference.as_deref(),
            Some("PO-42")
        );
        assert!(details_updated_spool.purchase_price_batch_locked);
        let details_updated_loans = service
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(details_updated_loans.len(), 1);
        assert_eq!(
            serde_json::to_value(&details_updated_loans[0].loan)
                .map_err(|error| error.to_string())?,
            baseline_loan
        );

        let ownership_mutation = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        serde_json::json!({
                            "status": "BORROWED",
                            "location": baseline_spool.location_id.clone(),
                            "home_location": baseline_spool.home_location_id.clone(),
                            "ownership": {
                                "ownership_type": "BORROWED_IN",
                                "owner_name": "External owner"
                            }
                        })
                        .to_string(),
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(ownership_mutation.status(), StatusCode::BAD_REQUEST);
        let ownership_error_body = to_bytes(ownership_mutation.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let ownership_error: serde_json::Value = serde_json::from_slice(&ownership_error_body)
            .map_err(|error| error.to_string())?;
        assert_eq!(
            ownership_error["code"],
            "inventory.spool.loaned_edit_blocked"
        );

        let placement_mutation = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"status":"BORROWED","location":"Shelf B","home_location":"Shelf C","spool_tare_weight_g":245,"ownership":{"ownership_type":"OWNED"},"purchase_metadata":{"purchase_price":250.0,"purchase_currency":"NOK"}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(placement_mutation.status(), StatusCode::BAD_REQUEST);

        let status_mutation = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"status":"IN_STOCK","purchase_metadata":{"purchase_price":250.0,"purchase_currency":"NOK"}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(status_mutation.status(), StatusCode::BAD_REQUEST);

        let clear = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"status":"BORROWED","purchase_metadata":{"purchase_price":null,"purchase_currency":null,"purchase_date":null,"batch_code":null,"supplier_reference":null}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(clear.status(), StatusCode::OK);

        let cleared_spool = service
            .get_spool("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "spool_1 missing after receipt clear".to_string())?
            .spool;
        assert_eq!(cleared_spool.status, baseline_spool.status);
        assert_eq!(cleared_spool.location_id, baseline_spool.location_id);
        assert_eq!(cleared_spool.home_location_id, baseline_spool.home_location_id);
        assert_eq!(cleared_spool.spool_tare_weight_g, Some(245));
        assert_eq!(cleared_spool.ownership_type, baseline_spool.ownership_type);
        assert_eq!(cleared_spool.owner_name, baseline_spool.owner_name);
        assert_eq!(cleared_spool.owner_contact, baseline_spool.owner_contact);
        assert_eq!(cleared_spool.ownership_note, baseline_spool.ownership_note);
        assert_eq!(cleared_spool.purchase_price, None);
        assert_eq!(cleared_spool.purchase_currency, None);
        assert_eq!(cleared_spool.purchase_date, None);
        assert_eq!(cleared_spool.batch_code, None);
        assert_eq!(cleared_spool.supplier_reference, None);
        assert!(cleared_spool.purchase_price_batch_locked);
        let cleared_loans = service
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(cleared_loans.len(), 1);
        assert_eq!(
            serde_json::to_value(&cleared_loans[0].loan)
                .map_err(|error| error.to_string())?,
            baseline_loan
        );
        assert_eq!(
            service
                .list_spool_history("spool_1", 100)
                .map_err(|error| error.to_string())?
                .into_iter()
                .filter(|event| event.event_type == "PURCHASE_METADATA_UPDATED")
                .count(),
            2
        );

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_edits_borrowed_receipt_without_mutating_loan_or_placement failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_preserves_location_when_status_update_omits_location() {
    let db_path = temp_db_path("spool-details-status-only");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let update_location = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"status":"IN_STOCK","location":"Shelf A"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update_location.status(), StatusCode::OK);

        let update_status = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"status":"LOST"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update_status.status(), StatusCode::OK);

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"status\":\"LOST\""));
        assert!(detail_text.contains("\"location_name\":\"Shelf A\""));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_preserves_location_when_status_update_omits_location failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_clears_location_when_status_update_sends_null_location() {
    let db_path = temp_db_path("spool-details-clear-location");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let update_location = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"status":"IN_STOCK","location":"Shelf A"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update_location.status(), StatusCode::OK);

        let clear_location = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"status":"IN_STOCK","location":null}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(clear_location.status(), StatusCode::OK);

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);

        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"status\":\"IN_STOCK\""));
        assert!(detail_text.contains("\"location_id\":null"));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_clears_location_when_status_update_sends_null_location failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_allows_common_details_but_rejects_placement_edits_for_loaded_spools() {
    let db_path = temp_db_path("spool-details-reject-loaded");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let printer_overview = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/printers/overview")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(printer_overview.status(), StatusCode::OK);
        let printer_body = to_bytes(printer_overview.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let printer_text =
            String::from_utf8(printer_body.to_vec()).map_err(|error| error.to_string())?;
        let slot_id = extract_first_slot_id(&printer_text)?;

        let assign = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/printers/printer_1/slots/{slot_id}/assignment"
                    ))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"spool_id":"spool_1"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(assign.status(), StatusCode::OK);

        let common_update = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"status":"ASSIGNED","home_location":"Shelf C","spool_tare_weight_g":247,"ownership":{"ownership_type":"OWNED"}}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(common_update.status(), StatusCode::OK);

        let detail = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/spools/spool_1")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail.status(), StatusCode::OK);
        let detail_body = to_bytes(detail.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_text =
            String::from_utf8(detail_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(detail_text.contains("\"status\":\"ASSIGNED\""));
        assert!(detail_text.contains("\"home_location_name\":\"Shelf C\""));
        assert!(detail_text.contains("\"spool_tare_weight_g\":247"));

        let update = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/details")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"status":"IN_STOCK","location":"Shelf B"}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(update.status(), StatusCode::BAD_REQUEST);

        let update_body = to_bytes(update.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let update_text =
            String::from_utf8(update_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(update_text.contains("\"code\":\"inventory.spool.loaded_edit_blocked\""));
        assert!(!update_text.contains("Loaded spools use printer-slot actions"));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_allows_common_details_but_rejects_placement_edits_for_loaded_spools failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_hands_back_borrowed_in_spool() {
    let db_path = temp_db_path("borrowed-in-hand-back");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let create_spool = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/borrowed-in")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"owner_name":"Carla","owner_contact":"carla@example.com","ownership_note":"Return after fixture print","material":"PETG","filament_name":"Prototype","color_name":"Blue","vendor":"Generic","initial_weight_g":860,"location":"Borrowed Shelf"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_spool.status(), StatusCode::OK);

        let create_body = to_bytes(create_spool.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let create_text =
            String::from_utf8(create_body.to_vec()).map_err(|error| error.to_string())?;
        let spool_id = extract_spool_id(&create_text)?;

        let detail_before = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/spools/{spool_id}"))
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail_before.status(), StatusCode::OK);

        let detail_before_body = to_bytes(detail_before.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let detail_before_text = String::from_utf8(detail_before_body.to_vec())
            .map_err(|error| error.to_string())?;
        let loan_id = extract_active_loan_id_from_spool_detail(&detail_before_text)?
            .ok_or_else(|| "missing active inbound loan id".to_string())?;

        let hand_back = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/loans/{loan_id}/hand-back"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"returned_grams":780,"note":"Handed back after fixture print"}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(hand_back.status(), StatusCode::OK);

        let hand_back_body = to_bytes(hand_back.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let hand_back_text = String::from_utf8(hand_back_body.to_vec())
            .map_err(|error| error.to_string())?;
        assert!(hand_back_text.contains("\"message\":\"Borrowed-in spool handed back\""));
        assert!(hand_back_text.contains("\"returned_grams\":780"));
        assert!(hand_back_text.contains("\"loan_direction\":\"INBOUND\""));

        let detail_after = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/spools/{spool_id}"))
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(detail_after.status(), StatusCode::NOT_FOUND);

        let inventory_after = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools?limit=500&offset=0")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(inventory_after.status(), StatusCode::OK);
        let inventory_after_body = to_bytes(inventory_after.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let inventory_after_text = String::from_utf8(inventory_after_body.to_vec())
            .map_err(|error| error.to_string())?;
        assert!(!inventory_after_text.contains(&spool_id));

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_hands_back_borrowed_in_spool failed: {message}");
    }
}

#[tokio::test]
async fn companion_shell_route_serves_browser_ui() {
    let db_path = temp_db_path("shell");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let missing_host = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(missing_host.status(), StatusCode::FORBIDDEN);
        assert_no_store(missing_host.headers());

        let root_response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(root_response.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(
            root_response
                .headers()
                .get(axum::http::header::LOCATION)
                .and_then(|value| value.to_str().ok()),
            Some("/companion")
        );
        assert_no_store(root_response.headers());

        let response = router
            .oneshot(
                Request::builder()
                    .uri("/companion")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(response.status(), StatusCode::OK);
        let cache_control = response
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        assert!(cache_control.contains("no-store"));

        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let body_text = String::from_utf8(body.to_vec()).map_err(|error| error.to_string())?;
        assert!(body_text.contains("Filament Manager Companion"));
        assert!(body_text.contains("/companion/icon-light.png"));
        assert!(body_text.contains("companion-favicon"));
        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_shell_route_serves_browser_ui failed: {message}");
    }
}

#[tokio::test]
async fn companion_shell_route_serves_module_assets() {
    let db_path = temp_db_path("shell-assets");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let rejected_host = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion/companion_api_client.js")
                    .header("host", "localhost:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(rejected_host.status(), StatusCode::FORBIDDEN);
        assert_no_store(rejected_host.headers());

        let module_response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion/companion_api_client.js")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(module_response.status(), StatusCode::OK);
        let module_cache_control = module_response
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        assert_eq!(module_cache_control, "private, no-cache");
        let module_etag = module_response
            .headers()
            .get(axum::http::header::ETAG)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string();
        assert!(module_etag.starts_with("W/\""));
        assert_eq!(
            module_response
                .headers()
                .get(axum::http::header::VARY)
                .and_then(|value| value.to_str().ok()),
            Some("accept-encoding")
        );

        let module_body = to_bytes(module_response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let module_text =
            String::from_utf8(module_body.to_vec()).map_err(|error| error.to_string())?;
        assert!(module_text.contains("createCompanionApiClient"));

        let not_modified = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion/companion_api_client.js")
                    .header("host", "127.0.0.1:4278")
                    .header(axum::http::header::IF_NONE_MATCH, &module_etag)
                    .header(axum::http::header::ACCEPT_ENCODING, "gzip")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(not_modified.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            not_modified
                .headers()
                .get(axum::http::header::CACHE_CONTROL)
                .and_then(|value| value.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            not_modified
                .headers()
                .get(axum::http::header::ETAG)
                .and_then(|value| value.to_str().ok()),
            Some(module_etag.as_str())
        );
        let not_modified_body = to_bytes(not_modified.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        assert!(not_modified_body.is_empty());

        let gzip_response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion/companion_api_client.js")
                    .header("host", "127.0.0.1:4278")
                    .header(axum::http::header::ACCEPT_ENCODING, "br, gzip;q=0.7")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(gzip_response.status(), StatusCode::OK);
        assert_eq!(
            gzip_response
                .headers()
                .get(axum::http::header::CONTENT_ENCODING)
                .and_then(|value| value.to_str().ok()),
            Some("gzip")
        );
        let gzip_body = to_bytes(gzip_response.into_body(), usize::MAX)
            .await
            .map_err(|error| error.to_string())?;
        let mut decoder = GzDecoder::new(gzip_body.as_ref());
        let mut decoded = String::new();
        decoder
            .read_to_string(&mut decoded)
            .map_err(|error| error.to_string())?;
        assert!(decoded.contains("createCompanionApiClient"));

        let served_assets: HashMap<&str, _> = companion_browser_assets().collect();
        for (asset_path, asset) in companion_browser_assets() {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/companion/{asset_path}"))
                        .header("host", "127.0.0.1:4278")
                        .body(Body::empty())
                        .map_err(|error| error.to_string())?,
                )
                .await
                .expect("the Companion router is infallible");
            assert_eq!(response.status(), StatusCode::OK);
            let content_type = response
                .headers()
                .get(axum::http::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default();
            assert_eq!(content_type, asset.content_type);
            assert_eq!(
                response
                    .headers()
                    .get(axum::http::header::CACHE_CONTROL)
                    .and_then(|value| value.to_str().ok()),
                Some("private, no-cache")
            );
            assert!(response
                .headers()
                .get(axum::http::header::ETAG)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|etag| etag.starts_with("W/\"")));

            if asset_path.ends_with(".js") {
                for import_path in companion_browser_relative_imports(asset.content) {
                    assert!(
                        served_assets.contains_key(import_path.as_str()),
                        "{asset_path} imports {import_path}, but it is not served by the companion asset router"
                    );
                }
            }
        }

        let icon_response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/companion/icon-dark.png")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(icon_response.status(), StatusCode::OK);
        let icon_content_type = icon_response
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        assert!(icon_content_type.starts_with("image/png"));

        let missing_asset = router
            .oneshot(
                Request::builder()
                    .uri("/companion/missing.js")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(missing_asset.status(), StatusCode::NOT_FOUND);
        assert_no_store(missing_asset.headers());

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_shell_route_serves_module_assets failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_success_auth_and_error_responses_are_no_store() {
    let db_path = temp_db_path("cache-policy");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let health = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(health.status(), StatusCode::OK);
        assert_no_store(health.headers());

        let auth_status = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/session")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(auth_status.status(), StatusCode::OK);
        assert_no_store(auth_status.headers());

        let unauthorized = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/inventory/spools")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
        assert_no_store(unauthorized.headers());

        let unknown_api_route = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/not-a-route")
                    .header("host", "127.0.0.1:4278")
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(unknown_api_route.status(), StatusCode::NOT_FOUND);
        assert_no_store(unknown_api_route.headers());

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_success_auth_and_error_responses_are_no_store failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_rejects_invalid_browser_lend_request() {
    let db_path = temp_db_path("invalid-lend");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));

        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let missing_borrower = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/spools/spool_1/lend")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"borrower_name":"   ","grams_out":700}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(missing_borrower.status(), StatusCode::BAD_REQUEST);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_rejects_invalid_browser_lend_request failed: {message}");
    }
}

#[tokio::test]
async fn companion_api_location_lifecycle_merge_revision_and_spool_names_are_consistent() {
    let db_path = temp_db_path("location-lifecycle");
    let result = async {
        seed_db(&db_path)?;
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;
        let revision_before = FilamentDatabase::open(&db_path)
            .map_err(|error| error.to_string())?
            .library_domain_revisions()
            .map_err(|error| error.to_string())?
            .inventory;

        let create_source = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(
                        r#"{"name":" Source   Shelf ","parent_id":null}"#,
                    ))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_source.status(), StatusCode::OK);
        let source: serde_json::Value = serde_json::from_slice(
            &to_bytes(create_source.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        let source_id = source["id"]
            .as_str()
            .ok_or_else(|| "source id missing".to_string())?
            .to_string();
        assert!(source_id.starts_with("location_"));

        let create_target = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(r#"{"name":"Target Shelf","parent_id":null}"#))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(create_target.status(), StatusCode::OK);
        let target: serde_json::Value = serde_json::from_slice(
            &to_bytes(create_target.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        let target_id = target["id"]
            .as_str()
            .ok_or_else(|| "target id missing".to_string())?
            .to_string();

        let rename = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/locations/{source_id}/rename"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(format!(
                        r#"{{"location_id":"{source_id}","name":"Renamed Source"}}"#
                    )))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(rename.status(), StatusCode::OK);
        let renamed: serde_json::Value = serde_json::from_slice(
            &to_bytes(rename.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        assert_eq!(renamed["id"], source_id);
        assert_eq!(renamed["name"], "Renamed Source");

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.connection()
            .execute(
                "UPDATE filament_spools
                 SET location_id = ?1, home_location_id = ?1
                 WHERE id = 'spool_1'",
                [&source_id],
            )
            .map_err(|error| error.to_string())?;
        drop(db);

        let merge = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/locations/merge")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(format!(
                        r#"{{"source_id":"{source_id}","target_id":"{target_id}"}}"#
                    )))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(merge.status(), StatusCode::OK);
        let merge_result: serde_json::Value = serde_json::from_slice(
            &to_bytes(merge.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        assert_eq!(merge_result["affected_spools"], 1);

        let referenced_delete = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/locations/{target_id}/delete"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(format!(r#"{{"location_id":"{target_id}"}}"#)))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(referenced_delete.status(), StatusCode::BAD_REQUEST);
        let referenced_delete_error: serde_json::Value = serde_json::from_slice(
            &to_bytes(referenced_delete.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        assert_eq!(
            referenced_delete_error["code"],
            "inventory.location.has_references"
        );

        let delete_merged_source = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/locations/{source_id}/delete"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(format!(r#"{{"location_id":"{source_id}"}}"#)))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(delete_merged_source.status(), StatusCode::OK);
        let deleted_source: serde_json::Value = serde_json::from_slice(
            &to_bytes(delete_merged_source.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        assert_eq!(deleted_source["id"], source_id);
        assert_eq!(deleted_source["reference_count"], 0);
        assert_eq!(deleted_source["can_delete"], true);

        let spools = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/spools?limit=10&offset=0")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(spools.status(), StatusCode::OK);
        let spools_json: serde_json::Value = serde_json::from_slice(
            &to_bytes(spools.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        let moved = spools_json
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["spool"]["id"] == "spool_1"))
            .ok_or_else(|| "moved spool missing".to_string())?;
        assert_eq!(moved["spool"]["location_id"], target_id);
        assert_eq!(moved["location_name"], "Target Shelf");

        let archive = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/locations/{target_id}/archive"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(format!(r#"{{"location_id":"{target_id}"}}"#)))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(archive.status(), StatusCode::OK);

        let active = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/library/locations")
                    .header("host", "127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .body(Body::empty())
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        let active_json: serde_json::Value = serde_json::from_slice(
            &to_bytes(active.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        assert!(active_json
            .as_array()
            .is_some_and(|rows| rows.iter().all(|row| row["id"] != target_id)));

        let restore = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/locations/{target_id}/restore"))
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(format!(r#"{{"location_id":"{target_id}"}}"#)))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(restore.status(), StatusCode::OK);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        assert!(
            db.library_domain_revisions()
                .map_err(|error| error.to_string())?
                .inventory
                > revision_before
        );
        let history_count: i64 = db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'spool_1' AND event_type = 'LOCATION_MERGED'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(history_count, 1);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_api_location_lifecycle_merge_revision_and_spool_names_are_consistent failed: {message}"
        );
    }
}

#[tokio::test]
async fn companion_api_executes_one_atomic_inventory_bulk_request() {
    let db_path = temp_db_path("inventory-bulk-mutation");
    let result = async {
        seed_db(&db_path)?;
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let preconditions = ["spool_1", "spool_2"]
            .into_iter()
            .map(|spool_id| {
                let spool = db
                    .get_spool_by_id(spool_id)
                    .map_err(|error| error.to_string())?
                    .ok_or_else(|| format!("missing seeded spool {spool_id}"))?;
                Ok(serde_json::json!({
                    "spool_id": spool.id,
                    "expected_status": spool.status,
                    "expected_location_id": spool.location_id,
                    "expected_home_location_id": spool.home_location_id,
                    "expected_active_loan": false,
                    "expected_assigned_to_printer": false,
                }))
            })
            .collect::<Result<Vec<_>, String>>()?;
        drop(db);

        let payload = serde_json::json!({
            "action": "STATUS",
            "expected_affected_count": 2,
            "spools": preconditions,
            "target_status": "EMPTY",
        });
        let router = build_router(test_state(&db_path));
        let AuthenticatedTestSession {
            session_cookie,
            csrf_token,
            ..
        } = pair_test_session(&router, &db_path).await?;

        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/inventory/bulk-mutations")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(payload.to_string()))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(response.status(), StatusCode::OK);
        let receipt: serde_json::Value = serde_json::from_slice(
            &to_bytes(response.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        assert_eq!(receipt["affected_count"], 2);
        assert_eq!(receipt["committed"], true);
        assert_eq!(receipt["history_spool_count"], 2);

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        for spool_id in ["spool_1", "spool_2"] {
            let spool = db
                .get_spool_by_id(spool_id)
                .map_err(|error| error.to_string())?
                .ok_or_else(|| format!("missing mutated spool {spool_id}"))?;
            assert_eq!(spool.status, "EMPTY");
            let history_count: i64 = db
                .connection()
                .query_row(
                    "SELECT COUNT(*) FROM spool_history_events
                     WHERE spool_id = ?1 AND event_type = 'STATUS_UPDATED'",
                    [spool_id],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;
            assert_eq!(history_count, 1);
        }
        drop(db);

        let stale = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/inventory/bulk-mutations")
                    .header("content-type", "application/json")
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("cookie", format!("bfm_companion_session={session_cookie}"))
                    .header(COMPANION_CSRF_HEADER, &csrf_token)
                    .body(Body::from(payload.to_string()))
                    .map_err(|error| error.to_string())?,
            )
            .await
            .expect("the Companion router is infallible");
        assert_eq!(stale.status(), StatusCode::BAD_REQUEST);
        let stale_error: serde_json::Value = serde_json::from_slice(
            &to_bytes(stale.into_body(), usize::MAX)
                .await
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        assert!(stale_error["code"]
            .as_str()
            .is_some_and(|code| code.starts_with("inventory.bulk.")));

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        let history_count: i64 = db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id IN ('spool_1', 'spool_2') AND event_type = 'STATUS_UPDATED'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(history_count, 2);

        Ok::<(), String>(())
    }
    .await;

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_api_executes_one_atomic_inventory_bulk_request failed: {message}");
    }
}

#[test]
fn async_companion_handlers_keep_blocking_io_behind_the_executor() {
    let sources = [
        include_str!("companion_api.rs"),
        include_str!("companion_inventory_bulk_write_api.rs"),
        include_str!("companion_inventory_read_api.rs"),
        include_str!("companion_library_api.rs"),
        include_str!("companion_location_api.rs"),
        include_str!("companion_wishlist_write_api.rs"),
    ];
    let blocking_io_markers = [
        "FilamentDatabase::open",
        "StatisticsEngine::open",
        ".service",
        ".open_db(",
        "find_active_session(",
        "find_active_trusted_lan_browser(",
        "lock_secure_credential_mutation(",
        ".credentials.",
    ];

    for source in sources {
        for section in source.split("pub(super) async fn ").skip(1) {
            let name = section
                .split_once('(')
                .map(|(name, _)| name.trim())
                .expect("async companion handler name");
            let contains_blocking_io = blocking_io_markers
                .iter()
                .any(|marker| section.contains(marker));
            if contains_blocking_io {
                assert!(
                    section.contains(".run_blocking("),
                    "{name} performs blocking I/O without the Companion executor"
                );
            }
        }
    }
}

#[tokio::test]
async fn project_photo_requires_session_csrf_and_a_fresh_code() {
    use base64::Engine;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("photos.db");
    seed_db(&path).unwrap();
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();
    let send = |route: &str, data: &str, csrf: &str, cookie: &str| {
        let request = Request::builder()
            .method("POST")
            .uri(route)
            .header("content-type", "application/json")
            .header("host", "127.0.0.1:4278")
            .header("origin", "http://127.0.0.1:4278")
            .header("cookie", format!("bfm_companion_session={cookie}"))
            .header(COMPANION_CSRF_HEADER, csrf)
            .body(Body::from(serde_json::to_string(data).unwrap()))
            .unwrap();
        router.clone().oneshot(request)
    };
    let upload = "/api/v1/project-photos";
    let take = "/api/v1/library/project-photo";
    let csrf = &session.csrf_token;
    let cookie = &session.session_cookie;
    let image =
        base64::engine::general_purpose::STANDARD.encode(include_bytes!("../icons/dock-light.png"));
    assert_eq!(
        send(upload, &image, csrf, "bad").await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(upload, &image, "bad", cookie).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(upload, "YWJj", csrf, cookie).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        send(upload, &"x".repeat(1024 * 1024), csrf, cookie)
            .await
            .unwrap()
            .status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    let response = send(upload, &image, csrf, cookie).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let code: String =
        serde_json::from_slice(&to_bytes(response.into_body(), 100).await.unwrap()).unwrap();
    assert_eq!(
        send(take, &code, "bad", cookie).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let response = send(take, &code, csrf, cookie).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let result: String =
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap())
            .unwrap();
    assert_eq!(result, image);
    assert_eq!(
        send(take, &code, csrf, cookie).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

fn paired_project_request(
    route: &str,
    request: serde_json::Value,
    session_cookie: &str,
    device: &str,
    csrf: &str,
    library: &str,
) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(route)
        .header("host", "127.0.0.1:4278")
        .header("origin", "http://127.0.0.1:4278")
        .header("content-type", "application/json")
        .header(
            "cookie",
            format!(
                "bfm_companion_session={}; bfm_trusted_lan_device={device}",
                session_cookie
            ),
        )
        .header(COMPANION_CSRF_HEADER, csrf)
        .body(Body::from(
            serde_json::json!({"request":request,"library":library}).to_string(),
        ))
        .unwrap()
}

#[tokio::test]
async fn project_library_paired_host_exchanges_versions_and_rejects_stale_devices() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("projects.db");
    seed_db(&path).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let library = db.save_library_sync_settings(&settings).unwrap().library_id;
    let router = build_router(test_state(&path));
    let (session, device_cookie) = pair_test_device(&router, &path).await.unwrap();
    let send =
        |route: &str, request: serde_json::Value, device: &str, csrf: &str, library: &str| {
            router.clone().oneshot(paired_project_request(
                route,
                request,
                &session.session_cookie,
                device,
                csrf,
                library,
            ))
        };
    use crate::project_library::{READ, WRITE};
    let csrf = &session.csrf_token;
    let device = &device_cookie;
    let id = crate::bambu_live::tls_identity::sha256_hex(b"abc");
    db.connection()
        .execute(
            "INSERT INTO printer_live_usage_sessions
         (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success)
         VALUES ('snow-job','printer_1','s1','2026-01-01','2026-01-02','2026-01-02','COMPLETED',1)",
            [],
        )
        .unwrap();
    let model = serde_json::json!({"project":{"filename":"snow.3mf","digest":id,"plates":[],"cover":"x".repeat(70000),
        "historyRun":"snow-job","printer":"Bench Printer"},"saved":1,"archived":false});
    let save = serde_json::json!({"op":"save","entries":[{"id":id,"model":model.to_string(),"original":r#"{"name":"snow.3mf","bytes":"YWJj"}"#}]});
    for (key, token, lib, status) in [
        (
            "bad",
            csrf.as_str(),
            library.as_str(),
            StatusCode::FORBIDDEN,
        ),
        (device.as_str(), "bad", &library, StatusCode::FORBIDDEN),
        (device, csrf, "other", StatusCode::CONFLICT),
    ] {
        assert_eq!(
            send(WRITE, save.clone(), key, token, lib)
                .await
                .unwrap()
                .status(),
            status
        );
    }
    assert_eq!(
        send(WRITE, save.clone(), device, csrf, &library)
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let status = |token: &str| {
        router.clone().oneshot(
            Request::builder()
                .uri("/api/v1/library/overview")
                .header("host", "127.0.0.1:4278")
                .header(
                    "cookie",
                    format!(
                        "bfm_companion_session={}; bfm_trusted_lan_device={token}",
                        session.session_cookie
                    ),
                )
                .body(Body::empty())
                .unwrap(),
        )
    };
    db.set_setting(
        "local_automatic_backup_v1",
        r#"{"enabled":true,"failed":false,"folder":"PRIVATE_PATH","copies":[]}"#,
    )
    .unwrap();
    assert_eq!(
        status("other").await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let summary = status(device).await.unwrap();
    assert_eq!(summary.status(), StatusCode::OK);
    let bytes = to_bytes(summary.into_body(), 4096).await.unwrap();
    let facts: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(facts["counts"]["projects"], 1);
    assert_eq!(facts["counts"]["originals"], 1);
    assert_eq!(facts["backup"]["enabled"], true);
    assert_eq!(facts["library_id"], library);
    for private in [
        "PRIVATE_PATH",
        "snow.3mf",
        "YWJj",
        "snow-job",
        "Bench Printer",
    ] {
        assert!(!facts.to_string().contains(private));
    }

    assert_eq!(
        send(WRITE, save, device, csrf, &library)
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let response = send(
        READ,
        serde_json::json!({"op":"changes","after":0}),
        device,
        csrf,
        &library,
    )
    .await
    .unwrap();
    let page: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 100000).await.unwrap()).unwrap();
    assert_eq!(page["rows"][0]["model"], model.to_string());
    assert_eq!(page["printer_names"]["printer_1"], "Bench Printer");
    assert_eq!(page["run_printers"]["snow-job"], "printer_1");
    assert!(page["original"].is_null());

    // A paired client with an up-to-date project still receives a rename.
    db.upsert_printer_with_ams("printer_1", "Bambu X1C", "Studio", 1, 1)
        .unwrap();
    let response = send(
        READ,
        serde_json::json!({"op":"changes","after":1}),
        device,
        csrf,
        &library,
    )
    .await
    .unwrap();
    let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
    let delta: crate::backend::database_project_library::ProjectResponse =
        crate::project_library::read_response(bytes.as_ref()).unwrap();
    assert!(delta.rows.is_empty() && delta.run_printers.is_empty());
    assert_eq!(delta.printer_names.unwrap()["printer_1"], "Studio");
    let response = send(
        READ,
        serde_json::json!({"op":"original","id":id,"revision":1}),
        device,
        csrf,
        &library,
    )
    .await
    .unwrap();
    let page: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1000).await.unwrap()).unwrap();
    assert!(page["original"].as_str().unwrap().contains("YWJj"));

    // Exercise the same endpoints a second desktop uses after a library refresh.
    // A restore receipt can exceed the normal small write-response limit.
    let album =
        serde_json::json!({"digest":id,"revision":1,"images":["a".repeat(140_000)]}).to_string();
    let update = serde_json::json!({"op":"save","entries":[{"id":id,"expected":1,"album":album}]});
    assert_eq!(
        send(WRITE, update, device, csrf, &library)
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let action = |trash: &str, expected: i64| serde_json::json!({"op":"save","entries":[{"id":id,"expected":expected,"trash":trash}]});
    let response = send(WRITE, action("move", 2), device, csrf, &library)
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let deleted: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(deleted["trash_supported"], true);
    assert_eq!(deleted["rows"][0]["trash"]["photos"], 1);
    assert_eq!(deleted["rows"][0]["trash"]["original"], true);
    assert!(deleted["rows"][0]["model"].is_null());
    assert!(deleted["rows"][0]["album"].is_null());

    let hidden = status(device).await.unwrap();
    let summary: serde_json::Value =
        serde_json::from_slice(&to_bytes(hidden.into_body(), 4096).await.unwrap()).unwrap();
    for field in ["projects", "originals", "photos"] {
        assert_eq!(summary["counts"][field], 0);
    }
    assert_eq!(
        send(
            READ,
            serde_json::json!({"op":"original","id":id,"revision":3}),
            device,
            csrf,
            &library
        )
        .await
        .unwrap()
        .status(),
        StatusCode::CONFLICT
    );
    let response = send(WRITE, action("restore", 3), device, csrf, &library)
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), 300_000).await.unwrap();
    let restored: serde_json::Value =
        crate::project_library::read_response(bytes.as_ref()).unwrap();
    assert_eq!(restored["rows"][0]["album"], album);
    assert_eq!(restored["run_printers"]["snow-job"], "printer_1");
    assert_eq!(restored["printer_names"]["printer_1"], "Studio");
    assert_eq!(restored["rows"][0]["has_original"], true);
    assert!(restored["rows"][0]["trash"].is_null());
    assert!(restored["original"].is_null());
    // Another desktop still has the old Trash dialog open.
    assert_eq!(
        send(WRITE, action("purge", 3), device, csrf, &library)
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let visible = status(device).await.unwrap();
    let summary: serde_json::Value =
        serde_json::from_slice(&to_bytes(visible.into_body(), 4096).await.unwrap()).unwrap();
    for field in ["projects", "originals", "photos"] {
        assert_eq!(summary["counts"][field], 1);
    }
}
