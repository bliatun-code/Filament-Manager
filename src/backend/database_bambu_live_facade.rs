use rusqlite::{Transaction, TransactionBehavior};
use serde_json::Value;

use super::database_bambu_live_settings::{
    delete_bambu_live_integration as delete_bambu_live_integration_row,
    get_bambu_live_integration as get_bambu_live_integration_row,
    list_bambu_live_integrations as list_bambu_live_integration_rows,
    recover_bambu_live_connection_if_current as recover_bambu_live_connection_if_current_row,
    save_bambu_live_integration as save_bambu_live_integration_row,
    update_bambu_live_observation_if_current as update_bambu_live_observation_if_current_row,
};
use super::database_core::FilamentDatabase;
use super::database_printer_live_events::{
    insert_printer_live_event as insert_printer_live_event_row,
    insert_printer_live_event_unless_recent_duplicate as insert_printer_live_event_unless_recent_duplicate_row,
};
use super::database_printer_models::{
    BambuLiveIntegrationEntryRow, BambuLiveIntegrationRow, BambuLiveObservedStateRow,
    BambuLiveTlsIdentityRow,
};
use super::database_printer_queries::printer_exists as printer_exists_row;
use super::database_result::InventoryResult;

impl FilamentDatabase {
    pub fn can_unload_without_weighing(
        &self,
        printer_id: &str,
        slot_id: &str,
        spool_id: &str,
    ) -> InventoryResult<bool> {
        super::inventory_engine::can_unload_without_weighing(
            self.connection(),
            printer_id,
            slot_id,
            spool_id,
        )
    }

    pub fn stable_live_weight_rejection_count(
        &self,
        printer_id: &str,
        slot: &super::database_printer_models::PrinterAmsSlotRow,
    ) -> InventoryResult<Option<i64>> {
        super::database_printer_live_events::stable_live_weight_rejection_count(
            self.connection(),
            printer_id,
            slot,
        )
    }

    pub fn save_bambu_live_integration(
        &self,
        printer_id: &str,
        config: &BambuLiveIntegrationRow,
    ) -> InventoryResult<()> {
        self.save_bambu_live_integration_atomically(printer_id, config)
    }

