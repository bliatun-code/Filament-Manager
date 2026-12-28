use crate::backend::filament_database::{
    ActiveSpoolLoanRow, LoanUsageByPersonRow, SpoolLoanDetailsRow, SpoolLoanRow,
};
use crate::backend::inventory_engine::{LendSpoolInput, ReturnSpoolLoanInput};
use crate::inventory_command_support::{
    companion_service, inventory_error_to_string, ExportPayload,
};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_inventory;

#[tauri::command]
pub(crate) async fn list_active_spool_loans(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ActiveSpoolLoanRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .list_active_spool_loans()
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_loan_usage_by_person(
    state: tauri::State<'_, AppState>,
    limit: Option<i64>,
    direction: Option<String>,
) -> Result<Vec<LoanUsageByPersonRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let capped = limit.unwrap_or(30).clamp(1, 200);
        with_inventory(&state, |engine| {
            engine.list_loan_usage_by_person(capped, direction.as_deref())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_spool_loans(
    state: tauri::State<'_, AppState>,
    limit: Option<i64>,
    include_returned: Option<bool>,
    direction: Option<String>,
) -> Result<Vec<SpoolLoanDetailsRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let capped = limit.unwrap_or(500).clamp(1, 10_000);
        companion_service(&state)
            .list_spool_loans(
                capped,
                include_returned.unwrap_or(true),
                direction.as_deref(),
            )
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn lend_spool(
    state: tauri::State<'_, AppState>,
    input: LendSpoolInput,
) -> Result<SpoolLoanRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .lend_spool(input)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn return_spool_loan(
    state: tauri::State<'_, AppState>,
    input: ReturnSpoolLoanInput,
) -> Result<SpoolLoanRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .return_spool_loan(input)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn return_inbound_spool_loan(
    state: tauri::State<'_, AppState>,
    input: ReturnSpoolLoanInput,
) -> Result<SpoolLoanRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .return_inbound_spool_loan(input)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn export_loans_csv(
    state: tauri::State<'_, AppState>,
    review: crate::active_library_gateway::LocalLibraryReview,
    include_returned: Option<bool>,
    direction: Option<String>,
) -> Result<ExportPayload, String> {
    crate::document_commands::export_local_rows(state.inner().clone(), review, move |db| {
        db.export_loans_csv_for_direction(include_returned.unwrap_or(true), direction.as_deref())
    })
    .await
}
