//! Only a paired desktop can exchange project documents. Browser sessions
//! do not send the device token outside the authentication path.
use crate::bambu_live::tls_identity::sha256_hex;
use crate::{
    backend::database_project_library::{ProjectRequest, ProjectResponse},
    backend::{
        database_plate_usage::RecoveryFile, database_result::InventoryResult,
        filament_database::FilamentDatabase,
    },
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
    request: ExchangeRequest,
}
// Keep the public project protocol compatible with older desktops. An older
// Host rejects the new operation instead of treating it as a project save.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum ExchangeRequest {
    Projects(ProjectRequest),
    Usage(UsageRequest),
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum UsageRequest {
    SaveSlicedProject {
        entries: Vec<crate::backend::database_project_library::ProjectPatch>,
        source: String,
    },
    SavedPrintUsage {
        printer: String,
        session: String,
        project: String,
    },
    ConfirmPrintUsage {
        printer: String,
        session: String,
        digest: String,
        project: Option<String>,
        from_printer: bool,
        automatic: bool,
    },
    RecordPrintUsage {
        #[serde(skip_serializing_if = "Option::is_none")]
        project: Option<String>,
        printer: String,
        session: String,
        plate: i64,
        layers: i64,
        digest: String,
        source: String,
    },
}

enum Prepared {
    Projects(ProjectRequest),
    Saved {
        printer: String,
        session: String,
        project: String,
    },
    Confirm {
        printer: String,
        session: String,
        digest: String,
        project: Option<String>,
        from_printer: bool,
        automatic: bool,
    },
    Usage {
        printer: String,
        session: String,
        project: Option<String>,
        file: RecoveryFile,
        picture: Option<Vec<u8>>,
    },
}

impl ExchangeRequest {
    fn is_write(&self) -> bool {
        matches!(
            self,
            Self::Usage(
                UsageRequest::RecordPrintUsage { .. }
                    | UsageRequest::SaveSlicedProject { .. }
                    | UsageRequest::ConfirmPrintUsage { .. }
            ) | Self::Projects(ProjectRequest::Save { .. })
        )
    }

    // Only the authority parses the submitted file, before acquiring the
    // database gate. The desktop sends neither stock deltas nor roll IDs.
    fn prepare(self) -> Option<Prepared> {
        match self {
            Self::Projects(request) => {
                valid_sources(&request).then_some(Prepared::Projects(request))
            }
            Self::Usage(UsageRequest::SaveSlicedProject {
                mut entries,
                source,
            }) => {
                let [entry] = entries.as_mut_slice() else {
                    return None;
                };
                if entry.original.is_some()
                    || entry.trash.is_some()
                    || entry.remove
                    || (entry.model.is_none() && entry.preferences.is_none())
                {
                    return None;
                }
                let file = serde_json::from_str::<Original>(&source).ok()?;
                if !file.name.to_ascii_lowercase().ends_with(".gcode.3mf")
                    || file.bytes.len() > 89_478_488
                {
                    return None;
                }
                let bytes = STANDARD.decode(file.bytes).ok()?;
                if bytes.len() > 64 * 1024 * 1024 {
                    return None;
                }
                entry.usage_slice =
                    crate::bambu_live::plate_archive::usage_slice(&file.name, &bytes);
                Some(Prepared::Projects(ProjectRequest::Save { entries }))
            }
            Self::Usage(UsageRequest::SavedPrintUsage {
                printer,
                session,
                project,
            }) => Some(Prepared::Saved {
                printer,
                session,
                project,
            }),
            Self::Usage(UsageRequest::ConfirmPrintUsage {
                printer,
                session,
                digest,
                project,
                from_printer,
                automatic,
            }) => {
                if digest.len() != 64
                    || !digest.bytes().all(|b| b.is_ascii_hexdigit())
                    || (!from_printer && project.is_none())
                    || (automatic && (!from_printer || project.is_none()))
                {
                    return None;
                }
                Some(Prepared::Confirm {
                    printer,
                    session,
                    digest,
                    project,
                    from_printer,
                    automatic,
                })
            }
            Self::Usage(UsageRequest::RecordPrintUsage {
                project,
                printer,
                session,
                plate,
                layers,
                digest,
                source,
            }) => {
                let file = serde_json::from_str::<Original>(&source).ok()?;
                if printer.is_empty()
                    || session.is_empty()
                    || layers <= 0
                    || plate <= 0
                    || !file.name.to_ascii_lowercase().ends_with(".gcode.3mf")
                    || file.bytes.len() > 89_478_488
                {
                    return None;
                }
                let bytes = STANDARD.decode(file.bytes).ok()?;
                let (plate, picture) = crate::bambu_live::plate_archive::read_checked_plate(
                    &file.name,
                    Some(plate),
                    Some(layers),
                    &bytes,
                    true,
                    true,
                )
                .ok()?;
                if plate.content_sha256 != digest {
                    return None;
                }
                Some(Prepared::Usage {
                    project,
                    printer,
                    session,
                    file: RecoveryFile { plate, layers },
                    picture,
                })
            }
        }
    }
}

// The write has already committed. A failed projection read must not turn
// a confirmed receipt into a retry. The next history read can fill it in.
fn usage_receipt(db: &FilamentDatabase, printer: String, session: String) -> ProjectResponse {
    let mut response = ProjectResponse {
        recorded_usage: Some(session.clone()),
        ..Default::default()
    };
    if let Ok(Some(run)) = db.project_run(&printer, &session) {
        response.run_usage.insert(session, (printer, run));
    }
    response
}

