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
        if !palette
            .strip_prefix('#')
            .is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Ok(false);
        }
        let observation = StudioSlotObservation {
            palette: Some(palette),
            since: at,
            confirmed_at: at,
        };
        self.reconcile_studio_observation(printer, slot_id, expected, observation, select)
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
        };
        self.reconcile_studio_observation(printer, slot_id, Some(expected), observation, |_, _| {
            Ok(StudioSlotChange::Clear)
        })
    }

    fn reconcile_studio_observation(
        &self,
        printer: &str,
        slot_id: &str,
        expected: Option<&str>,
        observation: StudioSlotObservation<'_>,
        select: impl FnOnce(&Self, &PrinterAmsSlotRow) -> InventoryResult<StudioSlotChange>,
    ) -> InventoryResult<bool> {
        let StudioSlotObservation {
            palette,
            since,
            confirmed_at,
        } = observation;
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
                      AND NOT EXISTS (SELECT 1 FROM printer_live_usage_sessions j
                        WHERE j.printer_id=?1 AND j.finished_at IS NULL)
                )",
                params![printer, slot_id, expected, since, confirmed_at],
                |row| row.get(0),
            )?;
            if !fresh || !observed_slot_can_change(conn, printer, slot_id, expected, false, None)? {
                return Ok(false);
            }
            let overview = self.get_printer_overview(printer)?;
            let Some(slot) = overview.as_ref()
                .and_then(|p| p.slots.iter().find(|s| s.slot_id == slot_id))
            else {
                return Ok(false);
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
                return Ok(false);
            }
            if let Some(old) = expected
                && (!SpoolStatus::from_raw(slot.spool_status.as_deref()).is_assigned()
                    || spool_has_active_loan(conn, old)?)
            {
                return Ok(false);
            }
            let target = match select(self, slot)? {
                StudioSlotChange::Keep => return Ok(false),
                StudioSlotChange::Clear if expected.is_some() => None,
                StudioSlotChange::Clear => return Ok(false),
                StudioSlotChange::Assign(id) => {
                    let Some(row) = self.get_spool_with_master_by_id(&id)? else {
                        return Ok(false);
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
                        return Ok(false);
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
            Ok(true)
        })
    }
}
