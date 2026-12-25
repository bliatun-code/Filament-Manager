use rusqlite::Connection;

use super::database_backup::{
    backup_stats, ensure_full_backup_is_safe_to_import,
    ensure_full_backup_purchase_metadata_types_are_valid, insert_portable_full_backup_rows,
    parse_full_backup_content, BackupValidationStats, ParsedFullBackup,
};
use super::database_backup_projects::{self as projects, ProjectCounts};
use super::database_borrowed_schema::ensure_borrowed_in_schema;
use super::database_library_sync_settings::{
    next_library_sync_target_generation, set_library_sync_target_generation,
};
use super::database_printer_schema::{
    ensure_printer_external_slot_schema, ensure_printer_slot_live_cache_schema,
    ensure_printer_slot_rfid_override_schema,
};
use super::database_result::{InventoryError, InventoryResult};
use super::database_schema::{
    ensure_database_quick_check, ensure_no_foreign_key_violations, ensure_supported_schema_version,
    CURRENT_SCHEMA_VERSION,
};
use super::database_spool_price_lock::backfill_historical_spool_price_locks_in_transaction;
use super::database_table_ops::delete_all_rows;
use super::database_tables::FULL_BACKUP_TABLES;
use super::database_trusted_lan_schema::ensure_trusted_lan_schema;

const SCHEMA_SQL: &str = include_str!("../database/schema.sql");

/// An immutable portable backup that has passed a complete isolated restore.
pub struct PreparedFullBackup(ParsedFullBackup, Option<ProjectCounts>);

impl PreparedFullBackup {
    pub fn from_json(content: &str) -> InventoryResult<Self> {
        Self::prepare(parse_full_backup_content(content)?)
    }

    pub(crate) fn prepare(parsed: ParsedFullBackup) -> InventoryResult<Self> {
        ensure_full_backup_is_safe_to_import(&parsed)?;
        ensure_full_backup_purchase_metadata_types_are_valid(&parsed)?;
        let scratch = Connection::open_in_memory()?;
        super::database_schema_setup::migrate_structural_schema(&scratch, SCHEMA_SQL, 0)?;
        replace_portable_library(&scratch, &parsed, "Full backup preflight")?;
        let counts = if let Some(expected) = parsed.project_sha256.as_ref() {
            if &projects::checksum(&scratch)? != expected {
                return Err(projects::invalid());
            }
            Some(projects::validate(&scratch)?)
        } else {
            if projects::has_data(&scratch)? {
                return Err(projects::invalid());
            }
            None
        };
        Ok(Self(parsed, counts))
    }

    /// Only a v2 backup from the selected library may be served from its history.
    pub fn belongs_to_library(&self, library: &str) -> bool {
        self.1.is_some()
            && self
                .0
                .tables
                .get("settings")
                .into_iter()
                .flatten()
                .any(|r| {
                    r.get("key").and_then(serde_json::Value::as_str)
                        == Some("library_sync_library_id")
                        && r.get("value").and_then(serde_json::Value::as_str) == Some(library)
                })
    }

