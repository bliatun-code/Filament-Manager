//! Only a paired desktop can exchange project documents. Browser sessions
//! do not send the device token outside the authentication path.
use crate::bambu_live::tls_identity::sha256_hex;
use crate::{
    backend::database_project_library::{ProjectRequest, ProjectResponse},
    companion_error::CompanionApiError as Error,
    companion_state::CompanionApiState,
    library_sync_command_support::{
        library_sync_host_input, prepare_library_sync_host_write_for_generation,
    },
    library_sync_host_client::{write_library_sync_host_with_receipt, HostWriteFailure},
    library_sync_target_guard::LibraryReadTarget,
    state::AppState,
};
use axum::{
    body::{to_bytes, Body},
    extract::{OriginalUri, State},
    http::HeaderMap,
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub(crate) const READ: &str = "/api/v1/library/projects/read";
pub(crate) const WRITE: &str = "/api/v1/library/projects/save";
pub(crate) const LIMIT: usize = 112 * 1024 * 1024;
static TRANSFERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

// Restoring a project returns the authoritative model and photo album in
// the write receipt. It can be as large as a read, even for a tiny request.
pub(crate) fn read_response<T: serde::de::DeserializeOwned>(
    reader: impl std::io::Read,
) -> Result<T, &'static str> {
    use std::io::Read;
    let mut bytes = Vec::new();
    reader
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Project response interrupted")?;
    if bytes.len() > LIMIT {
        return Err("Project response too large");
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid project response")
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    library: String,
    request: ProjectRequest,
}
#[derive(Deserialize)]
struct Original<'a> {
    name: String,
    bytes: &'a str,
}

fn valid_sources(request: &ProjectRequest) -> bool {
    let ProjectRequest::Save { entries } = request else {
        return true;
    };
    entries.iter().all(|item| {
        let Some(raw) = &item.original else {
            return true;
        };
        let Ok(file) = serde_json::from_str::<Original>(raw) else {
            return false;
        };
        let name = file.name.to_ascii_lowercase();
        if name.len() > 1024
            || !name.ends_with(".3mf")
            || name.ends_with(".gcode.3mf")
            || name.contains(['/', '\\'])
            || name.chars().any(char::is_control)
            || file.bytes.len() > 89_478_488
        {
            return false;
        }
        let Some(model) = item
            .model
            .as_ref()
            .and_then(|m| serde_json::from_str::<serde_json::Value>(m).ok())
        else {
            return false;
        };
        let expected = model
            .pointer("/project/modelDigest")
            .and_then(|v| v.as_str())
            .unwrap_or(&item.id);
        STANDARD.decode(file.bytes).is_ok_and(|bytes| {
            !bytes.is_empty() && bytes.len() <= 64 * 1024 * 1024 && sha256_hex(&bytes) == expected
        })
    })
}

pub(crate) async fn exchange(
    State(state): State<CompanionApiState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<ProjectResponse>, Error> {
    let write = uri.path() == WRITE;
    let _permit = TRANSFERS.try_acquire().map_err(|_| Error::RateLimited(2))?;
    let credentials = headers.clone();
    state
        .run_blocking("project device", move |state| {
            crate::companion_session::require_paired_desktop(
                &state.sessions,
                &state.db_path,
                &credentials,
            )
        })
        .await?;
    let bytes = tokio::time::timeout(
        Duration::from_secs(45),
        to_bytes(body, if write { LIMIT } else { 65536 }),
    )
    .await
    .map_err(|_| Error::RequestTimeout)?
    .map_err(|_| Error::PayloadTooLarge)?;
    state
        .run_blocking("project library", move |state| {
            let input: Envelope = serde_json::from_slice(&bytes)
                .map_err(|_| Error::CodedBadRequest("common.invalid_request"))?;
            if write != matches!(input.request, ProjectRequest::Save { .. })
                || !valid_sources(&input.request)
            {
                return Err(Error::CodedBadRequest("common.invalid_request"));
            }
            state.with_authoritative_db(|db| {
                crate::companion_session::require_paired_desktop(
                    &state.sessions,
                    &state.db_path,
                    &headers,
                )?;
                let status = db.get_library_sync_page_status()?;
                if status.mode != "HOST" || status.library_id != input.library {
                    return Err(Error::Conflict);
                }
                match db.project_library(&input.request) {
                    Err(crate::backend::database_result::InventoryError::InvalidOperation {
                        code: "project.conflict",
                        ..
                    }) => Err(Error::Conflict),
                    result => Ok(Json(result?)),
                }
            })
        })
        .await
}

#[tauri::command]
pub(crate) async fn project_library_exchange(
    state: tauri::State<'_, AppState>,
    target: LibraryReadTarget,
    request: ProjectRequest,
) -> Result<ProjectResponse, String> {
    let state = state.inner().clone();
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        if target.expected_library_id.is_empty() {
            return Err("Missing library".into());
        }
        let Some(base) = &target.base_url else {
            if !valid_sources(&request) {
                return Err("Invalid project file".into());
            }
            let _gate = crate::secure_credential_mutation::lock_secure_credential_mutation()?;
            crate::active_library_gateway::require_reviewed_local_library_under_gate(
                &state,
                &target.expected_library_id,
                target.target_generation,
            )?;
            return crate::with_db(&state, |db| db.project_library(&request));
        };
        let host = library_sync_host_input(base, Some(&target.expected_library_id));
        let (_, _, guard) = prepare_library_sync_host_write_for_generation(
            &state,
            &host,
            Some(target.target_generation),
        )?;
        let write = matches!(request, ProjectRequest::Save { .. });
        let data = Envelope {
            library: target.expected_library_id,
            request,
        };
        write_library_sync_host_with_receipt(
            &state,
            if write { WRITE } else { READ },
            &data,
            &guard,
            (!write).then_some(Duration::from_secs(30)),
        )
        .map_err(|error| match error {
            HostWriteFailure::Unconfirmed(_) if write => "PROJECT_WRITE_UNCONFIRMED".into(),
            other => other.into_message(),
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restore_receipt_accepts_a_photo_album_beyond_the_old_write_limit() {
        let photo = "a".repeat(256 * 1024);
        let album = serde_json::json!({"images":[photo]}).to_string();
        let data = serde_json::to_vec(&serde_json::json!({
            "rows":[{"id":"a".repeat(64),"revision":3,"model":"{}","album":album,
                "has_original":true,"deleted":false}], "revisions":{}, "more":false,
            "trash_supported":true
        }))
        .unwrap();
        let reply: ProjectResponse = read_response(data.as_slice()).unwrap();
        assert_eq!(reply.rows[0].album.as_deref(), Some(album.as_str()));
        assert!(read_response::<ProjectResponse>(&data[..data.len() - 1]).is_err());
    }
}
