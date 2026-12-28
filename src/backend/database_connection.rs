use std::path::Path;
use std::time::Duration;

use rusqlite::{ffi, Connection, OpenFlags};

use super::database_result::InventoryResult;
use super::database_schema::{ensure_database_quick_check, ensure_supported_schema_version};

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) fn open_connection(path: impl AsRef<Path>) -> InventoryResult<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;

    enable_write_ahead_log(&conn)?;

    // macOS and Linux keep the default FULL synchronization, so a committed
    // write is flushed to disk before the app reports it as saved.
    #[cfg(target_os = "windows")]
    conn.execute_batch("PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;")?;

    Ok(conn)
}

/// Lets readers continue while another connection writes.
///
/// The mode is stored in the database file. Only the first connection has to
/// switch it, and SQLite refuses that while the file is in use elsewhere. The
/// old mode is just as safe, so the switch then waits for a later connection.
fn enable_write_ahead_log(conn: &Connection) -> InventoryResult<()> {
    // A file that is locked for a moment still gets the usual time to answer.
    let mode: String = conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if mode.eq_ignore_ascii_case("wal") {
        return Ok(());
    }
    conn.busy_timeout(Duration::ZERO)?;
    let switched = conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()));
    conn.busy_timeout(BUSY_TIMEOUT)?;
    match switched {
        Err(error) if is_busy(&error) => Ok(()),
        result => result.map_err(Into::into),
    }
}

fn is_busy(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}

/// Checks an existing database before startup opens it for writing.
pub fn inspect_existing_database_schema(path: &Path) -> InventoryResult<Option<i64>> {
    if !path.exists() {
        return Ok(None);
    }

    let conn = open_existing_read_only(path)?;
    ensure_database_quick_check(&conn)?;
    ensure_supported_schema_version(&conn).map(Some)
}

/// Opens a database that another run of the app may have left behind.
///
/// The file is only read, with one exception: if the app was killed in the
/// middle of a write, SQLite first rolls that write back. A read-only
/// connection cannot do that, and could not read the file until it was done.
pub fn open_existing_read_only(path: &Path) -> InventoryResult<Connection> {
    let conn = open_read_only(path)?;
    match read_schema_cookie(&conn) {
        Err(error) if needs_rollback(&error) => {
            drop(conn);
            roll_back_interrupted_write(path)?;
            open_read_only(path)
        }
        result => {
            result?;
            Ok(conn)
        }
    }
}

fn open_read_only(path: &Path) -> InventoryResult<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    Ok(conn)
}

/// Whether a rollback journal must be played back before the file can be read.
/// SQLite reports this only for a journal that no running writer owns.
fn needs_rollback(error: &rusqlite::Error) -> bool {
    error
        .sqlite_error()
        .is_some_and(|error| i32::from(error.extended_code) == ffi::SQLITE_READONLY_ROLLBACK)
}

/// SQLite plays the journal back before the first read of a connection that
/// may write. Nothing else is written, and a missing file is not created.
fn roll_back_interrupted_write(path: &Path) -> InventoryResult<()> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    read_schema_cookie(&conn)?;
    Ok(())
}

fn read_schema_cookie(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA schema_version", [], |row| row.get(0))
}

/// Leaves `path` the way it looks after the app is killed in the middle of
/// `write`: some of the uncommitted pages are already in the database file, and
/// only the rollback journal beside it can undo them.
#[cfg(any(test, feature = "test-support"))]
#[doc(hidden)]
pub fn leave_interrupted_write(path: &Path, write: &str) {
    const JOURNAL_MAGIC: [u8; 8] = [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7];

    let beside = |suffix: &str| {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        std::path::PathBuf::from(name)
    };
    let journal = beside("-journal");
    let (killed_database, killed_journal) = (beside(".killed"), beside(".killed-journal"));
    let committed = std::fs::read(path).unwrap();

    let writer = Connection::open(path).unwrap();
    // A tiny cache makes SQLite write changed pages before the commit.
    writer
        .execute_batch("PRAGMA cache_size = 5; PRAGMA cache_spill = 5; BEGIN IMMEDIATE;")
        .unwrap();
    writer.execute_batch(write).unwrap();
    std::fs::copy(path, &killed_database).unwrap();
    std::fs::copy(&journal, &killed_journal).unwrap();
    // Closing the writer rolls back the original. The copies stay as they were.
    drop(writer);
    std::fs::rename(&killed_database, path).unwrap();
    std::fs::rename(&killed_journal, &journal).unwrap();

    assert!(
        std::fs::read(path).unwrap() != committed,
        "pages were written"
    );
    assert!(
        std::fs::read(&journal).unwrap().starts_with(&JOURNAL_MAGIC),
        "the journal is hot"
    );
}

