use crate::active_library_gateway::with_authoritative_local_library;
use crate::backend::inventory_engine::{DeleteSpoolInput, PurgeSpoolInput};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_inventory;

#[tauri::command]
pub(crate) async fn delete_spool(
    state: tauri::State<'_, AppState>,
    input: DeleteSpoolInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_inventory(&state, |engine| engine.delete_spool(input))
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn purge_spool(
    state: tauri::State<'_, AppState>,
    input: PurgeSpoolInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_inventory(&state, |engine| engine.purge_spool(input))
        })
    })
    .await
}
