use crate::backend::database_project_runs::{ActiveProjectRun, ClosedProjectRun, ProjectRun};
use crate::backend::filament_database::{
    BambuLiveIntegrationEntryRow, BambuLiveObservedStateRow, PrinterRow,
};
use crate::credential_store::{CredentialKey, CredentialStore};
use crate::local_blocking_executor::run_local_blocking;
use crate::printer_models::supported_printer_models;
use crate::state::AppState;
use crate::{with_db, with_inventory};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub(crate) struct PrinterSettingsSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) project_runs: Option<Vec<ProjectRun>>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    active_project_run: Option<ActiveProjectRun>,
    #[serde(skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    closed_project_runs: Vec<ClosedProjectRun>,
    active_printer_id: Option<String>,
    printers: Vec<PrinterRow>,
    printer_models: Vec<String>,
    bambu_live_integrations: Vec<BambuLiveIntegrationSettingsEntry>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct BambuLiveIntegrationSettingsEntry {
    pub(crate) printer_id: String,
    pub(crate) config: BambuLiveIntegrationSettings,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct PrinterMediaIdentity {
    connection: String,
    started: Option<String>,
    task: Option<String>,
    archive: Option<String>,
}

impl PrinterMediaIdentity {
    fn for_entry(entry: &BambuLiveIntegrationEntryRow) -> Self {
        let config = &entry.config;
        let connection = crate::security::hash_secret(
            &serde_json::json!([
                config.access_code_binding_id,
                config.printer_serial,
                config
                    .tls_identity
                    .as_ref()
                    .and_then(|id| id.trusted_spki_sha256.as_ref())
            ])
            .to_string(),
        );
        let token = |field: &str, value: &str| {
            crate::security::hash_secret(&format!("{connection}:{field}:{value}"))
        };
        let observed = config.observed_state.as_ref();
        let job = observed.and_then(|s| s.job_details.as_ref());
        let task = observed
            .and_then(|s| s.subtask_id.as_deref())
            .filter(|id| !id.is_empty() && *id != "-1" && !id.bytes().all(|b| b == b'0'));
        Self {
            started: job
                .and_then(|j| j.gcode_start_time)
                .filter(|t| *t > 0)
                .map(|t| token("start", &t.to_string())),
            task: task.map(|id| token("task", id)),
            archive: job
                .and_then(|j| j.print_plate.as_ref())
                .map(|p| token("archive", &p.content_sha256)),
            connection,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct BambuLiveIntegrationSettings {
    pub(crate) enabled: bool,
    #[serde(default)]
    pub(crate) media_enabled: bool,
    #[serde(default)]
    pub(crate) media_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) media_identity: Option<PrinterMediaIdentity>,
    pub(crate) host: Option<String>,
    pub(crate) access_code_configured: bool,
    pub(crate) printer_serial: Option<String>,
    pub(crate) tls_trust_state: String,
    pub(crate) tls_certificate_fingerprint: Option<String>,
    pub(crate) tls_spki_fingerprint: Option<String>,
    pub(crate) last_error: Option<String>,
    pub(crate) observed_state: Option<BambuLiveObservedStateRow>,
}

#[tauri::command]
pub(crate) async fn get_printer_settings(
    state: tauri::State<'_, AppState>,
    history_printer: Option<String>,
) -> Result<PrinterSettingsSnapshot, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let (entries, project_runs, capture) = with_db(&state, |db| {
            db.with_read_transaction(|snapshot| {
                let printer = history_printer.as_deref();
                Ok((
                    crate::bambu_live_sync::printer_display_integrations(snapshot)?,
                    printer
                        .map(|id| snapshot.recent_local_project_runs(id))
                        .transpose()?,
                    printer
                        .map(|id| snapshot.local_project_capture(id))
                        .transpose()?
                        .unwrap_or_default(),
                ))
            })
        })?;
        let bambu_live_integrations =
            sanitized_bambu_live_integrations(entries, &state.credentials, false)?;
        with_inventory(&state, |engine| {
            Ok(PrinterSettingsSnapshot {
                project_runs,
                active_project_run: capture.active,
                closed_project_runs: capture.closed,
                active_printer_id: engine.get_active_printer()?,
                printers: engine.list_printers()?,
                printer_models: supported_printer_models(),
                bambu_live_integrations,
            })
        })
    })
    .await
}

