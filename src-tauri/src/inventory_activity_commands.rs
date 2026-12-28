use crate::backend::filament_database::{SpoolHistoryEventRow, SpoolUsagePointRow};
use crate::inventory_command_support::{companion_service, inventory_error_to_string};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;

#[tauri::command]
pub(crate) async fn list_spool_history(
    state: tauri::State<'_, AppState>,
    spool_id: String,
    limit: Option<i64>,
) -> Result<Vec<SpoolHistoryEventRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let capped = limit.unwrap_or(50).clamp(1, 250);
        companion_service(&state)
            .list_spool_history(&spool_id, capped)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_spool_usage(
    state: tauri::State<'_, AppState>,
    spool_id: String,
    limit: Option<i64>,
) -> Result<Vec<SpoolUsagePointRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let capped = limit.unwrap_or(300).clamp(1, 1_000);
        companion_service(&state)
            .list_spool_usage(&spool_id, capped)
            .map_err(inventory_error_to_string)
    })
    .await
}
