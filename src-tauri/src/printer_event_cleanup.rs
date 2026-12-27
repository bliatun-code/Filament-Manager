//! Trim refused AMS weight readings once a day, starting when the app opens.
use crate::{
    app_storage::with_db, library_sync_blocking_executor::run_library_sync_blocking,
    secure_credential_mutation::lock_secure_credential_mutation, state::AppState,
};
use std::time::Duration;

fn clean_up(state: &AppState) -> Result<usize, String> {
    // Hold the same gate as a Host/Client switch until the deletion commits.
    let _gate = lock_secure_credential_mutation()?;
    with_db(state, |db| {
        if db.get_library_sync_page_status()?.mode == "CLIENT" {
            return Ok(0);
        }
        db.clean_up_refused_weight_readings()
    })
}

pub(crate) async fn watch(state: AppState, mut shutdown: tokio::sync::watch::Receiver<bool>) {
    let mut interval = tokio::time::interval(Duration::from_secs(24 * 60 * 60));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = shutdown.changed() => return,
            _ = interval.tick() => {
                let state = state.clone();
                if let Err(error) = run_library_sync_blocking(move || clean_up(&state)).await {
                    eprintln!("Printer event cleanup failed: {error}");
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        backend::filament_database::FilamentDatabase,
        state::{CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT},
    };

    #[test]
    fn cleans_the_local_library_but_never_a_client() {
        let storage = tempfile::tempdir().unwrap();
        let state = AppState {
            db_path: storage
                .path()
                .join("test.db")
                .to_string_lossy()
                .into_owned(),
            companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
                TRUSTED_LAN_DEFAULT_PORT,
            )),
            credentials: crate::credential_store::CredentialStore::in_memory(),
            library_sync_auth: crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth::new(),
        };
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "Bambu Lab P1S", "Printer", 1, 4)
            .unwrap();
        rusqlite::Connection::open(&state.db_path)
            .unwrap()
            .execute(
                "INSERT INTO printer_live_events(id,printer_id,event_type,payload_json,created_at)
                 VALUES('old','p','LIVE_AUTO_WEIGHT_REJECTED','{\"reason\":\"drop_outlier\"}',
                        datetime('now','-1 year'))",
                [],
            )
            .unwrap();

        let mut settings = db.get_library_sync_settings().unwrap();
        let local = settings.mode.clone();
        settings.mode = "CLIENT".into();
        db.save_library_sync_settings(&settings).unwrap();
        assert_eq!(clean_up(&state).unwrap(), 0);
        settings.mode = local;
        db.save_library_sync_settings(&settings).unwrap();
        assert_eq!(clean_up(&state).unwrap(), 1);
        assert_eq!(clean_up(&state).unwrap(), 0);
    }
}
