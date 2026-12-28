use crate::active_library_gateway::require_authoritative_local_library_under_gate;
use crate::active_library_gateway::{
    require_local_library_for_review_under_gate, require_reviewed_local_library_under_gate,
    LocalLibraryReview,
};
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{BambuLiveIntegrationRow, BambuLiveTlsIdentityRow};
use crate::backend::inventory_engine::CreatePrinterInput;
use crate::bambu_live::probe_printer_tls_identity;
use crate::bambu_live::tls_identity::{
    assess_trust, BambuTlsIdentity, BambuTlsPin, BambuTlsTrustDecision,
};
use crate::bambu_live_observation::now_iso_string;
use crate::credential_store::{
    new_credential_binding_id, normalize_credential_binding_id, CredentialKey, SecretValue,
};
use crate::local_blocking_executor::run_local_blocking;
use crate::printer_credentials::{
    normalized_stale_credential_binding_ids, remove_access_codes, remove_configured_codes,
    remove_stale_codes, rollback_after_error, verify_stored_secret, CredentialRollback,
};
use crate::secure_credential_mutation::lock_secure_credential_mutation;
use crate::state::AppState;
use crate::with_db;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum BambuAccessCodeAction {
    Keep,
    Replace,
    Clear,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum BambuTlsTrustAction {
    Keep,
    TrustCurrent,
    Clear,
}

#[derive(Deserialize)]
pub(crate) struct SaveBambuLiveIntegrationInput {
    printer_id: String,
    enabled: bool,
    media_enabled: Option<bool>,
    host: Option<String>,
    access_code_action: BambuAccessCodeAction,
    access_code: Option<String>,
    printer_serial: Option<String>,
    tls_trust_action: BambuTlsTrustAction,
    expected_tls_certificate_sha256: Option<String>,
    expected_tls_spki_sha256: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct InspectBambuLiveTlsIdentityInput {
    host: String,
    printer_serial: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct BambuLiveTlsIdentityInspection {
    certificate_sha256: String,
    spki_sha256: String,
}

#[tauri::command]
pub(crate) async fn inspect_bambu_live_tls_identity(
    input: InspectBambuLiveTlsIdentityInput,
) -> Result<BambuLiveTlsIdentityInspection, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect_bambu_live_tls_identity_with_probe(input, probe_printer_tls_identity)
    })
    .await
    .map_err(|_| "Printer identity check did not complete.".to_string())?
}

fn inspect_bambu_live_tls_identity_with_probe(
    input: InspectBambuLiveTlsIdentityInput,
    probe: impl FnOnce(&str, &str) -> Result<BambuTlsIdentity, String>,
) -> Result<BambuLiveTlsIdentityInspection, String> {
    let host = input.host.trim();
    if host.is_empty() {
        return Err("Printer host is required before checking TLS identity.".to_string());
    }
    let printer_serial = input.printer_serial.trim();
    if printer_serial.is_empty() {
        return Err("Printer serial is required before checking TLS identity.".to_string());
    }
    let observed = probe(host, printer_serial)?;
    ensure_observed_identity_matches_serial(printer_serial, &observed)?;
    Ok(BambuLiveTlsIdentityInspection {
        certificate_sha256: observed.certificate_sha256,
        spki_sha256: observed.spki_sha256,
    })
}

#[tauri::command]
pub(crate) async fn save_bambu_live_integration(
    state: tauri::State<'_, AppState>,
    input: SaveBambuLiveIntegrationInput,
    review: Option<LocalLibraryReview>,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        save_bambu_live_integration_with_probe(
            &state,
            review.as_ref(),
            input,
            probe_printer_tls_identity,
        )
    })
    .await
    .map_err(|_| "Printer security settings did not finish saving.".to_string())?
}

#[tauri::command]
pub(crate) async fn update_printer_settings(
    state: tauri::State<'_, AppState>,
    printer: CreatePrinterInput,
    live: Option<SaveBambuLiveIntegrationInput>,
    review: LocalLibraryReview,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        update_printer_settings_with_probe(
            &state,
            &printer,
            live,
            &review,
            probe_printer_tls_identity,
        )
    })
    .await
    .map_err(|_| "Printer settings did not finish saving.".to_string())?
}

fn update_printer_settings_with_probe(
    state: &AppState,
    printer: &CreatePrinterInput,
    live: Option<SaveBambuLiveIntegrationInput>,
    review: &LocalLibraryReview,
    probe: impl FnOnce(&str, &str) -> Result<BambuTlsIdentity, String>,
) -> Result<(), String> {
    if let Some(input) = live {
        if printer.id.trim() != input.printer_id.trim() {
            return Err(crate::app_error::coded_command_error(
                "common.invalid_request",
            ));
        }
        save_printer_live_settings(state, Some(review), input, Some(printer), probe)
    } else {
        let _gate = lock_secure_credential_mutation()?;
        require_reviewed_local_library_under_gate(
            state,
            &review.library_id,
            review.target_generation,
        )?;

        with_db(state, |db| {
            db.update_existing_printer_settings(printer, None)
                .map(|_| ())
        })
    }
}

fn save_bambu_live_integration_with_probe(
    state: &AppState,
    review: Option<&LocalLibraryReview>,
    input: SaveBambuLiveIntegrationInput,
    probe: impl FnOnce(&str, &str) -> Result<BambuTlsIdentity, String>,
) -> Result<(), String> {
    save_printer_live_settings(state, review, input, None, probe)
}

// Keep the database and the credential store unlocked during the handshake.
// The printer revision also detects removal and recreation under the same ID.
#[derive(PartialEq, Eq)]
struct PrinterTrustSnapshot {
    library_id: String,
    target_generation: u64,
    credential_profile: String,
    printer_version: Vec<u8>,
}

fn capture_printer_trust_snapshot(
    state: &AppState,
    printer_id: &str,
) -> Result<PrinterTrustSnapshot, String> {
    with_db(state, |db| {
        let printer_version = db.printer_trust_version(printer_id)?;
        let status = db.get_library_sync_page_status()?;
        Ok(PrinterTrustSnapshot {
            library_id: status.library_id,
            target_generation: status.target_generation,
            credential_profile: db.get_or_create_credential_store_profile_id()?,
            printer_version,
        })
    })
}

