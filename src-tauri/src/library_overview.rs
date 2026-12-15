//! Aggregate facts about the selected library. Never send folder paths,
//! credentials, project names, images, or raw settings in this response.
use crate::{
    automatic_backup::{summary_for_library, BackupSummary},
    backend::{
        database_project_library::LibraryCounts, database_result::InventoryResult,
        filament_database::FilamentDatabase,
    },
    companion_error::CompanionApiError,
    companion_state::CompanionApiState,
    library_sync_blocking_executor::run_library_sync_blocking,
    library_sync_command_support::{
        library_sync_host_input, prepare_library_sync_host_write_for_generation,
    },
    library_sync_host_client::get_library_sync_host_json_authenticated_for_target,
    library_sync_target_guard::{with_current_library_sync_target, LibraryReadTarget},
    state::AppState,
};
use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub(crate) struct LibraryOverview {
    library_id: String,
    mode: String,
    counts: LibraryCounts,
    backup: Option<BackupSummary>,
}

fn overview(db: &FilamentDatabase) -> InventoryResult<LibraryOverview> {
    let id = db.library_sync_identity()?;
    db.with_read_transaction(|db| {
        Ok(LibraryOverview {
            library_id: id.library_id,
            mode: id.mode,
            counts: db.library_counts()?,
            backup: summary_for_library(db)?,
        })
    })
}

#[tauri::command]
pub(crate) fn get_app_build_number() -> &'static str {
    env!("FILAMENT_MANAGER_BUILD_NUMBER")
}

#[tauri::command]
pub(crate) async fn get_library_overview(
    state: tauri::State<'_, AppState>,
    target: LibraryReadTarget,
) -> Result<LibraryOverview, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        let Some(base) = &target.base_url else {
            return target.with_database(&state, overview);
        };
        if target.expected_library_id.trim().is_empty() {
            return Err("Missing library".into());
        }
        let host = library_sync_host_input(base, Some(&target.expected_library_id));
        let (_, _, guard) = prepare_library_sync_host_write_for_generation(
            &state,
            &host,
            Some(target.target_generation),
        )?;
        let summary: LibraryOverview = get_library_sync_host_json_authenticated_for_target(
            &state,
            "/api/v1/library/overview",
            &guard,
        )?;
        if summary.mode != "HOST" || summary.library_id != guard.library_id() {
            return Err("Unexpected library".into());
        }
        with_current_library_sync_target(&state, &guard, |_| Ok(summary))
    })
    .await
}

pub(crate) async fn handle_overview(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<LibraryOverview>, CompanionApiError> {
    state
        .run_blocking("library overview", move |state| {
            state.with_authoritative_db(|db| {
                crate::companion_session::require_paired_desktop(
                    &state.sessions,
                    &state.db_path,
                    &headers,
                )?;
                let response = overview(db)?;
                if response.mode != "HOST" {
                    return Err(CompanionApiError::Conflict);
                }
                Ok(Json(response))
            })
        })
        .await
}
