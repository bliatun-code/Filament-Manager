use crate::active_library_gateway::with_reviewed_inventory;
use crate::backend::inventory_engine::ExistingSpoolRfidInput;
use crate::backend::inventory_engine::{CatalogSpoolBatchInput, CatalogSpoolBatchReceipt};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;

#[tauri::command]
pub(crate) async fn create_catalog_spool_batch(
    state: tauri::State<'_, AppState>,
    input: CatalogSpoolBatchInput,
    expected_library_id: String,
    expected_target_generation: u64,
) -> Result<CatalogSpoolBatchReceipt, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        create_catalog_spool_batch_for_target(
            &state,
            input,
            &expected_library_id,
            expected_target_generation,
        )
    })
    .await
}

pub(crate) fn create_catalog_spool_batch_for_target(
    state: &AppState,
    input: CatalogSpoolBatchInput,
    expected_library_id: &str,
    expected_target_generation: u64,
) -> Result<CatalogSpoolBatchReceipt, String> {
    with_reviewed_inventory(
        state,
        expected_library_id,
        expected_target_generation,
        |engine| engine.create_catalog_spool_batch(input),
    )
}

#[tauri::command]
pub(crate) async fn register_existing_spool_rfid(
    state: tauri::State<'_, AppState>,
    input: ExistingSpoolRfidInput,
    expected_library_id: String,
    expected_target_generation: u64,
) -> Result<CatalogSpoolBatchReceipt, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_reviewed_inventory(
            &state,
            &expected_library_id,
            expected_target_generation,
            |engine| engine.register_existing_spool_rfid(input),
        )
    })
    .await
}

#[cfg(test)]
#[path = "inventory_catalog_batch_command_tests.rs"]
mod tests;
