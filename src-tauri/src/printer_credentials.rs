use crate::backend::filament_database::BambuLiveIntegrationRow;
use crate::credential_store::{
    normalize_credential_binding_id, CredentialKey, CredentialStore, SecretValue,
};

pub(crate) fn remove_configured_codes(
    store: &CredentialStore,
    printer_id: &str,
    config: Option<&BambuLiveIntegrationRow>,
) -> Result<CredentialRollback, String> {
    let Some(config) = config else {
        return Ok(CredentialRollback::default());
    };
    remove_access_codes(
        store,
        printer_id,
        config.access_code_binding_id.as_deref(),
        &config.access_code_stale_binding_ids,
    )
}

pub(crate) fn remove_access_codes(
    store: &CredentialStore,
    printer_id: &str,
    current: Option<&str>,
    stale: &[String],
) -> Result<CredentialRollback, String> {
    let keys = credential_binding_ids_for_cleanup(current, stale)
        .into_iter()
        .map(|id| CredentialKey::bambu_access_code(printer_id, &id))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let rollback = CredentialRollback::capture(store, keys)?;
    for (key, _) in &rollback.entries {
        if let Err(error) = store.delete_verified(key) {
            return rollback_after_error(store, &rollback, true, error.to_string());
        }
    }
    Ok(rollback)
}

/// A failed rotation cleanup keeps its binding in SQLite for the next startup.
/// Callers supply normalized stale bindings with the current binding excluded.
pub(crate) fn remove_stale_codes(
    store: &CredentialStore,
    printer_id: &str,
    stale: &[String],
) -> Result<Vec<String>, String> {
    let mut remaining = Vec::new();
    for id in stale {
        let key =
            CredentialKey::bambu_access_code(printer_id, id).map_err(|error| error.to_string())?;
        if store.delete_verified(&key).is_err() {
            remaining.push(id.clone());
        }
    }
    Ok(remaining)
}

fn credential_binding_ids_for_cleanup(current: Option<&str>, stale: &[String]) -> Vec<String> {
    let mut binding_ids = stale
        .iter()
        .map(|binding_id| binding_id.trim().to_ascii_lowercase())
        .filter(|binding_id| !binding_id.is_empty())
        .collect::<Vec<_>>();
    if let Some(current) = current.map(str::trim).filter(|value| !value.is_empty()) {
        binding_ids.push(current.to_ascii_lowercase());
    }
    binding_ids.sort_unstable();
    binding_ids.dedup();
    binding_ids
}

pub(crate) fn verify_stored_secret(
    credentials: &CredentialStore,
    key: &CredentialKey,
    expected: &SecretValue,
) -> Result<(), String> {
    let stored = credentials
        .get(key)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "The access code was not present after secure storage.".to_string())?;
    if stored.expose_bytes() != expected.expose_bytes() {
        return Err("The access code did not match after secure storage.".to_string());
    }
    Ok(())
}

#[derive(Default)]
pub(crate) struct CredentialRollback {
    entries: Vec<(CredentialKey, Option<SecretValue>)>,
}

impl CredentialRollback {
    pub(crate) fn capture(
        credentials: &CredentialStore,
        keys: impl IntoIterator<Item = CredentialKey>,
    ) -> Result<Self, String> {
        let mut entries = Vec::new();
        for key in keys {
            let previous = credentials.get(&key).map_err(|error| error.to_string())?;
            entries.push((key, previous));
        }
        Ok(Self { entries })
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.entries.iter().all(|(_, value)| value.is_none())
    }

    pub(crate) fn restore(&self, credentials: &CredentialStore) -> Result<(), String> {
        let mut first_error = None;
        for (key, previous) in &self.entries {
            let result = match previous {
                Some(previous) => credentials
                    .set(key, previous)
                    .map_err(|error| error.to_string())
                    .and_then(|()| verify_stored_secret(credentials, key, previous)),
                None => credentials
                    .delete_verified(key)
                    .map_err(|error| error.to_string()),
            };
            if first_error.is_none() {
                first_error = result.err();
            }
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }
}

pub(crate) fn rollback_after_error<T>(
    credentials: &CredentialStore,
    rollback: &CredentialRollback,
    credential_changed: bool,
    error: String,
) -> Result<T, String> {
    if !credential_changed {
        return Err(error);
    }
    match rollback.restore(credentials) {
        Ok(()) => Err(error),
        Err(rollback) => Err(format!("{error} Rollback failed: {rollback}")),
    }
}

pub(crate) fn normalized_stale_credential_binding_ids(
    current: Option<&str>,
    stale: &[String],
) -> Result<Vec<String>, String> {
    let current = current
        .map(normalize_credential_binding_id)
        .transpose()
        .map_err(|error| error.to_string())?;
    let mut binding_ids = stale
        .iter()
        .filter_map(|binding_id| normalize_credential_binding_id(binding_id).ok())
        .filter(|binding_id| current.as_ref() != Some(binding_id))
        .collect::<Vec<_>>();
    binding_ids.sort_unstable();
    binding_ids.dedup();
    Ok(binding_ids)
}
