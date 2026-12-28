use crate::active_library_gateway::with_authoritative_local_library;
use crate::backend::inventory_engine::{AcceptBambuLiveWeightEstimateInput, RecordPrintUsageInput};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_inventory;

#[tauri::command]
pub(crate) async fn record_print_usage(
    state: tauri::State<'_, AppState>,
    input: RecordPrintUsageInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_inventory(&state, |engine| engine.record_print_usage(input))
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn accept_bambu_live_weight_estimate(
    state: tauri::State<'_, AppState>,
    input: AcceptBambuLiveWeightEstimateInput,
    expected_library_id: String,
    expected_target_generation: u64,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        crate::active_library_gateway::with_reviewed_inventory(
            &state,
            &expected_library_id,
            expected_target_generation,
            |engine| engine.accept_bambu_live_weight_estimate(input),
        )
    })
    .await
}
