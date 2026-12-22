//! Local scheduling policy never travels with the portable library.
mod authority;
mod management;
mod overview;
pub(crate) mod transport;

use crate::{
    active_library_gateway::{require_reviewed_local_library_under_gate, LocalLibraryReview},
    backend::filament_database::FilamentDatabase,
    library_sync_blocking_executor::run_library_sync_blocking,
    secure_credential_mutation::lock_secure_credential_mutation,
    state::AppState,
    with_db,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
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
    // Existing 0.54 installations keep the active path and all their copies.
    // Only the local desktop can add destinations or approve a paired client.
    #[serde(default)]
    other_folders: BTreeMap<String, Vec<CopyRecord>>,
    #[serde(default)]
    managers: BTreeSet<String>,
    #[serde(default)]
    version: String,
    #[serde(default)]
    library: String,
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
    let policy = parse_schedule(db.get_setting(KEY)?, &db.get_library_sync_library_id()?).ok();
    Ok(policy.map(|policy| BackupSummary {
        enabled: policy.enabled,
        failed: policy.failed,
        last: policy.copies.first().map(|c| c.at),
    }))
}

fn load(state: &AppState) -> Result<Schedule, String> {
    let (raw, library) = with_db(state, |db| {
        Ok((db.get_setting(KEY)?, db.get_library_sync_library_id()?))
    })?;
    parse_schedule(raw, &library)
}

fn parse_schedule(raw: Option<String>, library: &str) -> Result<Schedule, String> {
    let mut schedule: Schedule = match raw {
        Some(s) => serde_json::from_str(&s).map_err(|_| "Invalid backup policy")?,
        None => Schedule::default(),
    };
    // Never share a location, history or permissions with a different library.
    // A pre-management policy has no grants and is adopted on the next write.
    if !schedule.library.is_empty() && schedule.library != library {
        schedule = Schedule::default();
    }
    schedule.library = library.into();
    Ok(schedule)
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
    let access = authority::Access::Local(state, review);
    let job = match change {
        Some(path) => management::Job::LocalFolder(path),
        None => management::Job::Daily,
    };
    access
        .execute(job)
        .map(|(_, schedule)| status(schedule))
        .map_err(authority::message)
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

    fn app(storage: &Path) -> AppState {
        use crate::state::{
            CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT,
        };
        AppState {
            db_path: storage.join("test.db").to_string_lossy().into_owned(),
            companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
                TRUSTED_LAN_DEFAULT_PORT,
            )),
            credentials: crate::credential_store::CredentialStore::in_memory(),
            library_sync_auth: crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth::new(),
        }
    }

    #[test]
    fn automatic_backup_saves_once_on_authority_and_rejects_stale_reviews_and_clients() {
        let storage = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let state = app(storage.path());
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
    fn automatic_backup_adopts_054_history_and_recovers_after_a_missing_drive() {
        let storage = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let offline = storage.path().join("offline");
        let state = app(storage.path());
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        db.apply_schema().unwrap();
        let target = db.get_library_sync_page_status().unwrap();
        let review = LocalLibraryReview {
            library_id: target.library_id,
            target_generation: target.target_generation,
        };
        let data = db.export_full_backup_json().unwrap();
        let old = verified_copy(
            folder.path(),
            &data,
            time::OffsetDateTime::now_utc().unix_timestamp() - 3 * DAY,
        )
        .unwrap();
        let previous = serde_json::json!({
            "folder":folder.path(), "enabled":true, "failed":false, "copies":[old]
        })
        .to_string();
        db.set_setting(KEY, &previous).unwrap();
        let policy = load(&state).unwrap();
        assert!(policy.enabled && policy.managers.is_empty() && policy.other_folders.is_empty());
        assert_eq!(policy.copies[0].name(), old.name());
        assert_eq!(db.get_setting(KEY).unwrap(), Some(previous));
        fs::rename(folder.path(), &offline).unwrap();
        let failure = run(&state, &review, None).unwrap();
        assert!(failure.enabled && failure.failed);
        assert_eq!(failure.last, Some(old.at));
        assert!(summary_for_library(&db).unwrap().unwrap().failed);
        fs::rename(&offline, folder.path()).unwrap();
        let success = run(&state, &review, None).unwrap();
        assert!(success.enabled && !success.failed);
        assert!(success.last.unwrap() > old.at);
        run(&state, &review, None).unwrap();
        assert_eq!(load(&state).unwrap().copies.len(), 2);
        assert!(matches_file(&folder.path().join(old.name()), &old).unwrap());

        // Failed setup of a replacement destination cannot disable the current schedule.
        assert!(run(&state, &review, Some(offline.display().to_string())).is_err());
        let active = load(&state).unwrap();
        assert!(active.enabled && !active.failed);
        assert_eq!(Path::new(&active.folder), folder.path());
        let different = parse_schedule(db.get_setting(KEY).unwrap(), "other").unwrap();
        assert!(!different.enabled && different.folder.is_empty() && different.copies.is_empty());
        let access = authority::Access::Local(&state, &review);
        let (who, policy) = access.checked(|_, who, policy| Ok((who, policy))).unwrap();
        let forget = |revision| {
            management::Job::Edit(
                revision,
                management::LocalEdit::Forget {
                    destination: management::destination_id(&active.folder),
                },
            )
        };
        assert!(access.execute(forget(policy.revision(&who))).is_err());
        run(&state, &review, Some(String::new())).unwrap();
        let disabled = load(&state).unwrap();
        let (_, empty) = access.execute(forget(disabled.revision(&who))).unwrap();
        assert_eq!(empty.folders().count(), 0);
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 2);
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
