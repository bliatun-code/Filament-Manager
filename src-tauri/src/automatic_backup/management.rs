//! Only the native Host can edit the allowlists. An approved Client selects a
//! known destination by ID and must submit the exact revision it reviewed.
use super::{
    authority::{conflict, denied, Access, Identity},
    rotate, verified_copy, CopyRecord, Schedule, DAY, KEY, RUN,
};
use crate::{
    backend::{database_backup_import::PreparedFullBackup, filament_database::FilamentDatabase},
    bambu_live::tls_identity::sha256_hex,
    companion_error::CompanionApiError as Error,
    companion_session::random_hex_token,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Command {
    Enable { destination: String },
    Disable {},
    CopyNow {},
}

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    pub library: String,
    pub revision: String,
    pub command: Command,
}

// Deliberately not part of the HTTP request type.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum LocalEdit {
    Add { path: String },
    Forget { destination: String },
    Permission { device: String, allow: bool },
}

pub(super) enum Job {
    Daily,
    LocalFolder(String),
    Edit(String, LocalEdit),
    Change(Change),
}

fn invalid() -> Error {
    Error::CodedBadRequest("common.invalid_request")
}

pub(super) fn destination_id(path: &str) -> String {
    sha256_hex(path.as_bytes())
}

fn save(db: &FilamentDatabase, schedule: &mut Schedule) -> Result<(), Error> {
    schedule.version = random_hex_token(16);
    db.set_setting(
        KEY,
        &serde_json::to_string(schedule).map_err(|_| invalid())?,
    )?;
    Ok(())
}

impl Schedule {
    pub(super) fn revision(&self, who: &Identity) -> String {
        sha256_hex(
            &serde_json::to_vec(&(
                &who.target.library_id,
                who.target.target_generation,
                &who.device,
                self,
            ))
            .expect("serializable backup policy"),
        )
    }

    pub(super) fn folders(&self) -> impl Iterator<Item = (&str, &[CopyRecord])> {
        std::iter::once((self.folder.as_str(), self.copies.as_slice()))
            .filter(|(path, _)| !path.is_empty())
            .chain(
                self.other_folders
                    .iter()
                    .map(|(p, c)| (p.as_str(), c.as_slice())),
            )
    }

    fn select(&mut self, folder: String) {
        if self.folder == folder {
            return;
        }
        let next = self.other_folders.remove(&folder).unwrap_or_default();
        if !self.folder.is_empty() {
            self.other_folders.insert(
                std::mem::take(&mut self.folder),
                std::mem::take(&mut self.copies),
            );
        }
        self.copies = next;
        self.folder = folder;
    }
}

