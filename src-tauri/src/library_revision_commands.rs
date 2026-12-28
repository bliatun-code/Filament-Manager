use crate::backend::filament_database::LibraryDomainRevisions;
use crate::library_sync_blocking_executor::run_library_sync_blocking;
use crate::library_sync_command_support::prepare_library_sync_host_checked;
use crate::library_sync_host_client::get_library_sync_host_json_authenticated_for_target;
use crate::library_sync_models::{
    LibrarySyncDomainRevisionsResponse, ValidateLibrarySyncHostInput,
};
use crate::library_sync_target_guard::{
    ensure_library_sync_target_current, LibrarySyncTargetGuard,
};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_db;

#[tauri::command]
pub(crate) async fn get_library_domain_revisions(
    state: tauri::State<'_, AppState>,
) -> Result<LibraryDomainRevisions, String> {
    let state = state.inner().clone();
    run_local_blocking(move || with_db(&state, |db| db.library_domain_revisions())).await
}

#[tauri::command]
pub(crate) async fn fetch_library_sync_domain_revisions(
    state: tauri::State<'_, AppState>,
    input: ValidateLibrarySyncHostInput,
) -> Result<LibraryDomainRevisions, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || fetch_library_sync_domain_revisions_blocking(&state, input))
        .await
}

fn fetch_library_sync_domain_revisions_blocking(
    state: &AppState,
    input: ValidateLibrarySyncHostInput,
) -> Result<LibraryDomainRevisions, String> {
    // Verify the library identity without credentials before sending the runtime session to a
    // cached LAN address. This also refreshes a stale DHCP route before revision polling.
    let (_, expected_library_id, target) = prepare_library_sync_host_checked(state, &input)?;
    if expected_library_id.is_none() {
        return Err("Expected host library id is required for revision polling.".to_string());
    }
    read_target_revisions(state, &target)
}

pub(crate) fn read_target_revisions(
    state: &AppState,
    target: &LibrarySyncTargetGuard,
) -> Result<LibraryDomainRevisions, String> {
    let response: LibrarySyncDomainRevisionsResponse =
        get_library_sync_host_json_authenticated_for_target(
            state,
            "/api/v1/library/revisions",
            target,
        )?;
    if response.library_id.trim() != target.library_id() {
        return Err("Host library identity changed during revision polling.".to_string());
    }
    ensure_library_sync_target_current(state, target)?;
    Ok(response.revisions)
}
