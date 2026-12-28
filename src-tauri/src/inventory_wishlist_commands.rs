use crate::backend::filament_database::WishlistReceiptResult;
use crate::backend::inventory_engine::{ReceiveWishlistItemInput, UpdateWishlistStatusInput};
use crate::inventory_create_commands::{with_reviewed_local_target, WishlistPurchaseTarget};
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_inventory;

#[tauri::command]
pub(crate) async fn update_wishlist_item_status(
    state: tauri::State<'_, AppState>,
    input: UpdateWishlistStatusInput,
    expected_target: WishlistPurchaseTarget,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_reviewed_local_target(&state, Some(&expected_target), || {
            with_inventory(&state, |engine| engine.update_wishlist_item_status(input))
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn receive_wishlist_item(
    state: tauri::State<'_, AppState>,
    input: ReceiveWishlistItemInput,
    expected_target: WishlistPurchaseTarget,
) -> Result<WishlistReceiptResult, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_reviewed_local_target(&state, Some(&expected_target), || {
            with_inventory(&state, |engine| engine.receive_wishlist_item(input))
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_wishlist_item(
    state: tauri::State<'_, AppState>,
    item_id: String,
    expected_target: WishlistPurchaseTarget,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || delete_local_wishlist_item(&state, &item_id, &expected_target)).await
}

pub(crate) fn delete_local_wishlist_item(
    state: &AppState,
    item_id: &str,
    expected_target: &WishlistPurchaseTarget,
) -> Result<(), String> {
    with_reviewed_local_target(state, Some(expected_target), || {
        with_inventory(state, |engine| engine.delete_wishlist_item(item_id))
    })
}
