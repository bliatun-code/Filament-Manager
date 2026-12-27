use super::*;

async fn send(
    router: &Router,
    method: &str,
    uri: &str,
    session: Option<(&AuthenticatedTestSession, bool)>,
) -> (StatusCode, serde_json::Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .header("host", "127.0.0.1:4278")
        .header("origin", "http://127.0.0.1:4278");
    if let Some((session, csrf)) = session {
        request = request.header(
            "cookie",
            format!("bfm_companion_session={}", session.session_cookie),
        );
        if csrf {
            request = request.header(COMPANION_CSRF_HEADER, &session.csrf_token);
        }
    }
    let response = router
        .clone()
        .oneshot(request.body(Body::from(r#"{"version":"1"}"#)).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

// Every request here is refused before the Host contacts the brand source.
#[tokio::test]
async fn catalog_brand_routes_require_a_session_and_refuse_bambu_and_esun() {
    let path = temp_db_path("catalog-brand-routes");
    seed_db(&path).unwrap();
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();

    for (method, uri) in [
        ("GET", "/api/v1/catalog/brands"),
        ("GET", "/api/v1/catalog/brands/spectrum"),
        ("POST", "/api/v1/catalog/brands/spectrum"),
    ] {
        let (status, _) = send(&router, method, uri, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {uri}");
    }
    let without_csrf = Some((&session, false));
    let uri = "/api/v1/catalog/brands/spectrum";
    let (status, _) = send(&router, "POST", uri, without_csrf).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    for slug in ["bambu_lab", "esun_3d", "..%2Fx"] {
        let uri = format!("/api/v1/catalog/brands/{slug}");
        for method in ["GET", "POST"] {
            let (status, error) = send(&router, method, &uri, Some((&session, true))).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{method} {uri}");
            assert_eq!(error["code"], "common.invalid_request");
        }
    }

    let (_, health) = send(&router, "GET", "/api/v1/health", None).await;
    assert!(health["capabilities"]
        .as_array()
        .unwrap()
        .contains(&"catalog-brands-v1".into()));
    let _ = std::fs::remove_file(&path);
}
