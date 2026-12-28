use crate::backend::filament_database::LibrarySyncSettingsRow;
use crate::library_sync_blocking_executor::run_library_sync_blocking;
use crate::library_sync_command_support::{
    ensure_stable_local_library_sync_host, library_sync_host_input,
    normalize_library_sync_host_input,
};
use crate::library_sync_host_client::{
    delete_library_sync_device_token, extract_library_sync_pairing_token,
    load_library_sync_device_token_bytes_optional, pair_library_sync_host_session,
    store_library_sync_device_token, store_library_sync_device_token_bytes,
    verify_library_sync_target, LibrarySyncAuthenticatedSessionState,
};
use crate::library_sync_models::PairLibrarySyncHostInput;
use crate::library_sync_target_guard::LibrarySettingsReview;
use crate::library_sync_target_guard::{
    capture_library_sync_target, ensure_library_sync_target_current,
};
use crate::secure_credential_mutation::lock_secure_credential_mutation;
use crate::state::AppState;
use crate::with_inventory;
use zeroize::Zeroizing;

#[tauri::command]
pub(crate) async fn pair_library_sync_host(
    state: tauri::State<'_, AppState>,
    input: PairLibrarySyncHostInput,
    review: LibrarySettingsReview,
) -> Result<LibrarySyncSettingsRow, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || pair_library_sync_host_blocking(&state, input, review)).await
}

fn pair_library_sync_host_blocking(
    state: &AppState,
    input: PairLibrarySyncHostInput,
    review: LibrarySettingsReview,
) -> Result<LibrarySyncSettingsRow, String> {
    let host_input = library_sync_host_input(&input.base_url, None);
    let (normalized_base_url, _) = normalize_library_sync_host_input(&host_input)?;
    ensure_stable_local_library_sync_host(&normalized_base_url)?;
    let pairing_token = extract_library_sync_pairing_token(&input.pairing_token_or_url)
        .ok_or_else(|| "Pairing token or URL is required.".to_string())?;

    pair_library_sync_host_at_current_target(state, &normalized_base_url, &pairing_token, &review)
}

fn pair_library_sync_host_at_current_target(
    state: &AppState,
    normalized_base_url: &str,
    pairing_token: &str,
    review: &LibrarySettingsReview,
) -> Result<LibrarySyncSettingsRow, String> {
    let requests = state.library_sync_auth.requests();
    let _pairing = requests.begin_pairing()?;
    let target = {
        let _guard = lock_secure_credential_mutation()?;
        state
            .library_sync_auth
            .require_current_requests(&requests)?;
        review.check_under_gate(state)?;
        capture_library_sync_target(state, normalized_base_url, None)?
    };

    let (health, target) = verify_library_sync_target(target)?;
    let previous_device_token = {
        let _guard = lock_secure_credential_mutation()?;
        state
            .library_sync_auth
            .require_current_requests(&requests)?;
        ensure_library_sync_target_current(state, &target)?;
        previous_device_token(state, normalized_base_url)?
    };
    // This one-use token goes only to the peer verified above, and so does the
    // credential from the last pairing with it. A lost reply or a target change
    // after dispatch must never trigger a second POST.
    let auth_state = pair_library_sync_host_session(
        target.verified_peer()?,
        pairing_token,
        previous_device_token.as_deref().map(String::as_str),
    )?;
    let _guard = lock_secure_credential_mutation()?;
    state
        .library_sync_auth
        .require_current_requests(&requests)?;
    ensure_library_sync_target_current(state, &target)?;
    persist_library_sync_pairing_under_gate(
        state,
        normalized_base_url,
        auth_state,
        health.device_name.as_deref(),
    )
}

/// `None` also for a damaged credential, which pairing again replaces.
fn previous_device_token(
    state: &AppState,
    normalized_base_url: &str,
) -> Result<Option<Zeroizing<String>>, String> {
    let stored = load_library_sync_device_token_bytes_optional(state, normalized_base_url)?;
    Ok(stored
        .filter(|token| token.iter().all(u8::is_ascii_hexdigit))
        .and_then(|token| String::from_utf8(token.to_vec()).ok())
        .map(Zeroizing::new))
}

