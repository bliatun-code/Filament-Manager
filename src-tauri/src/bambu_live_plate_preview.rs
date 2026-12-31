//! Live preview cache and optional durable capture of verified active plates.
use super::{
    database_work, plate_archive::valid_file_name, plate_ftps::fetch_archive,
    plate_lookup::PlateRequest, tls_identity::sha256_hex, PrinterObserver,
};
use crate::backend::{
    bambu_print_plate::{member_index, task_archive_name, BambuPrintPlate},
    database_printer_facade::CompletedPrintPreview,
    database_printer_models::{BambuLiveIntegrationRow, BambuLiveObservedStateRow},
    filament_database::FilamentDatabase,
};
use crate::bambu_live_observation::{
    is_credible_finished_print_state, is_live_print_running, now_iso_string,
};
use rusqlite::{params, Connection, OptionalExtension};
use tokio::sync::watch;

pub(crate) type PlatePreview = (Vec<u8>, String, String);
#[path = "bambu_preview_completion.rs"]
mod completion;
pub(super) use completion::observe as observe_reported_completion;

fn media_enabled(cfg: &BambuLiveIntegrationRow) -> bool {
    cfg.enabled
        && cfg.media_enabled
        && cfg.access_code_configured
        && cfg.access_code_binding_id.is_some()
        && crate::printer_settings_commands::tls_trust_state(cfg.tls_identity.as_ref()) == "TRUSTED"
}

impl PrinterObserver {
    /// A media preference can change independently of incoming observations.
    pub(crate) fn with_media_binding<T>(
        &self,
        work: impl FnOnce(&FilamentDatabase, &BambuLiveIntegrationRow) -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        self.with_binding(|db| {
            let cfg = db
                .get_bambu_live_integration(&self.entry.printer_id)
                .map_err(|e| e.to_string())?;
            let Some(cfg) = cfg.filter(media_enabled) else {
                return Ok(None);
            };
            work(db, &cfg).map(Some)
        })
        .map(Option::flatten)
    }
}

#[derive(Debug, PartialEq, Clone)]
struct Target {
    file: String,
    index: Option<i64>,
    layers: Option<i64>,
    sha: Option<String>,
    execution: Option<String>,
    label: String,
    finished: bool,
    inferred: bool,
}

fn archive_name(file: Option<&str>, subtask: Option<&str>) -> Option<String> {
    if let Some(file) = file.filter(|f| !f.is_empty()) {
        return valid_file_name(file).then(|| file.to_owned());
    }
    task_archive_name(subtask?)
}