#[cfg(test)]
mod tests {
    use super::{inspect_existing_database_schema, leave_interrupted_write, open_connection};
    use crate::backend::database_schema::CURRENT_SCHEMA_VERSION;
    use std::path::PathBuf;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn temp_db_path(test_name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "filament-manager-{test_name}-{}-{nanos}.db",
            std::process::id()
        ))
    }

    struct TempDatabase(PathBuf);

    impl TempDatabase {
        fn new(test_name: &str) -> Self {
            Self(temp_db_path(test_name))
        }
    }

    impl Drop for TempDatabase {
        fn drop(&mut self) {
            for suffix in ["", "-wal", "-shm", "-journal"] {
                let _ = std::fs::remove_file(format!("{}{suffix}", self.0.display()));
            }
        }
    }

    fn journal_mode(conn: &rusqlite::Connection) -> String {
        conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn readers_and_a_writer_do_not_wait_for_each_other() {
        let database = TempDatabase::new("readers-and-writer");
        let path = &database.0;
        let writer = open_connection(path).unwrap();
        let reader = open_connection(path).unwrap();
        for conn in [&writer, &reader] {
            assert_eq!(journal_mode(conn), "wal");
            conn.busy_timeout(Duration::ZERO).unwrap();
        }
        let count = |conn: &rusqlite::Connection| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM spools", [], |row| row.get(0))
                .unwrap()
        };
        writer
            .execute_batch("CREATE TABLE spools (id INTEGER); INSERT INTO spools VALUES (1);")
            .unwrap();

        reader.execute_batch("BEGIN").unwrap();
        assert_eq!(count(&reader), 1);
        writer
            .execute_batch("BEGIN IMMEDIATE; INSERT INTO spools VALUES (2);")
            .unwrap();
        assert_eq!(count(&reader), 1);
        writer.execute_batch("COMMIT").unwrap();
        assert_eq!(count(&reader), 1, "the open read keeps its snapshot");
        reader.execute_batch("COMMIT").unwrap();
        assert_eq!(count(&reader), 2);
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_saved_write_is_still_flushed_to_disk() {
        let database = TempDatabase::new("full-synchronization");
        let conn = open_connection(&database.0).unwrap();
        let level: i64 = conn
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .unwrap();
        assert_eq!(level, 2, "FULL");
    }

    #[test]
    fn a_database_in_use_opens_now_and_switches_to_the_write_ahead_log_later() {
        let database = TempDatabase::new("switch-while-in-use");
        let path = &database.0;
        let busy = rusqlite::Connection::open(path).unwrap();
        busy.execute_batch("CREATE TABLE spools (id INTEGER); BEGIN; SELECT * FROM spools;")
            .unwrap();
        let _: i64 = busy
            .query_row("SELECT COUNT(*) FROM spools", [], |row| row.get(0))
            .unwrap();

        let started = std::time::Instant::now();
        assert_eq!(journal_mode(&open_connection(path).unwrap()), "delete");
        assert!(started.elapsed() < Duration::from_secs(1));
        busy.execute_batch("COMMIT").unwrap();
        assert_eq!(journal_mode(&open_connection(path).unwrap()), "wal");
    }

    const INTERRUPTED_WRITE: &str = "UPDATE spools SET note = printf('%0500d', id);
         INSERT INTO spools (note) SELECT note FROM spools;";

    /// A library in the older journal mode, large enough to outgrow the cache.
    fn write_rollback_journal_library(path: &std::path::Path, schema_version: i64) -> Vec<u8> {
        let conn = rusqlite::Connection::open(path).unwrap();
        conn.execute_batch(&format!(
            "CREATE TABLE damaged (value TEXT NOT NULL);
             INSERT INTO damaged VALUES ('intact');
             CREATE TABLE spools (id INTEGER PRIMARY KEY, note TEXT NOT NULL);
             WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM ids WHERE id < 500)
             INSERT INTO spools SELECT id, printf('%0500d', 0) FROM ids;
             PRAGMA user_version = {schema_version};"
        ))
        .unwrap();
        assert_eq!(journal_mode(&conn), "delete");
        drop(conn);
        std::fs::read(path).unwrap()
    }

    fn journal_path(path: &std::path::Path) -> PathBuf {
        PathBuf::from(format!("{}-journal", path.display()))
    }

    #[test]
    fn startup_inspection_rolls_back_a_write_the_app_was_killed_in() {
        let database = TempDatabase::new("interrupted-write");
        let path = &database.0;
        let committed = write_rollback_journal_library(path, CURRENT_SCHEMA_VERSION);
        leave_interrupted_write(path, INTERRUPTED_WRITE);

        let read_only =
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        let refused = read_only
            .query_row("SELECT COUNT(*) FROM spools", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap_err();
        assert_eq!(
            refused
                .sqlite_error()
                .map(|error| i32::from(error.extended_code)),
            Some(rusqlite::ffi::SQLITE_READONLY_ROLLBACK)
        );
        drop(read_only);

        let version = inspect_existing_database_schema(path).unwrap();
        assert_eq!(version, Some(CURRENT_SCHEMA_VERSION));
        assert!(
            std::fs::read(path).unwrap() == committed,
            "only rolled back"
        );
        assert!(!journal_path(path).exists());
    }

    #[test]
    fn startup_inspection_rejects_a_newer_schema_after_an_interrupted_write() {
        let database = TempDatabase::new("interrupted-write-future-schema");
        let path = &database.0;
        let committed = write_rollback_journal_library(path, CURRENT_SCHEMA_VERSION + 1);
        leave_interrupted_write(path, INTERRUPTED_WRITE);

        let error = inspect_existing_database_schema(path).unwrap_err();
        assert!(
            error
                .to_string()
                .contains("newer than the supported version"),
            "{error}"
        );
        assert!(
            std::fs::read(path).unwrap() == committed,
            "only rolled back"
        );
    }

    #[test]
    fn startup_inspection_still_checks_a_database_it_rolled_back() {
        use std::io::{Seek, SeekFrom, Write};

        let database = TempDatabase::new("interrupted-write-corrupt");
        let path = &database.0;
        write_rollback_journal_library(path, CURRENT_SCHEMA_VERSION);
        leave_interrupted_write(path, INTERRUPTED_WRITE);
        // Page 2 holds `damaged`. The write never touched it, so the journal
        // has no copy to restore. Byte 7 counts free bytes the page lacks.
        let mut file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        file.seek(SeekFrom::Start(4096 + 7)).unwrap();
        file.write_all(&[1]).unwrap();
        drop(file);

        let error = inspect_existing_database_schema(path).unwrap_err();
        assert!(error.to_string().contains("quick_check failed"), "{error}");
        assert!(!journal_path(path).exists(), "the write was rolled back");
    }

    #[test]
    fn startup_inspection_does_not_create_a_missing_database() {
        let database = TempDatabase::new("missing");
        let path = &database.0;
        std::fs::write(journal_path(path), b"left behind").unwrap();

        assert_eq!(inspect_existing_database_schema(path).unwrap(), None);
        assert!(!path.exists());
        assert!(journal_path(path).exists());
    }

    #[test]
    fn startup_inspection_rejects_newer_existing_schema_without_mutating_file() {
        let path = temp_db_path("future-schema-read-only-preflight");
        let result = (|| -> Result<(), String> {
            let conn = rusqlite::Connection::open(&path).map_err(|error| error.to_string())?;
            conn.execute_batch(&format!(
                "CREATE TABLE future_only (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO future_only (id, value) VALUES (1, 'unchanged');
                 PRAGMA user_version = {};",
                CURRENT_SCHEMA_VERSION + 1
            ))
            .map_err(|error| error.to_string())?;
            drop(conn);

            let bytes_before = std::fs::read(&path).map_err(|error| error.to_string())?;
            let error = inspect_existing_database_schema(&path)
                .expect_err("future schema should be rejected");
            let bytes_after = std::fs::read(&path).map_err(|error| error.to_string())?;

            assert!(error
                .to_string()
                .contains("newer than the supported version"));
            assert_eq!(bytes_after, bytes_before);
            Ok(())
        })();

        let _ = std::fs::remove_file(&path);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn startup_inspection_rejects_corrupt_existing_database_without_mutating_file() {
        let path = temp_db_path("corrupt-schema-read-only-preflight");
        let result = (|| -> Result<(), String> {
            let corrupt_bytes = b"not a SQLite database";
            std::fs::write(&path, corrupt_bytes).map_err(|error| error.to_string())?;

            let bytes_before = std::fs::read(&path).map_err(|error| error.to_string())?;
            let error = inspect_existing_database_schema(&path)
                .expect_err("corrupt database should be rejected");
            let bytes_after = std::fs::read(&path).map_err(|error| error.to_string())?;

            assert!(error.to_string().contains("not a database"));
            assert_eq!(bytes_after, bytes_before);
            Ok(())
        })();

        let _ = std::fs::remove_file(&path);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn regular_open_does_not_repeat_startup_schema_inspection() {
        let path = temp_db_path("regular-open-is-lightweight");
        let result = (|| -> Result<(), String> {
            let conn = rusqlite::Connection::open(&path).map_err(|error| error.to_string())?;
            conn.execute_batch(&format!(
                "CREATE TABLE future_only (id INTEGER PRIMARY KEY);
                 PRAGMA user_version = {};",
                CURRENT_SCHEMA_VERSION + 1
            ))
            .map_err(|error| error.to_string())?;
            drop(conn);

            let conn = open_connection(&path).map_err(|error| error.to_string())?;
            let version: i64 = conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            assert_eq!(version, CURRENT_SCHEMA_VERSION + 1);
            Ok(())
        })();

        let _ = std::fs::remove_file(&path);
        if let Err(error) = result {
            panic!("{error}");
        }
    }
}