fn save_printer_live_settings(
    state: &AppState,
    review: Option<&LocalLibraryReview>,
    mut input: SaveBambuLiveIntegrationInput,
    printer: Option<&CreatePrinterInput>,
    probe: impl FnOnce(&str, &str) -> Result<BambuTlsIdentity, String>,
) -> Result<(), String> {
    let mut submitted_access_code = input.access_code.take().map(Zeroizing::new);
    if input.access_code_action != BambuAccessCodeAction::Replace {
        submitted_access_code.take();
    }
    let printer_id = input.printer_id.trim().to_string();
    if printer_id.is_empty() {
        return Err("Printer id is required.".to_string());
    }
    if input.enabled
        && (input.access_code_action == BambuAccessCodeAction::Clear
            || input.tls_trust_action == BambuTlsTrustAction::Clear)
    {
        return Err(
            "Disable live status when removing its access code or trusted identity.".to_string(),
        );
    }
    let host = normalize_optional_text(input.host.take());
    let printer_serial = normalize_optional_text(input.printer_serial.take());
    let gate = lock_secure_credential_mutation()?;
    require_local_library_for_review_under_gate(state, review)?;
    let (_commit_gate, verified_identity) =
        if input.tls_trust_action == BambuTlsTrustAction::TrustCurrent {
            let before = capture_printer_trust_snapshot(state, &printer_id)?;
            drop(gate);
            let identity = verify_requested_printer_identity(
                &input,
                host.as_deref(),
                printer_serial.as_deref(),
                probe,
            )?;
            let gate = lock_secure_credential_mutation()?;
            require_local_library_for_review_under_gate(state, review)?;
            if before != capture_printer_trust_snapshot(state, &printer_id)? {
                return Err(crate::app_error::coded_command_error(
                    "printers.trust_review_changed",
                ));
            }
            (gate, Some(identity))
        } else {
            (gate, None)
        };
    // Read the current cleanup bookkeeping and observation after the probe.
    let existing = with_db(state, |db| {
        if !db.printer_exists(&printer_id)? {
            return Err(InventoryError::NotFound);
        }
        db.get_bambu_live_integration(&printer_id)
    })?;
    let printer_serial_changed = existing
        .as_ref()
        .is_some_and(|config| config.printer_serial != printer_serial);

    let tls_identity = match input.tls_trust_action {
        BambuTlsTrustAction::Keep => {
            if printer_serial_changed
                && existing
                    .as_ref()
                    .and_then(|config| config.tls_identity.as_ref())
                    .and_then(|identity| identity.trusted_spki_sha256.as_ref())
                    .is_some()
            {
                return Err(
                    "Trust the current printer certificate again after changing its serial."
                        .to_string(),
                );
            }
            if printer_serial_changed {
                None
            } else {
                existing
                    .as_ref()
                    .and_then(|config| config.tls_identity.clone())
            }
        }
        BambuTlsTrustAction::Clear => {
            if printer_serial_changed {
                None
            } else {
                existing
                    .as_ref()
                    .and_then(|config| config.tls_identity.clone())
                    .map(|mut identity| {
                        identity.trusted_spki_sha256 = None;
                        identity.trusted_certificate_sha256 = None;
                        identity.trusted_at = None;
                        identity
                    })
            }
        }
        BambuTlsTrustAction::TrustCurrent => verified_identity,
    };

    let existing_binding_id = existing
        .as_ref()
        .and_then(|config| config.access_code_binding_id.as_deref())
        .map(normalize_credential_binding_id)
        .transpose()
        .map_err(|error| error.to_string())?;
    let mut stale_binding_ids = normalized_stale_credential_binding_ids(
        existing_binding_id.as_deref(),
        existing
            .as_ref()
            .map(|config| config.access_code_stale_binding_ids.as_slice())
            .unwrap_or_default(),
    )?;
    let mut credential_rollback = CredentialRollback::default();
    let (access_code_configured, access_code_binding_id, credential_changed) = match input
        .access_code_action
    {
        BambuAccessCodeAction::Keep => {
            let configured = match existing_binding_id.as_deref() {
                Some(binding_id) => {
                    let key = CredentialKey::bambu_access_code(&printer_id, binding_id)
                        .map_err(|error| error.to_string())?;
                    state
                        .credentials
                        .get(&key)
                        .map_err(|error| error.to_string())?
                        .is_some()
                }
                None => false,
            };
            (configured, existing_binding_id.clone(), false)
        }
        BambuAccessCodeAction::Replace => {
            let submitted = submitted_access_code
                .as_deref()
                .ok_or_else(|| "Access code is required when replacing it.".to_string())?;
            let normalized = submitted.trim().to_string();
            if normalized.is_empty() {
                return Err("Access code is required when replacing it.".to_string());
            }
            let next_binding_id = new_credential_binding_id();
            let credential_key = CredentialKey::bambu_access_code(&printer_id, &next_binding_id)
                .map_err(|error| error.to_string())?;
            credential_rollback =
                CredentialRollback::capture(&state.credentials, [credential_key.clone()])?;
            let secret = SecretValue::from_utf8(normalized);
            if let Err(error) = state.credentials.set(&credential_key, &secret) {
                return rollback_after_error(
                    &state.credentials,
                    &credential_rollback,
                    true,
                    error.to_string(),
                );
            }
            if let Err(error) = verify_stored_secret(&state.credentials, &credential_key, &secret) {
                return rollback_after_error(&state.credentials, &credential_rollback, true, error);
            }
            if let Some(previous_binding_id) = existing_binding_id.as_ref() {
                stale_binding_ids.push(previous_binding_id.clone());
                stale_binding_ids.sort_unstable();
                stale_binding_ids.dedup();
            }
            (true, Some(next_binding_id), true)
        }
        BambuAccessCodeAction::Clear => {
            credential_rollback = remove_access_codes(
                &state.credentials,
                &printer_id,
                existing_binding_id.as_deref(),
                &stale_binding_ids,
            )?;
            stale_binding_ids.clear();
            (false, None, !credential_rollback.is_empty())
        }
    };

    if input.enabled {
        if host.is_none() {
            return rollback_after_error(
                &state.credentials,
                &credential_rollback,
                credential_changed,
                "Printer host is required when live status is enabled.".to_string(),
            );
        }
        if printer_serial.is_none() {
            return rollback_after_error(
                &state.credentials,
                &credential_rollback,
                credential_changed,
                "Printer serial is required when live status is enabled.".to_string(),
            );
        }
        if !access_code_configured {
            return rollback_after_error(
                &state.credentials,
                &credential_rollback,
                credential_changed,
                "An access code is required when live status is enabled.".to_string(),
            );
        }
        if !tls_identity_is_trusted(tls_identity.as_ref()) {
            return rollback_after_error(
                &state.credentials,
                &credential_rollback,
                credential_changed,
                "Trust the current printer certificate before enabling live status.".to_string(),
            );
        }
    }

    let connection_changed = existing
        .as_ref()
        .is_some_and(|config| config.host != host || config.printer_serial != printer_serial);
    let config = BambuLiveIntegrationRow {
        enabled: input.enabled,
        media_enabled: input
            .media_enabled
            .unwrap_or_else(|| existing.as_ref().is_some_and(|config| config.media_enabled)),
        host,
        access_code: None,
        access_code_configured,
        access_code_binding_id,
        access_code_stale_binding_ids: stale_binding_ids.clone(),
        printer_serial,
        last_error: None,
        tls_identity,
        observed_state: if !input.enabled || connection_changed {
            None
        } else {
            existing.and_then(|config| config.observed_state)
        },
    };
    if let Err(error) = with_db(state, |db| match printer {
        Some(printer) => db
            .update_existing_printer_settings(printer, Some(&config))
            .map(|_| ()),
        None => {
            db.save_bambu_live_integration_for_existing_printer_atomically(&printer_id, &config)
        }
    }) {
        return rollback_after_error(
            &state.credentials,
            &credential_rollback,
            credential_changed,
            error,
        );
    }
    if credential_changed {
        cleanup_stale_bambu_credentials(state, &printer_id, &config)?;
    }
    crate::bambu_live::wake_live_observer();
    Ok(())
}