    /// Saves one integration as a single SQLite transaction.
    ///
    /// Credential migration uses this variant so a failed revision update can
    /// never leave the plaintext scrub committed while the caller rolls back a
    /// newly-created platform credential.
    pub fn save_bambu_live_integration_atomically(
        &self,
        printer_id: &str,
        config: &BambuLiveIntegrationRow,
    ) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| {
            save_bambu_live_integration_row(conn, printer_id, config)
        })
    }

    /// Saves a live integration only while its owning printer still exists.
    ///
    /// The immediate transaction closes the gap between the existence check and
    /// the settings write, so a concurrent printer deletion cannot be followed
    /// by recreation of an orphan live-integration row.
    pub fn save_bambu_live_integration_for_existing_printer_atomically(
        &self,
        printer_id: &str,
        config: &BambuLiveIntegrationRow,
    ) -> InventoryResult<()> {
        let transaction =
            Transaction::new_unchecked(self.connection(), TransactionBehavior::Immediate)?;
        if !printer_exists_row(&transaction, printer_id.trim())? {
            return Err(super::database_result::InventoryError::NotFound);
        }
        save_bambu_live_integration_row(&transaction, printer_id, config)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn update_existing_printer_settings(
        &self,
        printer: &super::inventory_engine::CreatePrinterInput,
        live: Option<&BambuLiveIntegrationRow>,
    ) -> InventoryResult<bool> {
        let tx = Transaction::new_unchecked(self.connection(), TransactionBehavior::Immediate)?;
        let id = printer.id.trim();
        if !printer_exists_row(&tx, id)? {
            return Err(super::database_result::InventoryError::NotFound);
        }
        let placements_changed = super::database_printer_mutations::write_printer_layout(
            &tx,
            id,
            &printer.model,
            &printer.name,
            printer.ams_units,
            printer.slots_per_ams,
        )?;
        if let Some(config) = live {
            save_bambu_live_integration_row(&tx, id, config)?;
        }
        tx.commit()?;
        Ok(placements_changed)
    }

    pub fn delete_bambu_live_integration(&self, printer_id: &str) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| delete_bambu_live_integration_row(conn, printer_id))
    }

    pub fn get_bambu_live_integration(
        &self,
        printer_id: &str,
    ) -> InventoryResult<Option<BambuLiveIntegrationRow>> {
        get_bambu_live_integration_row(self.connection(), printer_id)
    }

    /// A live observation can arrive while the OS credential store is busy.
    /// Change only retry bookkeeping on the configuration that still owns it.
    pub fn finish_bambu_credential_cleanup(
        &self,
        printer_id: &str,
        expected: &BambuLiveIntegrationRow,
        remaining: Vec<String>,
    ) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| {
            let Some(mut current) = get_bambu_live_integration_row(conn, printer_id)? else {
                return Ok(());
            };
            if current.access_code_binding_id == expected.access_code_binding_id
                && current.access_code_stale_binding_ids == expected.access_code_stale_binding_ids
            {
                current.access_code_stale_binding_ids = remaining;
                save_bambu_live_integration_row(conn, printer_id, &current)?;
            }
            Ok(())
        })
    }

    pub fn list_bambu_live_integrations(
        &self,
    ) -> InventoryResult<Vec<BambuLiveIntegrationEntryRow>> {
        list_bambu_live_integration_rows(self.connection())
    }

    pub fn update_bambu_live_observation_if_current(
        &self,
        printer_id: &str,
        expected_config: &BambuLiveIntegrationRow,
        observed_state: Option<BambuLiveObservedStateRow>,
        last_error: Option<String>,
        observed_tls_identity: Option<&BambuLiveTlsIdentityRow>,
    ) -> InventoryResult<bool> {
        update_bambu_live_observation_if_current_row(
            self.connection(),
            printer_id,
            expected_config,
            observed_state,
            last_error,
            observed_tls_identity,
        )
    }

    pub fn bambu_live_connection_is_current(
        &self,
        printer_id: &str,
        expected: &BambuLiveIntegrationRow,
    ) -> InventoryResult<bool> {
        Ok(self
            .get_bambu_live_integration(printer_id)?
            .is_some_and(|current| {
                super::database_bambu_live_settings::same_poll_binding(expected, &current)
            }))
    }

    /// Updates a previously trusted printer endpoint only while the connection
    /// configuration that was checked on the network is still current.
    ///
    /// The caller is responsible for proving the new endpoint with the saved
    /// serial and SPKI pin before calling this method. Keeping the conditional
    /// write in SQLite prevents a slow discovery result from replacing a newer
    /// user edit or credential replacement.
    pub fn recover_bambu_live_connection_if_current(
        &self,
        printer_id: &str,
        expected_config: &BambuLiveIntegrationRow,
        recovered_host: &str,
        observed_tls_identity: &BambuLiveTlsIdentityRow,
    ) -> InventoryResult<bool> {
        recover_bambu_live_connection_if_current_row(
            self.connection(),
            printer_id,
            expected_config,
            recovered_host,
            observed_tls_identity,
        )
    }

    pub fn insert_printer_live_event(
        &self,
        printer_id: &str,
        event_type: &str,
        payload_json: &Value,
    ) -> InventoryResult<()> {
        insert_printer_live_event_row(self.connection(), printer_id, event_type, payload_json)
    }

    /// Limit unchanged RFID observations to one per hour, except for the
    /// first fresh reading after a print or an interruption in slot history.
    pub fn tray_rfid_observation_due(
        &self,
        printer: &str,
        slot_id: &str,
        at: i64,
    ) -> InventoryResult<bool> {
        // SQLite audit times are whole seconds. On a tie keep looking for a
        // reading strictly after FINISH instead of trusting a terminal frame.
        let mut stmt = self.connection().prepare_cached(
            "SELECT coalesce((
                SELECT event_type<>'LIVE_TRAY_RFID_OBSERVED'
                FROM printer_live_events WHERE printer_id=?1
                  AND created_at>=datetime(?3,'unixepoch','-1 hour')
                  AND (event_type IN ('LIVE_PRINT_FINISHED','LIVE_OFFLINE','LIVE_ONLINE')
                       OR (event_type IN ('LIVE_TRAY_RFID_OBSERVED','LIVE_TRAY_RFID_INVALIDATED')
                           AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.slot_id')=?2 END))
                ORDER BY created_at DESC, event_type IN ('LIVE_PRINT_FINISHED','LIVE_ONLINE') DESC, rowid DESC LIMIT 1
            ),1)",
        )?;
        Ok(stmt.query_row(rusqlite::params![printer, slot_id, at], |row| row.get(0))?)
    }

    pub fn insert_printer_live_event_unless_recent_duplicate(
        &self,
        printer_id: &str,
        event_type: &str,
        payload_json: &Value,
        dedupe_key: &str,
        dedupe_window_seconds: i64,
    ) -> InventoryResult<bool> {
        insert_printer_live_event_unless_recent_duplicate_row(
            self.connection(),
            printer_id,
            event_type,
            payload_json,
            dedupe_key,
            dedupe_window_seconds,
        )
    }
}
