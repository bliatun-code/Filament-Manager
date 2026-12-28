use crate::backend::filament_database::{
    FilamentMasterCatalogRow, SpoolRow, SpoolWithMasterRow, WishlistItemRow,
};
use crate::inventory_command_support::{companion_service, inventory_error_to_string};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::{with_db, with_inventory};

#[tauri::command]
pub(crate) async fn list_spools(
    state: tauri::State<'_, AppState>,
    limit: i64,
    offset: i64,
) -> Result<Vec<SpoolWithMasterRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .list_spools(limit, offset)
            .map_err(inventory_error_to_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_wishlist_items(
    state: tauri::State<'_, AppState>,
    limit: Option<i64>,
    reviewed_item_id: Option<String>,
    expected_target: Option<crate::inventory_create_commands::WishlistPurchaseTarget>,
) -> Result<Vec<WishlistItemRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let capped = limit.unwrap_or(500).clamp(1, 2_000);
        if let Some(target) = expected_target {
            return crate::inventory_create_commands::with_reviewed_local_target(
                &state,
                Some(&target),
                || {
                    with_inventory(&state, |engine| {
                        engine.wishlist_page(capped, reviewed_item_id.as_deref())
                    })
                },
            );
        }
        with_inventory(&state, |engine| engine.list_wishlist_items(capped))
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_master_catalog(
    state: tauri::State<'_, AppState>,
    limit: i64,
    search: Option<String>,
) -> Result<Vec<FilamentMasterCatalogRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_db(&state, |db| {
            db.list_master_catalog(limit, search.as_deref())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn find_spool_by_qr(
    state: tauri::State<'_, AppState>,
    qr_code: String,
) -> Result<Option<SpoolRow>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        companion_service(&state)
            .find_spool_row_by_qr_or_id(&qr_code)
            .map_err(inventory_error_to_string)
    })
    .await
}
