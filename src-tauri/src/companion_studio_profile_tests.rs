use super::*;
use crate::studio_profile_sharing::PATH;
use serde_json::{json, Value};

#[tokio::test]
async fn studio_profiles_only_accept_reviewed_identity_fields_for_the_authenticated_device() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.db");
    seed_db(&path).unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let library = db.save_library_sync_settings(&settings).unwrap().library_id;
    let router = build_router(test_state(&path));
    let (first, device) = pair_test_device(&router, &path).await.unwrap();
    let (other, peer) = pair_test_device(&router, &path).await.unwrap();
    let request =
        |method: &str, session: &AuthenticatedTestSession, key: &str, csrf: &str, body: Value| {
            router.clone().oneshot(
                Request::builder()
                    .method(method)
                    .uri(PATH)
                    .header("host", "127.0.0.1:4278")
                    .header("origin", "http://127.0.0.1:4278")
                    .header("content-type", "application/json")
                    .header(
                        "cookie",
                        format!(
                            "bfm_companion_session={}; bfm_trusted_lan_device={key}",
                            session.session_cookie
                        ),
                    )
                    .header(COMPANION_CSRF_HEADER, csrf)
                    .body(if body.is_null() {
                        Body::empty()
                    } else {
                        Body::from(body.to_string())
                    })
                    .unwrap(),
            )
        };
    let profile = json!({"id":"Pa31fe42","profile":{"name":"eSUN PETG +HS","vendor":"eSUN","material":"PETG"}});
    let contribution = json!({"library":library,"revision":null,"entries":[profile]});
    let csrf = &first.csrf_token;
    let send = |data| request("POST", &first, &device, csrf, data);
    for (key, token) in [(&peer, csrf.as_str()), (&device, "wrong")] {
        assert_eq!(
            request("POST", &first, key, token, contribution.clone())
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        request("GET", &first, &peer, csrf, Value::Null)
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    let mut wrong = contribution.clone();
    wrong["library"] = json!("another-library");
    assert_eq!(send(wrong).await.unwrap().status(), StatusCode::CONFLICT);
    for (pointer, value) in [
        ("/entries/0/id", json!("GFL03")),
        ("/entries/0/profile/name", json!("Generic PETG")),
        ("/entries", json!([profile, profile])),
    ] {
        let mut invalid = contribution.clone();
        *invalid.pointer_mut(pointer).unwrap() = value;
        assert_eq!(
            send(invalid).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
    }
    let mut raw = contribution.clone();
    raw["entries"][0]["profile"]["filename"] = json!("private.json");
    assert_eq!(send(raw).await.unwrap().status(), StatusCode::BAD_REQUEST);
    let mut spoofed = contribution.clone();
    spoofed["device"] = json!(peer);
    assert_eq!(
        send(spoofed).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    assert!(db.studio_profile_sources().unwrap().is_empty());
    let response = send(contribution.clone()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let saved: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(saved["count"], 1);
    assert!(saved["revision"].is_string());
    assert_eq!(
        send(contribution).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    let status = request("GET", &other, &peer, &other.csrf_token, Value::Null)
        .await
        .unwrap();
    assert_eq!(status.status(), StatusCode::OK);
    let view: Value =
        serde_json::from_slice(&to_bytes(status.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(view["count"], 0);
    assert!(view["revision"].is_null());
    assert!(!view.to_string().contains("Pa31fe42"));
    let take_over = json!({"library":library,"revision":saved["revision"],"entries":[]});
    assert_eq!(
        request("POST", &other, &peer, &other.csrf_token, take_over)
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        db.studio_profile_sources().unwrap()[0].revision,
        saved["revision"]
    );
}
