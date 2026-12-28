use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_db;

#[tauri::command]
pub(crate) async fn revoke_trusted_lan_paired_browser(
    state: tauri::State<'_, AppState>,
    browser_id: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        with_db(&state, |db| {
            db.revoke_trusted_lan_paired_browser(&browser_id)
        })
    })
    .await
}