    /// Preview missing projects, or restore one without replacing an existing project.
    /// Library-wide preferences, inventory and printer records are never merged.
    pub fn recover_project(
        &self,
        db: &super::database_core::FilamentDatabase,
        selected: Option<&str>,
    ) -> InventoryResult<std::collections::BTreeMap<String, String>> {
        use super::database_project_library::{ProjectPatch, ProjectRequest};
        use rusqlite::OptionalExtension;
        use serde_json::Value;
        let library = db.get_library_sync_library_id()?;
        if !self.belongs_to_library(&library) {
            return Err(projects::invalid());
        }
        let mut available = std::collections::BTreeMap::new();
        for row in &self.0.tables["project_library"] {
            if row["deleted"].as_i64() != Some(0) {
                continue;
            }
            let Some(model) = row["model"].as_str() else {
                continue;
            };
            let id = row["id"].as_str().ok_or_else(projects::invalid)?;
            let current = db
                .connection()
                .query_row(
                    "SELECT revision,deleted AND model IS NULL FROM project_library WHERE id=?1",
                    [id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
                )
                .optional()?;
            if matches!(current, Some((_, false))) {
                continue;
            }
            if Some(id) == selected {
                let patch = ProjectPatch {
                    id: id.into(),
                    expected: current.map_or(0, |r| r.0),
                    model: Some(model.into()),
                    preferences: row["preferences"]
                        .as_str()
                        .map(serde_json::from_str)
                        .transpose()
                        .map_err(|_| projects::invalid())?,
                    album: row["album"].as_str().map(str::to_owned),
                    original: row["original"].as_str().map(str::to_owned),
                    usage_slice: row["usage_slice"]
                        .as_str()
                        .map(serde_json::from_str)
                        .transpose()
                        .map_err(|_| projects::invalid())?,
                    ..Default::default()
                };
                db.project_library(&ProjectRequest::Save {
                    entries: vec![patch],
                })?;
                return Ok(std::collections::BTreeMap::new());
            }
            let data: Value = serde_json::from_str(model).map_err(|_| projects::invalid())?;
            available.insert(
                id.to_owned(),
                data["project"]["filename"]
                    .as_str()
                    .ok_or_else(projects::invalid)?
                    .into(),
            );
        }
        if selected.is_some() {
            return Err(projects::invalid());
        }
        Ok(available)
    }

    pub fn stats(&self) -> BackupValidationStats {
        let mut stats = backup_stats(&self.0);
        stats.project_counts = self.1.clone();
        stats
    }

    pub(crate) fn restore(self, conn: &Connection) -> InventoryResult<()> {
        replace_portable_library(conn, &self.0, "Full backup import")
    }
}

fn replace_portable_library(
    conn: &Connection,
    parsed: &ParsedFullBackup,
    operation: &str,
) -> InventoryResult<()> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    let version = ensure_supported_schema_version(&tx)?;
    if version != CURRENT_SCHEMA_VERSION {
        return Err(InventoryError::Db(format!(
            "{operation} requires a migrated destination at schema {CURRENT_SCHEMA_VERSION}, found {version}"
        )));
    }
    tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
    let next_generation = next_library_sync_target_generation(&tx)?;
    // An old export cannot replace or silently mix an unrelated project library.
    if parsed.project_sha256.is_none() && projects::has_data(&tx)? {
        return Err(InventoryError::InvalidOperation {
            code: "document.legacy_backup_project_conflict",
            message: "Legacy backup cannot replace project data or enabled print history".into(),
        });
    }
    delete_all_rows(&tx, &FULL_BACKUP_TABLES)?;
    delete_all_rows(&tx, &["catalog_refresh_jobs"])?;
    // Pending retries can outlive a restore. Preserve installation-local receipts.
    insert_portable_full_backup_rows(&tx, parsed)?;
    set_library_sync_target_generation(&tx, next_generation)?;
    ensure_post_import_schema(&tx)?;
    backfill_historical_spool_price_locks_in_transaction(&tx, "FULL_BACKUP_RESTORE")?;
    ensure_no_foreign_key_violations(&tx, operation)?;
    ensure_database_quick_check(&tx)?;
    tx.commit()?;
    Ok(())
}

