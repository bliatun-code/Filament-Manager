use crate::backend::filament_database::LowStockPolicy;
use crate::backend::filament_database::{
    FilamentDatabase, LibrarySyncCacheDomain, LibrarySyncPageStatusRow, LibrarySyncSettingsRow,
};
use crate::library_sync_blocking_executor::run_library_sync_blocking;
use crate::library_sync_command_support::normalize_library_sync_base_url;
use crate::library_sync_host_client::{
    delete_library_sync_device_token, load_library_sync_device_token_bytes_optional,
    load_library_sync_device_token_optional, store_library_sync_device_token_bytes,
};
use crate::library_sync_models::SaveLibrarySyncSettingsInput;
use crate::library_sync_runtime_auth::LibrarySyncRuntimeSession;
use crate::library_sync_target_guard::LibrarySettingsReview;
use crate::local_blocking_executor::run_local_blocking;
use crate::secure_credential_mutation::lock_secure_credential_mutation;
use crate::state::AppState;
use crate::trusted_lan_runtime_commands::reload_trusted_lan_runtime_after_library_change;
use crate::{with_db, with_inventory};
use zeroize::Zeroizing;

struct LibrarySyncPairingSnapshot {
    host_base_url: Option<String>,
    device_token: LibrarySyncDeviceTokenSnapshot,
    runtime_auth: Option<LibrarySyncRuntimeSession>,
}

enum LibrarySyncDeviceTokenSnapshot {
    Readable(Option<Zeroizing<Vec<u8>>>),
    Unreadable,
}

#[tauri::command]
pub(crate) async fn get_library_sync_page_status(
    state: tauri::State<'_, AppState>,
) -> Result<LibrarySyncPageStatusRow, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || get_library_sync_page_status_blocking(&state)).await
}

fn get_library_sync_page_status_blocking(
    state: &AppState,
) -> Result<LibrarySyncPageStatusRow, String> {
    // A Host switch updates SQLite and the credential store under this same lock.
    let _target_guard = lock_secure_credential_mutation()?;
    let mut status = with_db(state, FilamentDatabase::get_library_sync_page_status)?;
    status.client_auth_paired = secure_pairing_state(
        state,
        &status.mode,
        status.host_base_url.as_deref(),
        status.client_auth_paired,
    );
    Ok(status)
}

#[tauri::command]
pub(crate) async fn get_library_sync_settings(
    state: tauri::State<'_, AppState>,
    cache_domains: Option<Vec<LibrarySyncCacheDomain>>,
    expected_generation: Option<u64>,
    fetched_snapshot_at: Option<String>,
    fetched_request: Option<i64>,
) -> Result<LibrarySyncSettingsRow, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        get_library_sync_settings_blocking(
            &state,
            cache_domains.as_deref(),
            expected_generation,
            fetched_snapshot_at.as_deref(),
            fetched_request,
        )
    })
    .await
}

fn get_library_sync_settings_blocking(
    state: &AppState,
    cache_domains: Option<&[LibrarySyncCacheDomain]>,
    expected_generation: Option<u64>,
    fetched_snapshot_at: Option<&str>,
    fetched_request: Option<i64>,
) -> Result<LibrarySyncSettingsRow, String> {
    if let Some(domains) = cache_domains {
        let _target_guard = lock_secure_credential_mutation()?;
        let settings = with_db(state, |db| {
            db.get_library_sync_settings_after_summary(
                domains,
                expected_generation,
                fetched_snapshot_at,
                fetched_request,
            )
        })?;
        return settings_with_secure_pairing_state(state, settings);
    }
    let settings = with_inventory(state, |engine| engine.get_library_sync_settings())?;
    settings_with_secure_pairing_state(state, settings)
}

#[tauri::command]
pub(crate) async fn save_library_device_name(
    state: tauri::State<'_, AppState>,
    review: LibrarySettingsReview,
    expected: String,
    name: String,
) -> Result<String, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let _guard = lock_secure_credential_mutation()?;
        review.check_under_gate(&state)?;
        with_db(&state, |db| db.save_reviewed_device_name(&expected, &name))
    })
    .await
}

#[tauri::command]
pub(crate) async fn save_library_low_stock_policy(
    state: tauri::State<'_, AppState>,
    review: LibrarySettingsReview,
    expected: Option<LowStockPolicy>,
    policy: LowStockPolicy,
) -> Result<LowStockPolicy, String> {
    let state = state.inner().clone();
    run_local_blocking(move || save_reviewed_policy(&state, &review, expected.as_ref(), policy))
        .await
}

fn save_reviewed_policy(
    state: &AppState,
    review: &LibrarySettingsReview,
    expected: Option<&LowStockPolicy>,
    policy: LowStockPolicy,
) -> Result<LowStockPolicy, String> {
    let _guard = lock_secure_credential_mutation()?;
    review.check_under_gate(state)?;
    crate::active_library_gateway::require_authoritative_local_mode(&review.mode)?;
    with_db(state, |db| {
        db.save_reviewed_low_stock_policy(expected, policy)
    })
}

