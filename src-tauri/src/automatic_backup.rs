//! Local scheduling policy never travels with the portable library.
use crate::{
    active_library_gateway::{require_reviewed_local_library_under_gate, LocalLibraryReview},
    backend::{database_backup_import::PreparedFullBackup, filament_database::FilamentDatabase},
    library_sync_blocking_executor::run_library_sync_blocking,
    secure_credential_mutation::lock_secure_credential_mutation,
    state::AppState,
    with_db,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::Path,
    sync::Mutex,
    time::Duration,
};

const KEY: &str = "local_automatic_backup_v1";
static RUN: Mutex<()> = Mutex::new(());
const DAY: i64 = 86400;

#[derive(Clone, Serialize, Deserialize)]
struct CopyRecord {
    at: i64,
    nonce: String,
    hash: Vec<u8>,
    size: u64,
}

impl CopyRecord {
    fn name(&self) -> String {
        format!("filament-manager-{}-{}.json", self.at, self.nonce)
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Schedule {
    folder: String,
    enabled: bool,
    failed: bool,
    copies: Vec<CopyRecord>,
}

#[derive(Serialize)]
pub(crate) struct BackupStatus {
    folder: String,
    enabled: bool,
    failed: bool,
    last: Option<i64>,
    bytes: u64,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct BackupSummary {
    enabled: bool,
    failed: bool,
    last: Option<i64>,
}

pub(crate) fn summary_for_library(
    db: &FilamentDatabase,
) -> crate::backend::database_result::InventoryResult<Option<BackupSummary>> {
    let policy = match db.get_setting(KEY)? {
        Some(s) => serde_json::from_str::<Schedule>(&s).ok(),
        None => Some(Schedule::default()),
    };
    Ok(policy.map(|policy| BackupSummary {
        enabled: policy.enabled,
        failed: policy.failed,
        last: policy.copies.first().map(|c| c.at),
    }))
}

fn load(state: &AppState) -> Result<Schedule, String> {
    let raw = with_db(state, |db| db.get_setting(KEY))?;
    Ok(match raw {
        Some(s) => serde_json::from_str(&s).map_err(|_| "Invalid backup policy")?,
        None => Schedule::default(),
    })
}

fn store(state: &AppState, config: &Schedule) -> Result<(), String> {
    let raw = serde_json::to_string(config).map_err(|_| "Invalid backup policy")?;
    with_db(state, |db| db.set_setting(KEY, &raw))
}

fn status(config: Schedule) -> BackupStatus {
    BackupStatus {
        folder: config.folder,
        enabled: config.enabled,
        failed: config.failed,
        last: config.copies.first().map(|r| r.at),
        bytes: config.copies.iter().map(|r| r.size).sum(),
    }
}

fn verified_copy(folder: &Path, data: &str, at: i64) -> std::io::Result<CopyRecord> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(std::io::Error::other("Missing backup folder"));
    }
    let mut temp = tempfile::Builder::new()
        .prefix(".fm-partial-")
        .tempfile_in(folder)?;
    temp.write_all(data.as_bytes())?;
    temp.flush()?;
    temp.as_file().sync_all()?;
    let record = CopyRecord {
        at,
        nonce: crate::companion_session::random_hex_token(12),
        size: data.len() as u64,
        hash: Sha256::digest(data.as_bytes()).to_vec(),
    };
    if !matches_file(temp.path(), &record)? {
        return Err(std::io::Error::other("Incomplete backup"));
    }
    temp.persist_noclobber(folder.join(record.name()))?;
    Ok(record)
}

fn matches_file(path: &Path, record: &CopyRecord) -> std::io::Result<bool> {
    let info = fs::symlink_metadata(path)?;
    if !info.is_file() || info.len() != record.size {
        return Ok(false);
    }
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(hash.finalize().as_slice() == record.hash.as_slice())
}

// Keep seven recent days, then one checkpoint from each of four older weeks.
// Only files on our own manifest whose contents are unchanged can be retired.
fn rotate(config: &mut Schedule) {
    let mut weeks = HashSet::new();
    let mut days = HashSet::new();
    config.copies.retain(|record| {
        let day = record.at.div_euclid(DAY);
        if days.len() < 7 && days.insert(day) {
            return true;
        }
        if !days.contains(&day) && weeks.len() < 4 && weeks.insert((day + 3).div_euclid(7)) {
            return true;
        }
        if record.nonce.len() != 24 || !record.nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
            return false;
        }
        let path = Path::new(&config.folder).join(record.name());
        match matches_file(&path, record) {
            Ok(true) => fs::remove_file(path).is_err(),
            Ok(false) => false,
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        }
    });
}

