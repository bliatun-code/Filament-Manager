use super::{
    authority::{conflict, denied, Access, Identity},
    management::destination_id,
    CopyRecord, Schedule,
};
use crate::{
    backend::database_backup_import::PreparedFullBackup, bambu_live::tls_identity::sha256_hex,
    companion_error::CompanionApiError as Error,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path};

#[derive(Serialize, Deserialize)]
pub(crate) struct Report {
    pub library: String,
    device_code: Option<String>,
    pub management: Option<Management>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Management {
    pub revision: String,
    enabled: bool,
    failed: bool,
    active: Option<String>,
    folders: Vec<Folder>,
    devices: Vec<Device>,
}

#[derive(Serialize, Deserialize)]
struct Device {
    id: String,
    code: String,
    name: Option<String>,
    allowed: bool,
}

#[derive(Serialize, Deserialize)]
struct Folder {
    id: String,
    path: String,
    free: Option<u64>,
    copies: Vec<History>,
}

#[derive(Serialize, Deserialize)]
struct History {
    id: String,
    at: i64,
    size: u64,
    available: bool,
}

#[cfg(unix)]
fn free_space(folder: &Path) -> Option<u64> {
    let stats = rustix::fs::statvfs(folder).ok()?;
    stats.f_bavail.checked_mul(stats.f_frsize)
}

#[cfg(windows)]
fn free_space(folder: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let path: Vec<_> = folder.as_os_str().encode_wide().chain([0]).collect();
    let mut available = 0;
    // SAFETY: path is NUL-terminated and all output pointers are either
    // optional null pointers or point to a live u64 for the duration of the call.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(available)
}

fn device_code(device: &str) -> String {
    sha256_hex(device.as_bytes())[..10].to_ascii_uppercase()
}

impl CopyRecord {
    // Bind a selection to the reviewed file, library and digest. A request
    // cannot specify a name or provide any part of the Host path.
    fn id(&self, library: &str) -> String {
        sha256_hex(&serde_json::to_vec(&(library, self)).expect("serializable backup record"))
    }

    fn available(&self, folder: &Path) -> bool {
        self.nonce.len() == 24
            && self.nonce.bytes().all(|b| b.is_ascii_hexdigit())
            && self.hash.len() == 32
            && folder.is_absolute()
            && fs::symlink_metadata(folder).is_ok_and(|m| m.is_dir())
            && fs::symlink_metadata(folder.join(self.name()))
                .is_ok_and(|m| m.is_file() && m.len() == self.size)
    }

    fn read_verified(&self, folder: &Path, library: &str) -> Result<String, Error> {
        if !self.available(folder) {
            return Err(missing());
        }
        let mut content = String::new();
        fs::File::open(folder.join(self.name()))
            .map_err(|_| missing())?
            .take(self.size.saturating_add(1))
            .read_to_string(&mut content)
            .map_err(|_| missing())?;
        if content.len() as u64 != self.size
            || Sha256::digest(content.as_bytes()).as_slice() != self.hash.as_slice()
        {
            return Err(missing());
        }
        if !PreparedFullBackup::from_json(&content)
            .map_err(|_| missing())?
            .belongs_to_library(library)
        {
            return Err(missing());
        }
        Ok(content)
    }
}

fn missing() -> Error {
    Error::NotFound("Backup missing or changed".into())
}

#[derive(Serialize, Deserialize)]
pub(crate) struct CheckedCopy {
    pub library: String,
    pub id: String,
    pub content: Option<String>,
}

impl Access<'_> {
    pub(super) fn report(&self, who: Identity, policy: Schedule) -> Result<Report, Error> {
        let library = &who.target.library_id;
        let mut result = Report {
            library: library.clone(),
            device_code: who.device.as_deref().map(device_code),
            management: None,
        };
        if !who.allowed(&policy) {
            return Ok(result);
        }
        let revision = policy.revision(&who);
        // Keep potentially slow I/O on mounted volumes outside the credential gate.
        let folders = policy
            .folders()
            .map(|(path, records)| Folder {
                id: destination_id(path),
                path: path.to_owned(),
                free: free_space(Path::new(path)),
                copies: records
                    .iter()
                    .map(|r| History {
                        id: r.id(library),
                        size: r.size,
                        at: r.at,
                        available: r.available(Path::new(path)),
                    })
                    .collect(),
            })
            .collect();
        let devices = self.checked(|db, current, fresh| {
            if !current.allowed(&fresh) {
                return Err(denied());
            }
            if fresh.revision(&current) != revision {
                return Err(conflict());
            }
            let mut devices = vec![];
            if let Access::Local(app, _) = self
                && current.target.mode == "HOST"
            {
                for d in db.list_trusted_lan_paired_browsers()? {
                    let allowed = fresh.managers.contains(&current.manager_key(&d.id));
                    if d.revoked_at.is_none()
                        && (allowed || app.companion.trusted_lan.client_builds.reported(&d.id))
                    {
                        devices.push(Device {
                            allowed,
                            code: device_code(&d.id),
                            id: d.id,
                            name: d.display_name,
                        });
                    }
                }
            }
            Ok(devices)
        })?;
        result.management = Some(Management {
            revision,
            folders,
            devices,
            enabled: policy.enabled,
            failed: policy.failed,
            active: (!policy.folder.is_empty()).then(|| destination_id(&policy.folder)),
        });
        Ok(result)
    }

    pub(super) fn inspect(&self, id: &str, download: bool) -> Result<CheckedCopy, Error> {
        let (who, schedule) = self.checked(|_, who, schedule| {
            if !who.allowed(&schedule) {
                return Err(denied());
            }
            Ok((who, schedule))
        })?;
        let library = &who.target.library_id;
        let (path, record) = schedule
            .folders()
            .find_map(|(path, copies)| {
                copies
                    .iter()
                    .find(|r| r.id(library) == id)
                    .map(|r| (path, r))
            })
            .ok_or_else(missing)?;
        let content = record.read_verified(Path::new(path), library)?;
        self.checked(|_, current, policy| {
            if !current.allowed(&policy) {
                return Err(denied());
            }
            if schedule.revision(&who) != policy.revision(&current) {
                return Err(conflict());
            }
            Ok(CheckedCopy {
                library: library.clone(),
                id: id.into(),
                content: download.then_some(content),
            })
        })
    }
}