fn from_observation(
    state: &BambuLiveObservedStateRow,
    last: Option<&CompletedPrintPreview>,
) -> Option<Target> {
    let finished = matches!(state.gcode_state.as_deref(), Some("FINISH" | "FINISHED"))
        && is_credible_finished_print_state(state);
    if !finished && !is_live_print_running(state) {
        return None;
    }
    let job = state.job_details.as_ref();
    let label = state.subtask_name.as_deref().filter(|s| !s.is_empty());
    let request = job.and_then(|j| PlateRequest::from_job(j, label));
    let file = request.as_ref().map(|r| r.name.clone()).or_else(|| {
        archive_name(
            job.and_then(|j| j.gcode_file.as_deref()),
            finished.then_some(label).flatten(),
        )
    })?;
    let plan = job.and_then(|j| j.print_plate.as_ref()).filter(|p| {
        request.as_ref().map_or_else(
            || {
                p.file_name == file
                    && job
                        .and_then(|j| j.plate_index)
                        .is_none_or(|i| i == p.plate_index)
            },
            |r| r.matches(p),
        )
    });
    let started = job.and_then(|j| j.gcode_start_time).filter(|t| *t > 0);
    let layers = job.and_then(|j| j.total_layers);
    let index = plan
        .map(|p| p.plate_index)
        .or_else(|| request.as_ref().and_then(|r| r.index))
        .or(job.and_then(|j| j.plate_index));
    // Use a ledger identity only when the execution itself is corroborated. Filenames
    // are reusable, even for jobs with entirely different contents on the same printer.
    let ledger = last.filter(|r| {
        finished
            && started.is_some()
            && r.started == started
            && r.plate.zip(index).is_none_or(|(a, b)| a == b)
            && r.layers.zip(layers).is_none_or(|(a, b)| a == b)
            && r.name.as_deref().zip(label).is_none_or(|(a, b)| a == b)
            && r.file.as_ref().is_none_or(|f| {
                *f == file
                    || (member_index(f).is_some_and(|i| r.plate == Some(i) && index == Some(i))
                        && r.name.as_deref() == label
                        && label
                            .is_some_and(|name| task_archive_name(name).as_ref() == Some(&file)))
            })
    });
    // A printer-history reprint can reuse a task/subtask ID. Without a start
    // time or verified digest an explicitly requested online image must be reread.
    let execution = started.map(|n| format!("start:{n}"));
    Some(Target {
        index: index.or_else(|| ledger.and_then(|r| r.plate)),
        layers,
        sha: plan
            .map(|p| p.content_sha256.clone())
            .or_else(|| ledger.and_then(|r| r.sha256.clone())),
        execution,
        label: label.unwrap_or(&file).to_owned(),
        file,
        finished,
        inferred: request.is_some_and(|r| r.inferred),
    })
}

fn from_ledger(row: &CompletedPrintPreview) -> Option<Target> {
    let sha = row.sha256.as_ref()?;
    let member = row.file.as_deref().and_then(member_index);
    let file = match member {
        Some(i) if Some(i) == row.plate => task_archive_name(row.name.as_deref()?)?,
        _ => archive_name(row.file.as_deref(), row.name.as_deref())?,
    };
    Some(Target {
        index: Some(row.plate?),
        layers: row.layers,
        sha: Some(sha.clone()),
        execution: Some(row.id.clone()),
        label: row.name.clone().unwrap_or_else(|| file.clone()),
        file,
        finished: true,
        inferred: member.is_some(),
    })
}

// Some idle printers keep FINISH and the task name after clearing job_details.
// Only display the last success. Never pin its picture to an unidentified run.
fn idle_history_picture<'a>(
    target: &Target,
    state: Option<&BambuLiveObservedStateRow>,
    last: Option<&'a CompletedPrintPreview>,
    pinned: Option<&Target>,
) -> Option<(&'a str, i64)> {
    let (state, row) = (state?, last?);
    if !target.finished
        || target.execution.is_some()
        || state.job_details.is_some()
        || state.progress_percent != Some(100)
        || row.name.as_deref()? != target.label
    {
        return None;
    }
    if let (Some(stored), Some(reported)) = (&row.subtask_id, &state.subtask_id)
        && stored != reported
    {
        return None;
    }
    // A pinned, untracked completion can be newer than the ledger.
    if pinned.is_some_and(|p| p.sha != row.sha256 || p.index != row.plate) {
        return None;
    }
    row.sha256.as_deref().zip(row.plate)
}

struct Cache {
    conn: Connection,
    scope: String,
}
fn cache_error(_: rusqlite::Error) -> String {
    "plate preview cache unavailable".into()
}
impl Cache {
    fn open(observer: &PrinterObserver, db: &FilamentDatabase) -> Result<Self, String> {
        Self::for_binding(
            &observer.db_path,
            db,
            &observer.entry.printer_id,
            &observer.entry.config,
            &observer.authority.library_id,
            observer.authority.target_generation,
        )
    }

