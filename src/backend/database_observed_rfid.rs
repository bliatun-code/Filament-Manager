//! Physical tag aliases reported together by an AMS tray. Slicer profile and chip IDs
//! are deliberately excluded from inventory identity.
use super::database_core::FilamentDatabase;
use super::database_loan_queries::spool_is_outbound_loan_locked;
use super::database_printer_models::BambuLiveObservedTrayRow;
use super::database_printer_slot_assignment::assign_spool_to_ams_slot_in_transaction;
use super::database_result::InventoryResult;
use super::database_spool_models::SpoolWithMasterRow;
use super::inventory_domain::SpoolStatus;
use rusqlite::{params, OptionalExtension};

pub fn positive_rfid(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|id| {
        id.bytes().any(|b| b.is_ascii_alphanumeric() && b != b'0')
            && !["null", "none", "n/a", "unknown"]
                .iter()
                .any(|s| id.eq_ignore_ascii_case(s))
    })
}

impl BambuLiveObservedTrayRow {
    pub fn physical_rfids(&self) -> impl Iterator<Item = &str> {
        [self.tray_uuid.as_deref(), self.observed_rfid_tag.as_deref()]
            .into_iter()
            .filter_map(positive_rfid)
    }

    pub fn matching_rfid(&self, saved: Option<&str>) -> Option<&str> {
        let saved = positive_rfid(saved)?;
        self.physical_rfids()
            .find(|id| id.eq_ignore_ascii_case(saved))
    }
}

pub fn eligible_rfid_spool(row: &SpoolWithMasterRow) -> bool {
    !matches!(
        SpoolStatus::from_raw(Some(&row.spool.status)),
        SpoolStatus::Lost | SpoolStatus::Missing | SpoolStatus::Deleted | SpoolStatus::Borrowed
    )
}

pub struct ObservedRfidAssignment<'a> {
    pub printer_id: &'a str,
    pub slot_id: &'a str,
    pub previous: Option<&'a str>,
    pub target: Option<&'a str>,
    pub tray: &'a BambuLiveObservedTrayRow,
    pub release_hold_at: Option<&'a str>,
}

impl FilamentDatabase {
    pub fn spools_for_tray_rfids(
        &self,
        tray: &BambuLiveObservedTrayRow,
    ) -> InventoryResult<Vec<SpoolWithMasterRow>> {
        let mut rows = Vec::new();
        let mut previous = None;
        for tag in tray.physical_rfids() {
            if previous.is_some_and(|id: &str| id.eq_ignore_ascii_case(tag)) {
                continue;
            }
            for row in self.list_spools_with_master_by_rfid(tag)? {
                if !rows
                    .iter()
                    .any(|other: &SpoolWithMasterRow| other.spool.id == row.spool.id)
                {
                    rows.push(row);
                }
            }
            previous = Some(tag);
        }
        Ok(rows)
    }

