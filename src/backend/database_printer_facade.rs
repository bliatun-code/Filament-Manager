use super::database_core::FilamentDatabase;
use super::database_print_jobs::insert_print_job as insert_print_job_row;
use super::database_printer_models::{PrinterOverviewRow, PrinterRow};
use super::database_printer_mutations::{
    delete_printer as delete_printer_row, upsert_printer_with_ams as upsert_printer_with_ams_row,
};
use super::database_printer_queries::{
    get_printer_overview as get_printer_overview_row,
    list_printer_overview as list_printer_overview_rows, list_printers as list_printer_rows,
    printer_exists as printer_exists_row,
};
use super::database_printer_slot_assignment::assign_spool_to_ams_slot as assign_spool_to_ams_slot_row;
use super::database_printer_usage_sessions::{
    correct_live_usage_for_observed_weight_increase as correct_live_usage_for_observed_weight_increase_row,
    finish_live_usage_session as finish_live_usage_session_row, last_closed_print_at_if_idle,
    live_usage_session_has_spool_usage as live_usage_session_has_spool_usage_row,
    live_usage_session_is_active as live_usage_session_is_active_row,
    live_usage_session_recently_completed_successfully as live_usage_session_recently_completed_successfully_row,
    live_usage_session_spool_used_g as live_usage_session_spool_used_g_row,
    record_live_usage_delta as record_live_usage_delta_row,
    record_recent_completed_live_usage_delta as record_recent_completed_live_usage_delta_row,
    touch_live_usage_session as touch_live_usage_session_row, LiveUsageDeltaInput,
    LiveUsageDeltaResult, LiveUsageObservedWeightCorrectionInput,
    LiveUsageObservedWeightCorrectionResult, LiveUsageRecentCompletedDeltaInput,
    LiveUsageRecentCompletedSessionInput, LiveUsageSessionInput,
};
use super::database_result::InventoryResult;

#[path = "database_studio_slot.rs"]
mod studio_slot;
pub use studio_slot::StudioSlotChange;