    fn for_binding(
        path: &str,
        db: &FilamentDatabase,
        printer: &str,
        config: &BambuLiveIntegrationRow,
        library: &str,
        generation: u64,
    ) -> Result<Self, String> {
        // SQLite NOFOLLOW rejects symlinks in parent directories as well. Resolve the
        // already-open library (e.g. macOS /var -> /private/var), but never the sidecar.
        let mut path = std::fs::canonicalize(path)
            .map_err(|_| "plate preview library unavailable")?
            .into_os_string();
        path.push(".plate-previews.sqlite");
        let path = std::path::PathBuf::from(path);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create(true).truncate(false).mode(0o600);
            #[cfg(target_os = "macos")]
            options.custom_flags(libc::O_NOFOLLOW);
            let file = options
                .open(&path)
                .map_err(|_| "private plate cache unavailable")?;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|_| "private plate cache unavailable")?;
        }
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .map_err(cache_error)?;
        conn.busy_timeout(std::time::Duration::from_millis(150))
            .map_err(cache_error)?;
        conn.execute_batch("CREATE TABLE IF NOT EXISTS pictures(scope TEXT NOT NULL,sha TEXT NOT NULL,plate INTEGER NOT NULL,created TEXT NOT NULL,png BLOB NOT NULL,PRIMARY KEY(scope,sha,plate));
            CREATE TABLE IF NOT EXISTS completed(scope TEXT PRIMARY KEY,execution TEXT,file TEXT NOT NULL,label TEXT NOT NULL,sha TEXT NOT NULL,plate INTEGER NOT NULL,layers INTEGER,ledger_id TEXT);").map_err(cache_error)?;
        let scope = sha256_hex(
            &serde_json::to_vec(&(
                library,
                generation,
                db.get_or_create_credential_store_profile_id()
                    .map_err(|e| e.to_string())?,
                printer,
                &config.host,
                &config.printer_serial,
                &config.access_code_binding_id,
                config
                    .tls_identity
                    .as_ref()
                    .and_then(|id| id.trusted_spki_sha256.as_ref()),
            ))
            .map_err(|e| e.to_string())?,
        );
        Ok(Self { conn, scope })
    }

    fn save(
        &mut self,
        plate: &BambuPrintPlate,
        png: &[u8],
        latest: Option<&CompletedPrintPreview>,
    ) -> Result<(), String> {
        let tx = self.conn.transaction().map_err(cache_error)?;
        tx.execute(
            "INSERT OR IGNORE INTO pictures VALUES(?1,?2,?3,?4,?5)",
            params![
                self.scope,
                plate.content_sha256,
                plate.plate_index,
                now_iso_string(),
                png
            ],
        )
        .map_err(cache_error)?;
        // Retain the last success even if many subsequent jobs are cancelled.
        tx.execute("DELETE FROM pictures WHERE scope=?1 AND NOT (sha=coalesce(?2,'') AND plate=coalesce(?3,0))
            AND NOT EXISTS(SELECT 1 FROM completed c WHERE c.scope=pictures.scope AND c.sha=pictures.sha AND c.plate=pictures.plate)
            AND rowid NOT IN (SELECT rowid FROM pictures WHERE scope=?1 ORDER BY rowid DESC LIMIT 2)",
            params![self.scope, latest.and_then(|r| r.sha256.as_deref()),latest.and_then(|r| r.plate)]).map_err(cache_error)?;
        tx.commit().map_err(cache_error)
    }

    fn completed(&self, ledger_id: Option<&str>) -> Result<Option<Target>, String> {
        self.conn
            .query_row(
                "SELECT execution,file,label,sha,plate,layers FROM completed WHERE scope=?1 AND ledger_id IS ?2",
                params![self.scope,ledger_id],
                |r| {
                    Ok(Target {
                        execution: r.get(0)?,
                        file: r.get(1)?,
                        label: r.get(2)?,
                        sha: r.get(3)?,
                        index: r.get(4)?,
                        layers: r.get(5)?,
                        finished: true,
                        inferred: false,
                    })
                },
            )
            .optional()
            .map_err(cache_error)
    }

    fn mark_completed(
        &self,
        t: &Target,
        sha: &str,
        index: i64,
        ledger_id: Option<&str>,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO completed VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    self.scope,
                    t.execution,
                    t.file,
                    t.label,
                    sha,
                    index,
                    t.layers,
                    ledger_id
                ],
            )
            .map_err(cache_error)?;
        Ok(())
    }

    fn picture(&self, sha: &str, index: i64, label: &str) -> Result<Option<PlatePreview>, String> {
        self.conn
            .query_row(
                "SELECT png,created FROM pictures WHERE scope=?1 AND sha=?2 AND plate=?3",
                params![self.scope, sha, index],
                |r| Ok((r.get(0)?, r.get(1)?, label.to_owned())),
            )
            .optional()
            .map_err(cache_error)
    }

    fn read(
        &self,
        target: &Target,
        last: Option<&CompletedPrintPreview>,
        state: Option<&BambuLiveObservedStateRow>,
    ) -> Result<Option<PlatePreview>, String> {
        let ledger_id = last.map(|row| row.id.as_str());
        let saved = self.completed(ledger_id)?;
        // The inferred suffix is a download hint, not a cached identity. A
        // heartbeat without a digest must still identify the exact execution.
        let same = saved.as_ref().filter(|known| {
            target.finished
                && target.execution == known.execution
                && target.file == known.file
                && target.label == known.label
                && target.index.is_none_or(|i| Some(i) == known.index)
                && target.layers == known.layers
                && target
                    .sha
                    .as_ref()
                    .is_none_or(|s| known.sha.as_ref() == Some(s))
        });
        let identity = target.sha.as_deref().zip(target.index).or_else(|| {
            let known = same.filter(|_| target.execution.is_some())?;
            known.sha.as_deref().zip(known.index)
        });
        let Some((sha, index)) = identity else {
            return idle_history_picture(target, state, last, saved.as_ref())
                .map_or(Ok(None), |(sha, index)| {
                    self.picture(sha, index, &target.label)
                });
        };
        let image = self.picture(sha, index, &target.label)?;
        if target.finished && image.is_some() && same.is_none() {
            self.mark_completed(target, sha, index, ledger_id)?;
        }
        Ok(image)
    }
}