pub(crate) fn sanitized_bambu_live_integrations(
    integrations: Vec<BambuLiveIntegrationEntryRow>,
    credentials: &CredentialStore,
    redact_network_details: bool,
) -> Result<Vec<BambuLiveIntegrationSettingsEntry>, String> {
    integrations
        .into_iter()
        .map(|mut entry| {
            let access_code_configured =
                if let Some(binding_id) = entry.config.access_code_binding_id.as_deref() {
                    let credential_key =
                        CredentialKey::bambu_access_code(&entry.printer_id, binding_id)
                            .map_err(|error| error.to_string())?;
                    credentials
                        .get(&credential_key)
                        .map_err(|error| error.to_string())?
                        .is_some()
                } else {
                    false
                };
            let identity = entry.config.tls_identity.as_ref();
            let tls_trust_state = tls_trust_state(identity).to_owned();
            let media_available = entry.config.enabled
                && entry.config.media_enabled
                && access_code_configured
                && tls_trust_state == "TRUSTED";
            let media_identity = media_available.then(|| PrinterMediaIdentity::for_entry(&entry));
            let mut tls_certificate_fingerprint =
                identity.map(|id| id.observed_certificate_sha256.clone());
            let mut tls_spki_fingerprint = identity.map(|id| id.observed_spki_sha256.clone());
            if redact_network_details {
                tls_certificate_fingerprint = None;
                tls_spki_fingerprint = None;
                entry.config.last_error = None;
                if let Some(observed_state) = entry.config.observed_state.as_mut() {
                    observed_state.raw_status_note = None;
                    observed_state.raw_payload_json = None;
                    if let Some(job) = observed_state.job_details.as_mut() {
                        *job = crate::backend::database_printer_models::BambuLiveJobDetails {
                            gcode_file: job.gcode_file.take(),
                            planned_weight_g: job
                                .print_plate
                                .as_ref()
                                .map(|plate| plate.weight_g)
                                .or(job.planned_weight_g),
                            plate_index: job
                                .plate_index
                                .or_else(|| job.print_plate.as_ref().map(|p| p.plate_index)),
                            current_layer: job.current_layer,
                            total_layers: job.total_layers,
                            ..Default::default()
                        };
                    }
                }
            }

            Ok(BambuLiveIntegrationSettingsEntry {
                printer_id: entry.printer_id,
                config: BambuLiveIntegrationSettings {
                    enabled: entry.config.enabled,
                    media_enabled: entry.config.media_enabled,
                    media_available,
                    media_identity,
                    host: (!redact_network_details)
                        .then_some(entry.config.host)
                        .flatten(),
                    access_code_configured,
                    printer_serial: (!redact_network_details)
                        .then_some(entry.config.printer_serial)
                        .flatten(),
                    tls_trust_state,
                    tls_certificate_fingerprint,
                    tls_spki_fingerprint,
                    last_error: entry.config.last_error,
                    observed_state: entry.config.observed_state,
                },
            })
        })
        .collect()
}