#[cfg(test)]
fn persist_library_sync_pairing(
    state: &AppState,
    normalized_base_url: &str,
    auth_state: LibrarySyncAuthenticatedSessionState,
    host_device_name: Option<&str>,
) -> Result<LibrarySyncSettingsRow, String> {
    let _credential_mutation = lock_secure_credential_mutation()?;
    persist_library_sync_pairing_under_gate(
        state,
        normalized_base_url,
        auth_state,
        host_device_name,
    )
}

fn persist_library_sync_pairing_under_gate(
    state: &AppState,
    normalized_base_url: &str,
    mut auth_state: LibrarySyncAuthenticatedSessionState,
    host_device_name: Option<&str>,
) -> Result<LibrarySyncSettingsRow, String> {
    let previous_device_token =
        load_library_sync_device_token_bytes_optional(state, normalized_base_url)?;
    let previous_runtime_auth = state.library_sync_auth.current()?;

    state.library_sync_auth.invalidate_requests();
    if let Err(error) =
        store_library_sync_device_token(state, normalized_base_url, &auth_state.device_token)
    {
        return Err(with_pairing_rollback(
            error,
            restore_library_sync_pairing_state(
                state,
                normalized_base_url,
                previous_device_token
                    .as_ref()
                    .map(|device_token| device_token.as_slice()),
                previous_runtime_auth,
            ),
        ));
    }
    if let Err(error) = state.library_sync_auth.replace_authenticated(
        normalized_base_url,
        std::mem::take(&mut auth_state.session_id),
        std::mem::take(&mut auth_state.csrf_token),
        std::mem::take(&mut auth_state.device_token),
    ) {
        return Err(with_pairing_rollback(
            error,
            restore_library_sync_pairing_state(
                state,
                normalized_base_url,
                previous_device_token
                    .as_ref()
                    .map(|device_token| device_token.as_slice()),
                previous_runtime_auth,
            ),
        ));
    }

    let saved = with_inventory(state, |engine| {
        engine.finalize_library_sync_client_pairing(
            None,
            "Host desktop pairing completed.",
            host_device_name,
        )
    });
    match saved {
        Ok(mut settings) => {
            settings.client_auth_paired = true;
            Ok(settings)
        }
        Err(error) => Err(with_pairing_rollback(
            error,
            restore_library_sync_pairing_state(
                state,
                normalized_base_url,
                previous_device_token
                    .as_ref()
                    .map(|device_token| device_token.as_slice()),
                previous_runtime_auth,
            ),
        )),
    }
}

fn restore_library_sync_pairing_state(
    state: &AppState,
    normalized_base_url: &str,
    previous_device_token: Option<&[u8]>,
    previous_runtime_auth: Option<crate::library_sync_runtime_auth::LibrarySyncRuntimeSession>,
) -> Result<(), String> {
    let credential_result = match previous_device_token {
        Some(device_token) => {
            store_library_sync_device_token_bytes(state, normalized_base_url, device_token)
        }
        None => delete_library_sync_device_token(state, normalized_base_url).map(|_| ()),
    };

    // Never re-enable a reusable in-memory token unless its durable credential was restored.
    // Otherwise a failed Keychain/Credential Manager rollback would remain authenticated until
    // process exit even though the platform credential state is unknown.
    let runtime_result = if credential_result.is_ok() {
        match previous_runtime_auth {
            Some(auth) => state.library_sync_auth.restore(auth),
            None => state.library_sync_auth.clear(),
        }
    } else {
        state.library_sync_auth.clear()
    };

    match (credential_result, runtime_result) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(credential_error), Ok(())) => Err(credential_error),
        (Ok(()), Err(runtime_error)) => Err(runtime_error),
        (Err(credential_error), Err(runtime_error)) => Err(format!(
            "{credential_error} Runtime-session rollback also failed: {runtime_error}"
        )),
    }
}