/// Called under the same authority gate as the user's verified history write.
/// Only cache the submitted image for the most recent success in this binding.
/// Never import a cover from a different printer connection or restored library.
pub(crate) fn cache_recovered_plate(
    path: &str,
    db: &FilamentDatabase,
    printer: &str,
    session: &str,
    plate: &BambuPrintPlate,
    png: &[u8],
) -> Result<(), String> {
    let status = db
        .get_library_sync_page_status()
        .map_err(|e| e.to_string())?;
    if !matches!(status.mode.as_str(), "HOST" | "STANDALONE") {
        return Ok(());
    }
    let Some(config) = db
        .get_bambu_live_integration(printer)
        .map_err(|e| e.to_string())?
        .filter(media_enabled)
    else {
        return Ok(());
    };
    let Some(latest) = db
        .latest_completed_print_preview(printer)
        .map_err(|e| e.to_string())?
    else {
        return Ok(());
    };
    if latest.id == session
        && latest.plate == Some(plate.plate_index)
        && latest.sha256.as_ref() == Some(&plate.content_sha256)
    {
        Cache::for_binding(
            path,
            db,
            printer,
            &config,
            status.library_id.trim(),
            status.target_generation,
        )?
        .save(plate, png, Some(&latest))?;
    }
    Ok(())
}

#[cfg(test)]
pub(super) async fn cache_active_plate(
    observer: PrinterObserver,
    plate: BambuPrintPlate,
    png: Option<Vec<u8>>,
) -> Result<(), String> {
    cache_active_design(observer, plate, png, None).await
}

