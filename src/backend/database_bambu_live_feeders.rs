use rusqlite::{params, Connection};

use super::database_core::FilamentDatabase;
use super::database_printer_slot_assignment::assign_spool_to_ams_slot_in_transaction;
use super::database_result::InventoryResult;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BambuLiveSlotFeeder {
    pub slot_id: String,
    pub spool_id: String,
    pub job_key: String,
    pub last_fed_at: String,
    pub tray_uuid: Option<String>,
    pub tag_uid: Option<String>,
    pub held_at: Option<String>,
}

impl FilamentDatabase {
    pub fn list_bambu_live_slot_feeders(
        &self,
        printer_id: &str,
    ) -> InventoryResult<Vec<BambuLiveSlotFeeder>> {
        let mut statement = self.connection().prepare(
            "SELECT f.slot_id, f.spool_id, f.job_key, f.last_fed_at, f.tray_uuid, f.tag_uid, f.held_at
             FROM bambu_live_slot_feeders f
             JOIN ams_slots s ON s.id = f.slot_id AND s.spool_id = f.spool_id
             JOIN ams_units u ON u.id = s.ams_id
             WHERE u.printer_id = ?1
             ORDER BY f.slot_id",
        )?;
        let rows = statement.query_map([printer_id], |row| {
            Ok(BambuLiveSlotFeeder {
                slot_id: row.get(0)?,
                spool_id: row.get(1)?,
                job_key: row.get(2)?,
                last_fed_at: row.get(3)?,
                tray_uuid: row.get(4)?,
                tag_uid: row.get(5)?,
                held_at: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// A newer, settled feeding observation can advance the evidence until the
    /// spool is retained. Polling a replay cannot extend its observation time.
    pub fn record_bambu_live_slot_feeder(
        &self,
        printer_id: &str,
        feeder: &BambuLiveSlotFeeder,
    ) -> InventoryResult<()> {
        self.connection().execute(
            "INSERT INTO bambu_live_slot_feeders (slot_id, spool_id, job_key, last_fed_at, tray_uuid, tag_uid)
             SELECT s.id, s.spool_id, ?4, ?5, ?6, ?7 FROM ams_slots s
             JOIN ams_units u ON u.id = s.ams_id
             WHERE u.printer_id = ?1 AND s.id = ?2 AND s.spool_id = ?3
               AND julianday(?5) IS NOT NULL AND (?6 IS NOT NULL OR ?7 IS NOT NULL)
             ON CONFLICT(slot_id) DO UPDATE SET
                job_key = excluded.job_key, last_fed_at = excluded.last_fed_at,
                tray_uuid = COALESCE(excluded.tray_uuid, bambu_live_slot_feeders.tray_uuid),
                tag_uid = COALESCE(excluded.tag_uid, bambu_live_slot_feeders.tag_uid)
             WHERE bambu_live_slot_feeders.held_at IS NULL
               AND julianday(excluded.last_fed_at) > julianday(bambu_live_slot_feeders.last_fed_at)",
            params![
                printer_id, feeder.slot_id, feeder.spool_id, feeder.job_key, feeder.last_fed_at,
                feeder.tray_uuid, feeder.tag_uid,
            ],
        )?;
        Ok(())
    }

    pub fn forget_unheld_bambu_live_slot_feeders(&self, printer_id: &str) -> InventoryResult<()> {
        self.connection().execute(
            "DELETE FROM bambu_live_slot_feeders WHERE held_at IS NULL AND slot_id IN (
                 SELECT s.id FROM ams_slots s JOIN ams_units u ON u.id = s.ams_id
                 WHERE u.printer_id = ?1
             )",
            [printer_id],
        )?;
        Ok(())
    }

    pub fn hold_bambu_live_slot_feeder(
        &self,
        printer_id: &str,
        expected: &BambuLiveSlotFeeder,
        destination: &BambuLiveSlotFeeder,
        held_at: &str,
    ) -> InventoryResult<bool> {
        self.retain_bambu_live_slot(
            printer_id,
            expected,
            Some(destination),
            held_at,
            "feeder_transition",
        )
    }

    /// Bambu's successful auto-refill HMS message identifies the outgoing slot.
    pub fn hold_bambu_live_slot_feeder_for_hms(
        &self,
        printer_id: &str,
        expected: &BambuLiveSlotFeeder,
        destination: Option<&BambuLiveSlotFeeder>,
        observed_at: &str,
    ) -> InventoryResult<bool> {
        self.retain_bambu_live_slot(
            printer_id,
            expected,
            destination,
            observed_at,
            "hms_auto_refill",
        )
    }

    fn retain_bambu_live_slot(
        &self,
        printer_id: &str,
        expected: &BambuLiveSlotFeeder,
        destination: Option<&BambuLiveSlotFeeder>,
        held_at: &str,
        evidence: &str,
    ) -> InventoryResult<bool> {
        if destination.is_some_and(|other| {
            expected.slot_id == other.slot_id
                || expected.spool_id == other.spool_id
                || expected.job_key != other.job_key
        }) {
            return Ok(false);
        }
        let destination_slot_id = destination.map(|feeder| &feeder.slot_id);
        let destination_spool_id = destination.map(|feeder| &feeder.spool_id);
        self.with_inventory_transaction(|conn| {
            let changed = conn.execute(
                "UPDATE bambu_live_slot_feeders SET held_at = ?6
                 WHERE slot_id = ?2 AND spool_id = ?3 AND job_key = ?4 AND last_fed_at = ?5
                   AND held_at IS NULL AND julianday(?6) >= julianday(last_fed_at)
                   AND EXISTS (
                     SELECT 1 FROM ams_slots s JOIN ams_units u ON u.id = s.ams_id
                     WHERE u.printer_id = ?1 AND s.id = ?2 AND s.spool_id = ?3
                   ) AND (?7 IS NULL OR EXISTS (
                     SELECT 1 FROM ams_slots s JOIN ams_units u ON u.id = s.ams_id
                     WHERE u.printer_id = ?1 AND s.id = ?7 AND s.spool_id = ?8
                   ))",
                params![
                    printer_id,
                    expected.slot_id,
                    expected.spool_id,
                    expected.job_key,
                    expected.last_fed_at,
                    held_at,
                    destination_slot_id,
                    destination_spool_id
                ],
            )? > 0;
            if changed {
                self.insert_printer_live_event(
                    printer_id,
                    "LIVE_AMS_AUTO_REFILL_RETAINED",
                    &serde_json::json!({
                        "slot_id": expected.slot_id,
                        "spool_id": expected.spool_id,
                        "destination_slot_id": destination_slot_id,
                        "destination_spool_id": destination_spool_id,
                        "evidence": evidence,
                        "job_key": expected.job_key,
                        "last_fed_at": expected.last_fed_at,
                        "observed_at": held_at,
                    }),
                )?;
            }
            Ok(changed)
        })
    }

    /// A fresh, positively identified RFID may replace the expected assignment.
    /// Never indirectly move a retained spool out of a different slot.
    pub fn assign_observed_printer_slot(
        &self,
        printer_id: &str,
        slot_id: &str,
        expected_spool_id: Option<&str>,
        new_spool_id: &str,
        release_hold_at: Option<&str>,
    ) -> InventoryResult<bool> {
        self.with_inventory_transaction(|conn| {
            if !observed_slot_can_change(
                conn,
                printer_id,
                slot_id,
                expected_spool_id,
                false,
                release_hold_at,
            )? {
                return Ok(false);
            }
            let held_elsewhere: bool = conn.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM bambu_live_slot_feeders
                    WHERE spool_id = ?1 AND slot_id != ?2 AND held_at IS NOT NULL
                 )",
                params![new_spool_id, slot_id],
                |row| row.get(0),
            )?;
            if held_elsewhere {
                return Ok(false);
            }
            assign_spool_to_ams_slot_in_transaction(
                conn,
                printer_id,
                slot_id,
                Some(new_spool_id),
                None,
                None,
                false,
            )?;
            Ok(true)
        })
    }
}

/// Check the caller's observed assignment and retention decision in the same
/// write transaction as the actual clear or replacement.
pub(crate) fn observed_slot_can_change(
    conn: &Connection,
    printer_id: &str,
    slot_id: &str,
    expected_spool_id: Option<&str>,
    empty_signal: bool,
    release_hold_at: Option<&str>,
) -> InventoryResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM ams_slots s
            JOIN ams_units u ON u.id = s.ams_id
            LEFT JOIN filament_spools sp ON sp.id = s.spool_id
            LEFT JOIN bambu_live_slot_feeders f ON f.slot_id = s.id AND f.spool_id = s.spool_id
            WHERE u.printer_id = ?1 AND s.id = ?2 AND s.spool_id IS ?3
              AND f.held_at IS ?5
              AND (NOT ?4 OR (f.held_at IS NULL AND COALESCE(sp.remaining_g, sp.current_weight_g) IS NOT 0))
        )",
        params![printer_id, slot_id, expected_spool_id, empty_signal, release_hold_at],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRINTER: &str = "refill";
    const RAN_AT: &str = "2026-11-30T12:00:00Z";
    const SWITCHED_AT: &str = "2026-11-30T12:01:30Z";