#[tauri::command]
pub(crate) async fn save_library_sync_settings(
    state: tauri::State<'_, AppState>,
    input: SaveLibrarySyncSettingsInput,
    review: LibrarySettingsReview,
) -> Result<LibrarySyncSettingsRow, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || save_library_sync_settings_blocking(&state, input, &review))
        .await
}

fn save_library_sync_settings_blocking(
    state: &AppState,
    mut input: SaveLibrarySyncSettingsInput,
    review: &LibrarySettingsReview,
) -> Result<LibrarySyncSettingsRow, String> {
    let _credential_mutation = lock_secure_credential_mutation()?;
    let previous = review.check_under_gate(state)?;
    let library_identity_changed = previous.library_id.trim() != input.library_id.trim();
    let target_mode = match input.mode.trim().to_ascii_uppercase().as_str() {
        "CLIENT" => "CLIENT",
        "HOST" => "HOST",
        _ => "STANDALONE",
    };
    let target_mode_is_client = target_mode == "CLIENT";
    let library_role_changed = previous.mode != target_mode;
    let target_host = if target_mode_is_client {
        input
            .host_base_url
            .as_deref()
            .map(str::trim)
            .filter(|host| !host.is_empty())
            .map(normalize_library_sync_base_url)
            .transpose()?
    } else {
        None
    };
    input.host_base_url = target_host.clone();
    let previous_host = normalized_optional_host(previous.host_base_url.as_deref());
    // A device token and its runtime session are scoped to the complete Host
    // library target, not merely to the network origin. Reusing the same Host
    // URL for a different library must therefore clear pairing just like a
    // Host or role change.
    let pairing_scope_changed = !target_mode_is_client
        || library_identity_changed
        || previous_host.as_deref() != target_host.as_deref();

    if pairing_scope_changed {
        let pairing_snapshot = capture_library_sync_pairing(state, previous_host.clone())?;
        if let Err(error) = clear_library_sync_pairing(state, &pairing_snapshot) {
            return Err(with_library_sync_pairing_rollback(
                error,
                restore_library_sync_pairing(state, &pairing_snapshot),
            ));
        }
        let saved = with_inventory(state, |engine| {
            engine.save_library_sync_settings(&settings_row_from_input(input))
        });
        return match saved {
            Ok(saved) => {
                reload_trusted_lan_after_library_authority_change(
                    state,
                    library_identity_changed || library_role_changed,
                )?;
                settings_with_secure_pairing_state(state, saved)
            }
            Err(error) => Err(with_library_sync_pairing_rollback(
                error,
                restore_library_sync_pairing(state, &pairing_snapshot),
            )),
        };
    }

    let stale_runtime = state
        .library_sync_auth
        .current()?
        .is_some_and(|runtime| Some(runtime.host_base_url.as_str()) != target_host.as_deref());

    let saved = with_inventory(state, |engine| {
        engine.save_library_sync_settings(&settings_row_from_input(input))
    })?;
    let reload_result = reload_trusted_lan_after_library_authority_change(
        state,
        library_identity_changed || library_role_changed,
    );
    let runtime_result = if stale_runtime {
        state.library_sync_auth.clear()
    } else {
        Ok(())
    };
    runtime_result?;
    reload_result?;
    settings_with_secure_pairing_state(state, saved)
}

fn reload_trusted_lan_after_library_authority_change(
    state: &AppState,
    library_authority_changed: bool,
) -> Result<(), String> {
    if library_authority_changed {
        crate::bambu_live::wake_live_observer();
        reload_trusted_lan_runtime_after_library_change(state)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn clear_library_sync_client_auth(
    state: tauri::State<'_, AppState>,
    review: LibrarySettingsReview,
) -> Result<LibrarySyncSettingsRow, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || clear_library_sync_client_auth_blocking(&state, &review))
        .await
}

fn clear_library_sync_client_auth_blocking(
    state: &AppState,
    review: &LibrarySettingsReview,
) -> Result<LibrarySyncSettingsRow, String> {
    let _credential_mutation = lock_secure_credential_mutation()?;
    let current = review.check_under_gate(state)?;
    let pairing_snapshot = capture_library_sync_pairing(
        state,
        normalized_optional_host(current.host_base_url.as_deref()),
    )?;
    if let Err(error) = clear_library_sync_pairing(state, &pairing_snapshot) {
        return Err(with_library_sync_pairing_rollback(
            error,
            restore_library_sync_pairing(state, &pairing_snapshot),
        ));
    }

    let settings = with_inventory(state, |engine| {
        engine.clear_library_sync_client_auth_state()?;
        engine.get_library_sync_settings()
    });
    match settings {
        Ok(settings) => settings_with_secure_pairing_state(state, settings),
        Err(error) => Err(with_library_sync_pairing_rollback(
            error,
            restore_library_sync_pairing(state, &pairing_snapshot),
        )),
    }
}

