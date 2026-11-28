use crate::active_library_gateway::require_authoritative_local_library_under_gate;
use crate::active_library_gateway::{
    require_reviewed_local_library_under_gate, LocalLibraryReview,
};
use crate::app_error::internal_command_error;
use crate::printer_credentials::remove_configured_codes;
use crate::secure_credential_mutation::lock_secure_credential_mutation;
use crate::state::AppState;
use crate::{with_db, with_inventory};

#[tauri::command]
pub(crate) fn delete_printer(
    state: tauri::State<'_, AppState>,
    printer_id: String,
    review: Option<LocalLibraryReview>,
) -> Result<(), String> {
    delete_printer_inner(&state, &printer_id, review.as_ref())
}

pub(crate) fn delete_printer_inner(
    state: &AppState,
    printer_id: &str,
    review: Option<&LocalLibraryReview>,
) -> Result<(), String> {
    let _credential_mutation = lock_secure_credential_mutation()?;
    match review {
        Some(review) => require_reviewed_local_library_under_gate(
            state,
            &review.library_id,
            review.target_generation,
        )?,
        None => require_authoritative_local_library_under_gate(state)?,
    }
    let integration = with_db(state, |db| db.get_bambu_live_integration(printer_id))?;
    let rollback = remove_configured_codes(&state.credentials, printer_id, integration.as_ref())
        .map_err(|error| internal_command_error("Remove printer credentials", error))?;

    match with_inventory(state, |engine| engine.delete_printer(printer_id)) {
        Ok(()) => Ok(()),
        Err(error) => match rollback.restore(&state.credentials) {
            Ok(()) => Err(error),
            Err(rollback_error) => Err(internal_command_error(
                "Rollback Bambu credential after failed printer deletion",
                format!("{error}; rollback failed: {rollback_error}"),
            )),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::delete_printer_inner;
    use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
    use crate::credential_store::{CredentialKey, CredentialStore, SecretValue};
    use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
    use crate::state::{
        AppState, CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT,
    };
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_state() -> AppState {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!(
            "filament-manager-delete-printer-{}-{suffix}.sqlite",
            std::process::id()
        ));
        let db = FilamentDatabase::open(&db_path).expect("create test database");
        db.apply_schema().expect("apply schema");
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
    fn deleting_printer_removes_its_secure_access_code_first() {
        let state = test_state();
        let db = FilamentDatabase::open(&state.db_path).expect("open test database");
        db.upsert_printer_with_ams("printer_1", "Bambu Lab P1S", "Printer", 1, 4)
            .expect("create printer");
        db.save_bambu_live_integration(
            "printer_1",
            &BambuLiveIntegrationRow {
                enabled: true,
                host: Some("192.168.1.42".to_string()),
                access_code: None,
                access_code_configured: true,
                access_code_binding_id: Some("11111111111111111111111111111111".to_string()),
                access_code_stale_binding_ids: Vec::new(),
                printer_serial: Some("SERIAL".to_string()),
                last_error: None,
                tls_identity: None,
                observed_state: None,
            },
        )
        .expect("save Bambu integration");
        drop(db);

        let key = CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
            .expect("credential key");
        state
            .credentials
            .set(&key, &SecretValue::from_utf8("access-code".to_string()))
            .expect("store credential");

        delete_printer_inner(&state, "printer_1", None).expect("delete printer");

        assert!(state
            .credentials
            .get(&key)
            .expect("read credential")
            .is_none());
        let db = FilamentDatabase::open(&state.db_path).expect("reopen test database");
        assert!(!db.printer_exists("printer_1").expect("query printer"));
        assert!(db
            .list_bambu_live_integrations()
            .expect("query integrations")
            .is_empty());
        drop(db);
        let _ = std::fs::remove_file(&state.db_path);
    }

    #[test]
    fn printer_cleanup_rolls_back_multiple_bindings_on_vault_or_database_failure() {
        let mut state = test_state();
        let printer = "printer_1";
        let current = "11111111111111111111111111111111";
        let stale = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let current_key = CredentialKey::bambu_access_code(printer, current).unwrap();
        let stale_key = CredentialKey::bambu_access_code(printer, stale).unwrap();
        state.credentials = CredentialStore::in_memory_retaining_one_delete(&stale_key);
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        db.upsert_printer_with_ams(printer, "P1S", "Printer", 1, 4)
            .unwrap();
        let config = BambuLiveIntegrationRow {
            enabled: false,
            host: None,
            printer_serial: None,
            access_code: None,
            access_code_configured: true,
            access_code_binding_id: Some(current.into()),
            access_code_stale_binding_ids: vec![stale.into(), stale.to_ascii_uppercase()],
            last_error: None,
            tls_identity: None,
            observed_state: None,
        };
        db.save_bambu_live_integration(printer, &config).unwrap();
        for (key, code) in [(&current_key, "current"), (&stale_key, "old")] {
            state
                .credentials
                .set(key, &SecretValue::from_utf8(code.into()))
                .unwrap();
        }
        db.set_setting("bambu_live_integration:unrelated", "invalid JSON")
            .unwrap();
        let check_preserved = || {
            assert!(db.printer_exists(printer).unwrap());
            assert_eq!(
                db.get_bambu_live_integration(printer).unwrap().unwrap(),
                config
            );
            for (key, code) in [(&current_key, "current"), (&stale_key, "old")] {
                assert_eq!(
                    state.credentials.get(key).unwrap().unwrap().expose_bytes(),
                    code.as_bytes()
                );
            }
        };
        // The vault removes the first binding, then reports success but retains the second.
        assert!(delete_printer_inner(&state, printer, None).is_err());
        check_preserved();
        db.connection().execute_batch("CREATE TRIGGER abort_removal BEFORE DELETE ON printers BEGIN SELECT RAISE(ABORT,'test interruption'); END;").unwrap();
        assert!(delete_printer_inner(&state, printer, None).is_err());
        check_preserved();
        db.connection()
            .execute_batch("DROP TRIGGER abort_removal")
            .unwrap();
        delete_printer_inner(&state, printer, None).unwrap();
        assert!(!db.printer_exists(printer).unwrap());
        assert!(state.credentials.get(&current_key).unwrap().is_none());
        assert!(state.credentials.get(&stale_key).unwrap().is_none());
        drop(db);
        let _ = std::fs::remove_file(&state.db_path);
    }
}
