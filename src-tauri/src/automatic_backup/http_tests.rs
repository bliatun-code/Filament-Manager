use super::*;
use serde_json::{json, Value};

#[tokio::test]
async fn automatic_backup_rejects_browser_sessions_invalid_csrf_and_unapproved_file_access() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("backups.db");
    seed_db(&path).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let library = db.save_library_sync_settings(&settings).unwrap().library_id;
    let router = build_router(test_state(&path));
    let (session, token) = pair_test_device(&router, &path).await.unwrap();
    let (_, other) = pair_test_device(&router, &path).await.unwrap();
    let policy =
        json!({"folder":"LOCAL_ONLY","enabled":true,"failed":false,"copies":[]}).to_string();
    let key = "local_automatic_backup_v1";
    db.set_setting(key, &policy).unwrap();
    let send = |method: &str, suffix: &str, device: &str, csrf: &str, body: Value| {
        let cookie = format!("{COMPANION_SESSION_COOKIE}={}", session.session_cookie);
        let cookie = if device.is_empty() {
            cookie
        } else {
            format!("{cookie}; {COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device}")
        };
        router.clone().oneshot(
            Request::builder()
                .method(method)
                .uri(format!("/api/v1/library/automatic-backup{suffix}"))
                .header("host", "127.0.0.1:4278")
                .header("origin", "http://127.0.0.1:4278")
                .header("cookie", cookie)
                .header("content-type", "application/json")
                .header(COMPANION_CSRF_HEADER, csrf)
                .body(if body.is_null() {
                    Body::empty()
                } else {
                    Body::from(body.to_string())
                })
                .unwrap(),
        )
    };
    let csrf = &session.csrf_token;
    // Browsers only send the persistent device cookie to /auth. A desktop
    // session cannot be combined with a different device's credential either.
    for device in ["", other.as_str()] {
        for suffix in ["", "/id/download", "/id/verify"] {
            let response = send("GET", suffix, device, csrf, Value::Null)
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::FORBIDDEN);
            assert_no_store(response.headers());
        }
    }
    let response = send("GET", "", &token, csrf, Value::Null).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_no_store(response.headers());
    let status: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert!(status["management"].is_null());
    assert_eq!(status["device_code"].as_str().unwrap().len(), 10);
    assert!(!status.to_string().contains("LOCAL_ONLY"));
    let change = |command: Value| json!({"library":library,"revision":"ignored","command":command});
    let disable = change(json!({"op":"disable"}));
    for secret in ["bad", csrf] {
        let response = send("POST", "", &token, secret, disable.clone())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    // No API shape for a path, grants, deleting or restoring, even with a valid session.
    for command in [
        json!({"op":"enable","destination":"id","path":"/other"}),
        json!({"op":"disable","device":"other"}),
        json!({"op":"permission","device":"other","allow":true}),
        json!({"op":"add","path":"/other"}),
        json!({"op":"restore"}),
        json!({"op":"delete"}),
    ] {
        assert_eq!(
            send("POST", "", &token, csrf, change(command))
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        send("POST", "", &token, "invalid-csrf", json!({}))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    for suffix in ["/id/verify", "/id/download"] {
        assert_eq!(
            send("GET", suffix, &token, csrf, Value::Null)
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        db.get_setting(key).unwrap().as_deref(),
        Some(policy.as_str())
    );
}