#[derive(Clone, Copy)]
pub enum ObservedSlotEvidence<'a> {
    ActiveRun(&'a str),
    IdleProfile(&'a str),
}

/// Read-only identity of the last successful execution, including its verified
/// archive when available. The native preview cache is outside library backups.
pub struct CompletedPrintPreview {
    pub id: String,
    pub name: Option<String>,
    pub subtask_id: Option<String>,
    pub file: Option<String>,
    pub sha256: Option<String>,
    pub plate: Option<i64>,
    pub layers: Option<i64>,
    pub started: Option<i64>,
}

/// Display data only. Never replay this as fresh printer or feeder evidence.
pub struct RunningPrintPlate {
    pub file: String,
    pub inferred: bool,
    pub sha256: String,
    pub plate: i64,
    pub layers: Option<i64>,
    pub grams: f64,
}

impl FilamentDatabase {
    pub fn running_print_plate(
        &self,
        input: LiveUsageSessionInput<'_>,
        witness: super::database_printer_usage_sessions::LiveExecutionWitness<'_>,
    ) -> InventoryResult<Option<RunningPrintPlate>> {
        use super::bambu_print_plate::{member_index, task_archive_name, valid_file_name};
        use rusqlite::{params, OptionalExtension};
        let (Some(at), Some(name)) = (input.observed_at, input.job_name.filter(|n| !n.is_empty()))
        else {
            return Ok(None);
        };
        let printer = input.printer_id;
        let Some(run) = self.current_live_execution(input, witness)? else {
            return Ok(None);
        };
        let row = self.connection().query_row(
            "SELECT json_extract(plate_evidence_json, '$.execution.file'),
                    json_extract(plate_evidence_json, '$.plan.sha256'),
                    json_extract(plate_evidence_json, '$.plan.plate'),
                    json_extract(plate_evidence_json, '$.execution.layers'),
                    json_extract(plate_evidence_json, '$.plan.total_mg') / 1000.0
               FROM printer_live_usage_sessions
              WHERE printer_id=?1 AND id=?2 AND job_name=?3 AND status='RUNNING' AND finished_at IS NULL
                AND unixepoch(?4)-unixepoch(last_seen_at) BETWEEN 0 AND 180
                AND NOT coalesce(json_extract(plate_evidence_json, '$.conflict'),0)
                AND length(json_extract(plate_evidence_json, '$.plan.sha256')) > 0
                AND json_extract(plate_evidence_json, '$.plan.total_mg') > 0
                AND json_extract(plate_evidence_json, '$.execution.file') IS NOT NULL
                AND coalesce(json_extract(plate_evidence_json, '$.execution.plate')
                          = json_extract(plate_evidence_json, '$.plan.plate'),1)",
            params![printer,run.id,name,at], |r| Ok(RunningPrintPlate {
                file: r.get(0)?, inferred: false, sha256: r.get(1)?, plate: r.get(2)?, layers: r.get(3)?, grams: r.get(4)?,
            }),
        ).optional()?;
        let Some(mut row) = row else { return Ok(None) };
        if witness.file_name.is_some_and(|f| f != row.file)
            || witness.plate.is_some_and(|p| p != row.plate)
            || witness
                .total_layers
                .zip(row.layers)
                .is_some_and(|(a, b)| a != b)
        {
            return Ok(None);
        }
        if member_index(&row.file) == Some(row.plate) {
            let Some(archive) = task_archive_name(name) else {
                return Ok(None);
            };
            row.file = archive;
            row.inferred = true;
        }
        Ok(valid_file_name(&row.file).then_some(row))
    }

    pub fn latest_completed_print_preview(
        &self,
        printer: &str,
    ) -> InventoryResult<Option<CompletedPrintPreview>> {
        use super::database_printer_usage_sessions::execution_base_key;
        use rusqlite::OptionalExtension;
        Ok(self.connection().query_row(
            "SELECT id, job_name, json_extract(plate_evidence_json, '$.execution.file'),
                    CASE WHEN NOT coalesce(json_extract(plate_evidence_json,'$.conflict'),0)
                         THEN json_extract(plate_evidence_json, '$.plan.sha256') END,
                    json_extract(plate_evidence_json, '$.plan.plate'),
                    json_extract(plate_evidence_json, '$.start_time'),
                    json_extract(plate_evidence_json, '$.execution.layers'), session_key
               FROM printer_live_usage_sessions
              WHERE printer_id = ?1 AND status = 'COMPLETED' AND success = 1 AND finished_at IS NOT NULL
              ORDER BY julianday(finished_at) DESC, rowid DESC LIMIT 1",
            [printer], |r| Ok(CompletedPrintPreview {
                id: r.get(0)?, name: r.get(1)?, file: r.get(2)?,
                subtask_id: execution_base_key(&r.get::<_, String>(7)?)
                    .strip_prefix("subtask:").map(str::to_owned),
                sha256: r.get(3)?, plate: r.get(4)?, started: r.get(5)?, layers: r.get(6)?
            })
        ).optional()?)
    }

    pub fn count_printers(&self) -> InventoryResult<i64> {
        Ok(self
            .connection()
            .query_row("SELECT COUNT(*) FROM printers", [], |row| row.get(0))?)
    }

    pub fn list_printers(&self) -> InventoryResult<Vec<PrinterRow>> {
        list_printer_rows(self.connection())
    }

    pub fn printer_exists(&self, printer_id: &str) -> InventoryResult<bool> {
        printer_exists_row(self.connection(), printer_id)
    }

    pub fn printer_trust_version(&self, printer_id: &str) -> InventoryResult<Vec<u8>> {
        use rusqlite::OptionalExtension;
        self.connection()
            .query_row(
                "SELECT version FROM printer_trust_versions WHERE printer_id = ?1",
                [printer_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(super::database_result::InventoryError::NotFound)
    }

    pub fn upsert_printer_with_ams(
        &self,
        printer_id: &str,
        model: &str,
        name: &str,
        ams_units: i64,
        slots_per_unit: i64,
    ) -> InventoryResult<()> {
        upsert_printer_with_ams_row(
            self.connection(),
            printer_id,
            model,
            name,
            Some(ams_units),
            Some(slots_per_unit),
        )
        .map(|_| ())
    }

    pub fn delete_printer(&self, printer_id: &str) -> InventoryResult<()> {
        delete_printer_row(self.connection(), printer_id)
    }

    pub fn list_printer_overview(&self) -> InventoryResult<Vec<PrinterOverviewRow>> {
        self.with_read_transaction(|db| list_printer_overview_rows(db.connection()))
    }

    pub fn get_printer_overview(
        &self,
        printer_id: &str,
    ) -> InventoryResult<Option<PrinterOverviewRow>> {
        self.with_read_transaction(|db| get_printer_overview_row(db.connection(), printer_id))
    }

    pub fn assign_spool_to_ams_slot(
        &self,
        printer_id: &str,
        slot_id: &str,
        spool_id: Option<&str>,
        rfid_override_tray_uuid: Option<&str>,
        rfid_override_color_hex: Option<&str>,
        clear_live_cache_before_next_refresh: bool,
    ) -> InventoryResult<()> {
        assign_spool_to_ams_slot_row(
            self.connection(),
            printer_id,
            slot_id,
            spool_id,
            rfid_override_tray_uuid,
            rfid_override_color_hex,
            clear_live_cache_before_next_refresh,
        )
    }

    /// An empty filament path can also mean a runout with the reel still in place.
    /// Check its recorded weight, assignment and any confirmed refill together.
    pub fn clear_observed_printer_slot(
        &self,
        printer_id: &str,
        slot_id: &str,
        expected_spool_id: &str,
        empty_signal: bool,
        release_hold_at: Option<&str>,
        event: &serde_json::Value,
    ) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| {
            let can_clear = super::database_bambu_live_feeders::observed_slot_can_change(
                conn,
                printer_id,
                slot_id,
                Some(expected_spool_id),
                empty_signal,
                release_hold_at,
            )?;
            if can_clear {
                super::database_printer_slot_assignment::assign_spool_to_ams_slot_in_transaction(
                    conn, printer_id, slot_id, None, None, None, false,
                )?;
                self.insert_printer_live_event(printer_id, "LIVE_AUTO_SLOT_EMPTIED", event)?;
            }
            Ok(())
        })
    }

    /// Recheck the candidate and expected assignment under the same write lock. Replacing
    /// an occupied slot requires evidence later than the existing assignment.
    pub fn assign_observed_spool(
        &self,
        printer_id: &str,
        slot_id: &str,
        untagged_metadata: bool,
        replacement: Option<(&str, ObservedSlotEvidence<'_>)>,
        select: impl FnOnce(
            &Self,
            &super::database_printer_models::PrinterAmsSlotRow,
        ) -> InventoryResult<Option<String>>,
    ) -> InventoryResult<Option<String>> {
        self.with_inventory_transaction(|conn| {
            let overview = self.get_printer_overview(printer_id)?;
            let Some(slot) = overview.as_ref().and_then(|row| row.slots.iter().find(|slot| slot.slot_id == slot_id)) else {
                return Ok(None);
            };
            let expected_assignment = replacement.map(|(previous, _)| previous);
            if slot.spool_id.as_deref() != expected_assignment {
                return Ok(None);
            }
            if let Some((previous, evidence)) = replacement {
                let predates_evidence: bool = match evidence {
                    ObservedSlotEvidence::ActiveRun(run) => conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM ams_slots s JOIN printer_live_usage_sessions j ON j.id = ?3
                           WHERE s.id = ?1 AND j.printer_id = ?2 AND j.status = 'RUNNING' AND j.finished_at IS NULL
                             AND unixepoch(s.last_seen_at) < unixepoch(j.started_at))",
                        [slot_id, printer_id, run], |row| row.get(0),
                    )?,
                    ObservedSlotEvidence::IdleProfile(_) if super::inventory_domain::OwnershipType::from_raw(slot.spool_ownership_type.as_deref())
                            == super::inventory_domain::OwnershipType::BorrowedIn
                        || super::database_loan_queries::spool_is_outbound_loan_locked(conn,previous)? => return Ok(None),
                    ObservedSlotEvidence::IdleProfile(at) => conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM ams_slots s
                           WHERE s.id = ?1 AND unixepoch(s.last_seen_at) < unixepoch(?3)
                             AND NOT EXISTS (SELECT 1 FROM printer_live_usage_sessions j
                                WHERE j.printer_id = ?2 AND j.finished_at IS NULL))",
                        [slot_id, printer_id, at], |row| row.get(0),
                    )?,
                };
                if !untagged_metadata || !predates_evidence
                    || !super::database_bambu_live_feeders::observed_slot_can_change(
                        conn, printer_id, slot_id, Some(previous), false, None,
                    )? {
                    return Ok(None);
                }
            }
            let Some(spool_id) = select(self, slot)? else { return Ok(None); };
            let Some(row) = self.get_spool_with_master_by_id(&spool_id)? else { return Ok(None); };
            let status = super::inventory_domain::SpoolStatus::from_raw(Some(&row.spool.status));
            if matches!(replacement, Some((_,ObservedSlotEvidence::IdleProfile(_))))
                && super::inventory_domain::OwnershipType::from_raw(Some(&row.spool.ownership_type))
                    == super::inventory_domain::OwnershipType::BorrowedIn { return Ok(None); }
            if status != super::inventory_domain::SpoolStatus::InStock {
                return Ok(None);
            }
            let assigned: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM ams_slots WHERE spool_id = ?1)", [&spool_id], |row| row.get(0),
            )?;
            if assigned {
                return Ok(None);
            }
            super::database_printer_slot_assignment::assign_spool_to_ams_slot_in_transaction(
                conn, printer_id, slot_id, Some(&spool_id), None, None, false,
            )?;
            if untagged_metadata && row.spool.rfid_tag.as_deref().is_none_or(|tag| tag.trim().is_empty()) {
                conn.execute(
                    "INSERT INTO bambu_estimated_slot_assignments(slot_id, spool_id) VALUES (?1, ?2)",
                    [slot_id, &spool_id],
                )?;
            }
            let reason = match (replacement, untagged_metadata) {
                (Some((_,ObservedSlotEvidence::ActiveRun(_))), _) => "active_plate_and_tray_replaced_stale_assignment",
                (Some((_,ObservedSlotEvidence::IdleProfile(_))), _) => "idle_profile_and_tray_replaced_stale_assignment",
                (None, true) => "ranked_inventory_candidate",
                (None, false) => "single_inventory_candidate",
            };
            self.insert_printer_live_event(printer_id, "LIVE_AUTO_SLOT_METADATA_MATCHED", &serde_json::json!({
                "slot_id": slot_id, "spool_id": spool_id, "previous_spool_id": expected_assignment,
                "reason": reason, "weight_preserved": true,
            }))?;
            Ok(Some(spool_id))
        })
    }

    pub fn invalidate_estimated_slot_assignment(
        &self,
        printer_id: &str,
        slot_id: &str,
        spool_id: &str,
        observed_at: &str,
    ) -> InventoryResult<()> {
        self.connection().execute(
            "DELETE FROM bambu_estimated_slot_assignments
             WHERE slot_id = ?2 AND spool_id = ?3 AND unixepoch(?4) >= unixepoch(estimated_at)
               AND EXISTS (SELECT 1 FROM ams_slots s JOIN ams_units u ON u.id = s.ams_id
                           WHERE s.id = ?2 AND u.printer_id = ?1 AND s.spool_id = ?3)",
            [printer_id, slot_id, spool_id, observed_at],
        )?;
        Ok(())
    }

    pub fn insert_print_job(
        &self,
        printer_id: &str,
        spool_id: &str,
        job_name: Option<&str>,
        material_used_g: i64,
        success: bool,
    ) -> InventoryResult<String> {
        insert_print_job_row(
            self.connection(),
            printer_id,
            spool_id,
            job_name,
            material_used_g,
            success,
        )
    }

    pub fn record_live_usage_delta(
        &self,
        input: LiveUsageDeltaInput<'_>,
    ) -> InventoryResult<LiveUsageDeltaResult> {
        record_live_usage_delta_row(self.connection(), input)
    }

    pub fn record_recent_completed_live_usage_delta(
        &self,
        input: LiveUsageRecentCompletedDeltaInput<'_>,
    ) -> InventoryResult<Option<LiveUsageDeltaResult>> {
        record_recent_completed_live_usage_delta_row(self.connection(), input)
    }

    pub fn touch_live_usage_session(
        &self,
        input: LiveUsageSessionInput<'_>,
    ) -> InventoryResult<String> {
        touch_live_usage_session_row(self.connection(), input)
    }

    pub fn finish_live_usage_session(
        &self,
        printer_id: &str,
        session_key: &str,
        observed_at: Option<&str>,
        success: bool,
    ) -> InventoryResult<()> {
        finish_live_usage_session_row(
            self.connection(),
            printer_id,
            session_key,
            observed_at,
            success,
        )
    }

    pub fn last_closed_print_at_if_idle(
        &self,
        printer_id: &str,
    ) -> InventoryResult<Option<String>> {
        last_closed_print_at_if_idle(self.connection(), printer_id)
    }

    pub fn live_usage_session_is_active(
        &self,
        printer_id: &str,
        session_key: &str,
    ) -> InventoryResult<bool> {
        live_usage_session_is_active_row(self.connection(), printer_id, session_key)
    }

    pub fn live_usage_session_has_spool_usage(
        &self,
        printer_id: &str,
        session_key: &str,
        spool_id: &str,
    ) -> InventoryResult<bool> {
        live_usage_session_has_spool_usage_row(self.connection(), printer_id, session_key, spool_id)
    }

    pub fn live_usage_session_spool_used_g(
        &self,
        printer_id: &str,
        session_key: &str,
        spool_id: &str,
    ) -> InventoryResult<Option<i64>> {
        live_usage_session_spool_used_g_row(self.connection(), printer_id, session_key, spool_id)
    }

    pub fn live_usage_session_recently_completed_successfully(
        &self,
        input: LiveUsageRecentCompletedSessionInput<'_>,
    ) -> InventoryResult<bool> {
        live_usage_session_recently_completed_successfully_row(self.connection(), input)
    }

    pub fn correct_live_usage_for_observed_weight_increase(
        &self,
        input: LiveUsageObservedWeightCorrectionInput<'_>,
    ) -> InventoryResult<Option<LiveUsageObservedWeightCorrectionResult>> {
        correct_live_usage_for_observed_weight_increase_row(self.connection(), input)
    }
}