impl Prepared {
    fn apply(self, db: &FilamentDatabase, path: &str) -> InventoryResult<ProjectResponse> {
        match self {
            Self::Projects(request) => db.project_library(&request),
            Self::Saved {
                printer,
                session,
                project,
            } => {
                let mut reply = ProjectResponse {
                    saved_usage: db.saved_print_usage(&project, &printer, &session)?,
                    ..Default::default()
                };
                if let Some(run) = db.linked_print_run(&project, &printer, &session)? {
                    reply.run_usage.insert(session, (printer, run));
                }
                Ok(reply)
            }
            Self::Confirm {
                printer,
                session,
                digest,
                project,
                from_printer,
                automatic,
            } => {
                let downloaded = if from_printer {
                    Some(crate::bambu_live::usage_recovery::reviewed(
                        db, path, &printer, &session, &digest,
                    )?)
                } else {
                    None
                };
                if let Some(file) = &downloaded
                    && !automatic
                {
                    db.record_reviewed_usage(project.as_deref(), &printer, &session, file, None)?;
                } else if let Some(project) = project {
                    db.record_project_usage(
                        &project,
                        &printer,
                        &session,
                        &digest,
                        downloaded.as_ref(),
                    )?;
                } else {
                    return Err(crate::backend::database_result::InventoryError::Db(
                        "Missing usage source".into(),
                    ));
                }
                Ok(usage_receipt(db, printer, session))
            }
            Self::Usage {
                project,
                printer,
                session,
                file,
                picture,
            } => {
                let recorded = db.record_reviewed_usage(
                    project.as_deref(),
                    &printer,
                    &session,
                    &file,
                    picture.as_deref(),
                )?;
                // A preview cache is optional. Never turn a committed history
                // write into an unconfirmed write because the cache is unavailable.
                if recorded && let Some(png) = picture {
                    let _ = crate::bambu_live::plate_preview::cache_recovered_plate(
                        path,
                        db,
                        &printer,
                        &session,
                        &file.plate,
                        &png,
                    );
                }
                Ok(usage_receipt(db, printer, session))
            }
        }
    }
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
            if write != input.request.is_write() {
                return Err(Error::CodedBadRequest("common.invalid_request"));
            }
            let request = input
                .request
                .prepare()
                .ok_or(Error::CodedBadRequest("common.invalid_request"))?;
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
                match request.apply(db, &state.db_path) {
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
    request: ExchangeRequest,
) -> Result<ProjectResponse, String> {
    let state = state.inner().clone();
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        if target.expected_library_id.is_empty() {
            return Err("Missing library".into());
        }
        let Some(base) = &target.base_url else {
            let request = request.prepare().ok_or("Invalid project file")?;
            let _gate = crate::secure_credential_mutation::lock_secure_credential_mutation()?;
            crate::active_library_gateway::require_reviewed_local_library_under_gate(
                &state,
                &target.expected_library_id,
                target.target_generation,
            )?;
            return crate::with_db(&state, |db| request.apply(db, &state.db_path));
        };
        let host = library_sync_host_input(base, Some(&target.expected_library_id));
        let (_, _, guard) = prepare_library_sync_host_write_for_generation(
            &state,
            &host,
            Some(target.target_generation),
        )?;
        let write = request.is_write();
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
    use serde_json::json;

    #[test]
    fn attaching_estimates_to_a_saved_model_keeps_the_original_and_checks_the_slice() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        let send = |request| {
            serde_json::from_value::<ExchangeRequest>(request)
                .unwrap()
                .prepare()
                .unwrap()
                .apply(&db, ":memory:")
        };
        let id = sha256_hex(b"abc");
        let key = sha256_hex(b"plate layout");
        let original = json!({"name":"Boat.3mf","bytes":"YWJj"}).to_string();
        let model = json!({"saved":1,"archived":false,"project":{
            "digest":id,"filename":"Boat.3mf","plates":[{"index":1,"exportKey":key}]
        }})
        .to_string();
        let created = send(json!({"op":"save","entries":[{
            "id":id,"model":model,"original":original
        }]}))
        .unwrap();
        let bytes = crate::bambu_live::plate_archive::tests::sliced_example();
        let digest = sha256_hex(&bytes);
        let source = json!({"name":"Boat.gcode.3mf","bytes":STANDARD.encode(bytes)}).to_string();
        // Add G-code estimates sends only the changed preferences and the sliced file.
        let attach = |expected: i64, hash: &str| {
            let estimates = json!({"version":1,"value":[{
                "index":1,"exportKey":key,"sliceDigest":hash,"layers":240,"grams":11.39
            }]})
            .to_string();
            send(
                json!({"op":"save_sliced_project","source":source,"entries":[{
                    "id":id,"expected":expected,"preferences":{format!("plates:{id}:estimates"):estimates}
                }]}),
            )
        };
        let revision = created.revisions[&id];
        let saved = attach(revision, &digest).unwrap();
        assert!(attach(revision, &digest).is_err());
        assert!(attach(saved.revisions[&id], &sha256_hex(b"other slice")).is_err());

        let changes = send(json!({"op":"changes","after":revision})).unwrap();
        assert_eq!(changes.rows.len(), 1);
        let row = &changes.rows[0];
        assert_eq!(row.revision, saved.revisions[&id]);
        assert_eq!(row.model.as_ref(), Some(&model));
        assert!(row.preferences.as_ref().unwrap().contains(&digest));
        let file = send(json!({"op":"original","id":id,"revision":row.revision})).unwrap();
        assert_eq!(file.original, Some(original));
        let verified: String = db.connection().query_row(
            "SELECT json_extract(usage_slice,'$.files[0].plate.content_sha256') FROM project_library WHERE id=?",
            [&id], |r| r.get(0),
        ).unwrap();
        assert_eq!(verified, digest);
    }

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