fn ensure_post_import_schema(conn: &Connection) -> InventoryResult<()> {
    ensure_borrowed_in_schema(conn)?;
    ensure_printer_external_slot_schema(conn)?;
    ensure_printer_slot_rfid_override_schema(conn)?;
    ensure_printer_slot_live_cache_schema(conn)?;
    ensure_trusted_lan_schema(conn)?;
    conn.execute(
        "UPDATE inventory_locations
         SET created_at = COALESCE(created_at, datetime('now')),
             updated_at = COALESCE(updated_at, created_at, datetime('now'))
         WHERE created_at IS NULL OR updated_at IS NULL",
        [],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;
    use serde_json::json;

    use super::PreparedFullBackup;
    use crate::backend::database_backup_export::export_full_backup_content;
    use crate::backend::database_schema_setup::apply_schema_migrations;

    const SCHEMA_SQL: &str = include_str!("../database/schema.sql");

    fn empty_backup() -> serde_json::Value {
        let tables: serde_json::Map<_, _> = crate::backend::database_tables::FULL_BACKUP_TABLES
            .iter()
            .map(|name| (name.to_string(), json!([])))
            .collect();
        json!({"format": "filament-manager-backup-v1", "schema_version": 1, "tables": tables})
    }

    #[test]
    fn portable_backup_preserves_spool_remainders_and_older_backups_default_to_zero() {
        let source = Connection::open_in_memory().unwrap();
        apply_schema_migrations(&source, SCHEMA_SQL).unwrap();
        source.execute_batch(
            "INSERT INTO filament_master_list (id,material,filament_name,color_name)
             VALUES ('master','PLA','Test','White');
             INSERT INTO filament_spools (id,master_id,status,remaining_g,plate_rounding_remainder_mg)
             VALUES ('roll','master','IN_STOCK',731,-217);",
        ).unwrap();
        let mut backup: serde_json::Value =
            serde_json::from_str(&export_full_backup_content(&source).unwrap()).unwrap();
        let dest = Connection::open_in_memory().unwrap();
        apply_schema_migrations(&dest, SCHEMA_SQL).unwrap();
        let restore = |data: &serde_json::Value| {
            PreparedFullBackup::from_json(&data.to_string())?.restore(&dest)
        };
        let spool = || {
            dest.query_row(
            "SELECT remaining_g, plate_rounding_remainder_mg FROM filament_spools WHERE id='roll'",
            [], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        ).unwrap()
        };
        restore(&backup).unwrap();
        assert_eq!(spool(), (731, -217));

        backup["tables"]["filament_spools"][0]["plate_rounding_remainder_mg"] = json!(0.5);
        assert!(restore(&backup).is_err());
        assert_eq!(spool(), (731, -217));

        backup["schema_version"] = json!(12);
        backup["tables"]["filament_spools"][0]
            .as_object_mut()
            .unwrap()
            .remove("plate_rounding_remainder_mg");
        restore(&backup).unwrap();
        assert_eq!(spool(), (731, 0));
    }

    #[test]
    fn backup_preflight_requires_complete_versioned_exports_and_addressable_rows() {
        let mut truncated = empty_backup();
        truncated["tables"]
            .as_object_mut()
            .unwrap()
            .remove("printer_live_events");
        assert!(PreparedFullBackup::from_json(&truncated.to_string())
            .err()
            .unwrap()
            .to_string()
            .contains("printer_live_events"));
        truncated.as_object_mut().unwrap().remove("schema_version");
        let legacy = PreparedFullBackup::from_json(&truncated.to_string()).unwrap();
        assert_eq!(legacy.stats().missing_tables, ["printer_live_events"]);

        let mut prior = empty_backup();
        prior["schema_version"] = json!(9);
        prior["tables"]
            .as_object_mut()
            .unwrap()
            .remove("bambu_live_slot_feeders");
        assert!(PreparedFullBackup::from_json(&prior.to_string()).is_ok());
        prior["schema_version"] = json!(10);
        assert!(PreparedFullBackup::from_json(&prior.to_string())
            .err()
            .unwrap()
            .to_string()
            .contains("bambu_live_slot_feeders"));

        for (table, field, row) in [
            ("printers", "id", json!({"model":"P1S","name":"Test"})),
            ("settings", "key", json!({"value":"dark"})),
        ] {
            for value in [None, Some(json!(null)), Some(json!("  ")), Some(json!(1))] {
                let mut input = empty_backup();
                let mut row = row.clone();
                if let Some(value) = value {
                    row[field] = value;
                }
                input["tables"][table] = json!([row]);
                let error = PreparedFullBackup::from_json(&input.to_string())
                    .err()
                    .unwrap();
                assert!(matches!(
                    error,
                    crate::backend::database_result::InventoryError::InvalidOperation {
                        code: "document.backup_invalid",
                        ..
                    }
                ));
            }
        }
    }

    #[test]
    fn backup_preflight_exercises_legacy_slot_repair_before_destination_restore() {
        let mut backup = empty_backup();
        backup["tables"]["printers"] = json!([{"id":"p","model":"P1S","name":"Printer"}]);
        backup["tables"]["ams_units"] = json!([{"id":"internal","printer_id":"p"}]);
        // All foreign keys resolve, but repair also needs this ID for the external slot.
        backup["tables"]["ams_slots"] =
            json!([{"id":"p_ext_slot_1","ams_id":"internal","slot_index":1}]);
        let error = PreparedFullBackup::from_json(&backup.to_string())
            .err()
            .unwrap();
        assert!(error
            .to_string()
            .contains("UNIQUE constraint failed: ams_slots.id"));
        backup["tables"]["ams_slots"][0]["id"] = json!("internal_slot_1");
        let prepared = PreparedFullBackup::from_json(&backup.to_string()).unwrap();
        let destination = Connection::open_in_memory().unwrap();
        apply_schema_migrations(&destination, SCHEMA_SQL).unwrap();
        prepared.restore(&destination).unwrap();
        let restored: (String, i64) = destination
            .query_row(
                "SELECT s.ams_id, length(v.version) FROM ams_slots s
             JOIN printer_trust_versions v ON v.printer_id = 'p' WHERE s.id = 'p_ext_slot_1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(restored, ("p_ext".into(), 16));
    }

    #[test]
    fn prepared_backup_requires_a_migrated_destination_before_replacing_rows() {
        let destination = Connection::open_in_memory().unwrap();
        destination.execute_batch(SCHEMA_SQL).unwrap();
        destination
            .execute_batch("INSERT INTO settings (key, value) VALUES ('theme_mode', 'dark')")
            .unwrap();
        let prepared = PreparedFullBackup::from_json(&empty_backup().to_string()).unwrap();
        let error = prepared.restore(&destination).unwrap_err();
        assert!(error
            .to_string()
            .contains("requires a migrated destination"));
        let value: String = destination
            .query_row(
                "SELECT value FROM settings WHERE key = 'theme_mode'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, "dark");
        assert!(destination.is_autocommit());
    }

    #[test]
    fn reset_and_restore_advance_the_destination_generation_only_on_commit() {
        let conn = Connection::open_in_memory().unwrap();
        apply_schema_migrations(&conn, SCHEMA_SQL).unwrap();
        let mut input = empty_backup();
        input["tables"]["settings"] = json!([
            {"key":"library_sync_target_generation","value":"999"},
            {"key":"theme_mode","value":"light"}
        ]);
        let restore = || {
            PreparedFullBackup::from_json(&input.to_string())
                .unwrap()
                .restore(&conn)
        };
        let generation = || {
            crate::backend::database_settings::get_setting(&conn, "library_sync_target_generation")
                .unwrap()
                .unwrap()
        };
        conn.execute_batch("INSERT INTO settings(key,value) VALUES ('library_sync_target_generation','17'),('theme_mode','dark');
            CREATE TRIGGER fail_restore BEFORE INSERT ON settings WHEN NEW.value='light'
            BEGIN SELECT RAISE(ABORT,'injected failure'); END;").unwrap();
        assert!(restore().is_err());
        assert_eq!(generation(), "17");
        conn.execute_batch("DROP TRIGGER fail_restore").unwrap();
        restore().unwrap();
        assert_eq!(generation(), "18");
        crate::backend::database_reset::reset_app_state_data(&conn).unwrap();
        assert_eq!(generation(), "19");
        restore().unwrap();
        assert_eq!(generation(), "20");
        let exported = export_full_backup_content(&conn).unwrap();
        assert!(!exported.contains("library_sync_target_generation"));
    }

    #[test]
    fn legacy_full_restore_locks_historical_spools_with_audit_before_commit() {
        let source = Connection::open_in_memory().expect("open source database");
        apply_schema_migrations(&source, SCHEMA_SQL).expect("apply source schema");
        source
            .execute_batch(
                "INSERT INTO filament_master_list (
                    id, material, filament_name, color_name, default_weight, vendor
                 ) VALUES ('legacy-history-master', 'PLA', 'Basic', 'Black', 1000, 'Generic');
                 INSERT INTO filament_spools (
                    id, master_id, status, ownership_type, purchase_price_batch_locked
                 ) VALUES
                    ('legacy-empty-restore', 'legacy-history-master', 'EMPTY', 'OWNED', 0),
                    ('legacy-archived-restore', 'legacy-history-master', 'ARCHIVED', 'OWNED', 0);",
            )
            .expect("seed legacy historical rows");

        let mut backup: serde_json::Value =
            serde_json::from_str(&export_full_backup_content(&source).expect("export full backup"))
                .expect("parse exported backup");
        backup["schema_version"] = json!(3);
        for spool in backup["tables"]["filament_spools"]
            .as_array_mut()
            .expect("backup spool rows")
        {
            let spool = spool.as_object_mut().expect("backup spool object");
            spool.remove("purchase_price_batch_locked");
            spool.remove("purchase_price_source");
        }

        let restored = Connection::open_in_memory().expect("open restore database");
        apply_schema_migrations(&restored, SCHEMA_SQL).expect("apply restore schema");
        PreparedFullBackup::from_json(&backup.to_string())
            .unwrap()
            .restore(&restored)
            .expect("restore legacy backup");

        let locked: i64 = restored
            .query_row(
                "SELECT SUM(purchase_price_batch_locked = 1)
                 FROM filament_spools
                 WHERE id IN ('legacy-empty-restore', 'legacy-archived-restore')",
                [],
                |row| row.get(0),
            )
            .expect("read restored price locks");
        assert_eq!(locked, 2);

        let audit: (i64, i64) = restored
            .query_row(
                "SELECT
                    COUNT(*),
                    SUM(json_extract(payload_json, '$.source') = 'FULL_BACKUP_RESTORE')
                 FROM spool_history_events
                 WHERE event_type = 'PURCHASE_PRICE_BATCH_LOCK_UPDATED'
                   AND spool_id IN ('legacy-empty-restore', 'legacy-archived-restore')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read restore audit events");
        assert_eq!(audit, (2, 2));
    }
}