    fn feeder(slot: u8, spool: &str, time: &str) -> BambuLiveSlotFeeder {
        BambuLiveSlotFeeder {
            slot_id: format!("refill_ams_1_slot_{slot}"),
            spool_id: spool.into(),
            job_key: "job-1".into(),
            last_fed_at: time.into(),
            tray_uuid: Some(format!("uuid-{spool}")),
            tag_uid: None,
            held_at: None,
        }
    }

    fn fixture() -> (FilamentDatabase, BambuLiveSlotFeeder, BambuLiveSlotFeeder) {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams(PRINTER, "P1S", "Refill fixture", 1, 4)
            .unwrap();
        db.connection()
            .execute_batch(
                "INSERT INTO filament_master_list (id, material, filament_name, color_name)
             VALUES ('refill', 'PLA', 'Refill test', 'White');
             INSERT INTO filament_spools (id, master_id, status, remaining_g)
             VALUES ('source', 'refill', 'IN_STOCK', 10), ('backup', 'refill', 'IN_STOCK', 930),
                    ('replacement', 'refill', 'IN_STOCK', 1000);",
            )
            .unwrap();
        let source = feeder(2, "source", RAN_AT);
        let backup = feeder(3, "backup", SWITCHED_AT);
        for slot in [&source, &backup] {
            db.assign_spool_to_ams_slot(
                PRINTER,
                &slot.slot_id,
                Some(&slot.spool_id),
                None,
                None,
                false,
            )
            .unwrap();
            db.record_bambu_live_slot_feeder(PRINTER, slot).unwrap();
        }
        (db, source, backup)
    }