pub(crate) fn tls_trust_state(
    identity: Option<&crate::backend::filament_database::BambuLiveTlsIdentityRow>,
) -> &'static str {
    let Some(identity) = identity else {
        return "UNPAIRED";
    };
    match (
        identity.trusted_spki_sha256.as_deref(),
        identity.trusted_certificate_sha256.as_deref(),
        identity.trusted_at.as_deref(),
    ) {
        (Some(trusted), Some(_), Some(_)) if trusted == identity.observed_spki_sha256 => "TRUSTED",
        (None, None, None) => "UNPAIRED",
        _ => "CHANGED",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::filament_database::{BambuLiveIntegrationRow, BambuLiveTlsIdentityRow};
    use crate::bambu_live_observation::default_offline_state;
    use crate::credential_store::SecretValue;

    #[test]
    fn a_host_settings_response_cannot_supply_local_capture_status() {
        let remote: PrinterSettingsSnapshot = serde_json::from_value(serde_json::json!({
            "printers":[], "printer_models":[], "bambu_live_integrations":[],
            "active_project_run":{"id":"remote"},
            "closed_project_runs":[{"id":"remote","success":true,"finished":"2026-01-01T00:00:00Z"}]
        }))
        .unwrap();
        let serialized = serde_json::to_value(remote).unwrap();
        assert!(serialized.get("active_project_run").is_none());
        assert!(serialized.get("closed_project_runs").is_none());
    }

    fn integration_with_identity(
        trusted_spki: Option<&str>,
        observed_spki: &str,
    ) -> BambuLiveIntegrationEntryRow {
        let mut observed_state = default_offline_state();
        observed_state.raw_status_note = Some("printer 192.168.1.42 serial SERIAL".to_string());
        observed_state.raw_payload_json = Some(serde_json::json!({
            "host": "192.168.1.42",
            "serial": "SERIAL",
        }));
        BambuLiveIntegrationEntryRow {
            printer_id: "printer_1".to_string(),
            config: BambuLiveIntegrationRow {
                enabled: true,
                media_enabled: false,
                host: Some("192.168.1.42".to_string()),
                access_code: Some("legacy-secret-must-not-leak".to_string()),
                access_code_configured: true,
                access_code_binding_id: Some("11111111111111111111111111111111".to_string()),
                access_code_stale_binding_ids: Vec::new(),
                printer_serial: Some("SERIAL".to_string()),
                last_error: Some("failed to connect to 192.168.1.42 for SERIAL".to_string()),
                tls_identity: Some(BambuLiveTlsIdentityRow {
                    trusted_spki_sha256: trusted_spki.map(str::to_string),
                    trusted_certificate_sha256: trusted_spki.map(|_| "trusted-cert".to_string()),
                    trusted_at: trusted_spki.map(|_| "2026-07-28T00:00:00Z".to_string()),
                    observed_spki_sha256: observed_spki.to_string(),
                    observed_certificate_sha256: "observed-cert".to_string(),
                    observed_at: "2026-07-28T00:00:01Z".to_string(),
                }),
                observed_state: Some(observed_state),
            },
        }
    }

    #[test]
    fn dashboard_execution_tokens_are_opaque_stable_and_bound_to_the_printer() {
        let mut entry = integration_with_identity(Some("same"), "same");
        let state = entry.config.observed_state.as_mut().unwrap();
        state.subtask_id = Some("00123".into());
        state.job_details = Some(
            crate::backend::database_printer_models::BambuLiveJobDetails {
                gcode_start_time: Some(9999),
                ..Default::default()
            },
        );
        let first = PrinterMediaIdentity::for_entry(&entry);
        for token in [
            Some(&first.connection),
            first.started.as_ref(),
            first.task.as_ref(),
        ] {
            let token = token.unwrap();
            assert_eq!(token.len(), 64);
            assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
        }
        entry
            .config
            .observed_state
            .as_mut()
            .unwrap()
            .job_details
            .as_mut()
            .unwrap()
            .gcode_start_time = Some(10000);
        let second = PrinterMediaIdentity::for_entry(&entry);
        assert_eq!(second.connection, first.connection);
        assert_eq!(second.task, first.task);
        assert_ne!(second.started, first.started);
        entry.config.printer_serial = Some("new".into());
        let rebound = PrinterMediaIdentity::for_entry(&entry);
        assert_ne!(rebound.connection, second.connection);
        assert_ne!(rebound.task, second.task);
        entry.config.observed_state.as_mut().unwrap().subtask_id = Some("0000".into());
        assert!(PrinterMediaIdentity::for_entry(&entry).task.is_none());
    }

    #[test]
    fn settings_dto_never_serializes_access_code_and_uses_store_as_source_of_truth() {
        let credentials = CredentialStore::in_memory();
        let key = CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
            .expect("credential key");
        credentials
            .set(&key, &SecretValue::from_utf8("stored-secret".to_string()))
            .expect("store credential");

        let settings = sanitized_bambu_live_integrations(
            vec![integration_with_identity(Some("same"), "same")],
            &credentials,
            false,
        )
        .expect("settings");
        let json = serde_json::to_value(&settings).expect("serialize settings");

        assert_eq!(json[0]["config"]["access_code_configured"], true);
        assert_eq!(json[0]["config"]["tls_trust_state"], "TRUSTED");
        assert_eq!(
            json[0]["config"]["tls_certificate_fingerprint"],
            "observed-cert"
        );
        assert_eq!(json[0]["config"]["tls_spki_fingerprint"], "same");
        assert!(json[0]["config"].get("access_code").is_none());
        assert!(!json.to_string().contains("legacy-secret-must-not-leak"));
        assert!(!json.to_string().contains("stored-secret"));
    }

    #[test]
    fn media_requires_opt_in_enabled_live_trusted_identity_and_saved_credential() {
        let credentials = CredentialStore::in_memory();
        let key = CredentialKey::bambu_access_code("printer_1", "11111111111111111111111111111111")
            .unwrap();
        let available = |entry| {
            sanitized_bambu_live_integrations(vec![entry], &credentials, true)
                .unwrap()
                .remove(0)
                .config
                .media_available
        };
        let mut entry = integration_with_identity(Some("same"), "same");
        assert!(!entry.config.media_enabled);
        entry.config.media_enabled = true;
        assert!(!available(entry.clone()));
        credentials
            .set(&key, &SecretValue::from_utf8("test".into()))
            .unwrap();
        assert!(available(entry.clone()));
        entry.config.enabled = false;
        assert!(!available(entry.clone()));
        entry.config.enabled = true;
        entry.config.media_enabled = false;
        assert!(!available(entry.clone()));
        entry.config.media_enabled = true;
        entry
            .config
            .tls_identity
            .as_mut()
            .unwrap()
            .observed_spki_sha256 = "changed".into();
        assert!(!available(entry));
    }

    #[test]
    fn settings_dto_distinguishes_unpaired_and_changed_tls_identities() {
        let credentials = CredentialStore::in_memory();
        let settings = sanitized_bambu_live_integrations(
            vec![
                integration_with_identity(None, "observed"),
                BambuLiveIntegrationEntryRow {
                    printer_id: "printer_2".to_string(),
                    ..integration_with_identity(Some("trusted"), "changed")
                },
            ],
            &credentials,
            false,
        )
        .expect("settings");

        assert_eq!(settings[0].config.tls_trust_state, "UNPAIRED");
        assert_eq!(settings[1].config.tls_trust_state, "CHANGED");
        assert!(!settings[0].config.access_code_configured);
        assert!(!settings[1].config.access_code_configured);
    }

    #[test]
    fn companion_settings_redact_network_details() {
        let credentials = CredentialStore::in_memory();
        let mut entry = integration_with_identity(Some("same"), "same");
        entry.config.observed_state.as_mut().unwrap().job_details = Some(
            crate::backend::database_printer_models::BambuLiveJobDetails {
                gcode_file: Some("sample.gcode".into()),
                plate_index: Some(2),
                project_id: Some("internal-project-reference".into()),
                ..Default::default()
            },
        );
        let settings =
            sanitized_bambu_live_integrations(vec![entry], &credentials, true).expect("settings");

        assert!(settings[0].config.host.is_none());
        assert!(settings[0].config.printer_serial.is_none());
        assert!(settings[0].config.tls_certificate_fingerprint.is_none());
        assert!(settings[0].config.tls_spki_fingerprint.is_none());
        assert!(settings[0].config.last_error.is_none());
        let json = serde_json::to_string(&settings).expect("serialize settings");
        assert!(json.contains("sample.gcode"));
        assert!(!json.contains("internal-project-reference"));
        assert!(!json.contains("192.168.1.42"));
        assert!(!json.contains("SERIAL"));
    }
}
