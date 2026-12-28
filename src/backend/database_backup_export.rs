use super::database_backup_projects::{checksum, FORMAT};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;
use serde::ser::{Error, SerializeMap, SerializeSeq};
use serde::{Serialize, Serializer};

use super::app_metadata::APP_VERSION;
use super::database_result::{InventoryError, InventoryResult};
use super::database_schema::CURRENT_SCHEMA_VERSION;
use super::database_tables::{
    full_backup_table_is_entirely_local, is_portable_backup_column, is_portable_backup_setting_key,
    FULL_BACKUP_TABLES,
};
use super::database_values::sqlite_value_to_json;
use super::project_files;

#[derive(Serialize)]
struct Backup<'a> {
    app_version: &'static str,
    exported_at: String,
    format: &'static str,
    schema_version: i64,
    project_sha256: String,
    tables: BackupTables<'a>,
}

struct BackupTables<'a>(&'a Connection);

impl Serialize for BackupTables<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut tables = FULL_BACKUP_TABLES;
        tables.sort_unstable();
        let mut map = serializer.serialize_map(Some(tables.len()))?;
        for table in tables {
            map.serialize_entry(
                table,
                &BackupRows {
                    conn: self.0,
                    table,
                },
            )?;
        }
        map.end()
    }
}

struct BackupRows<'a> {
    conn: &'a Connection,
    table: &'static str,
}

impl Serialize for BackupRows<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut sequence = serializer.serialize_seq(None)?;
        if full_backup_table_is_entirely_local(self.table) {
            return sequence.end();
        }

        let mut statement = self
            .conn
            .prepare(&match self.table {
                "bambu_live_slot_feeders" => {
                    "SELECT * FROM bambu_live_slot_feeders WHERE held_at IS NOT NULL".to_owned()
                }
                table => format!("SELECT * FROM {table}"),
            })
            .map_err(S::Error::custom)?;
        let mut columns: Vec<(usize, String)> = statement
            .column_names()
            .enumerate()
            .filter(|(_, name)| is_portable_backup_column(self.table, name))
            .map(|(index, name)| (index, name.to_owned()))
            .collect();
        columns.sort_unstable_by(|a, b| a.1.cmp(&b.1));
        let mut rows = statement.query([]).map_err(S::Error::custom)?;
        while let Some(row) = rows.next().map_err(S::Error::custom)? {
            if self.table == "settings"
                && !row
                    .get_ref("key")
                    .map_err(S::Error::custom)?
                    .as_str()
                    .ok()
                    .is_some_and(is_portable_backup_setting_key)
            {
                continue;
            }
            sequence.serialize_element(&PortableRow {
                conn: self.conn,
                row,
                columns: &columns,
            })?;
        }
        sequence.end()
    }
}

struct PortableRow<'a> {
    conn: &'a Connection,
    row: &'a rusqlite::Row<'a>,
    columns: &'a [(usize, String)],
}

impl Serialize for PortableRow<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut object = serializer.serialize_map(Some(self.columns.len()))?;
        for (index, name) in self.columns {
            let value = self.row.get_ref(*index).map_err(S::Error::custom)?;
            if let rusqlite::types::ValueRef::Blob(bytes) = value
                && name == "picture"
            {
                object.serialize_entry(name, &STANDARD.encode(bytes))?;
            } else if name == "original"
                && let Ok(Some(stored)) = value.as_str_or_null()
            {
                let original = project_files::load(self.conn, stored).map_err(S::Error::custom)?;
                object.serialize_entry(name, &original)?;
            } else {
                object.serialize_entry(name, &sqlite_value_to_json(value))?;
            }
        }
        object.end()
    }
}

pub(crate) fn export_full_backup_content(conn: &Connection) -> InventoryResult<String> {
    let transaction = conn.unchecked_transaction()?;
    let exported_at = transaction.query_row("SELECT datetime('now')", [], |row| row.get(0))?;
    let content = serde_json::to_string_pretty(&Backup {
        app_version: APP_VERSION,
        exported_at,
        format: FORMAT,
        project_sha256: checksum(&transaction)?,
        schema_version: CURRENT_SCHEMA_VERSION,
        tables: BackupTables(&transaction),
    })
    .map_err(|error| InventoryError::Db(error.to_string()))?;
    transaction.commit()?;
    Ok(content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_backup_keeps_one_snapshot_when_a_writer_commits_between_tables() {
        let path = std::env::temp_dir().join(format!(
            "fm-export-wal-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let reader = Connection::open(&path).unwrap();
        reader.pragma_update(None, "journal_mode", "WAL").unwrap();
        crate::backend::database_schema_setup::migrate_structural_schema(
            &reader,
            include_str!("../database/schema.sql"),
            0,
        )
        .unwrap();
        reader
            .execute_batch(
                "INSERT INTO alerts (id,type,payload_json) VALUES ('alert','test','{}');
            INSERT INTO settings (key,value) VALUES ('theme_mode','light');",
            )
            .unwrap();
        let writer = Connection::open(&path).unwrap();
        reader
            .create_scalar_function(
                "commit_during_export",
                1,
                rusqlite::functions::FunctionFlags::SQLITE_UTF8,
                move |context| {
                    writer.execute(
                        "UPDATE settings SET value = 'dark' WHERE key = 'theme_mode'",
                        [],
                    )?;
                    context.get::<String>(0)
                },
            )
            .unwrap();
        reader.execute_batch("CREATE TEMP VIEW alerts AS
            SELECT commit_during_export(id) AS id, type, payload_json, created_at, resolved_at FROM main.alerts").unwrap();
        let content = export_full_backup_content(&reader).unwrap();
        let backup: serde_json::Value = serde_json::from_str(&content).unwrap();
        assert_eq!(backup["tables"]["alerts"][0]["id"], "alert");
        assert_eq!(backup["tables"]["settings"][0]["value"], "light");
        let current: String = reader
            .query_row(
                "SELECT value FROM settings WHERE key = 'theme_mode'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(current, "dark");
        drop(reader);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn failed_export_releases_the_read_transaction_and_can_retry() {
        let db = Connection::open_in_memory().unwrap();
        crate::backend::database_schema_setup::migrate_structural_schema(
            &db,
            include_str!("../database/schema.sql"),
            0,
        )
        .unwrap();
        db.execute_batch("ALTER TABLE settings RENAME TO unavailable_settings")
            .unwrap();
        assert!(export_full_backup_content(&db).is_err());
        assert!(db.is_autocommit());
        db.execute_batch("ALTER TABLE unavailable_settings RENAME TO settings")
            .unwrap();
        assert!(export_full_backup_content(&db).is_ok());
    }

    #[test]
    fn full_backup_skips_local_tables_without_querying_them() {
        let conn = Connection::open_in_memory().unwrap();
        for table in [
            "trusted_lan_pairings",
            "trusted_lan_paired_browsers",
            "sync_queue",
        ] {
            assert_eq!(
                serde_json::to_string(&BackupRows { conn: &conn, table }).unwrap(),
                "[]"
            );
        }
    }
}
