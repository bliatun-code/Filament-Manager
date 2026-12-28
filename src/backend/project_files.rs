//! Original 3MF files are kept beside the database, one per content, named by
//! their SHA-256. `project_library.original` then holds a short reference.
//!
//! The exchange between desktops and the portable backup still carry the whole
//! file, so both stay complete on their own. A database without a folder of its
//! own, such as an in-memory copy, keeps the file in the row instead.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::database_project_library::digest as is_digest;
use super::database_result::{InventoryError, InventoryResult};

/// SQL for the value when it can be a reference, without reading a whole file.
pub(crate) const REFERENCE_SQL: &str =
    "CASE WHEN octet_length(original)<=4096 THEN original WHEN original IS NOT NULL THEN '' END";

/// A file that no project uses waits this long, so a recovery snapshot of the
/// database can still be put back together with its files.
const KEEP_UNUSED: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const KEEP_PARTIAL: Duration = Duration::from_secs(24 * 60 * 60);
const UNUSED_FOLDER: &str = "unused";

/// The file as desktops and backups exchange it.
#[derive(Serialize, Deserialize)]
struct Document {
    name: String,
    bytes: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference {
    name: String,
    sha256: String,
    size: u64,
}

impl Reference {
    fn parse(stored: &str) -> Option<Self> {
        serde_json::from_str::<Self>(stored)
            .ok()
            .filter(|reference| is_digest(&reference.sha256))
    }

    fn file_name(&self) -> String {
        format!("{}.3mf", self.sha256)
    }

    fn places(&self, folder: &Path) -> [PathBuf; 2] {
        [
            folder.join(self.file_name()),
            folder.join(UNUSED_FOLDER).join(self.file_name()),
        ]
    }

    /// `None` when the file is gone or no longer has its recorded content.
    fn read(&self, path: &Path) -> io::Result<Option<Vec<u8>>> {
        let mut file = match File::open(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            file => file?,
        };
        if file.metadata()?.len() != self.size {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok((sha256(&bytes) == self.sha256).then_some(bytes))
    }
}

fn sha256(bytes: &[u8]) -> String {
    use std::fmt::Write;
    Sha256::digest(bytes)
        .iter()
        .fold(String::with_capacity(64), |mut text, byte| {
            let _ = write!(text, "{byte:02x}");
            text
        })
}

fn file_error(error: io::Error) -> InventoryError {
    InventoryError::Db(format!("Project file: {error}"))
}

fn folder(conn: &Connection) -> Option<PathBuf> {
    let database = Path::new(conn.path().filter(|path| !path.is_empty())?);
    let mut name = database.file_stem()?.to_os_string();
    name.push("-projects");
    Some(database.with_file_name(name))
}

/// Saves the file and returns what belongs in the row. The file is complete and
/// flushed before this returns, so a committed row never refers to half a file.
pub(crate) fn store(conn: &Connection, original: &str) -> InventoryResult<String> {
    let Some(folder) = folder(conn) else {
        return Ok(original.to_owned());
    };
    let Ok(document) = serde_json::from_str::<Document>(original) else {
        return Ok(original.to_owned());
    };
    let Ok(bytes) = STANDARD.decode(&document.bytes) else {
        return Ok(original.to_owned());
    };
    let reference = Reference {
        name: document.name,
        sha256: sha256(&bytes),
        size: bytes.len() as u64,
    };
    write_file(&folder, &reference, &bytes).map_err(file_error)?;
    serde_json::to_string(&reference).map_err(|error| InventoryError::Db(error.to_string()))
}

fn write_file(folder: &Path, reference: &Reference, bytes: &[u8]) -> io::Result<()> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let target = folder.join(reference.file_name());
    if reference.read(&target)?.is_some() {
        return Ok(());
    }
    create_private_folder(folder)?;
    let partial = folder.join(format!(
        "{}.{}-{}.partial",
        reference.sha256,
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    let written = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        if reference.read(&partial)?.is_none() {
            return Err(io::Error::other("the saved copy differs"));
        }
        fs::rename(&partial, &target)?;
        flush_folder(folder)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&partial);
    }
    written
}

fn create_private_folder(folder: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder)
}

#[cfg(unix)]
fn flush_folder(folder: &Path) -> io::Result<()> {
    File::open(folder)?.sync_all()
}

#[cfg(not(unix))]
fn flush_folder(_folder: &Path) -> io::Result<()> {
    Ok(())
}