#[tauri::command]
pub(crate) async fn delete_bambu_live_integration(
    state: tauri::State<'_, AppState>,
    printer_id: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || delete_bambu_live_integration_for_state(&state, &printer_id)).await
}

fn delete_bambu_live_integration_for_state(
    state: &AppState,
    printer_id: &str,
) -> Result<(), String> {
    let _credential_mutation = lock_secure_credential_mutation()?;
    require_authoritative_local_library_under_gate(state)?;
    let printer_id = printer_id.trim();
    if printer_id.is_empty() {
        return Err("Printer id is required.".to_string());
    }
    let existing = with_db(state, |db| db.get_bambu_live_integration(printer_id))?;
    let credential_rollback =
        remove_configured_codes(&state.credentials, printer_id, existing.as_ref())?;
    if let Err(error) = with_db(state, |db| db.delete_bambu_live_integration(printer_id)) {
        return rollback_after_error(&state.credentials, &credential_rollback, true, error);
    }
    crate::bambu_live::wake_live_observer();
    Ok(())
}

fn verify_requested_printer_identity(
    input: &SaveBambuLiveIntegrationInput,
    host: Option<&str>,
    printer_serial: Option<&str>,
    probe: impl FnOnce(&str, &str) -> Result<BambuTlsIdentity, String>,
) -> Result<BambuLiveTlsIdentityRow, String> {
    let host = host.ok_or_else(|| "Printer host is required before trusting TLS.".to_string())?;
    let printer_serial = printer_serial
        .ok_or_else(|| "Printer serial is required before trusting TLS.".to_string())?;
    let expected_certificate = input
        .expected_tls_certificate_sha256
        .as_deref()
        .ok_or_else(|| "Check the printer TLS identity before trusting it.".to_string())?;
    let expected_spki = input
        .expected_tls_spki_sha256
        .as_deref()
        .ok_or_else(|| "Check the printer TLS identity before trusting it.".to_string())?;
    let expected_pin = BambuTlsPin::new(printer_serial, expected_certificate, expected_spki)?;
    let observed = probe(host, printer_serial)?;
    ensure_observed_identity_matches_serial(printer_serial, &observed)?;
    if expected_pin.certificate_sha256() != observed.certificate_sha256
        || expected_pin.spki_sha256() != observed.spki_sha256
    {
        return Err(
                    "The printer TLS identity changed after it was checked. Review the new fingerprint before trusting it."
                        .to_string(),
                );
    }
    let observed_at = now_iso_string();
    Ok(BambuLiveTlsIdentityRow {
        trusted_spki_sha256: Some(observed.spki_sha256.clone()),
        trusted_certificate_sha256: Some(observed.certificate_sha256.clone()),
        trusted_at: Some(observed_at.clone()),
        observed_spki_sha256: observed.spki_sha256,
        observed_certificate_sha256: observed.certificate_sha256,
        observed_at,
    })
}