    pub fn observed_rfid_available_at(
        &self,
        spool_id: &str,
        slot_id: &str,
    ) -> InventoryResult<bool> {
        let elsewhere: bool = self.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM ams_slots WHERE spool_id=?1 AND id!=?2)",
            params![spool_id, slot_id],
            |r| r.get(0),
        )?;
        Ok(!elsewhere && !spool_is_outbound_loan_locked(self.connection(), spool_id)?)
    }

    /// Release only the exact automatic assignment proven by its original MQTT instant.
    /// Manual assignments write a new slot timestamp, including a re-selection of the same roll.
    pub fn release_conflicting_rfid_profile(
        &self,
        printer: &str,
        slot: &super::database_printer_models::PrinterAmsSlotRow,
        tray: &BambuLiveObservedTrayRow,
        profile_at: &str,
        explicit_no_tag: bool,
    ) -> InventoryResult<bool> {
        let Some(roll) = slot
            .spool_id
            .as_deref()
            .filter(|_| tray.loaded && tray.physical_rfids().next().is_none())
        else {
            return Ok(false);
        };
        self.with_inventory_transaction(|conn| {
            let assignment: Option<i64> = conn.query_row(
                "SELECT e.rowid FROM ams_slots s
                 JOIN ams_units u ON u.id=s.ams_id
                 JOIN filament_spools sp ON sp.id=s.spool_id AND sp.deleted_at IS NULL
                 JOIN filament_master_list m ON m.id=sp.master_id
                 JOIN printer_live_events e ON e.printer_id=u.printer_id AND e.event_type='LIVE_AUTO_SLOT_MATCHED'
                 WHERE u.printer_id=?1 AND s.id=?2 AND s.spool_id=?3 AND sp.rfid_tag IS ?4
                   AND m.material IS ?5 AND m.hex_color IS ?6
                   AND s.rfid_override_tray_uuid IS NULL AND s.rfid_override_color_hex IS NULL
                   AND s.live_cache_cleared_at IS NULL AND julianday(s.last_seen_at)<julianday(?7)
                   AND NOT EXISTS(SELECT 1 FROM printer_live_usage_sessions
                        WHERE printer_id=?1 AND finished_at IS NULL)
                   AND CASE WHEN json_valid(e.payload_json) THEN
                          json_extract(e.payload_json,'$.slot_id')=s.id
                          AND json_extract(e.payload_json,'$.spool_id')=s.spool_id
                          AND json_extract(e.payload_json,'$.reason')='exact_rfid'
                          AND json_extract(e.payload_json,'$.observed_at')=s.last_seen_at
                          AND trim(sp.rfid_tag) COLLATE NOCASE IN
                              (json_extract(e.payload_json,'$.observed_tray_uuid'),json_extract(e.payload_json,'$.observed_tag_uid'),
                               json_extract(e.payload_json,'$.rfid_tag'))
                          AND (?8 OR (json_extract(e.payload_json,'$.previous_spool_id') IS NULL
                                      AND julianday(?9)<=julianday(s.last_seen_at)))
                       END ORDER BY e.rowid DESC LIMIT 1",
                params![printer, slot.slot_id, roll, slot.spool_rfid_tag, slot.spool_material,
                        slot.spool_hex_color, profile_at, explicit_no_tag, tray.last_empty_seen_at], |r| r.get(0)).optional()?;
            let Some(assignment) = assignment else { return Ok(false) };
            if !explicit_no_tag {
                // With no empty tag fields, the slot's preceding assignment event must be
                // a confirmed physical removal of this roll, not an unrelated old removal.
                let removed: Option<bool> = conn.query_row(
                    "SELECT event_type='LIVE_AUTO_SLOT_EMPTIED'
                       AND json_extract(payload_json,'$.reason')='empty_signal'
                       AND json_extract(payload_json,'$.spool_id')=?4
                       AND julianday(json_extract(payload_json,'$.observed_at'))<=julianday(?5)
                     FROM printer_live_events WHERE printer_id=?1 AND rowid<?3
                       AND event_type IN ('LIVE_AUTO_SLOT_EMPTIED','LIVE_AUTO_SLOT_MATCHED','LIVE_AUTO_SLOT_METADATA_MATCHED')
                       AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.slot_id')=?2 END
                     ORDER BY rowid DESC LIMIT 1",
                    params![printer,slot.slot_id,assignment,roll,tray.last_empty_seen_at], |r| r.get::<_,Option<bool>>(0)).optional()?.flatten();
                if removed != Some(true) { return Ok(false); }
            }
            if spool_is_outbound_loan_locked(conn,roll)? || !super::database_bambu_live_feeders::observed_slot_can_change(
                conn, printer, &slot.slot_id, Some(roll), false, None
            )? {
                return Ok(false);
            }
            assign_spool_to_ams_slot_in_transaction(conn, printer, &slot.slot_id, None, None, None, false)?;
            conn.execute("UPDATE ams_slots SET last_seen_at=?2 WHERE id=?1", params![slot.slot_id,profile_at])?;
            self.insert_printer_live_event(printer, "LIVE_AUTO_SLOT_EMPTIED", &serde_json::json!({
                "slot_id":slot.slot_id, "spool_id":roll, "reason":"untagged_profile_replaced_exact_rfid",
                "observed_at":profile_at, "last_empty_seen_at":tray.last_empty_seen_at,
                "explicit_no_tag":explicit_no_tag, "observed_color_hex":tray.color_hex,
                "observed_material":tray.filament_type, "weight_preserved":true
            }))?;
            Ok(true)
        })
    }

    /// Recheck the live identity, occupancy, holds, user edits and loans under the same
    /// write lock as the assignment and its audit. Never take a roll from another slot.
    pub fn reconcile_observed_slot_rfid(
        &self,
        input: ObservedRfidAssignment<'_>,
    ) -> InventoryResult<bool> {
        let ObservedRfidAssignment {
            printer_id,
            slot_id,
            previous,
            target,
            tray,
            release_hold_at,
        } = input;
        let Some(at) = tray.last_identity_seen_at.as_deref() else {
            return Ok(false);
        };
        if !tray.loaded || tray.physical_rfids().next().is_none() || target == previous {
            return Ok(false);
        }
        self.with_inventory_transaction(|conn| {
            if !super::database_bambu_live_feeders::observed_slot_can_change(conn, printer_id, slot_id, previous, false, release_hold_at)? {
                return Ok(false);
            }
            let rows = self.spools_for_tray_rfids(tray)?;
            match (rows.as_slice(), target) {
                ([], None) => {}
                ([row], Some(id)) if row.spool.id == id && eligible_rfid_spool(row)
                    && self.observed_rfid_available_at(id, slot_id)? => {}
                _ => return Ok(false),
            }
            let blocked: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM ams_slots WHERE id=?1 AND
                      (julianday(live_cache_cleared_at)>=julianday(?2)
                       OR (julianday(last_seen_at)>=julianday(?2) AND spool_id IS NULL AND EXISTS(
                            SELECT 1 FROM printer_live_events e WHERE e.printer_id=?3
                            AND e.event_type='LIVE_AUTO_SLOT_EMPTIED' AND CASE WHEN json_valid(e.payload_json) THEN
                              json_extract(e.payload_json,'$.reason')='untagged_profile_replaced_exact_rfid'
                              AND json_extract(e.payload_json,'$.slot_id')=?1
                              AND json_extract(e.payload_json,'$.observed_at')=ams_slots.last_seen_at END))
                       OR (spool_id IS NOT NULL AND julianday(last_seen_at)>julianday(?2))))",
                params![slot_id, at, printer_id], |r| r.get(0))?;
            if blocked { return Ok(false); }
            if let Some(id) = previous && spool_is_outbound_loan_locked(conn,id)? { return Ok(false); }
            assign_spool_to_ams_slot_in_transaction(conn, printer_id, slot_id, target, None, None, false)?;
            // The observed instant orders buffered reports and later manual changes,
            // even when SQLite writes this batch several seconds after the measurement.
            conn.execute("UPDATE ams_slots SET last_seen_at=?2 WHERE id=?1", params![slot_id,at])?;
            let event = if target.is_some() {"LIVE_AUTO_SLOT_MATCHED"} else {"LIVE_AUTO_SLOT_EMPTIED"};
            self.insert_printer_live_event(printer_id, event, &serde_json::json!({
                "slot_id": slot_id, "slot_index": tray.tray_index + 1, "spool_id": target.or(previous),
                "previous_spool_id": previous, "rfid_tag": tray.observed_rfid_tag, "observed_tray_uuid": tray.tray_uuid,
                "observed_tag_uid": tray.observed_rfid_tag, "observed_at": at,
                "reason": if target.is_some() {"exact_rfid"} else {"unknown_rfid_replacement"},
                "weight_preserved": true,
            }))?;
            Ok(true)
        })
    }
}
