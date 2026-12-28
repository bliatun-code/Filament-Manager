use crate::app_error::coded_command_error;
use crate::backend::database_catalog_brands::{CatalogBrandAddResult, CatalogBrandPreview};
use crate::backend::open_filament_database::CatalogBrandSummary;
use crate::companion_catalog_brand_api::AddCatalogBrandRequest;
use crate::companion_models::CATALOG_BRANDS_CAPABILITY;
use crate::library_sync_blocking_executor::run_library_sync_blocking;
use crate::library_sync_command_support::{
    encode_library_sync_path_segment, library_sync_host_input,
    prepare_library_sync_host_write_for_generation, save_library_sync_success,
};
use crate::library_sync_host_client::{
    read_authenticated_host_json, write_library_sync_host_with_receipt, HostWriteFailure,
};
use crate::library_sync_target_guard::LibrarySyncTargetGuard;
use crate::state::AppState;
use serde::Deserialize;
use std::time::Duration;

const BRANDS_PATH: &str = "/api/v1/catalog/brands";
// The Host may have to download the brand first, and it stops a read after 30
// seconds. The answer to an insert must be waited for longer than that.
const READ_TIMEOUT: Duration = Duration::from_secs(35);
const WRITE_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
pub(crate) struct HostCatalogTarget {
    pub(crate) base_url: String,
    pub(crate) expected_library_id: String,
    pub(crate) expected_target_generation: u64,
}

#[tauri::command]
pub(crate) async fn list_library_sync_host_catalog_brands(
    state: tauri::State<'_, AppState>,
    target: HostCatalogTarget,
) -> Result<Vec<CatalogBrandSummary>, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        list_library_sync_host_catalog_brands_blocking(&state, &target)
    })
    .await
}

pub(crate) fn list_library_sync_host_catalog_brands_blocking(
    state: &AppState,
    target: &HostCatalogTarget,
) -> Result<Vec<CatalogBrandSummary>, String> {
    let target = brand_host(state, target)?;
    read_authenticated_host_json(state, BRANDS_PATH, &target, READ_TIMEOUT, None)
}

#[tauri::command]
pub(crate) async fn preview_library_sync_host_catalog_brand(
    state: tauri::State<'_, AppState>,
    target: HostCatalogTarget,
    slug: String,
) -> Result<CatalogBrandPreview, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        preview_library_sync_host_catalog_brand_blocking(&state, &target, &slug)
    })
    .await
}

pub(crate) fn preview_library_sync_host_catalog_brand_blocking(
    state: &AppState,
    target: &HostCatalogTarget,
    slug: &str,
) -> Result<CatalogBrandPreview, String> {
    let target = brand_host(state, target)?;
    read_authenticated_host_json(state, &brand_path(slug), &target, READ_TIMEOUT, None)
}

#[tauri::command]
pub(crate) async fn add_library_sync_host_catalog_brand(
    state: tauri::State<'_, AppState>,
    target: HostCatalogTarget,
    slug: String,
    version: String,
) -> Result<CatalogBrandAddResult, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        add_library_sync_host_catalog_brand_blocking(&state, &target, &slug, version)
    })
    .await
}

pub(crate) fn add_library_sync_host_catalog_brand_blocking(
    state: &AppState,
    target: &HostCatalogTarget,
    slug: &str,
    version: String,
) -> Result<CatalogBrandAddResult, String> {
    let target = brand_host(state, target)?;
    let result = write_library_sync_host_with_receipt(
        state,
        &brand_path(slug),
        &AddCatalogBrandRequest { version },
        &target,
        Some(WRITE_TIMEOUT),
    )
    .map_err(|failure| match failure {
        HostWriteFailure::Rejected(message) => message,
        // The Host may have added the colors. A new preview shows whether it
        // did, so the insert is never sent again from here.
        HostWriteFailure::Unconfirmed(_) => coded_command_error("catalog.brands.unconfirmed"),
    })?;
    let _ = save_library_sync_success(state, &target, "Host catalog brand added.", None);
    Ok(result)
}

fn brand_host(
    state: &AppState,
    target: &HostCatalogTarget,
) -> Result<LibrarySyncTargetGuard, String> {
    catalog_host(
        state,
        target,
        CATALOG_BRANDS_CAPABILITY,
        "catalog.brands.host_unsupported",
    )
}

/// The exact Host the request was made for. An older Host without the
/// capability is refused before anything else is sent.
pub(crate) fn catalog_host(
    state: &AppState,
    target: &HostCatalogTarget,
    required_capability: &str,
    unsupported_code: &'static str,
) -> Result<LibrarySyncTargetGuard, String> {
    if target.expected_library_id.trim().is_empty() {
        return Err(coded_command_error("common.invalid_request"));
    }
    let input = library_sync_host_input(&target.base_url, Some(&target.expected_library_id));
    let (_, health, guard) = prepare_library_sync_host_write_for_generation(
        state,
        &input,
        Some(target.expected_target_generation),
    )?;
    if !health
        .capabilities
        .iter()
        .any(|capability| capability == required_capability)
    {
        return Err(coded_command_error(unsupported_code));
    }
    Ok(guard)
}

fn brand_path(slug: &str) -> String {
    format!("{BRANDS_PATH}/{}", encode_library_sync_path_segment(slug))
}

#[cfg(test)]
#[path = "library_sync_catalog_brand_tests.rs"]
pub(crate) mod tests;
