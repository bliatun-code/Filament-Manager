use crate::active_library_gateway::{
    require_local_library_for_review_under_gate, LocalLibraryReview,
};
use crate::backend::inventory_engine::CreatePrinterInput;
use crate::local_blocking_executor::run_local_blocking;
use crate::secure_credential_mutation::lock_secure_credential_mutation;
use crate::state::AppState;
use crate::with_inventory;

#[tauri::command]
pub(crate) async fn create_printer(
    state: tauri::State<'_, AppState>,
    input: CreatePrinterInput,
    review: Option<LocalLibraryReview>,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || create_printer_inner(&state, input, review.as_ref())).await
}

pub(crate) fn create_printer_inner(
    state: &AppState,
    input: CreatePrinterInput,
    review: Option<&LocalLibraryReview>,
) -> Result<(), String> {
    let _gate = lock_secure_credential_mutation()?;
    require_local_library_for_review_under_gate(state, review)?;
    with_inventory(state, |engine| engine.create_printer(input))
}
