use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_db;

#[tauri::command]
pub(crate) async fn set_trusted_lan_paired_browser_read_only(
    state: tauri::State<'_, AppState>,
    browser_id: String,
    read_only: bool,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_db(&state, |db| {
            db.set_trusted_lan_paired_browser_read_only(&browser_id, read_only)
        })
    })
    .await
}
