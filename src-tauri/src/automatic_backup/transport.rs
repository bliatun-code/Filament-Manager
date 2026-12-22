//! Protected desktop-only endpoints. No HTTP method accepts a Host path,
//! device grant, deletion, raw settings or restore operation.
use super::{
    authority::{message, Access},
    management::{Change, Command, Job, LocalEdit},
    overview::{CheckedCopy, Report},
};
use crate::{
    active_library_gateway::LocalLibraryReview,
    backend::database_backup_import::PreparedFullBackup,
    companion_error::CompanionApiError as Error,
    companion_state::CompanionApiState,
    library_sync_blocking_executor::run_library_sync_blocking,
    library_sync_command_support::{
        library_sync_host_input, prepare_library_sync_host_write_for_generation,
    },
    library_sync_host_client::{
        read_authenticated_host_json, write_library_sync_host_with_receipt, HostWriteFailure,
    },
    library_sync_target_guard::{
        ensure_library_sync_target_current, LibraryReadTarget, LibrarySyncTargetGuard,
    },
    state::AppState,
};
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    Json,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub(crate) const CAPABILITY: &str = "backup-management-v1";
const ENDPOINT: &str = "/api/v1/library/automatic-backup";
const UNCERTAIN: &str = "BACKUP_UNCONFIRMED";
const INVALID: &str = "BACKUP_INVALID";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Status {},
    Change { revision: String, command: Command },
    Edit { revision: String, edit: LocalEdit },
}

fn report(access: Access, job: Option<Job>) -> Result<Report, Error> {
    if let Some(job) = job {
        let (who, schedule) = access.execute(job)?;
        // A failure after commit must never invite a blind replay.
        return access
            .report(who, schedule)
            .map_err(|_| Error::Internal(UNCERTAIN.into()));
    }
    let (who, schedule) = access.checked(|_, who, schedule| Ok((who, schedule)))?;
    access.report(who, schedule)
}

pub(crate) async fn status(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<Report>, Error> {
    state
        .run_blocking("backup status", move |state| {
            report(Access::Paired(&state, &headers), None).map(Json)
        })
        .await
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Receipt {
    accepted: Change,
    report: Report,
}

pub(crate) async fn change(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    input: Result<Json<Change>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<Receipt>, Error> {
    let Json(change) = input.map_err(|_| Error::CodedBadRequest("common.invalid_request"))?;
    state
        .run_blocking("backup change", move |state| {
            let report = report(
                Access::Paired(&state, &headers),
                Some(Job::Change(change.clone())),
            )?;
            Ok(Json(Receipt {
                accepted: change,
                report,
            }))
        })
        .await
}

pub(crate) async fn copy(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Path((id, operation)): Path<(String, String)>,
) -> Result<Json<CheckedCopy>, Error> {
    let download = match operation.as_str() {
        "download" => true,
        "verify" => false,
        _ => return Err(Error::CodedBadRequest("common.invalid_request")),
    };
    state
        .run_blocking("backup verification", move |state| {
            Access::Paired(&state, &headers)
                .inspect(&id, download)
                .map(Json)
        })
        .await
}

fn local_review(target: &LibraryReadTarget) -> LocalLibraryReview {
    LocalLibraryReview {
        library_id: target.expected_library_id.clone(),
        target_generation: target.target_generation,
    }
}

fn verified_host(
    state: &AppState,
    target: &LibraryReadTarget,
    base: &str,
) -> Result<LibrarySyncTargetGuard, String> {
    if target.expected_library_id.trim().is_empty() {
        return Err(INVALID.into());
    }
    let input = library_sync_host_input(base, Some(&target.expected_library_id));
    let (_, health, guard) = prepare_library_sync_host_write_for_generation(
        state,
        &input,
        Some(target.target_generation),
    )?;
    if !health.capabilities.iter().any(|c| c == CAPABILITY) {
        return Err("BACKUP_UPGRADE".into());
    }
    Ok(guard)
}

#[tauri::command]
pub(crate) async fn manage_automatic_backup(
    state: tauri::State<'_, AppState>,
    target: LibraryReadTarget,
    request: Request,
) -> Result<Report, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || manage(&state, &target, request)).await
}

pub(crate) fn manage(
    state: &AppState,
    target: &LibraryReadTarget,
    request: Request,
) -> Result<Report, String> {
    let job = match request {
        Request::Status {} => None,
        Request::Change { revision, command } => Some(Job::Change(Change {
            library: target.expected_library_id.clone(),
            revision,
            command,
        })),
        Request::Edit { revision, edit } => Some(Job::Edit(revision, edit)),
    };
    let Some(base) = target.base_url.as_deref() else {
        return report(Access::Local(state, &local_review(target)), job).map_err(message);
    };
    if matches!(job, Some(Job::Edit(..))) {
        return Err("BACKUP_ACCESS".into());
    }
    let guard = verified_host(state, target, base)?;
    if let Some(Job::Change(change)) = job {
        let receipt: Receipt = write_library_sync_host_with_receipt(
            state, ENDPOINT, &change, &guard, None,
        )
        .map_err(|e| match e {
            HostWriteFailure::Unconfirmed(_) => UNCERTAIN,
            HostWriteFailure::Rejected(_) => "BACKUP_REJECTED",
        })?;
        if receipt.accepted != change
            || receipt.report.library != guard.library_id()
            || !receipt
                .report
                .management
                .as_ref()
                .is_some_and(|m| !m.revision.is_empty() && m.revision != change.revision)
        {
            return Err(UNCERTAIN.into());
        }
        return Ok(receipt.report);
    }
    let status: Report = read_authenticated_host_json(
        state,
        ENDPOINT,
        &guard,
        Duration::from_secs(15),
        Some(2 * 1024 * 1024),
    )?;
    if status.library != guard.library_id() {
        return Err(INVALID.into());
    }
    Ok(status)
}

#[tauri::command]
pub(crate) async fn inspect_automatic_backup(
    state: tauri::State<'_, AppState>,
    target: LibraryReadTarget,
    id: String,
    download: bool,
) -> Result<CheckedCopy, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || inspect(&state, &target, &id, download)).await
}

pub(crate) fn inspect(
    state: &AppState,
    target: &LibraryReadTarget,
    id: &str,
    download: bool,
) -> Result<CheckedCopy, String> {
    if id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(INVALID.into());
    }
    let Some(base) = target.base_url.as_deref() else {
        return Access::Local(state, &local_review(target))
            .inspect(id, download)
            .map_err(message);
    };
    let guard = verified_host(state, target, base)?;
    let operation = if download { "download" } else { "verify" };
    let response: CheckedCopy = read_authenticated_host_json(
        state,
        &format!("{ENDPOINT}/{id}/{operation}"),
        &guard,
        Duration::from_secs(180),
        None,
    )?;
    if response.library != guard.library_id()
        || response.id != id
        || response.content.is_some() != download
    {
        return Err(INVALID.into());
    }
    if let Some(content) = &response.content
        && !PreparedFullBackup::from_json(content)
            .map_err(|_| INVALID)?
            .belongs_to_library(guard.library_id())
    {
        return Err(INVALID.into());
    }
    ensure_library_sync_target_current(state, &guard)?;
    Ok(response)
}