fn valid_folder(folder: &str) -> bool {
    let path = Path::new(folder);
    path.is_absolute() && fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

impl Access<'_> {
    fn edit(
        &self,
        db: &FilamentDatabase,
        who: &Identity,
        schedule: &mut Schedule,
        edit: LocalEdit,
    ) -> Result<(), Error> {
        let Self::Local(app, _) = self else {
            return Err(denied());
        };
        match edit {
            LocalEdit::Add { path } => {
                let folder = path.trim();
                if schedule.other_folders.len() >= 16
                    || !valid_folder(folder)
                    || schedule
                        .folders()
                        .any(|(p, _)| Path::new(p) == Path::new(folder))
                {
                    return Err(invalid());
                }
                schedule.other_folders.insert(folder.to_owned(), Vec::new());
            }
            LocalEdit::Forget { destination }
                if !schedule.enabled
                    && !schedule.folder.is_empty()
                    && destination_id(&schedule.folder) == destination =>
            {
                schedule.folder.clear();
                schedule.copies.clear();
                schedule.failed = false;
            }
            LocalEdit::Forget { destination } => {
                let key = schedule
                    .other_folders
                    .keys()
                    .find(|p| destination_id(p) == destination)
                    .cloned()
                    .ok_or_else(invalid)?;
                // Forget the location, never delete its files.
                schedule.other_folders.remove(&key);
            }
            LocalEdit::Permission { device, allow } => {
                if who.target.mode != "HOST" {
                    return Err(denied());
                }
                let key = who.manager_key(&device);
                if allow {
                    if !app.companion.trusted_lan.client_builds.reported(&device)
                        || !db
                            .get_trusted_lan_paired_browser_by_id(&device)?
                            .is_some_and(|d| d.id == device && d.revoked_at.is_none())
                    {
                        return Err(denied());
                    }
                    schedule.managers.insert(key);
                } else {
                    schedule.managers.remove(&key);
                }
            }
        }
        Ok(())
    }

    pub(super) fn execute(&self, job: Job) -> Result<(Identity, Schedule), Error> {
        let _run = RUN
            .lock()
            .map_err(|_| Error::Internal("Backup unavailable".into()))?;
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        let (who, mut schedule, pending) = self.checked(|db, who, mut config| {
            if !who.allowed(&config) {
                return Err(denied());
            }
            let revision = config.revision(&who);
            let (folder, enable, mark_failure) = match job {
                Job::Daily if matches!(self, Self::Local(..)) => {
                    if config.enabled && config.folder.is_empty() {
                        return Err(invalid());
                    }
                    if !config.enabled
                        || (!config.failed
                            && config
                                .copies
                                .first()
                                .is_some_and(|c| c.at / DAY == now / DAY))
                    {
                        return Ok((who, config, None));
                    }
                    (config.folder.clone(), true, true)
                }
                Job::LocalFolder(path) if matches!(self, Self::Local(..)) => (path, true, false),
                Job::Edit(expected, edit) => {
                    if revision != expected {
                        return Err(conflict());
                    }
                    self.edit(db, &who, &mut config, edit)?;
                    save(db, &mut config)?;
                    return Ok((who, config, None));
                }
                Job::Change(change) => {
                    if change.library != who.target.library_id || change.revision != revision {
                        return Err(conflict());
                    }
                    match change.command {
                        Command::Enable { destination } => {
                            let folder = config
                                .folders()
                                .find(|(p, _)| destination_id(p) == destination)
                                .map(|(p, _)| p.to_owned())
                                .ok_or_else(invalid)?;
                            (folder, true, false)
                        }
                        Command::Disable {} => (String::new(), false, false),
                        Command::CopyNow {} if !config.folder.is_empty() => {
                            (config.folder.clone(), config.enabled, config.enabled)
                        }
                        Command::CopyNow {} => return Err(invalid()),
                    }
                }
                _ => return Err(denied()),
            };
            if folder.is_empty() {
                config.enabled = false;
                config.failed = false;
                save(db, &mut config)?;
                return Ok((who, config, None));
            }
            config.select(folder);
            config.enabled = enable;
            Ok((who, config, Some((revision, mark_failure))))
        })?;
        let Some((expected, mark_failure)) = pending else {
            return Ok((who, schedule));
        };

        // Serialization and full restore preflight run without the authority
        // gate. Recheck the exact target, session and grant before writing.
        let export = (|| {
            if !valid_folder(&schedule.folder) {
                return Err(invalid());
            }
            let json = FilamentDatabase::open(self.path())?.export_full_backup_json()?;
            if !PreparedFullBackup::from_json(&json)?.belongs_to_library(&schedule.library) {
                return Err(conflict());
            }
            Ok(json)
        })();
        self.checked(|db, current, previous| {
            if !current.allowed(&previous) || previous.revision(&current) != expected {
                return Err(conflict());
            }
            let result = export.and_then(|json| {
                verified_copy(Path::new(&schedule.folder), &json, now).map_err(|_| invalid())
            });
            match result {
                Ok(copy) => {
                    schedule.copies.insert(0, copy);
                    schedule.failed = false;
                    save(db, &mut schedule)?;
                    rotate(&mut schedule);
                }
                Err(_) if mark_failure => schedule.failed = true,
                Err(error) => return Err(error),
            }
            save(db, &mut schedule)?;
            Ok((current, schedule))
        })
    }
}