    #[test]
    fn observations_are_monotonic_and_holds_require_current_assignments() {
        let (db, source, backup) = fixture();
        let recent = BambuLiveSlotFeeder {
            last_fed_at: "2026-11-30T12:01:00Z".into(),
            tray_uuid: None,
            tag_uid: Some("source-uid".into()),
            ..source.clone()
        };
        db.record_bambu_live_slot_feeder(PRINTER, &recent).unwrap();
        db.record_bambu_live_slot_feeder(PRINTER, &source).unwrap();
        let stored = db.list_bambu_live_slot_feeders(PRINTER).unwrap().remove(0);
        assert_eq!(stored.last_fed_at, recent.last_fed_at);
        assert_eq!(stored.tray_uuid, source.tray_uuid);
        assert_eq!(stored.tag_uid, recent.tag_uid);
        assert!(!db
            .hold_bambu_live_slot_feeder(PRINTER, &source, &backup, SWITCHED_AT)
            .unwrap());
        assert!(!db
            .hold_bambu_live_slot_feeder("other", &recent, &backup, SWITCHED_AT)
            .unwrap());
        db.assign_spool_to_ams_slot(
            PRINTER,
            &backup.slot_id,
            Some("replacement"),
            None,
            None,
            false,
        )
        .unwrap();
        assert!(!db
            .hold_bambu_live_slot_feeder(PRINTER, &recent, &backup, SWITCHED_AT)
            .unwrap());
        assert_eq!(db.list_bambu_live_slot_feeders(PRINTER).unwrap(), [stored]);
    }