fn with_pairing_rollback(error: String, rollback: Result<(), String>) -> String {
    match rollback {
        Ok(()) => error,
        Err(rollback_error) => {
            format!("{error} Restoring the previous pairing also failed: {rollback_error}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        pair_library_sync_host_at_current_target, persist_library_sync_pairing,
        restore_library_sync_pairing_state,
    };
    use crate::backend::filament_database::FilamentDatabase;
    use crate::credential_store::CredentialStore;
    use crate::library_sync_host_client::{
        load_library_sync_device_token, load_library_sync_device_token_optional,
        store_library_sync_device_token_bytes, LibrarySyncAuthenticatedSessionState,
    };
    use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
    use crate::state::{
        AppState, CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT,
    };
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::thread;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    static NEXT_TEST_DATABASE: AtomicU64 = AtomicU64::new(1);

    fn test_state() -> AppState {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let sequence = NEXT_TEST_DATABASE.fetch_add(1, Ordering::Relaxed);
        let db_path = std::env::temp_dir().join(format!(
            "filament-manager-library-pairing-{}-{suffix}-{sequence}.sqlite",
            std::process::id()
        ));
        let db = FilamentDatabase::open(&db_path).expect("create test database");
        db.apply_schema().expect("apply test schema");
        AppState {
            db_path: db_path.to_string_lossy().into_owned(),
            companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
                TRUSTED_LAN_DEFAULT_PORT,
            )),
            credentials: CredentialStore::in_memory(),
            library_sync_auth: LibrarySyncRuntimeAuth::new(),
        }
    }

    #[test]
    fn pairing_keeps_only_device_token_outside_sqlite() {
        let state = test_state();
        let host = "http://host.local:4278";

        let saved = persist_library_sync_pairing(
            &state,
            host,
            LibrarySyncAuthenticatedSessionState {
                session_id: "session-secret".to_string(),
                device_token: "device-secret".to_string(),
                csrf_token: "csrf-secret".to_string(),
            },
            Some("Studio Mac"),
        )
        .expect("persist secure pairing");

        assert!(saved.client_auth_paired);
        assert_eq!(
            load_library_sync_device_token(&state, host).expect("device token"),
            "device-secret"
        );
        let runtime = state
            .library_sync_auth
            .current()
            .expect("runtime auth")
            .expect("paired runtime auth");
        assert_eq!(runtime.session_id, "session-secret");
        assert_eq!(runtime.csrf_token, "csrf-secret");

        let db = FilamentDatabase::open(&state.db_path).expect("open test database");
        assert_eq!(
            db.get_library_sync_client_auth_state()
                .expect("read legacy auth"),
            None
        );
        assert!(
            db.get_library_sync_settings()
                .expect("read settings")
                .client_auth_paired
        );

        drop(db);
        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn failed_credential_rollback_does_not_restore_runtime_device_token() {
        let state = test_state();
        let host = "http://host.local:4278";
        let previous_auth = LibrarySyncRuntimeAuth::new();
        previous_auth
            .replace_authenticated(host, "previous-session", "previous-csrf", "previous-device")
            .expect("build previous runtime auth");
        state
            .library_sync_auth
            .replace_authenticated(host, "new-session", "new-csrf", "new-device")
            .expect("seed replacement runtime auth");

        let error = restore_library_sync_pairing_state(
            &state,
            host,
            // An empty secret is rejected by the credential store and deterministically exercises
            // the credential-rollback failure path without depending on a platform backend.
            Some(&[]),
            previous_auth.current().expect("snapshot previous auth"),
        )
        .expect_err("credential rollback must fail");

        assert!(error.contains("credential"));
        assert!(state
            .library_sync_auth
            .current()
            .expect("read fail-closed runtime auth")
            .is_none());

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn pairing_can_replace_a_corrupt_device_token() {
        let state = test_state();
        let host = "http://host.local:4278";
        store_library_sync_device_token_bytes(&state, host, &[0xff, 0xfe])
            .expect("store corrupt token fixture");

        persist_library_sync_pairing(
            &state,
            host,
            LibrarySyncAuthenticatedSessionState {
                session_id: "session-secret".to_string(),
                device_token: "replacement-device-secret".to_string(),
                csrf_token: "csrf-secret".to_string(),
            },
            Some("Studio Mac"),
        )
        .expect("repair corrupt pairing");

        assert_eq!(
            load_library_sync_device_token(&state, host).expect("replacement token"),
            "replacement-device-secret"
        );

        let _ = std::fs::remove_file(&state.db_path);
    }

    fn read_test_request(stream: &TcpStream) -> (String, Option<String>, String) {
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut request_line = String::new();
        reader.read_line(&mut request_line).unwrap();
        let mut content_length = 0;
        let mut cookie = None;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("Content-Length") {
                    content_length = value.trim().parse().unwrap();
                } else if name.eq_ignore_ascii_case("Cookie") {
                    cookie = Some(value.trim().to_string());
                }
            }
        }
        assert!(content_length < 4096);
        let mut body = vec![0; content_length];
        reader.read_exact(&mut body).unwrap();
        (request_line, cookie, String::from_utf8(body).unwrap())
    }

    fn write_test_response(stream: &mut TcpStream, headers: &str, body: &str) {
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    }

    /// The thread returns the cookie that came with the pairing request.
    fn test_pairing_host(library_id: &'static str) -> (String, thread::JoinHandle<Option<String>>) {
        test_pairing_host_with(library_id, || {})
    }

    fn test_pairing_host_with(
        library_id: &'static str,
        before_pair_reply: impl FnOnce() + Send + 'static,
    ) -> (String, thread::JoinHandle<Option<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind pairing Host");
        let address = listener.local_addr().expect("read pairing Host address");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept Host check");
            let (request, cookie, body) = read_test_request(&stream);
            assert_eq!(request.trim_end(), "GET /api/v1/health HTTP/1.1");
            assert_eq!(cookie, None, "the Host is not verified yet");
            assert!(body.is_empty());
            let health = serde_json::json!({
                "ok": true,
                "api_version": "v1",
                "capabilities": [],
                "auth_mode": "pairing-session",
                "access_mode": "trusted-lan",
                "library_id": library_id,
                "device_name": "Pairing Host",
                "sync_mode": "HOST",
            });
            write_test_response(&mut stream, "", &health.to_string());
            drop(stream);

            if library_id == "library-a" {
                let (mut stream, _) = listener.accept().expect("accept pairing");
                let (request, cookie, body) = read_test_request(&stream);
                assert_eq!(request.trim_end(), "POST /api/v1/auth/pair HTTP/1.1");
                assert_eq!(
                    serde_json::from_str::<serde_json::Value>(&body).unwrap(),
                    serde_json::json!({"pairing_token": "pairing-token"}),
                );
                before_pair_reply();
                write_test_response(
                    &mut stream,
                    "Set-Cookie: bfm_companion_session=session-secret; Path=/; HttpOnly\r\nSet-Cookie: bfm_trusted_lan_device=device-secret; Path=/; HttpOnly\r\n",
                    r#"{"ok":true,"csrf_token":"csrf-secret"}"#,
                );
                return cookie;
            }
            None
        });
        (format!("http://{address}"), server)
    }

    fn configure_pairing_target(state: &AppState, base_url: &str) {
        with_test_database(state, |db| {
            let mut settings = db.get_library_sync_settings()?;
            settings.mode = "CLIENT".to_string();
            settings.host_base_url = Some(base_url.to_string());
            settings.library_id = "library-a".to_string();
            db.save_library_sync_settings(&settings)?;
            Ok(())
        });
    }

    #[test]
    fn pairing_rejects_an_old_review_before_contacting_the_same_host_again() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let state = test_state();
        configure_pairing_target(&state, &host);
        let review = super::LibrarySettingsReview::current(&state);
        configure_pairing_target(&state, "http://host-b.local");
        configure_pairing_target(&state, &host);
        assert!(
            pair_library_sync_host_at_current_target(&state, &host, "pairing-token", &review)
                .is_err()
        );
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        std::fs::remove_file(&state.db_path).unwrap();
    }

    #[test]
    fn pairing_rejects_a_different_remote_library_before_sending_the_token() {
        let (base_url, server) = test_pairing_host("library-b");
        let state = test_state();
        configure_pairing_target(&state, &base_url);

        let error = pair_library_sync_host_at_current_target(
            &state,
            &base_url,
            "pairing-token",
            &super::LibrarySettingsReview::current(&state),
        )
        .expect_err("pairing must reject a different remote library");
        assert!(error.contains("different library"), "{error}");
        server.join().expect("join mismatched pairing Host");
        assert!(load_library_sync_device_token_optional(&state, &base_url)
            .expect("read device token after rejected pairing")
            .is_none());
        assert!(state
            .library_sync_auth
            .current()
            .expect("read runtime auth after rejected pairing")
            .is_none());
        let settings = with_test_database(&state, |db| db.get_library_sync_settings());
        assert!(!settings.client_auth_paired);

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn pairing_again_tells_the_same_host_which_device_it_was() {
        for (stored, sent) in [
            (Some("0123abcd"), Some("bfm_trusted_lan_device=0123abcd")),
            // A damaged credential must not get in the way of a new one.
            (Some("not hex\r\n"), None),
            (None, None),
        ] {
            let (base_url, server) = test_pairing_host("library-a");
            let state = test_state();
            configure_pairing_target(&state, &base_url);
            if let Some(stored) = stored {
                store_library_sync_device_token_bytes(&state, &base_url, stored.as_bytes())
                    .unwrap();
            }

            pair_library_sync_host_at_current_target(
                &state,
                &base_url,
                "pairing-token",
                &super::LibrarySettingsReview::current(&state),
            )
            .expect("pair again");

            assert_eq!(server.join().unwrap().as_deref(), sent);
            assert_eq!(
                load_library_sync_device_token(&state, &base_url).unwrap(),
                "device-secret"
            );
            std::fs::remove_file(&state.db_path).unwrap();
        }
    }

    #[test]
    fn pairing_sends_the_token_to_a_verified_library() {
        let (base_url, server) = test_pairing_host("library-a");
        let state = test_state();
        configure_pairing_target(&state, &base_url);

        let settings = pair_library_sync_host_at_current_target(
            &state,
            &base_url,
            "pairing-token",
            &super::LibrarySettingsReview::current(&state),
        )
        .expect("pair with the verified Host");
        server.join().expect("join pairing Host");
        assert!(settings.client_auth_paired);
        assert_eq!(
            load_library_sync_device_token(&state, &base_url).expect("read paired device token"),
            "device-secret"
        );

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn late_pairing_reply_cannot_replace_new_credentials_for_the_same_target() {
        use std::sync::mpsc::channel;
        let (sent, received) = channel();
        let (release, wait) = channel();
        let (host, server) = test_pairing_host_with("library-a", move || {
            sent.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(12))
                .expect("release pairing response");
        });
        let state = test_state();
        configure_pairing_target(&state, &host);
        let review = super::LibrarySettingsReview::current(&state);
        let worker_state = state.clone();
        let worker_host = host.clone();
        let worker = thread::spawn(move || {
            pair_library_sync_host_at_current_target(
                &worker_state,
                &worker_host,
                "pairing-token",
                &review,
            )
        });
        received
            .recv_timeout(Duration::from_secs(10))
            .expect("Host received token");
        let duplicate = pair_library_sync_host_at_current_target(
            &state,
            &host,
            "pairing-token",
            &super::LibrarySettingsReview::current(&state),
        );
        assert!(duplicate.unwrap_err().contains("already in progress"));
        persist_library_sync_pairing(
            &state,
            &host,
            LibrarySyncAuthenticatedSessionState {
                device_token: "replacement-device".into(),
                session_id: "replacement-session".into(),
                csrf_token: "replacement-csrf".into(),
            },
            None,
        )
        .expect("replace pairing while the first Host reply is pending");
        release.send(()).unwrap();
        assert!(worker.join().unwrap().is_err());
        server.join().unwrap();
        assert_eq!(
            load_library_sync_device_token(&state, &host).unwrap(),
            "replacement-device"
        );
        assert_eq!(
            state
                .library_sync_auth
                .current()
                .unwrap()
                .unwrap()
                .session_id,
            "replacement-session"
        );
        std::fs::remove_file(&state.db_path).unwrap();
    }

    #[test]
    fn failed_database_finalization_restores_database_credential_and_runtime() {
        let state = test_state();
        let host = "http://host.local:4278";
        let before = with_test_database(&state, |db| {
            let mut settings = db.get_library_sync_settings()?;
            settings.mode = "CLIENT".to_string();
            settings.host_base_url = Some(host.to_string());
            db.save_library_sync_settings(&settings)?;
            db.save_library_sync_client_auth_metadata(Some("2099-01-01T00:00:00Z"))?;
            db.save_library_sync_validation_state(
                false,
                Some("Previous validation state."),
                Some("Previous host"),
            )?;
            let snapshot = library_settings_snapshot(db)?;
            db.connection().execute_batch(
                "CREATE TRIGGER fail_pairing_finalization
                 BEFORE UPDATE OF value ON settings
                 WHEN OLD.key = 'library_sync_last_validation_message'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced pairing finalization failure');
                 END;",
            )?;
            Ok(snapshot)
        });
        store_library_sync_device_token_bytes(&state, host, b"previous-device-token")
            .expect("store previous token");
        state
            .library_sync_auth
            .replace_authenticated(
                host,
                "previous-session",
                "previous-csrf",
                "previous-device-token",
            )
            .expect("store previous runtime");

        persist_library_sync_pairing(
            &state,
            host,
            LibrarySyncAuthenticatedSessionState {
                session_id: "replacement-session".to_string(),
                device_token: "replacement-device-token".to_string(),
                csrf_token: "replacement-csrf".to_string(),
            },
            Some("Replacement host"),
        )
        .expect_err("late database failure must reject pairing");

        let after = with_test_database(&state, library_settings_snapshot);
        assert_eq!(after, before);
        assert_eq!(
            load_library_sync_device_token(&state, host).expect("restored device token"),
            "previous-device-token"
        );
        let runtime = state
            .library_sync_auth
            .current()
            .expect("read runtime")
            .expect("restored runtime");
        assert_eq!(runtime.host_base_url, host);
        assert_eq!(runtime.session_id, "previous-session");
        assert_eq!(
            runtime.device_token.as_deref(),
            Some("previous-device-token")
        );
        assert_eq!(runtime.csrf_token, "previous-csrf");

        let _ = std::fs::remove_file(&state.db_path);
    }

    fn library_settings_snapshot(
        db: &FilamentDatabase,
    ) -> crate::backend::database_result::InventoryResult<Vec<(String, String)>> {
        let mut statement = db.connection().prepare(
            "SELECT key, value
                 FROM settings
                 WHERE key LIKE 'library_sync_%'
                 ORDER BY key",
        )?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn with_test_database<T>(
        state: &AppState,
        action: impl FnOnce(&FilamentDatabase) -> crate::backend::database_result::InventoryResult<T>,
    ) -> T {
        let db = FilamentDatabase::open(&state.db_path).expect("open test database");
        action(&db).expect("test database action")
    }
}