fn settings_with_secure_pairing_state(
    state: &AppState,
    mut settings: LibrarySyncSettingsRow,
) -> Result<LibrarySyncSettingsRow, String> {
    settings.client_auth_paired = secure_pairing_state(
        state,
        &settings.mode,
        settings.host_base_url.as_deref(),
        settings.client_auth_paired,
    );
    Ok(settings)
}

fn secure_pairing_state(
    state: &AppState,
    mode: &str,
    host: Option<&str>,
    sqlite_marker: bool,
) -> bool {
    if mode == "CLIENT" {
        match normalized_optional_host(host) {
            Some(host) => match load_library_sync_device_token_optional(state, &host) {
                Ok(device_token) => device_token.is_some(),
                // The SQLite marker is intentionally retained when the platform
                // credential cannot be read. This keeps the repair/remove controls
                // available while authenticated sync itself continues to fail
                // closed when it attempts to load the unusable token.
                Err(_) => sqlite_marker,
            },
            None => false,
        }
    } else {
        false
    }
}

fn normalized_optional_host(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .map(|host| host.trim_end_matches('/'))
        .filter(|host| !host.is_empty())
        .map(str::to_string)
}

fn settings_row_from_input(input: SaveLibrarySyncSettingsInput) -> LibrarySyncSettingsRow {
    LibrarySyncSettingsRow {
        mode: input.mode,
        device_name: input.device_name,
        library_id: input.library_id,
        host_base_url: input.host_base_url,
        target_generation: 0,
        host_device_name: input.host_device_name,
        client_auth_paired: false,
        client_auth_paired_at: None,
        client_auth_expires_at: None,
        last_checked_at: None,
        last_reachable_at: None,
        last_validation_message: None,
        // Role transitions leave the independently reviewed policy untouched.
        low_stock_policy: Default::default(),
        low_stock_policy_valid: false,
        cached_snapshot: None,
        cached_spools: None,
        cached_printers: None,
        cached_loans: None,
        cached_active_loans: None,
        cached_consumption: None,
        cached_wishlist: None,
    }
}

fn capture_library_sync_pairing(
    state: &AppState,
    host_base_url: Option<String>,
) -> Result<LibrarySyncPairingSnapshot, String> {
    let device_token = match host_base_url.as_deref() {
        Some(host) => match load_library_sync_device_token_bytes_optional(state, host) {
            Ok(value) => LibrarySyncDeviceTokenSnapshot::Readable(value),
            // An unreadable platform credential must not trap the user in a
            // broken pairing. Clear/reconfigure may still delete it; should the
            // later database write fail, rollback reports that the unusable
            // original value could not be reconstructed.
            Err(_) => LibrarySyncDeviceTokenSnapshot::Unreadable,
        },
        None => LibrarySyncDeviceTokenSnapshot::Readable(None),
    };
    Ok(LibrarySyncPairingSnapshot {
        host_base_url,
        device_token,
        runtime_auth: state.library_sync_auth.current()?,
    })
}

fn clear_library_sync_pairing(
    state: &AppState,
    previous: &LibrarySyncPairingSnapshot,
) -> Result<(), String> {
    state.library_sync_auth.clear()?;
    if let Some(host) = previous.host_base_url.as_deref() {
        delete_library_sync_device_token(state, host)?;
    }
    Ok(())
}