    #[test]
    fn scoped_hms_confirmation_retains_only_the_expected_feeder_and_logs_once() {
        let (db, source, backup) = fixture();
        for stale in [
            BambuLiveSlotFeeder {
                job_key: "old-job".into(),
                ..source.clone()
            },
            BambuLiveSlotFeeder {
                last_fed_at: SWITCHED_AT.into(),
                ..source.clone()
            },
            BambuLiveSlotFeeder {
                spool_id: "replacement".into(),
                ..source.clone()
            },
        ] {
            assert!(!db
                .hold_bambu_live_slot_feeder_for_hms(PRINTER, &stale, None, SWITCHED_AT)
                .unwrap());
        }
        let stale_destination = BambuLiveSlotFeeder {
            spool_id: "replacement".into(),
            ..backup.clone()
        };
        assert!(!db
            .hold_bambu_live_slot_feeder_for_hms(
                PRINTER,
                &source,
                Some(&stale_destination),
                SWITCHED_AT
            )
            .unwrap());
        assert!(db
            .hold_bambu_live_slot_feeder_for_hms(PRINTER, &source, None, SWITCHED_AT)
            .unwrap());
        assert!(!db
            .hold_bambu_live_slot_feeder_for_hms(PRINTER, &source, Some(&backup), SWITCHED_AT)
            .unwrap());
        assert!(!db
            .hold_bambu_live_slot_feeder(PRINTER, &source, &backup, SWITCHED_AT)
            .unwrap());
        let (count, payload): (i64, String) = db
            .connection()
            .query_row(
                "SELECT COUNT(*), payload_json FROM printer_live_events
             WHERE printer_id = ?1 AND event_type = 'LIVE_AMS_AUTO_REFILL_RETAINED'",
                [PRINTER],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(count, 1);
        let event: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(event["evidence"], "hms_auto_refill");
        assert_eq!(event["slot_id"], source.slot_id);
        assert_eq!(
            event.get("destination_slot_id"),
            Some(&serde_json::Value::Null)
        );
        assert_eq!(
            event.get("destination_spool_id"),
            Some(&serde_json::Value::Null)
        );
    }

    #[test]
    fn scoped_hms_records_a_corroborated_destination() {
        let (db, source, backup) = fixture();
        assert!(db
            .hold_bambu_live_slot_feeder_for_hms(PRINTER, &source, Some(&backup), SWITCHED_AT)
            .unwrap());
        let payload: String = db
            .connection()
            .query_row(
                "SELECT payload_json FROM printer_live_events
             WHERE printer_id = ?1 AND event_type = 'LIVE_AMS_AUTO_REFILL_RETAINED'",
                [PRINTER],
                |row| row.get(0),
            )
            .unwrap();
        let event: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(event["evidence"], "hms_auto_refill");
        assert_eq!(event["destination_slot_id"], backup.slot_id);
        assert_eq!(event["destination_spool_id"], backup.spool_id);
    }

    #[test]
    fn confirmed_refill_survives_restore_and_weak_telemetry_until_replaced() {
        let (db, source, backup) = fixture();
        assert!(db
            .hold_bambu_live_slot_feeder(PRINTER, &source, &backup, SWITCHED_AT)
            .unwrap());
        assert!(!db
            .hold_bambu_live_slot_feeder(PRINTER, &source, &backup, SWITCHED_AT)
            .unwrap());
        let evidence: String = db
            .connection()
            .query_row(
                "SELECT json_extract(payload_json, '$.evidence') FROM printer_live_events
             WHERE printer_id = ?1 AND event_type = 'LIVE_AMS_AUTO_REFILL_RETAINED'",
                [PRINTER],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(evidence, "feeder_transition");
        let restored = FilamentDatabase::open(":memory:").unwrap();
        restored.apply_schema().unwrap();
        let backup_json = db.export_full_backup_json().unwrap();
        let exported: serde_json::Value = serde_json::from_str(&backup_json).unwrap();
        let exported_feeders = exported["tables"]["bambu_live_slot_feeders"]
            .as_array()
            .unwrap();
        assert_eq!(exported_feeders.len(), 1);
        assert_eq!(exported_feeders[0]["spool_id"], source.spool_id);
        restored.import_full_backup_json(&backup_json).unwrap();
        restored
            .forget_unheld_bambu_live_slot_feeders(PRINTER)
            .unwrap();
        restored
            .record_bambu_live_slot_feeder(
                PRINTER,
                &BambuLiveSlotFeeder {
                    last_fed_at: "2026-11-30T13:00:00Z".into(),
                    ..source.clone()
                },
            )
            .unwrap();
        let expected = BambuLiveSlotFeeder {
            held_at: Some(SWITCHED_AT.into()),
            ..source.clone()
        };
        assert_eq!(
            restored.list_bambu_live_slot_feeders(PRINTER).unwrap(),
            std::slice::from_ref(&expected)
        );
        for (empty, release_hold) in [
            (true, None),
            (false, None),
            (false, Some(RAN_AT)),
            (true, Some(SWITCHED_AT)),
        ] {
            restored
                .clear_observed_printer_slot(
                    PRINTER,
                    &source.slot_id,
                    &source.spool_id,
                    empty,
                    release_hold,
                    &serde_json::json!({}),
                )
                .unwrap();
        }
        assert!(!restored
            .assign_observed_printer_slot(
                PRINTER,
                &source.slot_id,
                Some("source"),
                "replacement",
                None
            )
            .unwrap());
        assert!(!restored
            .assign_observed_printer_slot(PRINTER, &backup.slot_id, Some("backup"), "source", None)
            .unwrap());
        assert_eq!(
            restored.list_bambu_live_slot_feeders(PRINTER).unwrap(),
            [expected]
        );
        assert!(restored
            .assign_observed_printer_slot(
                PRINTER,
                &source.slot_id,
                Some("source"),
                "replacement",
                Some(SWITCHED_AT)
            )
            .unwrap());
        assert!(restored
            .list_bambu_live_slot_feeders(PRINTER)
            .unwrap()
            .is_empty());
        // A pending live update from before the replacement cannot clear its successor.
        restored
            .clear_observed_printer_slot(
                PRINTER,
                &source.slot_id,
                "source",
                false,
                Some(SWITCHED_AT),
                &serde_json::json!({}),
            )
            .unwrap();
        assert_eq!(
            restored
                .get_spool_by_id("replacement")
                .unwrap()
                .unwrap()
                .status,
            "ASSIGNED"
        );
        let old = restored.get_spool_by_id("source").unwrap().unwrap();
        assert_eq!(old.status, "IN_STOCK");
        assert_eq!(old.remaining_g, Some(10));
    }
}
