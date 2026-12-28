use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::database_connection::open_connection;
use super::database_maintenance::DatabaseMaintenanceGuard;
use super::database_result::InventoryResult;
use super::database_schema_setup::apply_schema_migrations;

pub(super) const SCHEMA_SQL: &str = include_str!("../database/schema.sql");

pub struct FilamentDatabase {
    pub(crate) conn: Connection,
    _maintenance_guard: DatabaseMaintenanceGuard,
}

impl FilamentDatabase {
    pub fn open(path: impl AsRef<std::path::Path>) -> InventoryResult<Self> {
        let path = path.as_ref();
        let maintenance_guard = DatabaseMaintenanceGuard::shared(path);
        Ok(Self {
            conn: open_connection(path)?,
            _maintenance_guard: maintenance_guard,
        })
    }

    pub fn open_exclusive_maintenance(path: impl AsRef<std::path::Path>) -> InventoryResult<Self> {
        let path = path.as_ref();
        let maintenance_guard = DatabaseMaintenanceGuard::exclusive(path);
        Ok(Self {
            conn: open_connection(path)?,
            _maintenance_guard: maintenance_guard,
        })
    }

    pub fn apply_schema(&self) -> InventoryResult<()> {
        apply_schema_migrations(&self.conn, SCHEMA_SQL)
    }

    /// Runs one inventory mutation in an immediate SQLite transaction.
    ///
    /// `Transaction::new_unchecked` is required because the database facade is
    /// intentionally shared through immutable references. The transaction still
    /// owns the connection state for its lifetime and rolls back on every early
    /// return or panic.
    pub(crate) fn with_inventory_transaction<T>(
        &self,
        operation: impl FnOnce(&Connection) -> InventoryResult<T>,
    ) -> InventoryResult<T> {
        let transaction = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let output = operation(&transaction)?;
        transaction.commit()?;
        Ok(output)
    }

    /// Runs one facade-level write sequence in an immediate SQLite transaction.
    ///
    /// This is intended for cross-crate orchestration that must keep an initial
    /// read, its decision, and all resulting writes atomic while continuing to
    /// use the public database facade. Operations passed here must not start a
    /// nested transaction.
    pub fn with_write_transaction<T>(
        &self,
        operation: impl FnOnce(&Self) -> InventoryResult<T>,
    ) -> InventoryResult<T> {
        let transaction = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let output = operation(self)?;
        transaction.commit()?;
        Ok(output)
    }

    /// Runs related reads against one deferred SQLite snapshot.
    ///
    /// The callback receives the regular database facade so existing read
    /// methods can be composed without exposing the underlying connection.
    /// Callers must keep the callback read-only.
    pub fn with_read_transaction<T>(
        &self,
        operation: impl FnOnce(&Self) -> InventoryResult<T>,
    ) -> InventoryResult<T> {
        // A caller collecting a larger snapshot already owns the transaction.
        if !self.conn.is_autocommit() {
            return operation(self);
        }
        let transaction = Transaction::new_unchecked(&self.conn, TransactionBehavior::Deferred)?;
        let output = operation(self)?;
        transaction.commit()?;
        Ok(output)
    }

    /// Enables physical overwrite of deleted SQLite content for credential
    /// migrations performed by the desktop shell.
    pub fn enable_secure_delete(&self) -> InventoryResult<()> {
        self.conn
            .pragma_update(None, "secure_delete", "ON")
            .map_err(Into::into)
    }

    /// Removes obsolete credential bytes from WAL pages and free database
    /// blocks after their logical rows have been scrubbed.
    pub fn compact_after_secret_removal(&self) -> InventoryResult<()> {
        self.conn
            .execute_batch(
                "PRAGMA wal_checkpoint(TRUNCATE);
                 VACUUM;
                 PRAGMA wal_checkpoint(TRUNCATE);",
            )
            .map_err(Into::into)
    }

    /// Removes the obsolete pre-Bambu-Live printer token column content.
    ///
    /// The column remains for database compatibility, but no runtime code reads
    /// it and credentials must never remain in the active SQLite database.
    pub fn scrub_legacy_printer_access_tokens(&self) -> InventoryResult<usize> {
        self.conn
            .execute(
                "UPDATE printers
                 SET access_token = NULL
                 WHERE access_token IS NOT NULL",
                [],
            )
            .map_err(Into::into)
    }

    #[cfg(not(feature = "test-support"))]
    pub(crate) fn connection(&self) -> &Connection {
        &self.conn
    }

    #[cfg(feature = "test-support")]
    #[doc(hidden)]
    pub fn connection(&self) -> &Connection {
        &self.conn
    }
}