pub(super) async fn cache_active_design(
    observer: PrinterObserver,
    plate: BambuPrintPlate,
    png: Option<Vec<u8>>,
    design: Option<crate::backend::bambu_print_plate::MakerWorldIdentity>,
) -> Result<(), String> {
    database_work(move || {
        observer.with_media_binding(|db, _| {
            // Independent of cache eviction and of any connected desktop clients.
            if db
                .archive_project_design(
                    &observer.entry.printer_id,
                    &plate,
                    png.as_deref(),
                    design.as_ref(),
                )
                .is_err()
            {
                eprintln!("Could not archive printer plate in the project library");
            }
            let Some(png) = png else {
                return Ok(());
            };
            let last = db
                .latest_completed_print_preview(&observer.entry.printer_id)
                .map_err(|e| e.to_string())?;
            Cache::open(&observer, db)?.save(&plate, &png, last.as_ref())
        })?;
        Ok(())
    })
    .await
}

fn target_for(
    config: &BambuLiveIntegrationRow,
    last: Option<&CompletedPrintPreview>,
    cache: &Cache,
) -> Result<Option<Target>, String> {
    if let Some(state) = &config.observed_state {
        if !is_live_print_running(state)
            && let Some(mut remembered) = completion::remembered(state)
        {
            // Prefer the accounting worker's verified digest where available.
            let direct = from_observation(state, last).filter(|t| {
                t.finished
                    && t.sha.is_some()
                    && t.file == remembered.file
                    && t.label == remembered.label
                    && t.layers.zip(remembered.layers).is_none_or(|(a, b)| a == b)
                    && remembered.index.is_none_or(|p| t.index == Some(p))
                    && remembered
                        .execution
                        .as_deref()
                        .filter(|e| e.starts_with("start:"))
                        .is_none_or(|e| t.execution.as_deref() == Some(e))
            });
            // After FINISH a temperature packet can clear job_details before
            // the first image read. Reuse a verified plate only on an exact
            // start, task, archive, plate and layer match, never name alone.
            if direct.is_none()
                && remembered.inferred
                && state.job_details.is_none()
                && let Some(row) = last
                && let Some(start) = row.started.filter(|n| *n > 0)
                && remembered.execution == Some(format!("start:{start}"))
                && let Some(done) = from_ledger(row)
                && done.label == remembered.label
                && done.file == remembered.file
                && done.index == remembered.index
                && done.layers == remembered.layers
            {
                remembered.sha = done.sha;
            }
            return Ok(Some(direct.unwrap_or(remembered)));
        }
        if let Some(t) = from_observation(state, last) {
            if !state.online
                && t.finished
                && t.sha.is_none()
                && let Some(known) = cache.completed(last.map(|r| r.id.as_str()))?
                && known.file == t.file
                && known.execution == t.execution
                && t.index.is_none_or(|i| Some(i) == known.index)
                && t.layers.is_none_or(|n| Some(n) == known.layers)
            {
                return Ok(Some(known));
            }
            return Ok(Some(t));
        }
        if is_live_print_running(state) {
            return Ok(None);
        }
    }
    // An untracked completion (e.g. a job finished while the app was closed)
    // may be newer than the last row in the ledger. Prefer its pinned image.
    let completed = cache
        .completed(last.map(|row| row.id.as_str()))?
        .or_else(|| last.and_then(from_ledger));
    Ok(completed.filter(|t| {
        let partial = config
            .observed_state
            .as_ref()
            .filter(|s| s.online && s.gcode_state.is_none());
        partial.is_none_or(|s| {
            let job = s.job_details.as_ref();
            s.subtask_name
                .as_deref()
                .filter(|s| !s.is_empty())
                .is_none_or(|n| n == t.label || n == t.file)
                && job
                    .and_then(|j| j.gcode_file.as_deref())
                    .filter(|s| !s.is_empty())
                    .is_none_or(|f| f == t.file)
                && job
                    .and_then(|j| j.plate_index)
                    .is_none_or(|p| t.index == Some(p))
        })
    }))
}

