use super::*;

const FILL: (&str, &str) = ("POST", "/api/v1/catalog/missing-swatches");
const REVIEW: (&str, &str) = ("GET", "/api/v1/catalog/edited-colors");
const RELEASE: (&str, &str) = ("POST", "/api/v1/catalog/edited-colors/release");

async fn send(
    router: &Router,
    (method, uri): (&str, &str),
    session: Option<(&AuthenticatedTestSession, bool)>,
    body: &'static str,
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
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or_default())
}

#[tokio::test]
async fn missing_swatches_need_a_session_and_stay_open_to_catalog_updates() {
    let path = temp_db_path("catalog-swatch-route");
    seed_db(&path).unwrap();
    let row = || -> (Option<String>, i64) {
        FilamentDatabase::open(&path)
            .unwrap()
            .connection()
            .query_row(
                "SELECT hex_color, catalog_user_edited FROM filament_master_list
                 WHERE id = 'missing-color'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    };
    FilamentDatabase::open(&path)
        .unwrap()
        .connection()
        .execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, default_weight, vendor, catalog_source
             ) VALUES ('missing-color', 'PLA', 'Route test', 'Black', 1000, 'eSUN', 'scraped')",
            [],
        )
        .unwrap();
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();
    let guess = r##"{"fills":[{"master_id":"missing-color","hex_color":"#1F2937"}]}"##;

    let (status, _) = send(&router, FILL, None, guess).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send(&router, FILL, Some((&session, false)), guess).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, error) = send(
        &router,
        FILL,
        Some((&session, true)),
        r#"{"fills":[{"master_id":"missing-color","hex_color":"black"}]}"#,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["code"], "common.invalid_request");
    assert_eq!(row(), (None, 0));

    for (filled, skipped) in [(1, 0), (0, 1)] {
        let (status, result) = send(&router, FILL, Some((&session, true)), guess).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            result,
            serde_json::json!({"filled_count": filled, "skipped_count": skipped})
        );
        assert_eq!(row(), (Some("#1F2937".to_string()), 0));
    }
    let _ = std::fs::remove_file(&path);
}

#[tokio::test]
async fn edited_colors_need_a_session_and_are_released_once() {
    let path = temp_db_path("catalog-color-review-route");
    seed_db(&path).unwrap();
    FilamentDatabase::open(&path)
        .unwrap()
        .connection()
        .execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, hex_color, default_weight, vendor,
                catalog_source, catalog_user_edited, updated_at
             ) VALUES ('marked', 'PLA', 'Route test', 'Black', '#1F2937', 1000, 'eSUN',
                       'manual', 1, '2026-08-27 22:28:39'),
                      ('left', 'PLA', 'Route test', 'Gray', '#6B7280', 1000, 'eSUN',
                       'manual', 1, '2026-08-27 22:28:40')",
            [],
        )
        .unwrap();
    let router = build_router(test_state(&path));
    let session = pair_test_session(&router, &path).await.unwrap();
    let body = r#"{"rows":[{"master_id":"marked","saved_at":"2026-08-27 22:28:39"}]}"#;

    for (route, body) in [(REVIEW, ""), (RELEASE, body)] {
        let (status, _) = send(&router, route, None, body).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
    let (status, _) = send(&router, RELEASE, Some((&session, false)), body).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, found) = send(&router, REVIEW, Some((&session, false)), "").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(found["released_times"], serde_json::json!([]));
    let rows = &found["rows"];
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["master_id"], "marked");
    assert_eq!(rows[0]["saved_at"], "2026-08-27 22:28:39");
    assert_eq!(rows[0]["released"], rows[0]["current"]);

    for (released, skipped) in [(1, 0), (0, 1)] {
        let (status, result) = send(&router, RELEASE, Some((&session, true)), body).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            result,
            serde_json::json!({"released_count": released, "skipped_count": skipped})
        );
    }
    let (_, found) = send(&router, REVIEW, Some((&session, false)), "").await;
    assert_eq!(
        found["released_times"],
        serde_json::json!(["2026-08-27 22:28:39"])
    );
    assert_eq!(found["rows"].as_array().unwrap().len(), 1);
    assert_eq!(found["rows"][0]["master_id"], "left");
    let _ = std::fs::remove_file(&path);
}