fn restore_library_sync_pairing(
    state: &AppState,
    previous: &LibrarySyncPairingSnapshot,
) -> Result<(), String> {
    let credential_result = match (previous.host_base_url.as_deref(), &previous.device_token) {
        (Some(host), LibrarySyncDeviceTokenSnapshot::Readable(Some(device_token))) => {
            store_library_sync_device_token_bytes(state, host, device_token)
        }
        (Some(host), LibrarySyncDeviceTokenSnapshot::Readable(None)) => {
            delete_library_sync_device_token(state, host).map(|_| ())
        }
        (Some(_), LibrarySyncDeviceTokenSnapshot::Unreadable) => Err(
            "The previous desktop client credential was unreadable and could not be restored."
                .to_string(),
        ),
        (None, _) => Ok(()),
    };
    // A runtime device token is safe to restore only when its platform credential rollback is
    // complete. If durable state is uncertain, leave authentication cleared for explicit repair.
    let runtime_result = if credential_result.is_ok() {
        match previous.runtime_auth.as_ref() {
            Some(runtime) => state.library_sync_auth.restore(runtime.clone()),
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

fn with_library_sync_pairing_rollback(error: String, rollback: Result<(), String>) -> String {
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
        get_library_sync_page_status_blocking, get_library_sync_settings_blocking,
        restore_library_sync_pairing, settings_with_secure_pairing_state,
        LibrarySyncDeviceTokenSnapshot, LibrarySyncPairingSnapshot,
    };
    use crate::backend::filament_database::{
        FilamentDatabase, LibrarySyncSettingsRow, LowStockMaterialOverride, LowStockPolicy,
        TrustedLanSettingsRow,
    };
    use crate::credential_store::CredentialStore;
    use crate::library_sync_host_client::{
        load_library_sync_device_token_bytes_optional, load_library_sync_device_token_optional,
        store_library_sync_device_token, store_library_sync_device_token_bytes,
    };
    use crate::library_sync_models::SaveLibrarySyncSettingsInput;
    use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
    use crate::state::{
        AppState, CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT,
    };
    use crate::trusted_lan_runtime_commands::companion_local_hostname;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use zeroize::Zeroizing;

    static NEXT_TEST_DATABASE: AtomicU64 = AtomicU64::new(1);

    fn save_library_sync_settings_blocking(
        state: &AppState,
        input: SaveLibrarySyncSettingsInput,
    ) -> Result<LibrarySyncSettingsRow, String> {
        super::save_library_sync_settings_blocking(
            state,
            input,
            &super::LibrarySettingsReview::current(state),
        )
    }

    fn clear_library_sync_client_auth_blocking(
        state: &AppState,
    ) -> Result<LibrarySyncSettingsRow, String> {
        super::clear_library_sync_client_auth_blocking(
            state,
            &super::LibrarySettingsReview::current(state),
        )
    }

    fn test_state() -> AppState {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let sequence = NEXT_TEST_DATABASE.fetch_add(1, Ordering::Relaxed);
        let db_path = std::env::temp_dir().join(format!(
            "filament-manager-library-settings-{}-{suffix}-{sequence}.sqlite",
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

    fn client_settings(host: &str, paired: bool) -> LibrarySyncSettingsRow {
        LibrarySyncSettingsRow {
            mode: "CLIENT".to_string(),
            device_name: "Client".to_string(),
            library_id: "library-id".to_string(),
            host_base_url: Some(host.to_string()),
            target_generation: 0,
            host_device_name: Some("Host".to_string()),
            client_auth_paired: paired,
            client_auth_paired_at: None,
            client_auth_expires_at: None,
            last_checked_at: None,
            last_reachable_at: None,
            last_validation_message: None,
            low_stock_policy: Default::default(),
            low_stock_policy_valid: true,
            cached_snapshot: None,
            cached_spools: None,
            cached_printers: None,
            cached_loans: None,
            cached_active_loans: None,
            cached_consumption: None,
            cached_wishlist: None,
        }
    }

    #[test]
    fn paired_flag_is_derived_from_secure_store_instead_of_sqlite_marker() {
        let state = test_state();
        let host = "http://host.local:4278";

        assert!(
            !settings_with_secure_pairing_state(&state, client_settings(host, true))
                .expect("read unpaired settings")
                .client_auth_paired
        );

        store_library_sync_device_token(&state, host, "device-token").expect("store token");
        assert!(
            settings_with_secure_pairing_state(&state, client_settings(host, false))
                .expect("read paired settings")
                .client_auth_paired
        );

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn standalone_can_switch_to_unpaired_client_before_host_pairing() {
        let state = test_state();

        let saved = save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "CLIENT".to_string(),
                device_name: "Client".to_string(),
                library_id: "library-id".to_string(),
                host_base_url: Some("   ".to_string()),
                host_device_name: None,
            },
        )
        .expect("save unpaired client role");

        assert_eq!(saved.mode, "CLIENT");
        assert!(saved.host_base_url.is_none());
        assert!(!saved.client_auth_paired);

        let persisted = with_test_database(&state, |db| db.get_library_sync_settings());
        assert_eq!(persisted.mode, "CLIENT");
        assert!(persisted.host_base_url.is_none());

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn reviewed_settings_reject_target_cycles_before_role_or_credential_changes() {
        let state = test_state();
        let a = "http://host-a.local:4278";
        let b = "http://host-b.local:4278";
        with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(a, false))
        });
        let review = super::LibrarySettingsReview::current(&state);
        with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(b, false))?;
            db.save_library_sync_settings(&client_settings(a, false))
        });
        store_library_sync_device_token(&state, a, "still-paired").unwrap();
        let desired = SaveLibrarySyncSettingsInput {
            mode: "HOST".into(),
            library_id: "replacement".into(),
            device_name: "Host".into(),
            host_base_url: None,
            host_device_name: None,
        };
        assert!(super::save_library_sync_settings_blocking(&state, desired, &review).is_err());
        assert!(super::clear_library_sync_client_auth_blocking(&state, &review).is_err());
        let current = super::LibrarySettingsReview::current(&state);
        assert_eq!(current.host_base_url.as_deref(), Some(a));
        assert!(
            super::save_reviewed_policy(&state, &current, None, LowStockPolicy::default()).is_err()
        );
        assert_eq!(
            load_library_sync_device_token_optional(&state, a)
                .unwrap()
                .as_deref(),
            Some("still-paired")
        );
        std::fs::remove_file(&state.db_path).unwrap();
    }

    #[test]
    fn field_saves_preserve_caches_even_when_unreadable_and_reject_stale_values() {
        let state = test_state();
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        let old = db.get_library_sync_settings().unwrap();
        db.connection()
            .execute(
                "INSERT INTO settings (key,value) VALUES ('library_sync_cached_spools_json',X'FF')",
                [],
            )
            .unwrap();
        assert!(db.get_library_sync_settings().is_err());
        let name = db
            .save_reviewed_device_name(&old.device_name, "  Workshop  ")
            .unwrap();
        assert_eq!(name, "Workshop");
        assert!(db
            .save_reviewed_device_name(&old.device_name, "stale")
            .is_err());
        let review = super::LibrarySettingsReview::current(&state);
        let policy = LowStockPolicy {
            default_threshold_g: 340,
            ..Default::default()
        };
        super::save_reviewed_policy(&state, &review, Some(&old.low_stock_policy), policy.clone())
            .unwrap();
        assert!(super::save_reviewed_policy(
            &state,
            &review,
            Some(&old.low_stock_policy),
            LowStockPolicy::default()
        )
        .is_err());
        let saved = db.get_library_sync_settings_for_domains(&[]).unwrap();
        assert_eq!(saved.low_stock_policy, policy);
        assert_eq!(saved.device_name, name);
        assert_eq!(saved.target_generation, old.target_generation);
        assert_eq!(
            db.connection()
                .query_row(
                    "SELECT hex(value) FROM settings WHERE key='library_sync_cached_spools_json'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
            "FF"
        );
        drop(db);
        std::fs::remove_file(&state.db_path).unwrap();
    }

    #[test]
    fn explicit_policy_save_repairs_corrupt_policy_without_silent_fallback() {
        let state = test_state();
        with_test_database(&state, |db| {
            db.set_setting("low_stock_policy_json", "not-json")
        });

        let damaged = get_library_sync_settings_blocking(&state, None, None, None, None)
            .expect("settings remain available for policy repair");
        assert!(!damaged.low_stock_policy_valid);

        let review = super::LibrarySettingsReview::current(&state);
        let policy = LowStockPolicy {
            default_threshold_g: 260,
            material_overrides: vec![LowStockMaterialOverride {
                material_key: String::new(),
                material: " PLA ".into(),
                threshold_g: 310,
            }],
        };
        let repaired = super::save_reviewed_policy(&state, &review, None, policy.clone()).unwrap();
        assert_eq!(repaired.threshold_for_material("pla"), 310);
        assert!(super::save_reviewed_policy(&state, &review, None, policy).is_err());
        assert!(
            with_test_database(&state, |db| db.get_library_sync_settings()).low_stock_policy_valid
        );
        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn host_settings_bump_inventory_only_when_normalized_low_stock_policy_changes() {
        let state = test_state();
        let initial = get_library_sync_settings_blocking(&state, None, None, None, None)
            .expect("load initial settings");
        let initial_revision =
            with_test_database(&state, |db| db.library_domain_revisions()).inventory;

        let sync_only = save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "HOST".to_string(),
                device_name: "Main Host".to_string(),
                library_id: initial.library_id.clone(),
                host_base_url: None,
                host_device_name: None,
            },
        )
        .expect("save sync-only Host settings");
        assert_eq!(sync_only.mode, "HOST");
        assert_eq!(
            with_test_database(&state, |db| db.library_domain_revisions()).inventory,
            initial_revision,
            "role and device settings must not invalidate inventory",
        );

        let changed_policy = LowStockPolicy {
            default_threshold_g: 275,
            material_overrides: vec![LowStockMaterialOverride {
                material_key: "ignored".to_string(),
                material: " PETG   CF ".to_string(),
                threshold_g: 425,
            }],
        };
        let review = super::LibrarySettingsReview::current(&state);
        let saved_policy = super::save_reviewed_policy(
            &state,
            &review,
            Some(&sync_only.low_stock_policy),
            changed_policy,
        )
        .unwrap();
        assert_eq!(
            with_test_database(&state, |db| db.library_domain_revisions()).inventory,
            initial_revision + 1,
        );

        super::save_reviewed_policy(&state, &review, Some(&saved_policy), saved_policy.clone())
            .unwrap();
        assert_eq!(
            with_test_database(&state, |db| db.library_domain_revisions()).inventory,
            initial_revision + 1,
            "equivalent normalized policy must not bump inventory again",
        );

        save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "HOST".to_string(),
                device_name: "Renamed Host".to_string(),
                library_id: initial.library_id,
                host_base_url: None,
                host_device_name: None,
            },
        )
        .expect("save pure sync setting change");
        assert_eq!(
            with_test_database(&state, |db| db.library_domain_revisions()).inventory,
            initial_revision + 1,
            "pure sync settings must not invalidate inventory",
        );

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn unpaired_client_still_rejects_a_nonempty_invalid_host() {
        let state = test_state();

        let error = save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "CLIENT".to_string(),
                device_name: "Client".to_string(),
                library_id: "library-id".to_string(),
                host_base_url: Some("not-a-url".to_string()),
                host_device_name: None,
            },
        )
        .expect_err("invalid host must remain rejected");

        assert!(error.contains("Host URL is invalid"));
        let persisted = with_test_database(&state, |db| db.get_library_sync_settings());
        assert_eq!(persisted.mode, "STANDALONE");
        assert!(persisted.host_base_url.is_none());

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn page_status_has_the_same_wire_response_with_zero_and_ten_thousand_cached_spools() {
        let state = test_state();
        let host = "http://host.local:4278";
        with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(host, false))?;
            db.save_library_sync_cached_spools(&[])
        });
        store_library_sync_device_token(&state, host, "device-token").unwrap();
        let status =
            || serde_json::to_vec(&get_library_sync_page_status_blocking(&state).unwrap()).unwrap();
        let empty = status();
        let expected = serde_json::json!({
            "mode": "CLIENT", "host_base_url": host, "host_device_name": "Host",
            "library_id": "library-id", "target_generation": 1, "client_auth_paired": true
        });
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&empty).unwrap(),
            expected
        );

        let sample: crate::backend::filament_database::SpoolWithMasterRow =
            serde_json::from_value(serde_json::json!({
                "spool": {"id": "spool", "master_id": "master", "status": "IN_STOCK", "ownership_type": "OWNED"},
                "master": {"id": "master", "vendor": "Generic", "material": "PLA", "filament_name": "Basic", "color_name": "Black", "default_weight": 1000}
            })).unwrap();
        let rows: Vec<_> = (0..10_000)
            .map(|id| {
                let mut row = sample.clone();
                row.spool.id = format!("spool-{id}");
                row
            })
            .collect();
        with_test_database(&state, |db| db.save_library_sync_cached_spools(&rows));
        assert_eq!(status(), empty);
        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn changing_client_host_removes_old_token_and_runtime_session() {
        let state = test_state();
        let old_host = "http://old-host.local:4278";
        let new_host = "http://new-host.local:4278";
        with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(old_host, false))
        });
        store_library_sync_device_token(&state, old_host, "device-token").expect("store token");
        state
            .library_sync_auth
            .replace(old_host, "session", "csrf")
            .expect("save runtime session");

        let before = get_library_sync_page_status_blocking(&state).unwrap();
        assert_eq!(before.host_base_url.as_deref(), Some(old_host));
        assert!(before.client_auth_paired);

        let saved = save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "CLIENT".to_string(),
                device_name: "Client".to_string(),
                library_id: "library-id".to_string(),
                host_base_url: Some(format!("{new_host}/")),
                host_device_name: None,
            },
        )
        .expect("change host");

        let after = get_library_sync_page_status_blocking(&state).unwrap();
        assert_eq!(after.host_base_url.as_deref(), Some(new_host));
        assert_eq!(after.library_id, saved.library_id);
        assert_eq!(after.host_device_name, None);
        assert!(after.target_generation > before.target_generation);
        assert!(!after.client_auth_paired);
        assert_eq!(saved.host_base_url.as_deref(), Some(new_host));
        assert!(!saved.client_auth_paired);
        assert!(load_library_sync_device_token_optional(&state, old_host)
            .expect("read old token")
            .is_none());
        assert!(state
            .library_sync_auth
            .current()
            .expect("read runtime")
            .is_none());
        assert!(
            !get_library_sync_settings_blocking(&state, None, None, None, None)
                .expect("read settings")
                .client_auth_paired
        );

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn changing_client_library_on_the_same_host_removes_old_token_and_runtime_session() {
        let state = test_state();
        let host = "http://host.local:4278";
        let initial = with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(host, false))
        });
        store_library_sync_device_token(&state, host, "device-token").expect("store token");
        state
            .library_sync_auth
            .replace_authenticated(host, "session", "csrf", "device-token")
            .expect("save runtime session");

        let saved = save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "CLIENT".to_string(),
                device_name: "Client".to_string(),
                library_id: "replacement-library-id".to_string(),
                host_base_url: Some(host.to_string()),
                host_device_name: Some("Same Host".to_string()),
            },
        )
        .expect("change library on same Host");

        let status = get_library_sync_page_status_blocking(&state).unwrap();
        assert_eq!(status.library_id, "replacement-library-id");
        assert_eq!(status.target_generation, saved.target_generation);
        assert!(!status.client_auth_paired);
        assert_eq!(saved.library_id, "replacement-library-id");
        assert_eq!(saved.host_base_url.as_deref(), Some(host));
        assert!(saved.target_generation > initial.target_generation);
        assert!(!saved.client_auth_paired);
        assert!(load_library_sync_device_token_optional(&state, host)
            .expect("read old token")
            .is_none());
        assert!(state
            .library_sync_auth
            .current()
            .expect("read runtime")
            .is_none());
        assert!(
            !get_library_sync_settings_blocking(&state, None, None, None, None)
                .expect("read settings")
                .client_auth_paired
        );

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn changing_library_identity_reloads_the_stable_companion_hostname_without_restart() {
        let state = test_state();
        let old_hostname = "filament-manager-old-library.local";
        state.companion.trusted_lan.apply_loaded_config(
            true,
            Some(("Old interface".to_string(), "192.168.1.42".to_string())),
            TRUSTED_LAN_DEFAULT_PORT,
            old_hostname,
        );
        let saved = save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "CLIENT".to_string(),
                device_name: "Client".to_string(),
                library_id: "replacement-library-id".to_string(),
                host_base_url: Some("http://host.local:4278".to_string()),
                host_device_name: Some("Host".to_string()),
            },
        )
        .expect("save replacement library identity");

        assert_eq!(saved.library_id, "replacement-library-id");
        let runtime = state.companion.trusted_lan.snapshot();
        let expected_hostname = companion_local_hostname("replacement-library-id");
        assert_eq!(
            runtime.advertised_hostname.as_deref(),
            Some(expected_hostname.as_str())
        );
        assert_ne!(runtime.advertised_hostname.as_deref(), Some(old_hostname));
        let _ = std::fs::remove_file(&state.db_path);
    }

    #[tokio::test]
    async fn switching_to_client_disables_and_stops_trusted_lan_runtime() {
        let state = test_state();
        with_test_database(&state, |db| {
            db.save_trusted_lan_settings(&TrustedLanSettingsRow {
                enabled: true,
                selected_interface_name: Some("Test interface".to_string()),
                selected_interface_address: Some("127.0.0.1".to_string()),
                listen_port: TRUSTED_LAN_DEFAULT_PORT,
            })
        });
        state.companion.trusted_lan.apply_loaded_config(
            true,
            Some(("Test interface".to_string(), "127.0.0.1".to_string())),
            TRUSTED_LAN_DEFAULT_PORT,
            "fm-test.local",
        );
        state.companion.trusted_lan.mark_running();

        save_library_sync_settings_blocking(
            &state,
            SaveLibrarySyncSettingsInput {
                mode: "CLIENT".to_string(),
                device_name: "Client".to_string(),
                library_id: "library-id".to_string(),
                host_base_url: Some("http://host.local:4278".to_string()),
                host_device_name: Some("Host".to_string()),
            },
        )
        .expect("switch to Client role");

        tokio::time::timeout(Duration::from_secs(1), async {
            while state.companion.trusted_lan.snapshot().running {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("Trusted-LAN server should stop promptly after switching to Client");
        let runtime = state.companion.trusted_lan.snapshot();
        assert!(!runtime.enabled);
        assert!(!runtime.running);

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn failed_host_or_mode_change_restores_device_token_runtime_and_database_settings() {
        for (case_name, mode, target_host) in [
            ("host-change", "CLIENT", Some("http://new-host.local:4278")),
            ("mode-change", "HOST", None),
        ] {
            let state = test_state();
            let old_host = "http://old-host.local:4278";
            with_test_database(&state, |db| {
                db.save_library_sync_settings(&client_settings(old_host, false))?;
                db.connection().execute_batch(
                    "CREATE TRIGGER fail_library_settings_save
                     BEFORE UPDATE ON settings
                     WHEN OLD.key = 'library_sync_mode'
                     BEGIN
                       SELECT RAISE(ABORT, 'forced library settings failure');
                     END;",
                )?;
                Ok(())
            });
            store_library_sync_device_token(&state, old_host, "device-token").expect("store token");
            state
                .library_sync_auth
                .replace_authenticated(old_host, "session", "csrf", "device-token")
                .expect("save runtime session");

            save_library_sync_settings_blocking(
                &state,
                SaveLibrarySyncSettingsInput {
                    mode: mode.to_string(),
                    device_name: "Client".to_string(),
                    library_id: "library-id".to_string(),
                    host_base_url: target_host.map(str::to_string),
                    host_device_name: None,
                },
            )
            .expect_err(case_name);

            assert_eq!(
                load_library_sync_device_token_optional(&state, old_host)
                    .expect("read restored token")
                    .as_deref(),
                Some("device-token"),
                "{case_name}"
            );
            let runtime = state
                .library_sync_auth
                .current()
                .expect("read runtime")
                .expect("runtime restored");
            assert_eq!(runtime.host_base_url, old_host, "{case_name}");
            assert_eq!(runtime.session_id, "session", "{case_name}");
            assert_eq!(runtime.csrf_token, "csrf", "{case_name}");
            assert_eq!(
                runtime.device_token.as_deref(),
                Some("device-token"),
                "{case_name}"
            );

            let persisted = with_test_database(&state, |db| db.get_library_sync_settings());
            assert_eq!(persisted.mode, "CLIENT", "{case_name}");
            assert_eq!(
                persisted.host_base_url.as_deref(),
                Some(old_host),
                "{case_name}"
            );
            let _ = std::fs::remove_file(&state.db_path);
        }
    }

    #[test]
    fn clearing_pairing_removes_token_runtime_and_database_marker() {
        let state = test_state();
        let host = "http://host.local:4278";
        with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(host, false))?;
            db.save_library_sync_client_auth_metadata(None)
        });
        store_library_sync_device_token(&state, host, "device-token").expect("store token");
        state
            .library_sync_auth
            .replace_authenticated(host, "session", "csrf", "device-token")
            .expect("save runtime session");

        let cleared =
            clear_library_sync_client_auth_blocking(&state).expect("clear secure client pairing");

        assert!(!cleared.client_auth_paired);
        assert!(cleared.client_auth_paired_at.is_none());
        assert!(load_library_sync_device_token_optional(&state, host)
            .expect("read removed token")
            .is_none());
        assert!(state
            .library_sync_auth
            .current()
            .expect("read runtime")
            .is_none());

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn failed_clear_pairing_restores_device_token_runtime_and_database_marker() {
        let state = test_state();
        let host = "http://host.local:4278";
        with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(host, false))?;
            db.save_library_sync_client_auth_metadata(None)?;
            db.connection().execute_batch(
                "CREATE TRIGGER fail_library_pairing_clear
                 BEFORE DELETE ON settings
                 WHEN OLD.key = 'library_sync_client_auth_configured'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced library pairing clear failure');
                 END;",
            )?;
            Ok(())
        });
        store_library_sync_device_token(&state, host, "device-token").expect("store token");
        state
            .library_sync_auth
            .replace_authenticated(host, "session", "csrf", "device-token")
            .expect("save runtime session");

        clear_library_sync_client_auth_blocking(&state)
            .expect_err("forced database failure must fail clear");

        assert_eq!(
            load_library_sync_device_token_optional(&state, host)
                .expect("read restored token")
                .as_deref(),
            Some("device-token")
        );
        let runtime = state
            .library_sync_auth
            .current()
            .expect("read runtime")
            .expect("runtime restored");
        assert_eq!(runtime.host_base_url, host);
        assert_eq!(runtime.session_id, "session");
        assert_eq!(runtime.csrf_token, "csrf");
        assert_eq!(runtime.device_token.as_deref(), Some("device-token"));
        let persisted = with_test_database(&state, |db| db.get_library_sync_settings());
        assert!(persisted.client_auth_paired);

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn failed_credential_restore_keeps_runtime_device_token_cleared() {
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
        let snapshot = LibrarySyncPairingSnapshot {
            host_base_url: Some(host.to_string()),
            device_token: LibrarySyncDeviceTokenSnapshot::Readable(Some(
                Zeroizing::new(Vec::new()),
            )),
            runtime_auth: previous_auth.current().expect("snapshot previous auth"),
        };

        let error = restore_library_sync_pairing(&state, &snapshot)
            .expect_err("empty durable credential must fail restoration");

        assert!(error.contains("credential"));
        assert!(state
            .library_sync_auth
            .current()
            .expect("read fail-closed runtime auth")
            .is_none());

        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn corrupt_device_token_does_not_block_settings_or_explicit_pairing_clear() {
        let state = test_state();
        let host = "http://host.local:4278";
        with_test_database(&state, |db| {
            db.save_library_sync_settings(&client_settings(host, false))?;
            db.save_library_sync_client_auth_metadata(None)
        });
        store_library_sync_device_token_bytes(&state, host, &[0xff, 0xfe])
            .expect("store corrupt token fixture");

        let settings = get_library_sync_settings_blocking(&state, None, None, None, None)
            .expect("settings remain available for repair");
        assert!(settings.client_auth_paired);
        assert!(load_library_sync_device_token_optional(&state, host).is_err());

        let cleared = clear_library_sync_client_auth_blocking(&state)
            .expect("explicit clear removes corrupt credential");
        assert!(!cleared.client_auth_paired);
        assert!(load_library_sync_device_token_bytes_optional(&state, host)
            .expect("read cleared raw token")
            .is_none());

        let _ = std::fs::remove_file(&state.db_path);
    }

    fn with_test_database<T>(
        state: &AppState,
        action: impl FnOnce(&FilamentDatabase) -> crate::backend::database_result::InventoryResult<T>,
    ) -> T {
        let db = FilamentDatabase::open(&state.db_path).expect("open test database");
        action(&db).expect("test database action")
    }
}
