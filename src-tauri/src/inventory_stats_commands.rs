use crate::backend::dashboard_stock::LocalDashboardSnapshot;
use crate::backend::filament_database::FilamentDatabase;
use crate::backend::statistics::{
    InventoryOverview, StatisticsEngine, StatisticsPeriod, StatisticsPeriodReport, StatisticsTrace,
};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_stats;

#[tauri::command]
pub(crate) async fn local_dashboard_snapshot(
    state: tauri::State<'_, AppState>,
) -> Result<LocalDashboardSnapshot, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::with_db(&state, FilamentDatabase::local_dashboard_snapshot)
    })
    .await
    .map_err(|error| crate::app_error::internal_command_error("Local dashboard", error))?
}

#[tauri::command]
pub(crate) async fn inventory_overview(
    state: tauri::State<'_, AppState>,
) -> Result<InventoryOverview, String> {
    let state = state.inner().clone();
    run_local_blocking(move || with_stats(&state, |stats| stats.inventory_overview())).await
}

#[tauri::command]
pub(crate) async fn statistics_period_report(
    state: tauri::State<'_, AppState>,
    period: StatisticsPeriod,
    trace: Option<StatisticsTrace>,
) -> Result<StatisticsPeriodReport, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let stats = StatisticsEngine::open(&state.db_path)
            .map_err(|error| format!("Open statistics database: {error}"))?;
        stats
            .period_report_with_trace(&period, trace)
            .map_err(|error| format!("Statistics period query: {error}"))
    })
    .await
}