// A history entry may retain only the exact completed execution's cached
// thumbnail. Never substitute the current screen or fetch another archive.
pub(crate) fn completed_picture(
    observer: &PrinterObserver,
) -> Result<Option<PlatePreview>, String> {
    observer
        .with_media_binding(|db, _| {
            let Some(last) = db
                .latest_completed_print_preview(&observer.entry.printer_id)
                .map_err(|e| e.to_string())?
            else {
                return Ok(None);
            };
            let (Some(sha), Some(index)) = (last.sha256, last.plate) else {
                return Ok(None);
            };
            let cache = Cache::open(observer, db)?;
            cache.picture(&sha, index, &last.id)
        })
        .map(Option::flatten)
}

fn current_target(
    db: &FilamentDatabase,
    printer: &str,
    config: &BambuLiveIntegrationRow,
    last: Option<&CompletedPrintPreview>,
    cache: &Cache,
) -> Result<Option<Target>, String> {
    if let Some(state) = config.observed_state.as_ref()
        && let Some(plate) = crate::bambu_live_usage::running_display_plate(db, printer, state)
            .map_err(|e| e.to_string())?
    {
        return Ok(Some(Target {
            label: state
                .subtask_name
                .clone()
                .unwrap_or_else(|| plate.file.clone()),
            file: plate.file,
            index: Some(plate.plate),
            layers: plate.layers,
            sha: Some(plate.sha256),
            execution: None,
            finished: false,
            inferred: plate.inferred,
        }));
    }
    target_for(config, last, cache)
}

pub(crate) async fn get_plate_preview(
    observer: &PrinterObserver,
) -> Result<Option<PlatePreview>, String> {
    let context = observer.clone();
    let initial = database_work(move || {
        context
            .with_media_binding(|db, config| {
                let cache = Cache::open(&context, db)?;
                let last = db
                    .latest_completed_print_preview(&context.entry.printer_id)
                    .map_err(|e| e.to_string())?;
                let Some(target) =
                    current_target(db, &context.entry.printer_id, config, last.as_ref(), &cache)?
                else {
                    return Ok(None);
                };
                let image = cache.read(&target, last.as_ref(), config.observed_state.as_ref())?;
                Ok(Some((
                    target,
                    image,
                    config.observed_state.as_ref().is_some_and(|s| s.online),
                )))
            })
            .map(Option::flatten)
    })
    .await?;
    let Some((target, cached, online)) = initial else {
        return Ok(None);
    };
    if cached.is_some() || !online {
        return Ok(cached);
    }
    // While MQTT is resolving a new active plan, share the accounting worker's
    // file read. The next dashboard refresh can use its selected plate/digest.
    if !target.finished && target.sha.is_none() {
        return Ok(None);
    }
    let (_cancel, stop) = watch::channel(false);
    let (plate, png) = fetch_archive(
        observer,
        &PlateRequest {
            name: target.file.clone(),
            index: target.index,
            total_layers: target.layers,
            inferred: target.inferred,
        },
        stop,
        true,
    )
    .await?;
    let Some(png) = png else { return Ok(None) };
    if target
        .sha
        .as_ref()
        .is_some_and(|s| s != &plate.content_sha256)
    {
        return Ok(None);
    }
    let context = observer.clone();
    database_work(move || {
        context
            .with_media_binding(|db, config| {
                let mut cache = Cache::open(&context, db)?;
                let last = db
                    .latest_completed_print_preview(&context.entry.printer_id)
                    .map_err(|e| e.to_string())?;
                if current_target(db, &context.entry.printer_id, config, last.as_ref(), &cache)?
                    .as_ref()
                    != Some(&target)
                {
                    return Ok(None);
                }
                cache.save(&plate, &png, last.as_ref())?;
                cache.read(
                    &Target {
                        sha: Some(plate.content_sha256),
                        index: Some(plate.plate_index),
                        ..target
                    },
                    last.as_ref(),
                    config.observed_state.as_ref(),
                )
            })
            .map(Option::flatten)
    })
    .await
}

#[cfg(test)]
#[path = "bambu_live_plate_preview_tests.rs"]
mod tests;
