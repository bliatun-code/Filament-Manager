use crate::active_library_gateway::with_authoritative_local_library;
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_db;

#[tauri::command]
pub(crate) async fn revoke_all_trusted_lan_paired_browsers(
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || revoke_all_browsers(&state)).await
}

pub(crate) fn revoke_all_browsers(state: &AppState) -> Result<(), String> {
    with_authoritative_local_library(state, || {
        with_db(state, |db| {
            db.revoke_all_trusted_lan_paired_browsers().map(|_| ())
        })?;
        state.companion.trusted_lan.access_recovery.clear();
        Ok(())
    })
}