/// The whole file again. `None` when it is gone or changed, which shows the
/// project without a saved copy so the user can add the file again.
pub(crate) fn load(conn: &Connection, stored: &str) -> InventoryResult<Option<String>> {
    let Some(reference) = Reference::parse(stored) else {
        return Ok(Some(stored.to_owned()));
    };
    let Some(folder) = folder(conn) else {
        return Ok(None);
    };
    for path in reference.places(&folder) {
        if let Some(bytes) = reference.read(&path).map_err(file_error)? {
            let document = Document {
                name: reference.name,
                bytes: STANDARD.encode(bytes),
            };
            return serde_json::to_string(&document)
                .map(Some)
                .map_err(|error| InventoryError::Db(error.to_string()));
        }
    }
    Ok(None)
}

/// Whether the file is there with its recorded size, for lists and counts.
pub(crate) fn is_available(conn: &Connection, stored: &str) -> bool {
    let Some(reference) = Reference::parse(stored) else {
        return true;
    };
    folder(conn).is_some_and(|folder| {
        reference
            .places(&folder)
            .iter()
            .any(|path| fs::metadata(path).is_ok_and(|file| file.len() == reference.size))
    })
}

/// Runs at startup. A file that cannot be moved or cleaned up now stays where
/// it is and is still usable, so that never keeps the app from opening.
pub(crate) fn maintain(conn: &Connection) -> InventoryResult<()> {
    let Some(folder) = folder(conn) else {
        return Ok(());
    };
    if move_out_of_rows(conn)? > 0 {
        // The rows were large. Without this the database file keeps its size.
        let _ = conn.execute_batch(
            "PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);",
        );
    }
    let used = used_files(conn)?;
    let _ = tidy(&folder, &used, SystemTime::now());
    Ok(())
}

fn move_out_of_rows(conn: &Connection) -> InventoryResult<usize> {
    let ids: Vec<String> = conn
        .prepare("SELECT id FROM project_library WHERE octet_length(original)>4096")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    let mut moved = 0;
    for id in ids {
        let (revision, original): (i64, String) = conn.query_row(
            "SELECT revision,original FROM project_library WHERE id=?1",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let Ok(stored) = store(conn, &original) else {
            continue;
        };
        if stored != original {
            moved += conn.execute(
                "UPDATE project_library SET original=?3 WHERE id=?1 AND revision=?2",
                params![id, revision, stored],
            )?;
        }
    }
    Ok(moved)
}

fn used_files(conn: &Connection) -> InventoryResult<HashSet<String>> {
    let mut used = HashSet::new();
    let mut select = conn.prepare(&format!(
        "SELECT {REFERENCE_SQL} FROM project_library WHERE original IS NOT NULL"
    ))?;
    for stored in select.query_map([], |row| row.get::<_, String>(0))? {
        if let Some(reference) = Reference::parse(&stored?) {
            used.insert(reference.file_name());
        }
    }
    Ok(used)
}

/// Only touches files with a name this module gives them.
fn tidy(folder: &Path, used: &HashSet<String>, now: SystemTime) -> io::Result<()> {
    let unused_folder = folder.join(UNUSED_FOLDER);
    let is_older = |path: &Path, limit: Duration| {
        fs::metadata(path)
            .and_then(|file| file.modified())
            .is_ok_and(|changed| now.duration_since(changed).is_ok_and(|age| age > limit))
    };
    for name in file_names(&unused_folder)? {
        let path = unused_folder.join(&name);
        if !is_project_file(&name) {
            continue;
        }
        if used.contains(&name) {
            fs::rename(&path, folder.join(&name))?;
        } else if is_older(&path, KEEP_UNUSED) {
            fs::remove_file(&path)?;
        }
    }
    for name in file_names(folder)? {
        let path = folder.join(&name);
        if is_partial_file(&name) {
            if is_older(&path, KEEP_PARTIAL) {
                fs::remove_file(&path)?;
            }
        } else if is_project_file(&name) && !used.contains(&name) {
            create_private_folder(&unused_folder)?;
            // The waiting time starts now, not when the file was saved.
            OpenOptions::new()
                .write(true)
                .open(&path)?
                .set_modified(now)?;
            fs::rename(&path, unused_folder.join(&name))?;
        }
    }
    Ok(())
}

fn file_names(folder: &Path) -> io::Result<Vec<String>> {
    let entries = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_file()
            && let Some(name) = entry.file_name().to_str()
        {
            names.push(name.to_owned());
        }
    }
    Ok(names)
}

fn is_project_file(name: &str) -> bool {
    name.strip_suffix(".3mf").is_some_and(is_digest)
}

fn is_partial_file(name: &str) -> bool {
    Path::new(name).extension() == Some(OsStr::new("partial"))
        && name.split('.').next().is_some_and(is_digest)
}

#[cfg(test)]
#[path = "project_files_tests.rs"]
mod tests;
