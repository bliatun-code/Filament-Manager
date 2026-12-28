use std::path::Path;
use std::time::Duration;

use rusqlite::Connection;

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

pub fn inspect_existing_database_schema(path: &Path) -> InventoryResult<Option<i64>> {
    if !path.exists() {
        return Ok(None);
    }

    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    ensure_database_quick_check(&conn)?;
    ensure_supported_schema_version(&conn).map(Some)
}

#[cfg(test)]
mod tests {
    use super::{inspect_existing_database_schema, open_connection};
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
