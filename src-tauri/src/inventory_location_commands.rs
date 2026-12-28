use crate::active_library_gateway::with_authoritative_local_library;
use crate::backend::filament_database::{InventoryLocationMergeResult, InventoryLocationRow};
use crate::inventory_location_models::{
    CreateInventoryLocationInput, InventoryLocationIdInput, MergeInventoryLocationsInput,
    RenameInventoryLocationInput,
};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_db;

#[tauri::command]
pub(crate) async fn list_inventory_locations(
    state: tauri::State<'_, AppState>,
    include_archived: Option<bool>,
) -> Result<Vec<InventoryLocationRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_db(&state, |db| {
            db.list_inventory_locations(include_archived.unwrap_or(false))
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn create_inventory_location(
    state: tauri::State<'_, AppState>,
    input: CreateInventoryLocationInput,
) -> Result<InventoryLocationRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_db(&state, |db| {
                db.create_inventory_location(&input.name, input.parent_id.as_deref())
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn rename_inventory_location(
    state: tauri::State<'_, AppState>,
    input: RenameInventoryLocationInput,
) -> Result<InventoryLocationRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_db(&state, |db| {
                db.rename_inventory_location(&input.location_id, &input.name)
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn archive_inventory_location(
    state: tauri::State<'_, AppState>,
    input: InventoryLocationIdInput,
) -> Result<InventoryLocationRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_db(&state, |db| {
                db.archive_inventory_location(&input.location_id)
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn restore_inventory_location(
    state: tauri::State<'_, AppState>,
    input: InventoryLocationIdInput,
) -> Result<InventoryLocationRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_db(&state, |db| {
                db.restore_inventory_location(&input.location_id)
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_inventory_location(
    state: tauri::State<'_, AppState>,
    input: InventoryLocationIdInput,
) -> Result<InventoryLocationRow, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_db(&state, |db| {
                db.delete_inventory_location(&input.location_id)
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn merge_inventory_locations(
    state: tauri::State<'_, AppState>,
    input: MergeInventoryLocationsInput,
) -> Result<InventoryLocationMergeResult, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_authoritative_local_library(&state, || {
            with_db(&state, |db| {
                db.merge_inventory_locations(&input.source_id, &input.target_id)
            })
        })
    })
    .await
}