fn normalize_optional_text(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn ensure_observed_identity_matches_serial(
    printer_serial: &str,
    observed: &BambuTlsIdentity,
) -> Result<(), String> {
    BambuTlsPin::from_observed(printer_serial, observed)?;
    match assess_trust(printer_serial, None, observed)? {
        BambuTlsTrustDecision::Unknown { .. } => Ok(()),
        BambuTlsTrustDecision::Changed { change, .. } => Err(format!(
            "The observed printer certificate does not match the configured printer: {change}"
        )),
        BambuTlsTrustDecision::Trusted { .. } => {
            Err("Unexpected TLS trust state while pairing printer.".to_string())
        }
    }
}

fn tls_identity_is_trusted(identity: Option<&BambuLiveTlsIdentityRow>) -> bool {
    identity.is_some_and(|identity| {
        identity.trusted_spki_sha256.as_deref() == Some(identity.observed_spki_sha256.as_str())
            && identity.trusted_certificate_sha256.is_some()
            && identity.trusted_at.is_some()
    })
}

fn cleanup_stale_bambu_credentials(
    state: &AppState,
    printer_id: &str,
    config: &BambuLiveIntegrationRow,
) -> Result<(), String> {
    if config.access_code_stale_binding_ids.is_empty() {
        return Ok(());
    }
    let stale_binding_ids = normalized_stale_credential_binding_ids(
        config.access_code_binding_id.as_deref(),
        &config.access_code_stale_binding_ids,
    )?;
    let remaining = remove_stale_codes(&state.credentials, printer_id, &stale_binding_ids)?;
    if remaining == config.access_code_stale_binding_ids {
        return Ok(());
    }
    if let Err(error) = with_db(state, |db| {
        db.finish_bambu_credential_cleanup(printer_id, config, remaining)
    }) {
        eprintln!(
            "Could not finalize superseded Bambu credential cleanup metadata; startup cleanup will retry: {error}"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::filament_database::FilamentDatabase;
    use crate::backend::inventory_engine::{CreatePrinterInput, InventoryEngine};
    use crate::credential_store::CredentialStore;
    use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
    use crate::printer_danger_zone_commands::delete_printer_inner;
    use crate::state::{
        CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT,
    };
    use std::path::PathBuf;
    use std::sync::{mpsc, Arc, Barrier};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn test_state(test_name: &str) -> (AppState, PathBuf) {
        test_state_with_credentials(test_name, CredentialStore::in_memory())
    }

    fn test_state_with_credentials(
        test_name: &str,
        credentials: CredentialStore,
    ) -> (AppState, PathBuf) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "filament-manager-bambu-security-{test_name}-{nanos}.db"
        ));
        let db = FilamentDatabase::open(&path).expect("open db");
        db.apply_schema().expect("apply schema");
        InventoryEngine::new(db)
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "Bambu Lab P1S".to_string(),
                name: "Printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(4),
            })
            .expect("create printer");
        (
            AppState {
                db_path: path.to_string_lossy().to_string(),
                companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
                    TRUSTED_LAN_DEFAULT_PORT,
                )),
                credentials,
                library_sync_auth: LibrarySyncRuntimeAuth::new(),
            },
            path,
        )
    }

    fn identity(serial: &str, fingerprint_character: char) -> BambuTlsIdentity {
        BambuTlsIdentity {
            certificate_sha256: fingerprint_character.to_string().repeat(64),
            spki_sha256: fingerprint_character.to_string().repeat(64),
            certificate_subject_serial: Some(serial.to_string()),
        }
    }

    fn save_input(
        access_code_action: BambuAccessCodeAction,
        access_code: Option<&str>,
        tls_trust_action: BambuTlsTrustAction,
    ) -> SaveBambuLiveIntegrationInput {
        let trust_current = tls_trust_action == BambuTlsTrustAction::TrustCurrent;
        SaveBambuLiveIntegrationInput {
            printer_id: "printer_1".to_string(),
            enabled: true,
            media_enabled: None,
            host: Some("192.168.1.42".to_string()),
            access_code_action,
            access_code: access_code.map(str::to_string),
            printer_serial: Some("SERIAL".to_string()),
            tls_trust_action,
            expected_tls_certificate_sha256: trust_current.then(|| "a".repeat(64)),
            expected_tls_spki_sha256: trust_current.then(|| "a".repeat(64)),
        }
    }

    fn saved_binding_id(path: &std::path::Path) -> String {
        FilamentDatabase::open(path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("saved integration")
            .config
            .access_code_binding_id
            .expect("credential binding")
    }

    #[test]
    fn local_onboarding_rechecks_the_same_generation_before_creation_and_live_setup() {
        use crate::printer_create_commands::create_printer_inner;

        let (state, path) = test_state("onboarding-generation");
        let db = FilamentDatabase::open(&path).unwrap();
        let original = db.get_library_sync_settings().unwrap();
        let review = LocalLibraryReview {
            library_id: original.library_id.clone(),
            target_generation: original.target_generation,
        };
        let printer = |id: &str| CreatePrinterInput {
            id: id.into(),
            model: "P1S".into(),
            name: "Workshop".into(),
            ams_units: Some(1),
            slots_per_ams: Some(4),
        };
        create_printer_inner(&state, printer("created"), Some(&review)).unwrap();
        let mut other = original.clone();
        other.library_id = "other-library".into();
        db.save_library_sync_settings(&other).unwrap();
        db.save_library_sync_settings(&original).unwrap();

        let mut live = save_input(
            BambuAccessCodeAction::Replace,
            Some("test"),
            BambuTlsTrustAction::TrustCurrent,
        );
        live.printer_id = "created".into();
        assert!(save_bambu_live_integration_with_probe(
            &state,
            Some(&review),
            live,
            |_, _| panic!("stale Live setup reached TLS")
        )
        .is_err());
        assert!(create_printer_inner(&state, printer("late"), Some(&review)).is_err());
        assert!(db.printer_exists("created").unwrap());
        assert!(db.get_bambu_live_integration("created").unwrap().is_none());
        assert!(!db.printer_exists("late").unwrap());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn reviewed_printer_settings_commit_layout_and_live_together_or_restore_the_access_code() {
        let (state, path) = test_state("reviewed-printer-settings");
        let db = FilamentDatabase::open(&path).unwrap();
        let settings = db.get_library_sync_settings().unwrap();
        let review = LocalLibraryReview {
            library_id: settings.library_id.clone(),
            target_generation: settings.target_generation,
        };
        let printer = CreatePrinterInput {
            id: "printer_1".into(),
            name: "Workshop".into(),
            model: "P1S".into(),
            ams_units: Some(0),
            slots_per_ams: Some(1),
        };
        let original = db.get_printer_overview(&printer.id).unwrap().unwrap();
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("original"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .unwrap();
        let live = db.get_bambu_live_integration(&printer.id).unwrap().unwrap();
        let key = CredentialKey::bambu_access_code(
            &printer.id,
            live.access_code_binding_id.as_deref().unwrap(),
        )
        .unwrap();
        let submit = || {
            let mut clear = save_input(
                BambuAccessCodeAction::Clear,
                None,
                BambuTlsTrustAction::Keep,
            );
            clear.enabled = false;
            update_printer_settings_with_probe(&state, &printer, Some(clear), &review, |_, _| {
                panic!("clearing does not inspect TLS")
            })
        };
        db.connection().execute_batch("CREATE TRIGGER reject_live BEFORE UPDATE ON settings WHEN NEW.key='bambu_live_integration:printer_1' BEGIN SELECT RAISE(ABORT,'forced failure'); END;").unwrap();
        assert!(submit().is_err());
        let after = db.get_printer_overview(&printer.id).unwrap().unwrap();
        assert_eq!(after.printer.name, original.printer.name);
        assert_eq!(after.slots.len(), original.slots.len());
        assert_eq!(
            db.get_bambu_live_integration(&printer.id).unwrap().unwrap(),
            live
        );
        assert_eq!(
            state.credentials.get(&key).unwrap().unwrap().expose_bytes(),
            b"original"
        );
        db.connection()
            .execute_batch("DROP TRIGGER reject_live")
            .unwrap();
        submit().unwrap();
        let after = db.get_printer_overview(&printer.id).unwrap().unwrap();
        assert_eq!(after.printer.name, "Workshop");
        assert_eq!(after.slots.len(), 1);
        assert!(
            !db.get_bambu_live_integration(&printer.id)
                .unwrap()
                .unwrap()
                .enabled
        );
        assert!(state.credentials.get(&key).unwrap().is_none());

        let mut different = settings.clone();
        different.library_id = "alternate-library".into();
        db.save_library_sync_settings(&different).unwrap();
        db.save_library_sync_settings(&settings).unwrap();
        assert!(submit().is_err());
        assert!(delete_printer_inner(&state, &printer.id, Some(&review)).is_err());
        assert!(db.printer_exists(&printer.id).unwrap());
        db.delete_printer(&printer.id).unwrap();
        assert!(db.update_existing_printer_settings(&printer, None).is_err());
        assert!(!db.printer_exists(&printer.id).unwrap());
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn identity_inspection_validates_serial_and_returns_both_fingerprints() {
        let inspected = inspect_bambu_live_tls_identity_with_probe(
            InspectBambuLiveTlsIdentityInput {
                host: " 192.168.1.42 ".to_string(),
                printer_serial: " serial ".to_string(),
            },
            |host, serial| {
                assert_eq!(host, "192.168.1.42");
                assert_eq!(serial, "serial");
                Ok(identity("SERIAL", 'a'))
            },
        )
        .expect("inspect identity");

        assert_eq!(inspected.certificate_sha256, "a".repeat(64));
        assert_eq!(inspected.spki_sha256, "a".repeat(64));
    }

    #[test]
    fn identity_inspection_rejects_a_certificate_for_another_printer() {
        let error = inspect_bambu_live_tls_identity_with_probe(
            InspectBambuLiveTlsIdentityInput {
                host: "192.168.1.42".to_string(),
                printer_serial: "SERIAL".to_string(),
            },
            |_, _| Ok(identity("OTHER-SERIAL", 'a')),
        )
        .expect_err("serial mismatch must fail");

        assert!(error.contains("does not match"));
    }

    #[test]
    fn save_stores_access_code_outside_database_and_trusts_observed_identity() {
        let (state, path) = test_state("save");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some(" access-code "),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("save integration");

        let entry = FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("saved integration");
        assert!(entry.config.access_code.is_none());
        assert!(entry.config.access_code_configured);
        assert_eq!(
            entry
                .config
                .tls_identity
                .as_ref()
                .and_then(|identity| identity.trusted_spki_sha256.as_deref()),
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        );
        let key = CredentialKey::bambu_access_code(
            "printer_1",
            entry
                .config
                .access_code_binding_id
                .as_deref()
                .expect("credential binding"),
        )
        .expect("credential key");
        assert_eq!(
            state
                .credentials
                .get(&key)
                .expect("read credential")
                .expect("stored credential")
                .expose_utf8()
                .expect("utf8 credential"),
            "access-code"
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn client_mode_rejects_bambu_credential_and_database_mutation_before_probe() {
        let (state, path) = test_state("client-authority-guard");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("original-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("save authoritative integration");

        let before = FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("saved integration")
            .config;
        let binding_id = before
            .access_code_binding_id
            .as_deref()
            .expect("credential binding");
        let credential_key =
            CredentialKey::bambu_access_code("printer_1", binding_id).expect("credential key");
        FilamentDatabase::open(&path)
            .expect("open db")
            .set_setting("library_sync_mode", "CLIENT")
            .expect("set client mode");

        let error = save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("must-not-persist"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| panic!("authority must be checked before the TLS probe"),
        )
        .expect_err("client mode must reject local credential mutation");

        assert!(error.contains("common.forbidden"));
        let after = FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("integration remains")
            .config;
        assert_eq!(after, before);
        assert_eq!(
            state
                .credentials
                .get(&credential_key)
                .expect("read credential")
                .expect("credential remains")
                .expose_utf8()
                .expect("utf8 credential"),
            "original-code"
        );

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn save_rejects_certificate_serial_mismatch_before_storing_access_code() {
        let (state, path) = test_state("serial-mismatch");
        let error = save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("access-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("OTHER-SERIAL", 'a')),
        )
        .expect_err("serial mismatch must fail");

        assert!(error.contains("does not match"));
        let key = CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
            .expect("credential key");
        assert!(state
            .credentials
            .get(&key)
            .expect("read credential")
            .is_none());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn save_rejects_security_removal_while_enabled_before_mutating_credentials() {
        let (state, path) = test_state("rollback");
        let key = CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
            .expect("credential key");
        state
            .credentials
            .set(&key, &SecretValue::from_utf8("old-code".to_string()))
            .expect("seed credential");
        let mut input = save_input(
            BambuAccessCodeAction::Replace,
            Some("new-code"),
            BambuTlsTrustAction::Clear,
        );
        input.host = None;

        save_bambu_live_integration_with_probe(&state, None, input, |_, _| {
            panic!("clear trust must not probe")
        })
        .expect_err("invalid enabled configuration must fail");

        assert_eq!(
            state
                .credentials
                .get(&key)
                .expect("read credential")
                .expect("restored credential")
                .expose_utf8()
                .expect("utf8 credential"),
            "old-code"
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn save_rejects_identity_changed_after_review_before_storing_access_code() {
        let (state, path) = test_state("review-race");
        let mut input = save_input(
            BambuAccessCodeAction::Replace,
            Some("access-code"),
            BambuTlsTrustAction::TrustCurrent,
        );
        input.expected_tls_certificate_sha256 = Some("b".repeat(64));

        let error = save_bambu_live_integration_with_probe(&state, None, input, |_, _| {
            Ok(identity("SERIAL", 'a'))
        })
        .expect_err("a changed reviewed identity must fail");

        assert!(error.contains("changed after it was checked"));
        let key = CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
            .expect("credential key");
        assert!(state
            .credentials
            .get(&key)
            .expect("read credential")
            .is_none());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn save_requires_reviewed_fingerprints_before_probe_or_credential_write() {
        let (state, path) = test_state("missing-reviewed-fingerprint");
        let mut input = save_input(
            BambuAccessCodeAction::Replace,
            Some("access-code"),
            BambuTlsTrustAction::TrustCurrent,
        );
        input.expected_tls_spki_sha256 = None;

        let error = save_bambu_live_integration_with_probe(&state, None, input, |_, _| {
            panic!("missing review data must fail before probing")
        })
        .expect_err("reviewed fingerprints are required");

        assert!(error.contains("Check the printer TLS identity"));
        let key = CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
            .expect("credential key");
        assert!(state
            .credentials
            .get(&key)
            .expect("read credential")
            .is_none());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn media_defaults_off_and_older_saves_preserve_an_explicit_choice() {
        let (state, path) = test_state("media-opt-in");
        let db = FilamentDatabase::open(&path).unwrap();
        let current = || db.get_bambu_live_integration("printer_1").unwrap().unwrap();
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("test"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .unwrap();
        assert!(!current().media_enabled);

        let save = |preference: Option<bool>| {
            let mut input =
                save_input(BambuAccessCodeAction::Keep, None, BambuTlsTrustAction::Keep);
            input.media_enabled = preference;
            save_bambu_live_integration_with_probe(&state, None, input, |_, _| {
                panic!("unexpected probe")
            })
            .unwrap();
        };
        save(Some(true));
        save(None);
        assert!(current().media_enabled);
        save(Some(false));
        assert!(!current().media_enabled);
    }

    #[test]
    fn removing_access_code_disables_live_status_and_preserves_tls_pairing() {
        let (state, path) = test_state("disable-and-clear-code");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("access-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("seed integration");
        let binding_id = saved_binding_id(&path);

        let mut disable = save_input(
            BambuAccessCodeAction::Clear,
            None,
            BambuTlsTrustAction::Keep,
        );
        disable.enabled = false;
        save_bambu_live_integration_with_probe(&state, None, disable, |_, _| {
            panic!("disabling with existing trust must not probe")
        })
        .expect("disable integration and remove access code");

        let entry = FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("saved integration");
        assert!(!entry.config.enabled);
        assert!(!entry.config.access_code_configured);
        assert!(entry
            .config
            .tls_identity
            .as_ref()
            .and_then(|identity| identity.trusted_spki_sha256.as_ref())
            .is_some());
        let key =
            CredentialKey::bambu_access_code("printer_1", &binding_id).expect("credential key");
        assert!(state
            .credentials
            .get(&key)
            .expect("read credential")
            .is_none());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn delete_integration_removes_credential_and_database_row() {
        let (state, path) = test_state("delete");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("access-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("save integration");
        let binding_id = saved_binding_id(&path);

        delete_bambu_live_integration_for_state(&state, "printer_1").expect("delete integration");

        let key =
            CredentialKey::bambu_access_code("printer_1", &binding_id).expect("credential key");
        assert!(state
            .credentials
            .get(&key)
            .expect("read credential")
            .is_none());
        assert!(FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .is_empty());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn consecutive_replacements_never_reuse_an_old_poll_credential_binding() {
        let (state, path) = test_state("consecutive-replacements");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("first-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("first save");
        let first_snapshot = FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("first integration")
            .config;
        let first_binding_id = first_snapshot
            .access_code_binding_id
            .clone()
            .expect("first binding");

        for expected in ["second-code", "third-code"] {
            save_bambu_live_integration_with_probe(
                &state,
                None,
                save_input(
                    BambuAccessCodeAction::Replace,
                    Some(expected),
                    BambuTlsTrustAction::Keep,
                ),
                |_, _| panic!("existing trust must not probe"),
            )
            .expect("replace code");
        }

        let latest = FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("latest integration")
            .config;
        let latest_binding_id = latest
            .access_code_binding_id
            .as_deref()
            .expect("latest binding");
        assert_ne!(latest_binding_id, first_binding_id);
        assert!(latest.access_code_stale_binding_ids.is_empty());
        let old_poll_key =
            CredentialKey::bambu_access_code("printer_1", &first_binding_id).expect("old poll key");
        assert!(
            state
                .credentials
                .get(&old_poll_key)
                .expect("old poll credential read")
                .is_none(),
            "an old poll must never see the newest access code"
        );
        let latest_key = CredentialKey::bambu_access_code("printer_1", latest_binding_id)
            .expect("latest credential key");
        assert_eq!(
            state
                .credentials
                .get(&latest_key)
                .expect("latest read")
                .expect("latest credential")
                .expose_utf8()
                .expect("UTF-8"),
            "third-code"
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn failed_database_commit_removes_new_binding_and_preserves_old_binding() {
        let (state, path) = test_state("binding-rollback");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("old-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("seed integration");
        let old_binding_id = saved_binding_id(&path);
        let db = FilamentDatabase::open(&path).expect("open db");
        db.connection()
            .execute_batch(
                "CREATE TRIGGER fail_bambu_revision_save
                 BEFORE UPDATE ON settings
                 WHEN OLD.key = 'bambu_live_integration:printer_1'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced Bambu save failure');
                 END;",
            )
            .expect("install failure trigger");
        drop(db);

        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("new-code"),
                BambuTlsTrustAction::Keep,
            ),
            |_, _| panic!("existing trust must not probe"),
        )
        .expect_err("database failure must roll back new credential");

        let old_key = CredentialKey::bambu_access_code("printer_1", &old_binding_id)
            .expect("old credential key");
        assert_eq!(
            state
                .credentials
                .get(&old_key)
                .expect("old read")
                .expect("old credential")
                .expose_utf8()
                .expect("UTF-8"),
            "old-code"
        );
        let stored = FilamentDatabase::open(&path)
            .expect("open db")
            .list_bambu_live_integrations()
            .expect("list integrations")
            .pop()
            .expect("stored integration")
            .config;
        assert_eq!(
            stored.access_code_binding_id.as_deref(),
            Some(old_binding_id.as_str())
        );
        assert!(stored.access_code_stale_binding_ids.is_empty());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn delete_and_readd_never_reuses_an_old_poll_credential_binding() {
        let (state, path) = test_state("delete-readd-binding");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("old-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("seed integration");
        let old_binding_id = saved_binding_id(&path);
        let old_poll_key =
            CredentialKey::bambu_access_code("printer_1", &old_binding_id).expect("old poll key");

        delete_bambu_live_integration_for_state(&state, "printer_1").expect("delete integration");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("new-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("re-add integration");
        let new_binding_id = saved_binding_id(&path);
        assert_ne!(new_binding_id, old_binding_id);
        assert!(state
            .credentials
            .get(&old_poll_key)
            .expect("old poll read")
            .is_none());
        let new_key = CredentialKey::bambu_access_code("printer_1", &new_binding_id)
            .expect("new credential key");
        assert_eq!(
            state
                .credentials
                .get(&new_key)
                .expect("new read")
                .expect("new credential")
                .expose_utf8()
                .expect("UTF-8"),
            "new-code"
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn printer_cleanup_preserves_new_live_data_and_cannot_recreate_a_removed_connection() {
        let (state, path) = test_state("cleanup-concurrent-poll");
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("current"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .unwrap();
        let db = FilamentDatabase::open(&path).unwrap();
        let mut reviewed = db.get_bambu_live_integration("printer_1").unwrap().unwrap();
        reviewed.access_code_stale_binding_ids = vec!["11111111111111111111111111111111".into()];
        let mut latest = reviewed.clone();
        latest.last_error = Some("latest connection status".into());
        db.save_bambu_live_integration("printer_1", &latest)
            .unwrap();
        db.finish_bambu_credential_cleanup("printer_1", &reviewed, Vec::new())
            .unwrap();
        latest.access_code_stale_binding_ids.clear();
        assert_eq!(
            db.get_bambu_live_integration("printer_1").unwrap(),
            Some(latest.clone())
        );
        latest.access_code_binding_id = Some("22222222222222222222222222222222".into());
        latest.access_code_stale_binding_ids = reviewed.access_code_stale_binding_ids.clone();
        db.save_bambu_live_integration("printer_1", &latest)
            .unwrap();
        db.finish_bambu_credential_cleanup("printer_1", &reviewed, Vec::new())
            .unwrap();
        assert_eq!(
            db.get_bambu_live_integration("printer_1").unwrap(),
            Some(latest)
        );
        db.delete_bambu_live_integration("printer_1").unwrap();
        db.finish_bambu_credential_cleanup("printer_1", &reviewed, Vec::new())
            .unwrap();
        assert!(db
            .get_bambu_live_integration("printer_1")
            .unwrap()
            .is_none());
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn failed_stale_delete_keeps_retry_state_until_cleanup_succeeds() {
        let (state, path) = test_state_with_credentials(
            "stale-delete-retry",
            CredentialStore::in_memory_with_delete_failures(1),
        );
        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("old-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            |_, _| Ok(identity("SERIAL", 'a')),
        )
        .expect("seed integration");
        let old_binding_id = saved_binding_id(&path);

        save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("new-code"),
                BambuTlsTrustAction::Keep,
            ),
            |_, _| panic!("existing trust must not probe"),
        )
        .expect("replacement remains saved when stale cleanup is deferred");

        let pending = FilamentDatabase::open(&path)
            .expect("open pending db")
            .list_bambu_live_integrations()
            .expect("list pending integration")
            .pop()
            .expect("pending integration")
            .config;
        assert_eq!(
            pending.access_code_stale_binding_ids,
            vec![old_binding_id.clone()]
        );
        let old_key = CredentialKey::bambu_access_code("printer_1", &old_binding_id)
            .expect("old credential key");
        assert_eq!(
            state
                .credentials
                .get(&old_key)
                .expect("read retained old credential")
                .expect("old credential retained for retry")
                .expose_utf8()
                .expect("UTF-8"),
            "old-code"
        );

        cleanup_stale_bambu_credentials(&state, "printer_1", &pending)
            .expect("retry stale cleanup");
        let cleaned = FilamentDatabase::open(&path)
            .expect("open cleaned db")
            .list_bambu_live_integrations()
            .expect("list cleaned integration")
            .pop()
            .expect("cleaned integration")
            .config;
        assert!(cleaned.access_code_stale_binding_ids.is_empty());
        assert!(state
            .credentials
            .get(&old_key)
            .expect("read deleted old credential")
            .is_none());
        let current_key = CredentialKey::bambu_access_code(
            "printer_1",
            cleaned
                .access_code_binding_id
                .as_deref()
                .expect("current binding"),
        )
        .expect("current credential key");
        assert_eq!(
            state
                .credentials
                .get(&current_key)
                .expect("read current credential")
                .expect("current credential remains")
                .expose_utf8()
                .expect("UTF-8"),
            "new-code"
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn trust_save_accepts_other_printer_changes_and_retains_its_own_latest_observation() {
        let (state, path) = test_state("independent-printer-review");
        let db = FilamentDatabase::open(&path).unwrap();
        let settings = db.get_library_sync_settings().unwrap();
        let review = LocalLibraryReview {
            library_id: settings.library_id,
            target_generation: settings.target_generation,
        };
        let trust = |code| {
            save_input(
                BambuAccessCodeAction::Replace,
                Some(code),
                BambuTlsTrustAction::TrustCurrent,
            )
        };
        save_bambu_live_integration_with_probe(&state, Some(&review), trust("initial"), |_, _| {
            Ok(identity("SERIAL", 'a'))
        })
        .unwrap();
        let config = db.get_bambu_live_integration("printer_1").unwrap().unwrap();
        let mut heartbeat = crate::bambu_live_observation::default_offline_state();
        heartbeat.progress_percent = Some(42);
        let before = db.printer_trust_version("printer_1").unwrap();
        save_bambu_live_integration_with_probe(
            &state,
            Some(&review),
            trust("replacement"),
            |_, _| {
                db.upsert_printer_with_ams("printer_2", "P1S", "Second printer", 1, 4)
                    .unwrap();
                db.save_bambu_live_integration("printer_2", &config)
                    .unwrap();
                db.delete_printer("printer_2").unwrap();
                let mut same_identity = config.tls_identity.clone().unwrap();
                same_identity.observed_at = "2030-01-02T00:00:00Z".into();
                assert!(db
                    .update_bambu_live_observation_if_current(
                        "printer_1",
                        &config,
                        Some(heartbeat.clone()),
                        None,
                        Some(&same_identity)
                    )
                    .unwrap());
                assert_eq!(db.printer_trust_version("printer_1").unwrap(), before);
                Ok(identity("SERIAL", 'a'))
            },
        )
        .unwrap();
        let saved = db.get_bambu_live_integration("printer_1").unwrap().unwrap();
        assert_eq!(saved.observed_state, Some(heartbeat));
        assert_ne!(db.printer_trust_version("printer_1").unwrap(), before);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn pending_trust_save_preserves_newer_printer_edits_credentials_and_library() {
        #[derive(Debug, Clone, Copy)]
        enum Change {
            Rename,
            ReplaceCredential,
            ChangedFingerprint,
            SlotOverrideRoundTrip,
            LibraryRoundTrip,
            RestoreProfile,
            Recreate,
        }
        for change in [
            Change::Rename,
            Change::ReplaceCredential,
            Change::ChangedFingerprint,
            Change::SlotOverrideRoundTrip,
            Change::LibraryRoundTrip,
            Change::RestoreProfile,
            Change::Recreate,
        ] {
            let (state, path) = test_state("pending-trust");
            let db = FilamentDatabase::open(&path).unwrap();
            let settings = db.get_library_sync_settings().unwrap();
            let review = LocalLibraryReview {
                library_id: settings.library_id.clone(),
                target_generation: settings.target_generation,
            };
            let checked_input = |code| {
                save_input(
                    BambuAccessCodeAction::Replace,
                    Some(code),
                    BambuTlsTrustAction::TrustCurrent,
                )
            };
            let verify_identity = |_: &str, _: &str| Ok(identity("SERIAL", 'a'));
            save_bambu_live_integration_with_probe(
                &state,
                Some(&review),
                checked_input("original"),
                verify_identity,
            )
            .unwrap();
            let printer = CreatePrinterInput {
                id: "printer_1".into(),
                name: "Obsolete edit".into(),
                model: "P1S".into(),
                ams_units: Some(0),
                slots_per_ams: Some(1),
            };
            let during_probe = |_: &str, _: &str| {
                let state = state.clone();
                let (finished, completion) = mpsc::channel();
                let worker = std::thread::spawn(move || {
                    let db = FilamentDatabase::open(&state.db_path).unwrap();
                    match change {
                        Change::Rename => db
                            .upsert_printer_with_ams("printer_1", "P1S", "Newer name", 1, 4)
                            .unwrap(),
                        Change::ReplaceCredential => {
                            let input = save_input(
                                BambuAccessCodeAction::Replace,
                                Some("newer"),
                                BambuTlsTrustAction::Keep,
                            );
                            save_bambu_live_integration_with_probe(&state, None, input, |_, _| {
                                panic!("KEEP must not probe")
                            })
                            .unwrap();
                        }
                        Change::ChangedFingerprint => {
                            let config =
                                db.get_bambu_live_integration("printer_1").unwrap().unwrap();
                            let mut other = config.tls_identity.clone().unwrap();
                            other.observed_spki_sha256 = "b".repeat(64);
                            assert!(db
                                .update_bambu_live_observation_if_current(
                                    "printer_1",
                                    &config,
                                    None,
                                    None,
                                    Some(&other)
                                )
                                .unwrap());
                        }
                        Change::SlotOverrideRoundTrip => {
                            for tag in [Some("tray"), None] {
                                db.connection().execute("UPDATE ams_slots SET rfid_override_tray_uuid = ?1 WHERE id = 'printer_1_ext_slot_1'", [tag]).unwrap();
                            }
                        }
                        Change::LibraryRoundTrip => {
                            let mut other = settings.clone();
                            other.library_id = "other-library".into();
                            db.save_library_sync_settings(&other).unwrap();
                            db.save_library_sync_settings(&settings).unwrap();
                        }
                        Change::RestoreProfile => {
                            db.initialize_fresh_credential_store_profile().unwrap();
                        }
                        Change::Recreate => {
                            delete_printer_inner(&state, "printer_1", None).unwrap();
                            db.upsert_printer_with_ams("printer_1", "P1S", "Replacement", 1, 4)
                                .unwrap();
                        }
                    }
                    let _ = finished.send(());
                });
                completion
                    .recv_timeout(Duration::from_secs(30))
                    .expect("concurrent change blocked by TLS");
                worker.join().expect("concurrent change");
                Ok(identity("SERIAL", 'a'))
            };
            let input = checked_input("obsolete");
            let result = if matches!(change, Change::LibraryRoundTrip) {
                // Older callers omit the review. Their initial target must still be pinned.
                save_bambu_live_integration_with_probe(&state, None, input, during_probe)
            } else {
                update_printer_settings_with_probe(
                    &state,
                    &printer,
                    Some(input),
                    &review,
                    during_probe,
                )
            };
            assert!(result.is_err(), "{change:?}");
            let saved = db.get_printer_overview("printer_1").unwrap().unwrap();
            assert_eq!(
                saved.slots.len(),
                5,
                "four AMS slots and the external slot: {change:?}"
            );
            let expected_name = match change {
                Change::Rename => "Newer name",
                Change::Recreate => "Replacement",
                _ => "Printer",
            };
            assert_eq!(saved.printer.name, expected_name);
            if matches!(change, Change::Recreate) {
                assert!(db
                    .get_bambu_live_integration("printer_1")
                    .unwrap()
                    .is_none());
            } else {
                let key = CredentialKey::bambu_access_code("printer_1", &saved_binding_id(&path))
                    .unwrap();
                let secret = state.credentials.get(&key).unwrap().unwrap();
                assert_eq!(
                    secret.expose_utf8().unwrap(),
                    if matches!(change, Change::ReplaceCredential) {
                        "newer"
                    } else {
                        "original"
                    }
                );
            }
            let _ = std::fs::remove_file(path);
        }
    }

    #[test]
    fn full_printer_delete_finishes_while_security_save_is_probing() {
        let (state, path) = test_state("concurrent-save-delete");
        let probe_entered = Arc::new(Barrier::new(2));
        let release_probe = Arc::new(Barrier::new(2));
        let save_state = state.clone();
        let save_probe_entered = Arc::clone(&probe_entered);
        let save_release_probe = Arc::clone(&release_probe);
        let save_thread = std::thread::spawn(move || {
            save_bambu_live_integration_with_probe(
                &save_state,
                None,
                save_input(
                    BambuAccessCodeAction::Replace,
                    Some("new-code"),
                    BambuTlsTrustAction::TrustCurrent,
                ),
                |_, _| {
                    save_probe_entered.wait();
                    save_release_probe.wait();
                    Ok(identity("SERIAL", 'a'))
                },
            )
        });

        probe_entered.wait();
        let delete_state = state.clone();
        let (delete_started_tx, delete_started_rx) = mpsc::channel();
        let (delete_done_tx, delete_done_rx) = mpsc::channel();
        let delete_thread = std::thread::spawn(move || {
            delete_started_tx.send(()).expect("signal delete start");
            let result = delete_printer_inner(&delete_state, "printer_1", None);
            delete_done_tx.send(result).expect("signal delete result");
        });
        delete_started_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("delete started");
        let deleted_during_probe = delete_done_rx.recv_timeout(Duration::from_secs(30));
        release_probe.wait();
        let result = save_thread.join().expect("security save thread");
        deleted_during_probe
            .expect("delete blocked by TLS probe")
            .expect("delete printer");
        assert!(result.unwrap_err().contains("common.not_found"));
        delete_thread.join().expect("delete thread");

        let db = FilamentDatabase::open(&path).expect("open deleted database");
        assert!(!db.printer_exists("printer_1").expect("query printer"));
        assert!(db
            .list_bambu_live_integrations()
            .expect("list integrations")
            .is_empty());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn atomic_security_save_cannot_recreate_a_deleted_printer_integration() {
        let (state, path) = test_state("atomic-save-after-delete");
        let delete_path = path.clone();
        let error = save_bambu_live_integration_with_probe(
            &state,
            None,
            save_input(
                BambuAccessCodeAction::Replace,
                Some("new-code"),
                BambuTlsTrustAction::TrustCurrent,
            ),
            move |_, _| {
                FilamentDatabase::open(&delete_path)
                    .expect("open database for injected deletion")
                    .delete_printer("printer_1")
                    .expect("delete printer during probe");
                Ok(identity("SERIAL", 'a'))
            },
        )
        .expect_err("save must reject a printer deleted while the probe was in flight");

        let error: serde_json::Value =
            serde_json::from_str(&error).expect("structured missing-printer error");
        assert_eq!(error["code"], "common.not_found");
        let db = FilamentDatabase::open(&path).expect("open database after rejected save");
        assert!(!db.printer_exists("printer_1").expect("query printer"));
        assert!(db
            .list_bambu_live_integrations()
            .expect("list integrations")
            .is_empty());
        let _ = std::fs::remove_file(path);
    }
}
