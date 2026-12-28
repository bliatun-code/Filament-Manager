use super::*;

const HOST: &str = "127.0.0.1:4278";

async fn send(
    router: &Router,
    session: &AuthenticatedTestSession,
    method: &str,
    uri: &str,
    body: &str,
) -> axum::response::Response {
    router
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json")
                .header("host", HOST)
                .header("origin", format!("http://{HOST}"))
                .header(
                    "cookie",
                    format!("{COMPANION_SESSION_COOKIE}={}", session.session_cookie),
                )
                .header(COMPANION_CSRF_HEADER, &session.csrf_token)
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn error_code(response: axum::response::Response) -> String {
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice::<serde_json::Value>(&body).unwrap()["code"]
        .as_str()
        .unwrap()
        .to_string()
}

/// Every path in the protected part of the router, with its methods.
fn protected_routes() -> Vec<(String, bool, bool)> {
    let source = include_str!("companion_routes.rs");
    let protected = source
        .split_once("let protected = Router::new()")
        .unwrap()
        .1
        .split_once(".route_layer")
        .unwrap()
        .0;
    let routes = protected
        .split(".route(")
        .skip(1)
        .map(|route| {
            let path = match route.trim_start().strip_prefix('"') {
                Some(quoted) => quoted.split_once('"').unwrap().0.to_string(),
                None => panic!("Unexpected route: {route}"),
            };
            (path, route.contains("get("), route.contains("post("))
        })
        .collect::<Vec<_>>();
    assert!(routes.len() > 80, "found only {} routes", routes.len());
    routes
}

#[tokio::test]
async fn read_only_device_sees_the_library_and_changes_nothing() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("read-only.db");
    seed_db(&path).unwrap();
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let browser = db.list_trusted_lan_paired_browsers().unwrap().remove(0);
    assert!(!browser.read_only, "a new device has full access");

    let spools = "/api/v1/inventory/spools?limit=5";
    let full = send(&router, &session, "GET", spools, "").await;
    assert_eq!(full.status(), StatusCode::OK);
    assert_eq!(full.headers()["x-fm-read-only"], "0");

    db.set_trusted_lan_paired_browser_read_only(&browser.id, true)
        .unwrap();

    // The session from before the change is held to the new access at once.
    let reads = send(&router, &session, "GET", spools, "").await;
    assert_eq!(reads.status(), StatusCode::OK);
    assert_eq!(reads.headers()["x-fm-read-only"], "1");

    let mut refused = 0;
    let mut allowed = Vec::new();
    for (path, _, post) in protected_routes() {
        if !post {
            continue;
        }
        let uri = format!("/api/v1{}", path.replace(['{', '}'], ""));
        let response = send(&router, &session, "POST", &uri, "{}").await;
        assert_eq!(response.headers()["x-fm-read-only"], "1", "{uri}");
        if response.status() == StatusCode::FORBIDDEN {
            // Any other refusal would mean that the request got further.
            if error_code(response).await == "companion.read_only" {
                refused += 1;
                continue;
            }
        }
        allowed.push(path);
    }
    assert!(refused > 40, "only {refused} endpoints refused the device");
    assert_eq!(
        allowed,
        [
            "/library/projects/read",
            "/library/printer-spool-picker",
            "/library/stock-purchase-count",
            "/library/purchase-queue",
            "/library/stock-cards",
            "/library/location-spools",
            "/library/loan-spool-picker",
        ],
        "a new endpoint that only reads must be added here on purpose"
    );

    db.set_trusted_lan_paired_browser_read_only(&browser.id, false)
        .unwrap();
    let created = send(
        &router,
        &session,
        "POST",
        "/api/v1/locations",
        r#"{"name":"Shelf after full access"}"#,
    )
    .await;
    assert_eq!(created.status(), StatusCode::OK);
    assert_eq!(created.headers()["x-fm-read-only"], "0");

    // Answers that any device gets say nothing about this one.
    for uri in ["/api/v1/health", "/api/v1/auth/session"] {
        let open = send(&router, &session, "GET", uri, "").await;
        assert_eq!(open.status(), StatusCode::OK);
        assert!(open.headers().get("x-fm-read-only").is_none(), "{uri}");
    }
}

#[tokio::test]
async fn pairing_again_does_not_lift_read_only_access() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("read-only-pairing.db");
    seed_db(&path).unwrap();
    let router = build_router(test_state(&path));
    let (_, device) = pair_test_device(&router, &path).await.unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let first = db.list_trusted_lan_paired_browsers().unwrap().remove(0);
    db.set_trusted_lan_paired_browser_read_only(&first.id, true)
        .unwrap();
    // The old record keeps counting after the Host has revoked it.
    db.revoke_trusted_lan_paired_browser(&first.id).unwrap();

    let pair = |cookie: Option<String>| {
        let token = format!("pairing-{}", crate::companion_session::random_hex_token(16));
        db.create_trusted_lan_pairing(Some("Same phone"), &hash_secret(&token), 600)
            .unwrap();
        let mut request = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/pair")
            .header("content-type", "application/json")
            .header("host", HOST)
            .header("origin", format!("http://{HOST}"));
        if let Some(cookie) = cookie {
            request = request.header("cookie", cookie);
        }
        router.clone().oneshot(
            request
                .body(Body::from(format!(r#"{{"pairing_token":"{token}"}}"#)))
                .unwrap(),
        )
    };
    let active = || {
        db.list_trusted_lan_paired_browsers()
            .unwrap()
            .into_iter()
            .filter(|browser| browser.revoked_at.is_none())
            .collect::<Vec<_>>()
    };

    let cookie = format!("{COMPANION_TRUSTED_LAN_DEVICE_COOKIE}={device}");
    assert_eq!(pair(Some(cookie)).await.unwrap().status(), StatusCode::OK);
    let [again] = &active()[..] else {
        panic!("Expected one active device");
    };
    assert!(again.read_only);

    // Another device is not affected.
    assert_eq!(pair(None).await.unwrap().status(), StatusCode::OK);
    assert_eq!(active().iter().filter(|row| !row.read_only).count(), 1);
}