fn run(
    state: &AppState,
    review: &LocalLibraryReview,
    change: Option<String>,
) -> Result<BackupStatus, String> {
    let _run = RUN.lock().map_err(|_| "Backup unavailable")?;
    let check = || {
        require_reviewed_local_library_under_gate(
            state,
            &review.library_id,
            review.target_generation,
        )
    };
    let mut config = {
        let _gate = lock_secure_credential_mutation()?;
        check()?;
        let mut config = load(state)?;
        if let Some(folder) = &change {
            if folder.is_empty() {
                config.enabled = false;
                config.failed = false;
                store(state, &config)?;
                return Ok(status(config));
            }
            if folder != &config.folder {
                config = Schedule {
                    folder: folder.clone(),
                    ..Default::default()
                };
            }
            config.enabled = true;
        }
        config
    };
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    if change.is_none()
        && (!config.enabled
            || config
                .copies
                .first()
                .is_some_and(|r| r.at / DAY == now / DAY))
    {
        return Ok(status(config));
    }
    let result = (|| -> Result<CopyRecord, String> {
        let content = with_db(state, FilamentDatabase::export_full_backup_json)?;
        PreparedFullBackup::from_json(&content).map_err(|_| "Invalid backup")?;
        let _gate = lock_secure_credential_mutation()?;
        check()?;
        verified_copy(Path::new(&config.folder), &content, now)
            .map_err(|_| "Backup write failed".into())
    })();
    match result {
        Ok(copy) => {
            config.copies.insert(0, copy);
            config.failed = false;
            {
                let _gate = lock_secure_credential_mutation()?;
                check()?;
                store(state, &config)?;
            }
            rotate(&mut config);
        }
        Err(e) if change.is_some() => return Err(e),
        Err(_) => config.failed = true,
    }
    let _gate = lock_secure_credential_mutation()?;
    check()?;
    store(state, &config)?;
    Ok(status(config))
}

#[tauri::command]
pub(crate) async fn automatic_backup(
    state: tauri::State<'_, AppState>,
    review: LocalLibraryReview,
    folder: Option<String>,
) -> Result<BackupStatus, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        if folder.is_some() {
            return run(&state, &review, folder);
        }
        let _gate = lock_secure_credential_mutation()?;
        require_reviewed_local_library_under_gate(
            &state,
            &review.library_id,
            review.target_generation,
        )?;
        Ok(status(load(&state)?))
    })
    .await
}

pub(crate) async fn watch(state: AppState, mut shutdown: tokio::sync::watch::Receiver<bool>) {
    let mut interval = tokio::time::interval(Duration::from_secs(1800));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = shutdown.changed() => return,
            _ = interval.tick() => {
                let state = state.clone();
                let _ = run_library_sync_blocking(move || {
                    if !load(&state)?.enabled {return Ok(());}
                    let current = with_db(&state,FilamentDatabase::get_library_sync_page_status)?;
                    if current.mode=="CLIENT" {return Ok(());}
                    run(&state,&LocalLibraryReview{library_id:current.library_id,target_generation:current.target_generation},None)?;
                    Ok(())
                }).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automatic_backup_saves_once_on_authority_and_rejects_stale_reviews_and_clients() {
        use crate::state::{
            CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT,
        };
        let storage = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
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
        db.set_project_capture(true).unwrap();
        let current = db.get_library_sync_page_status().unwrap();
        let mut review = LocalLibraryReview {
            library_id: current.library_id,
            target_generation: current.target_generation,
        };
        let path = || Some(folder.path().to_string_lossy().into_owned());
        assert!(!load(&state).unwrap().enabled);
        let saved = run(&state, &review, path()).unwrap();
        assert!(saved.enabled && saved.bytes > 0);
        run(&state, &review, None).unwrap();
        let config = load(&state).unwrap();
        assert_eq!(config.copies.len(), 1);
        let content = fs::read_to_string(folder.path().join(config.copies[0].name())).unwrap();
        assert!(!content.contains(KEY));
        let dest = FilamentDatabase::open(":memory:").unwrap();
        dest.apply_schema().unwrap();
        dest.import_full_backup_json(&content).unwrap();
        assert_eq!(dest.project_capture_enabled().unwrap(), Some(true));
        assert!(!run(&state, &review, Some(String::new())).unwrap().enabled);
        review.target_generation += 1;
        assert!(run(&state, &review, path()).is_err());
        let mut settings = db.get_library_sync_settings().unwrap();
        settings.mode = "CLIENT".into();
        db.save_library_sync_settings(&settings).unwrap();
        review.target_generation = db.get_library_sync_page_status().unwrap().target_generation;
        assert!(run(&state, &review, path()).is_err());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn automatic_backup_rotation_is_scoped_and_preserves_modified_copies() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Schedule {
            folder: dir.path().display().to_string(),
            ..Default::default()
        };
        for day in 1..=49 {
            config
                .copies
                .insert(0, verified_copy(dir.path(), "data", day * DAY).unwrap());
        }
        let changed = dir.path().join(config.copies.last().unwrap().name());
        fs::write(&changed, "edit").unwrap();
        fs::write(dir.path().join("other.json"), "mine").unwrap();
        rotate(&mut config);
        assert_eq!(config.copies.len(), 11);
        assert_eq!(fs::read_to_string(changed).unwrap(), "edit");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 13);
        assert!(verified_copy(&dir.path().join("offline"), "data", 0).is_err());
    }
}
