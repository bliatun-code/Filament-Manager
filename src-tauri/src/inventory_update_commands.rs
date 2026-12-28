use crate::active_library_gateway::{
    with_authoritative_local_library, ActiveLibraryGateway, ReviewedLibraryAuthority,
};
use crate::backend::database_catalog_swatch_fill::{CatalogSwatchFill, CatalogSwatchFillResult};
use crate::backend::database_catalog_swatch_review::{
    CatalogColorReleaseResult, EditedCatalogColorRef, EditedCatalogColors,
};
use crate::backend::inventory_engine::{
    UpdateMasterCatalogEntryInput, UpdateSpoolDetailsInput, UpdateSpoolOwnershipInput,
    UpdateSpoolRfidTagInput, WeightSource,
};
use crate::inventory_command_support::{companion_service, inventory_error_to_string};
use crate::library_sync_blocking_executor::run_library_sync_blocking;
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_inventory;

#[tauri::command]
pub(crate) async fn update_spool_weight(
    state: tauri::State<'_, AppState>,
    spool_id: String,
    grams: i64,
    scale_id: Option<String>,
    source: Option<String>,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let weight_source = match source.as_deref() {
            Some("AUTO") => WeightSource::Auto,
            _ => WeightSource::Manual,
        };
        companion_service(&state)
            .update_spool_weight(&spool_id, grams, scale_id.as_deref(), weight_source)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_spool_tare_weight(
    state: tauri::State<'_, AppState>,
    spool_id: String,
    grams: i64,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .update_spool_tare_weight(&spool_id, grams)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_spool_status(
    state: tauri::State<'_, AppState>,
    spool_id: String,
    status: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_inventory(&state, |engine| {
                engine.update_spool_status(&spool_id, &status)
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_active_library_spool_details(
    state: tauri::State<'_, AppState>,
    input: UpdateSpoolDetailsInput,
    expected_authority: Option<ReviewedLibraryAuthority>,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        ActiveLibraryGateway::new(&state).update_spool_details(input, expected_authority)
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_spool_ownership(
    state: tauri::State<'_, AppState>,
    input: UpdateSpoolOwnershipInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .update_spool_ownership(input)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_spool_rfid_tag(
    state: tauri::State<'_, AppState>,
    input: UpdateSpoolRfidTagInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_inventory(&state, |engine| engine.update_spool_rfid_tag(input))
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_master_catalog_entry(
    state: tauri::State<'_, AppState>,
    input: UpdateMasterCatalogEntryInput,
) -> Result<String, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_inventory(&state, |engine| engine.update_master_catalog_entry(input))
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn fill_missing_catalog_swatches(
    state: tauri::State<'_, AppState>,
    fills: Vec<CatalogSwatchFill>,
) -> Result<CatalogSwatchFillResult, String> {
    let service = companion_service(&state);
    run_library_sync_blocking(move || {
        service
            .fill_missing_catalog_swatches(&fills)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_edited_catalog_colors(
    state: tauri::State<'_, AppState>,
) -> Result<EditedCatalogColors, String> {
    let service = companion_service(&state);
    run_library_sync_blocking(move || {
        service
            .list_edited_catalog_colors()
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn release_edited_catalog_colors(
    state: tauri::State<'_, AppState>,
    rows: Vec<EditedCatalogColorRef>,
) -> Result<CatalogColorReleaseResult, String> {
    let service = companion_service(&state);
    run_library_sync_blocking(move || {
        service
            .release_edited_catalog_colors(&rows)
            .map_err(inventory_error_to_string)
    })
    .await
}
