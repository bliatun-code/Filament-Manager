//! Paired desktops can publish a reviewed snapshot of their filament identities.
//! The WebView never supplies profile data, filenames or a device identifier.
use crate::{
    backend::{
        database_result::InventoryError,
        database_studio_profiles::{StudioProfileEntry, StudioProfileSource, MAX_SNAPSHOT_BYTES},
    },
    bambu_live::tls_identity::sha256_hex,
    bambu_studio_filament_profiles::{local_lookup, sharing_snapshot, valid_share, SharedProfiles},
    companion_error::CompanionApiError as Error,
    companion_session::paired_desktop_id,
    companion_state::CompanionApiState,
    library_sync_blocking_executor::run_library_sync_blocking,
    library_sync_command_support::{
        library_sync_host_input, prepare_library_sync_host_write_for_generation,
    },
    library_sync_host_client::{
        get_library_sync_host_json_authenticated_for_target, write_library_sync_host_with_receipt,
        HostWriteFailure,
    },
    library_sync_target_guard::{with_current_library_sync_target, LibraryReadTarget},
    state::AppState,
};
use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub(crate) const CAPABILITY: &str = "studio-profiles-v1";
pub(crate) const PATH: &str = "/api/v1/library/studio-profiles";
const UNCONFIRMED: &str = "STUDIO_SHARE_UNCONFIRMED";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Contribution {
    library: String,
    revision: Option<String>,
    entries: Vec<StudioProfileEntry>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Receipt {
    library: String,
    revision: Option<String>,
    digest: String,
    count: usize,
    conflicts: Vec<String>,
}

fn digest(entries: &[StudioProfileEntry]) -> String {
    sha256_hex(&serde_json::to_vec(entries).expect("serializable Studio identities"))
}

/// A Client may see only its own IDs. The local Host can inspect all disputed IDs.
fn summary(
    library: String,
    device: Option<&str>,
    sources: &[StudioProfileSource],
) -> (Receipt, Vec<StudioProfileEntry>) {
    let mine = sources
        .iter()
        .find(|source| Some(source.device.as_str()) == device);
    let shared = SharedProfiles::merge(sources);
    let ids: BTreeSet<_> = sources
        .iter()
        .filter(|s| device.is_none_or(|id| s.device == id))
        .flat_map(|s| s.entries.iter().map(|e| e.id.clone()))
        .collect();
    let profiles: Vec<_> = ids
        .into_iter()
        .map(|id| {
            let profile = shared.combine(&id, local_lookup(&id)).known();
            StudioProfileEntry { id, profile }
        })
        .collect();
    let conflicts = profiles
        .iter()
        .filter(|entry| entry.profile.is_none())
        .map(|e| e.id.clone())
        .collect();
    let receipt = Receipt {
        library,
        count: profiles.len(),
        conflicts,
        revision: mine.map(|source| source.revision.clone()),
        digest: digest(mine.map_or(&[], |source| source.entries.as_slice())),
    };
    (receipt, profiles)
}

pub(crate) async fn status(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<Receipt>, Error> {
    exchange(state, headers, None).await
}

pub(crate) async fn replace(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    body: Result<Json<Contribution>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<Receipt>, Error> {
    let Json(input) = body.map_err(|_| Error::CodedBadRequest("common.invalid_request"))?;
    if !valid_share(&input.entries) {
        return Err(Error::CodedBadRequest("common.invalid_request"));
    }
    exchange(state, headers, Some(input)).await
}

async fn exchange(
    state: CompanionApiState,
    headers: HeaderMap,
    input: Option<Contribution>,
) -> Result<Json<Receipt>, Error> {
    state
        .run_blocking("shared Studio profiles", move |state| {
            let (library, device, sources) = state.with_authoritative_db(|db| {
                let device = paired_desktop_id(&state.sessions, &state.db_path, &headers)?;
                let identity = db.library_sync_identity()?;
                if identity.mode != "HOST" {
                    return Err(Error::Conflict);
                }
                let sources = if let Some(input) = input {
                    match db.replace_studio_profiles(
                        &input.library,
                        &device,
                        input.revision.as_deref(),
                        input.entries,
                    ) {
                        Err(InventoryError::InvalidOperation { .. }) => {
                            return Err(Error::Conflict)
                        }
                        result => result?,
                    }
                } else {
                    db.studio_profile_sources()?
                };
                Ok((identity.library_id, device, sources))
            })?;
            // Only the Host's native view may inspect merged profiles.
            let (receipt, _) = summary(library, Some(&device), &sources);
            Ok(Json(receipt))
        })
        .await
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Status,
    Publish {
        revision: Option<String>,
        digest: String,
    },
    Withdraw {
        revision: String,
    },
}

#[derive(Serialize)]
pub(crate) struct Sharing {
    receipt: Receipt,
    profiles: Option<Vec<StudioProfileEntry>>,
    digest: Option<String>,
}

#[tauri::command]
pub(crate) async fn studio_profile_sharing(
    state: tauri::State<'_, AppState>,
    target: LibraryReadTarget,
    request: Request,
) -> Result<Sharing, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || run(&state, &target, request, sharing_snapshot)).await
}

pub(crate) fn run(
    state: &AppState,
    target: &LibraryReadTarget,
    request: Request,
    scan: impl FnOnce() -> std::io::Result<Vec<StudioProfileEntry>>,
) -> Result<Sharing, String> {
    let Some(base) = target.base_url.as_deref() else {
        if !matches!(request, Request::Status) {
            return Err("STUDIO_SHARE_CLIENT_ONLY".into());
        }
        let sources = target.with_database(state, |db| db.studio_profile_sources())?;
        let (receipt, profiles) = summary(target.expected_library_id.clone(), None, &sources);
        return Ok(Sharing {
            receipt,
            profiles: Some(profiles),
            digest: None,
        });
    };
    if target.expected_library_id.trim().is_empty() {
        return Err("Missing library".into());
    }
    let input = library_sync_host_input(base, Some(&target.expected_library_id));
    let (_, health, guard) = prepare_library_sync_host_write_for_generation(
        state,
        &input,
        Some(target.target_generation),
    )?;
    if !health.capabilities.iter().any(|c| c == CAPABILITY) {
        return Err("STUDIO_SHARE_UPGRADE".into());
    }
    let local = scan().ok().filter(|entries| {
        valid_share(entries)
            && serde_json::to_vec(entries)
                .is_ok_and(|bytes| bytes.len() + 256 <= MAX_SNAPSHOT_BYTES)
    });
    let fingerprint = local.as_deref().map(digest);
    let write = |revision: Option<String>,
                 entries: Vec<StudioProfileEntry>|
     -> Result<Receipt, String> {
        let data = Contribution {
            library: guard.library_id().to_owned(),
            revision,
            entries,
        };
        let reply: Receipt = write_library_sync_host_with_receipt(state, PATH, &data, &guard, None)
            .map_err(|error| match error {
                HostWriteFailure::Unconfirmed(_) => UNCONFIRMED.to_owned(),
                other => other.into_message(),
            })?;
        if reply.library != data.library
            || reply.digest != digest(&data.entries)
            || reply.count != data.entries.len()
            || reply.revision.as_deref().is_none_or(str::is_empty)
            || reply.revision == data.revision
        {
            return Err(UNCONFIRMED.into());
        }
        Ok(reply)
    };
    let receipt = match request {
        Request::Status => {
            let result: Receipt =
                get_library_sync_host_json_authenticated_for_target(state, PATH, &guard)?;
            if result.library != guard.library_id() {
                return Err("Unexpected library".into());
            }
            result
        }
        Request::Publish {
            revision,
            digest: reviewed,
        } => {
            // A profile edited after preview needs another review.
            if fingerprint.as_ref() != Some(&reviewed) {
                return Err("STUDIO_SHARE_CHANGED".into());
            }
            let entries = local
                .as_ref()
                .filter(|v| !v.is_empty())
                .ok_or("STUDIO_SHARE_EMPTY")?;
            write(revision, entries.clone())?
        }
        Request::Withdraw { revision } => write(Some(revision), Vec::new())?,
    };
    with_current_library_sync_target(state, &guard, |_| {
        Ok(Sharing {
            receipt,
            profiles: local,
            digest: fingerprint,
        })
    })
}
