pub use super::database_backup::BackupValidationStats;
use super::database_backup_export::export_full_backup_content;
use super::database_backup_import::PreparedFullBackup;
use super::database_core::FilamentDatabase;
use super::database_export::{
    export_inventory_spools_csv as export_inventory_spool_rows_csv,
    export_inventory_spools_json as export_inventory_spool_rows_json,
};
use super::database_import::{
    import_stats, prepare_data_import, ImportDataStats, PreparedDataImport, PreparedInventoryImport,
};
use super::database_inventory_import_apply::import_inventory_spools_rows as import_inventory_spool_rows;
use super::database_result::InventoryResult;

impl FilamentDatabase {
    pub fn export_spools_csv(&self) -> InventoryResult<String> {
        export_inventory_spool_rows_csv(self.connection())
    }

    pub fn export_spools_json(&self) -> InventoryResult<String> {
        export_inventory_spool_rows_json(self.connection())
    }

    pub fn export_full_backup_json(&self) -> InventoryResult<String> {
        export_full_backup_content(self.connection())
    }

    pub fn validate_full_backup_json(
        &self,
        content: &str,
    ) -> InventoryResult<BackupValidationStats> {
        Ok(PreparedFullBackup::from_json(content)?.stats())
    }

    pub fn import_full_backup_json(&self, content: &str) -> InventoryResult<()> {
        PreparedFullBackup::from_json(content)?.restore(self.connection())
    }

    pub fn import_data_content(&self, content: &str) -> InventoryResult<ImportDataStats> {
        match prepare_data_import(content)? {
            PreparedDataImport::FullBackup(backup) => self.restore_prepared_backup(backup),
            PreparedDataImport::Inventory(inventory) => self.import_prepared_inventory(inventory),
        }
    }

    pub fn restore_prepared_backup(
        &self,
        backup: PreparedFullBackup,
    ) -> InventoryResult<ImportDataStats> {
        let imported_count = backup.stats().total_rows;
        backup.restore(self.connection())?;
        Ok(ImportDataStats {
            detected_format: "FULL_BACKUP".into(),
            imported_count,
            created_count: 0,
            updated_count: 0,
        })
    }

    pub fn import_prepared_inventory(
        &self,
        inventory: PreparedInventoryImport,
    ) -> InventoryResult<ImportDataStats> {
        Ok(import_stats(
            inventory.format,
            import_inventory_spool_rows(self.connection(), &inventory.rows)?,
        ))
    }
}
