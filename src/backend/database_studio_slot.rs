use crate::backend::database_bambu_live_feeders::observed_slot_can_change;
use crate::backend::database_core::FilamentDatabase;
use crate::backend::database_loan_queries::spool_has_active_loan;
use crate::backend::database_observed_rfid::positive_rfid;
use crate::backend::database_printer_models::PrinterAmsSlotRow;
use crate::backend::database_printer_slot_assignment::assign_spool_to_ams_slot_in_transaction;
use crate::backend::database_result::InventoryResult;
use crate::backend::inventory_domain::{is_historical_spool_status, OwnershipType, SpoolStatus};
use rusqlite::params;
use serde_json::json;

#[cfg(test)]
#[path = "database_studio_slot_tests.rs"]
mod tests;

pub enum StudioSlotChange {
    Keep,
    Clear,
    Assign(String),
}

struct StudioSlotObservation<'a> {
    palette: Option<&'a str>,
    since: &'a str,
    confirmed_at: &'a str,
    active_run: Option<&'a str>,
}

impl FilamentDatabase {
    /// Apply the native matcher's decision for a freshly reported, untagged Studio preset.
    /// The caller rechecks the profile and all eligible inventory under the slot's write lock.
    pub fn reconcile_studio_slot(
        &self,
        printer: &str,
        slot_id: &str,
        expected: Option<&str>,
        at: &str,
        palette: &str,
        select: impl FnOnce(&Self, &PrinterAmsSlotRow) -> InventoryResult<StudioSlotChange>,
    ) -> InventoryResult<bool> {
        let observation = StudioSlotObservation {
            palette: Some(palette),
            since: at,
            confirmed_at: at,
            active_run: None,
        };
        self.reconcile_studio_observation(printer, slot_id, expected, observation, select)
            .map(|result| !matches!(result, StudioSlotChange::Keep))
    }

    /// Apply a mapped physical preset to its active feeder. Preserve assignments made during this run.
    pub fn reconcile_active_studio_slot(
        &self,
        printer: &str,
        slot: &PrinterAmsSlotRow,
        run: &str,
        at: &str,
        palette: &str,
        select: impl FnOnce(&Self, &PrinterAmsSlotRow) -> InventoryResult<StudioSlotChange>,
    ) -> InventoryResult<StudioSlotChange> {
        let observation = StudioSlotObservation {
            palette: Some(palette),
            since: at,
            confirmed_at: at,
            active_run: Some(run),
        };
        self.reconcile_studio_observation(
            printer,
            &slot.slot_id,
            slot.spool_id.as_deref(),
            observation,
            select,
        )
    }

    /// Release an untagged assignment when Studio explicitly reports the profile has been cleared.
    /// Only an interval beginning after the assignment and freshly confirmed by the printer may release it.
    pub fn clear_blank_studio_slot(
        &self,
        printer: &str,
        slot_id: &str,
        expected: &str,
        since: &str,
        confirmed_at: &str,
    ) -> InventoryResult<bool> {
        let observation = StudioSlotObservation {
            palette: None,
            since,
            confirmed_at,
            active_run: None,
        };
        self.reconcile_studio_observation(printer, slot_id, Some(expected), observation, |_, _| {
            Ok(StudioSlotChange::Clear)
        })
        .map(|result| !matches!(result, StudioSlotChange::Keep))
    }

