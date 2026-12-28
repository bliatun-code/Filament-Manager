use crate::app_error::coded_command_error;
use crate::backend::database_catalog_swatch_fill::{CatalogSwatchFill, CatalogSwatchFillResult};
use crate::backend::database_catalog_swatch_review::{
    CatalogColorReleaseResult, EditedCatalogColor, EditedCatalogColorRef,
};
use crate::companion_models::{
    FillMissingCatalogSwatchesRequest, ReleaseEditedCatalogColorsRequest,
    CATALOG_COLOR_REVIEW_CAPABILITY, CATALOG_SWATCH_FILL_CAPABILITY,
};
use crate::library_sync_blocking_executor::run_library_sync_blocking;
use crate::library_sync_catalog_brand_commands::{catalog_host, HostCatalogTarget};
use crate::library_sync_command_support::save_library_sync_success;
use crate::library_sync_host_client::{
    read_authenticated_host_json, write_library_sync_host_with_receipt, HostWriteFailure,
};
use crate::library_sync_target_guard::LibrarySyncTargetGuard;
use crate::state::AppState;
use std::time::Duration;

// The Host runs its bundled catalog for both the review and the release.
const REVIEW_TIMEOUT: Duration = Duration::from_secs(30);

#[tauri::command]
pub(crate) async fn fill_missing_library_sync_host_catalog_swatches(
    state: tauri::State<'_, AppState>,
    target: HostCatalogTarget,
    fills: Vec<CatalogSwatchFill>,
) -> Result<CatalogSwatchFillResult, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        fill_missing_library_sync_host_catalog_swatches_blocking(&state, &target, fills)
    })
    .await
}

pub(crate) fn fill_missing_library_sync_host_catalog_swatches_blocking(
    state: &AppState,
    target: &HostCatalogTarget,
    fills: Vec<CatalogSwatchFill>,
) -> Result<CatalogSwatchFillResult, String> {
    // An older Host could only save the guesses as user edits, so it gets none.
    let target = catalog_host(
        state,
        target,
        CATALOG_SWATCH_FILL_CAPABILITY,
        "catalog.swatches.host_unsupported",
    )?;
    let result = write_library_sync_host_with_receipt(
        state,
        "/api/v1/catalog/missing-swatches",
        &FillMissingCatalogSwatchesRequest { fills },
        &target,
        None,
    )
    .map_err(write_error)?;
    let _ = save_library_sync_success(state, &target, "Host catalog colors filled.", None);
    Ok(result)
}

#[tauri::command]
pub(crate) async fn list_library_sync_host_edited_catalog_colors(
    state: tauri::State<'_, AppState>,
    target: HostCatalogTarget,
) -> Result<Vec<EditedCatalogColor>, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        list_library_sync_host_edited_catalog_colors_blocking(&state, &target)
    })
    .await
}

pub(crate) fn list_library_sync_host_edited_catalog_colors_blocking(
    state: &AppState,
    target: &HostCatalogTarget,
) -> Result<Vec<EditedCatalogColor>, String> {
    let target = review_host(state, target)?;
    read_authenticated_host_json(
        state,
        "/api/v1/catalog/edited-colors",
        &target,
        REVIEW_TIMEOUT,
        None,
    )
}

#[tauri::command]
pub(crate) async fn release_library_sync_host_edited_catalog_colors(
    state: tauri::State<'_, AppState>,
    target: HostCatalogTarget,
    rows: Vec<EditedCatalogColorRef>,
) -> Result<CatalogColorReleaseResult, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        release_library_sync_host_edited_catalog_colors_blocking(&state, &target, rows)
    })
    .await
}

pub(crate) fn release_library_sync_host_edited_catalog_colors_blocking(
    state: &AppState,
    target: &HostCatalogTarget,
    rows: Vec<EditedCatalogColorRef>,
) -> Result<CatalogColorReleaseResult, String> {
    let target = review_host(state, target)?;
    let result = write_library_sync_host_with_receipt(
        state,
        "/api/v1/catalog/edited-colors/release",
        &ReleaseEditedCatalogColorsRequest { rows },
        &target,
        Some(REVIEW_TIMEOUT),
    )
    .map_err(write_error)?;
    let _ = save_library_sync_success(state, &target, "Host catalog rows released.", None);
    Ok(result)
}

fn review_host(
    state: &AppState,
    target: &HostCatalogTarget,
) -> Result<LibrarySyncTargetGuard, String> {
    catalog_host(
        state,
        target,
        CATALOG_COLOR_REVIEW_CAPABILITY,
        "catalog.swatches.host_unsupported",
    )
}

fn write_error(failure: HostWriteFailure) -> String {
    match failure {
        HostWriteFailure::Rejected(message) => message,
        // The Host's catalog shows what was saved, so nothing is sent again.
        HostWriteFailure::Unconfirmed(_) => coded_command_error("catalog.update.unconfirmed"),
    }
}

#[cfg(test)]
#[path = "library_sync_catalog_swatch_tests.rs"]
mod tests;
