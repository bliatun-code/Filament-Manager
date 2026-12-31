use super::database_core::FilamentDatabase;
use super::database_locations::ensure_location as ensure_location_row;
use super::database_low_stock_policy::load_low_stock_policy;
use super::database_result::InventoryResult;
use super::database_spool_assignment::{
    spool_assigned_to_printer as spool_assigned_to_printer_row,
    spool_assigned_to_specific_printer as spool_assigned_to_specific_printer_row,
};
use super::database_spool_delete::{purge_spool_in_transaction, soft_delete_spool_in_transaction};
use super::database_spool_insert::insert_spool as insert_spool_row;
use super::database_spool_models::{SpoolRow, SpoolWithMasterRow};
use super::database_spool_queries::{
    get_spool_by_id as get_spool_by_id_row, get_spool_by_qr as get_spool_by_qr_row,
    get_spool_with_master_by_id as get_spool_with_master_by_id_row,
    list_all_spools_with_master as list_all_spools_with_master_rows,
    list_spools_with_master as list_spools_with_master_rows,
    list_spools_with_master_by_rfid as list_spools_with_master_by_rfid_rows,
};

impl FilamentDatabase {
    pub fn insert_spool(&self, spool: &SpoolRow) -> InventoryResult<()> {
        let insert = |conn: &rusqlite::Connection| {
            insert_spool_row(conn, spool)?;
            super::database_plate_usage::link_registered_spool(
                conn,
                &spool.id,
                spool.rfid_tag.as_deref(),
            )
        };
        if self.connection().is_autocommit() {
            self.with_inventory_transaction(insert)
        } else {
            insert(self.connection())
        }
    }

    pub fn get_spool_by_qr(&self, qr_code: &str) -> InventoryResult<Option<SpoolRow>> {
        get_spool_by_qr_row(self.connection(), qr_code)
    }

    pub fn get_spool_by_id(&self, spool_id: &str) -> InventoryResult<Option<SpoolRow>> {
        get_spool_by_id_row(self.connection(), spool_id)
    }

    pub fn get_spool_with_master_by_id(
        &self,
        spool_id: &str,
    ) -> InventoryResult<Option<SpoolWithMasterRow>> {
        let policy = load_low_stock_policy(self.connection())?;
        Ok(
            get_spool_with_master_by_id_row(self.connection(), spool_id)?.map(|mut row| {
                row.low_stock_threshold_g =
                    Some(policy.threshold_for_material(&row.master.material));
                row
            }),
        )
    }

    /// Positive consumption assigned to an individual roll by the library.
    pub fn spool_ids_with_recorded_consumption(
        &self,
    ) -> InventoryResult<std::collections::HashSet<String>> {
        let mut statement = self.connection().prepare(
            "SELECT spool_id FROM print_jobs WHERE spool_id IS NOT NULL AND material_used_g > 0
             UNION SELECT spool_id FROM printer_live_usage_session_spools WHERE used_g > 0 OR plate_added_mg > 0
             UNION SELECT spool_id FROM spool_loans WHERE consumed_grams > 0 AND returned_at IS NOT NULL"
        )?;
        let ids = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?;
        Ok(ids)
    }

    pub fn soft_delete_spool(&self, spool_id: &str) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| soft_delete_spool_in_transaction(conn, spool_id))
    }

    pub fn purge_spool(&self, spool_id: &str) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| purge_spool_in_transaction(conn, spool_id))
    }

    pub fn ensure_location(&self, name: &str) -> InventoryResult<String> {
        self.with_inventory_transaction(|conn| ensure_location_row(conn, name))
    }

    pub fn list_spools_with_master(
        &self,
        limit: i64,
        offset: i64,
    ) -> InventoryResult<Vec<SpoolWithMasterRow>> {
        let mut rows = list_spools_with_master_rows(self.connection(), limit, offset)?;
        apply_low_stock_thresholds(self.connection(), &mut rows)?;
        Ok(rows)
    }

    pub fn list_all_spools_with_master(&self) -> InventoryResult<Vec<SpoolWithMasterRow>> {
        let mut rows = list_all_spools_with_master_rows(self.connection())?;
        apply_low_stock_thresholds(self.connection(), &mut rows)?;
        Ok(rows)
    }

    pub fn list_spools_with_master_by_rfid(
        &self,
        rfid_tag: &str,
    ) -> InventoryResult<Vec<SpoolWithMasterRow>> {
        let mut rows = list_spools_with_master_by_rfid_rows(self.connection(), rfid_tag)?;
        apply_low_stock_thresholds(self.connection(), &mut rows)?;
        Ok(rows)
    }

    pub fn spool_assigned_to_printer(&self, spool_id: &str) -> InventoryResult<bool> {
        spool_assigned_to_printer_row(self.connection(), spool_id)
    }

    pub fn spool_assigned_to_specific_printer(
        &self,
        spool_id: &str,
        printer_id: &str,
    ) -> InventoryResult<bool> {
        spool_assigned_to_specific_printer_row(self.connection(), spool_id, printer_id)
    }
}

pub(crate) fn apply_low_stock_thresholds(
    connection: &rusqlite::Connection,
    rows: &mut [SpoolWithMasterRow],
) -> InventoryResult<()> {
    let policy = load_low_stock_policy(connection)?;
    for row in rows {
        row.low_stock_threshold_g = Some(policy.threshold_for_material(&row.master.material));
    }
    Ok(())
}