    fn reconcile_studio_observation(
        &self,
        printer: &str,
        slot_id: &str,
        expected: Option<&str>,
        observation: StudioSlotObservation<'_>,
        select: impl FnOnce(&Self, &PrinterAmsSlotRow) -> InventoryResult<StudioSlotChange>,
    ) -> InventoryResult<StudioSlotChange> {
        let StudioSlotObservation {
            palette,
            since,
            confirmed_at,
            active_run,
        } = observation;
        if palette.is_some_and(|color| {
            !color
                .strip_prefix('#')
                .is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        }) {
            return Ok(StudioSlotChange::Keep);
        }
        self.with_inventory_transaction(|conn| {
            // Manual assignments/clears can have only whole-second precision. A physical
            // sample in that same second cannot establish which happened last.
            let fresh: bool = conn.query_row(
                "SELECT EXISTS (
                    SELECT 1 FROM ams_slots s JOIN ams_units u ON u.id = s.ams_id
                    WHERE u.printer_id=?1 AND s.id=?2 AND s.spool_id IS ?3
                      AND julianday(?5) BETWEEN julianday('now','-10 minutes') AND julianday('now','+5 seconds')
                      AND julianday(?4) <= julianday(?5)
                      AND (s.last_seen_at IS NULL OR unixepoch(s.last_seen_at) < unixepoch(?4))
                      AND (s.live_cache_cleared_at IS NULL OR unixepoch(s.live_cache_cleared_at) < unixepoch(?4))
                      AND ((?6 IS NULL AND NOT EXISTS (SELECT 1 FROM printer_live_usage_sessions j
                                WHERE j.printer_id=?1 AND j.finished_at IS NULL))
                        OR EXISTS (SELECT 1 FROM printer_live_usage_sessions j
                                WHERE j.id=?6 AND j.printer_id=?1 AND j.status='RUNNING' AND j.finished_at IS NULL
                                  AND julianday(j.started_at) <= julianday(?5)
                                  AND (s.spool_id IS NULL OR unixepoch(s.last_seen_at) < unixepoch(j.started_at))))
                )",
                params![printer, slot_id, expected, since, confirmed_at, active_run],
                |row| row.get(0),
            )?;
            if !fresh || !observed_slot_can_change(conn, printer, slot_id, expected, false, None)? {
                return Ok(StudioSlotChange::Keep);
            }
            let overview = self.get_printer_overview(printer)?;
            let Some(slot) = overview.as_ref()
                .and_then(|p| p.slots.iter().find(|s| s.slot_id == slot_id))
            else {
                return Ok(StudioSlotChange::Keep);
            };
            if positive_rfid(slot.rfid_override_tray_uuid.as_deref()).is_some()
                || positive_rfid(slot.spool_rfid_tag.as_deref()).is_some()
                || slot.rfid_override_color_hex.as_deref().zip(palette).is_some_and(|(color, palette)| {
                    let color = color.trim().trim_start_matches('#');
                    matches!(color.len(), 6 | 8)
                        && color.get(..6).is_some_and(|s| s.eq_ignore_ascii_case(palette.trim_start_matches('#')))
                })
                || OwnershipType::from_raw(slot.spool_ownership_type.as_deref()).is_borrowed_in()
            {
                return Ok(StudioSlotChange::Keep);
            }
            if let Some(old) = expected
                && (!SpoolStatus::from_raw(slot.spool_status.as_deref()).is_assigned()
                    || spool_has_active_loan(conn, old)?)
            {
                return Ok(StudioSlotChange::Keep);
            }
            let target = match select(self, slot)? {
                StudioSlotChange::Keep => return Ok(StudioSlotChange::Keep),
                StudioSlotChange::Clear if expected.is_some() => None,
                StudioSlotChange::Clear => return Ok(StudioSlotChange::Keep),
                StudioSlotChange::Assign(id) => {
                    let Some(row) = self.get_spool_with_master_by_id(&id)? else {
                        return Ok(StudioSlotChange::Keep);
                    };
                    let roll = row.spool;
                    let assigned: bool = conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM ams_slots WHERE spool_id=?1)",
                        [&id],
                        |row| row.get(0),
                    )?;
                    if assigned
                        || SpoolStatus::from_raw(Some(&roll.status)) != SpoolStatus::InStock
                        || is_historical_spool_status(Some(&roll.status))
                        || OwnershipType::from_raw(Some(&roll.ownership_type)).is_borrowed_in()
                        || positive_rfid(roll.rfid_tag.as_deref()).is_some()
                        || roll.remaining_g.or(roll.current_weight_g).is_some_and(|g| g <= 0)
                        || spool_has_active_loan(conn, &id)?
                    {
                        return Ok(StudioSlotChange::Keep);
                    }
                    Some(id)
                }
            };
            assign_spool_to_ams_slot_in_transaction(
                conn, printer, slot_id, target.as_deref(), None, None, false,
            )?;
            conn.execute("UPDATE ams_slots SET last_seen_at=?2 WHERE id=?1", [slot_id, confirmed_at])?;
            if let Some(id) = &target {
                conn.execute(
                    "INSERT INTO bambu_estimated_slot_assignments(slot_id,spool_id,estimated_at)
                     VALUES(?1,?2,?3)",
                    params![slot_id, id, confirmed_at],
                )?;
            }
            let event = if target.is_some() {
                "LIVE_AUTO_SLOT_METADATA_MATCHED"
            } else {
                "LIVE_AUTO_SLOT_EMPTIED"
            };
            let mut audit = json!({
                "slot_id": slot_id,
                "spool_id": target.as_deref().or(expected),
                "previous_spool_id": expected,
                "observed_at": confirmed_at,
                "observed_color_hex": palette,
                "reason": if palette.is_some() { "physical_studio_profile" } else { "blank_studio_profile" },
                "weight_preserved": true,
            });
            if palette.is_none() {
                audit["blank_profile_since"] = json!(since);
            }
            self.insert_printer_live_event(printer, event, &audit)?;
            Ok(target.map_or(StudioSlotChange::Clear, StudioSlotChange::Assign))
        })
    }
}
