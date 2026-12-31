use super::{
    AcceptBambuLiveWeightEstimateInput, AssignPrinterSlotInput, CreateManualSpoolInput,
    CreatePrinterInput, CreateSpoolInput, CreateWishlistItemInput, DeleteSpoolInput,
    InventoryEngine, PrinterSlotOperationInput, PurchaseReceiptMetadata, PurgeSpoolInput,
    ReceiveWishlistItemInput, RecordPrintUsageInput, ReturnSpoolLoanInput,
    UpdateBorrowedInSpoolInput, UpdateSpoolDetailsInput, UpdateSpoolDetailsOwnershipInput,
    UpdateSpoolOwnershipInput, UpdateSpoolRfidTagInput, UpdateWishlistStatusInput, WeightSource,
};
use crate::backend::filament_database::{
    BambuLiveIntegrationRow, BambuLiveObservedStateRow, BambuLiveObservedTrayRow, FilamentDatabase,
    ManualMasterInput,
};
use rusqlite::OptionalExtension;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_db_path(test_name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!("filament-manager-engine-{test_name}-{nanos}.db"))
}

fn location_name(db: &FilamentDatabase, location_id: Option<&str>) -> Option<String> {
    let location_id = location_id?;
    db.connection()
        .query_row(
            "SELECT name FROM inventory_locations WHERE id = ?1",
            [location_id],
            |row| row.get(0),
        )
        .optional()
        .expect("read location display name")
}

fn seed_printer_slot_operation_fixture(
    engine: &InventoryEngine,
    test_prefix: &str,
) -> Result<(String, String, String, String), String> {
    let printer_id = format!("{test_prefix}_printer");
    let slot_id = format!("{printer_id}_ams_1_slot_1");
    let outgoing_spool_id = format!("{test_prefix}_outgoing");
    let incoming_spool_id = format!("{test_prefix}_incoming");
    engine
        .create_printer(CreatePrinterInput {
            id: printer_id.clone(),
            model: "P1S".to_string(),
            name: format!("{test_prefix} printer"),
            ams_units: Some(1),
            slots_per_ams: Some(1),
        })
        .map_err(|error| error.to_string())?;

    for (spool_id, filament_name, color_name, tare_weight_g) in [
        (&outgoing_spool_id, "Outgoing", "Blue", 250),
        (&incoming_spool_id, "Incoming", "Orange", 100),
    ] {
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: spool_id.clone(),
                material: "PLA".to_string(),
                filament_name: filament_name.to_string(),
                color_name: color_name.to_string(),
                hex_color: None,
                product_url: None,
                vendor: Some("Atomic fixture".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some(format!("{test_prefix} shelf")),
            })
            .map_err(|error| error.to_string())?;
        engine
            .update_spool_tare_weight(spool_id, tare_weight_g)
            .map_err(|error| error.to_string())?;
    }

    engine
        .assign_printer_slot(AssignPrinterSlotInput {
            printer_id: printer_id.clone(),
            slot_id: slot_id.clone(),
            spool_id: Some(outgoing_spool_id.clone()),
            rfid_override_tray_uuid: None,
            rfid_override_color_hex: None,
            clear_live_cache_before_next_refresh: None,
        })
        .map_err(|error| error.to_string())?;

    Ok((printer_id, slot_id, outgoing_spool_id, incoming_spool_id))
}

fn printer_slot_operation_snapshot(
    engine: &InventoryEngine,
) -> Result<std::collections::BTreeMap<&'static str, Vec<Vec<rusqlite::types::Value>>>, String> {
    [
        "ams_slots",
        "bambu_estimated_slot_assignments",
        "filament_spools",
        "inventory_locations",
        "library_domain_revisions",
        "print_jobs",
        "printer_live_events",
        "printer_live_usage_sessions",
        "printer_live_usage_session_spools",
        "scales",
        "settings",
        "spool_history_events",
        "spool_loans",
        "weight_readings",
    ]
    .into_iter()
    .map(|table| {
        let mut statement = engine
            .db
            .connection()
            .prepare(&format!("SELECT * FROM {table} ORDER BY 1"))
            .map_err(|error| error.to_string())?;
        let columns = statement.column_count();
        let rows = statement
            .query_map([], |row| {
                (0..columns)
                    .map(|index| row.get(index))
                    .collect::<rusqlite::Result<Vec<rusqlite::types::Value>>>()
            })
            .map_err(|error| error.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        Ok((table, rows))
    })
    .collect()
}

#[test]
fn create_manual_spool_rolls_back_catalog_location_and_spool_when_history_fails() {
    let db_path = temp_db_path("create-manual-atomic-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        db.connection()
            .execute_batch(
                "CREATE TRIGGER fail_borrowed_in_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'BORROWED_IN_REGISTERED'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced borrowed-in history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        let error = engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "atomic_create_spool".to_string(),
                material: "PCTG-ATOMIC".to_string(),
                filament_name: "Rollback proof".to_string(),
                color_name: "Transaction violet".to_string(),
                hex_color: Some("#6543AA".to_string()),
                product_url: None,
                vendor: Some("Atomic test vendor".to_string()),
                default_weight_g: Some(875),
                qr_code: Some("atomic-create-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Rollback owner".to_string()),
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(830),
                location: Some("Atomic rollback shelf".to_string()),
            })
            .expect_err("forced history failure should abort spool creation");
        assert!(error
            .to_string()
            .contains("forced borrowed-in history failure"));

        let spool_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM filament_spools WHERE id = 'atomic_create_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let master_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM filament_master_list
                 WHERE material = 'PCTG-ATOMIC'
                   AND filament_name = 'Rollback proof'
                   AND color_name = 'Transaction violet'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let location_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM inventory_locations
                 WHERE name = 'Atomic rollback shelf'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let loan_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_loans WHERE spool_id = 'atomic_create_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let history_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_create_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(spool_count, 0);
        assert_eq!(master_count, 0);
        assert_eq!(location_count, 0);
        assert_eq!(loan_count, 0);
        assert_eq!(history_count, 0);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "create_manual_spool_rolls_back_catalog_location_and_spool_when_history_fails failed: {message}"
        );
    }
}

#[test]
fn update_spool_weight_rolls_back_weight_reading_and_scale_when_history_fails() {
    let db_path = temp_db_path("update-weight-atomic-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "atomic_weight_spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Atomic weight".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#FFFFFF".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: None,
            })
            .map_err(|error| error.to_string())?;
        let history_before: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_weight_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_weight_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'WEIGHT_UPDATED'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced weight history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .update_spool_weight(
                "atomic_weight_spool",
                760,
                Some("atomic-test-scale"),
                WeightSource::Manual,
            )
            .expect_err("forced history failure should abort weight update");
        assert!(error.to_string().contains("forced weight history failure"));

        let spool = engine
            .db
            .get_spool_by_id("atomic_weight_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool after rolled-back weight update".to_string())?;
        let reading_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM weight_readings
                 WHERE spool_id = 'atomic_weight_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let scale_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM scales WHERE id = 'atomic-test-scale'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let history_after: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_weight_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(spool.current_weight_g, Some(1000));
        assert_eq!(spool.remaining_g, Some(1000));
        assert_eq!(reading_count, 0);
        assert_eq!(scale_count, 0);
        assert_eq!(history_after, history_before);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_weight_rolls_back_weight_reading_and_scale_when_history_fails failed: {message}"
        );
    }
}

#[test]
fn print_usage_without_any_grams_is_refused() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    let engine = InventoryEngine::new(db);
    for grams in [0, -5] {
        let error = engine
            .record_print_usage(RecordPrintUsageInput {
                printer_id: "printer".to_string(),
                spool_id: "spool".to_string(),
                grams,
                job_name: None,
                success: Some(true),
            })
            .unwrap_err();
        assert!(matches!(
            error,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "common.invalid_request",
                ..
            }
        ));
    }
}

#[test]
fn record_print_usage_rolls_back_job_weight_status_and_history_together() {
    let db_path = temp_db_path("record-print-atomic-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_printer(CreatePrinterInput {
                id: "atomic_printer".to_string(),
                model: "P1S".to_string(),
                name: "Atomic printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "atomic_print_spool".to_string(),
                material: "PETG".to_string(),
                filament_name: "Atomic print".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#2266AA".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Print rollback shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "atomic_printer".to_string(),
                slot_id: "atomic_printer_ams_1_slot_1".to_string(),
                spool_id: Some("atomic_print_spool".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;
        let spool_before = engine
            .db
            .get_spool_by_id("atomic_print_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected assigned spool".to_string())?;
        let history_before: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_print_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_print_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'PRINT_JOB_RECORDED'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced print history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .record_print_usage(RecordPrintUsageInput {
                printer_id: "atomic_printer".to_string(),
                spool_id: "atomic_print_spool".to_string(),
                grams: 125,
                job_name: Some("Rollback cube".to_string()),
                success: Some(true),
            })
            .expect_err("forced history failure should abort print usage");
        assert!(error.to_string().contains("forced print history failure"));

        let spool_after = engine
            .db
            .get_spool_by_id("atomic_print_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool after rolled-back print usage".to_string())?;
        let print_job_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM print_jobs
                 WHERE spool_id = 'atomic_print_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let reading_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM weight_readings
                 WHERE spool_id = 'atomic_print_spool' AND source = 'PRINT_JOB'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let scale_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM scales WHERE id = 'print-job'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let history_after: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_print_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(spool_after.current_weight_g, spool_before.current_weight_g);
        assert_eq!(spool_after.remaining_g, spool_before.remaining_g);
        assert_eq!(spool_after.status, spool_before.status);
        assert_eq!(print_job_count, 0);
        assert_eq!(reading_count, 0);
        assert_eq!(scale_count, 0);
        assert_eq!(history_after, history_before);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "record_print_usage_rolls_back_job_weight_status_and_history_together failed: {message}"
        );
    }
}

#[test]
fn empty_status_rolls_back_when_second_history_event_fails() {
    let db_path = temp_db_path("empty-status-atomic-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "atomic_status_spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Atomic status".to_string(),
                color_name: "Orange".to_string(),
                hex_color: Some("#FF8800".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: None,
            })
            .map_err(|error| error.to_string())?;
        let history_before: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_status_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_used_up_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'USED_UP'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced used-up history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .update_spool_status("atomic_status_spool", "EMPTY")
            .expect_err("second history failure should abort status update");
        assert!(error.to_string().contains("forced used-up history failure"));

        let spool = engine
            .db
            .get_spool_by_id("atomic_status_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool after status rollback".to_string())?;
        let history_after: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_status_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(spool.status, "IN_STOCK");
        assert!(!spool.purchase_price_batch_locked);
        assert_eq!(history_after, history_before);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("empty_status_rolls_back_when_second_history_event_fails failed: {message}");
    }
}

#[test]
fn assign_printer_slot_rolls_back_slot_and_spool_when_history_fails() {
    let db_path = temp_db_path("assign-slot-atomic-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_printer(CreatePrinterInput {
                id: "atomic_slot_printer".to_string(),
                model: "P1S".to_string(),
                name: "Atomic slot printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "atomic_slot_spool".to_string(),
                material: "ABS".to_string(),
                filament_name: "Atomic slot".to_string(),
                color_name: "Black".to_string(),
                hex_color: Some("#000000".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Original atomic shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_assignment_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'ASSIGNED_TO_AMS'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced assignment history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "atomic_slot_printer".to_string(),
                slot_id: "atomic_slot_printer_ams_1_slot_1".to_string(),
                spool_id: Some("atomic_slot_spool".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .expect_err("history failure should abort slot assignment");
        assert!(error
            .to_string()
            .contains("forced assignment history failure"));

        let spool = engine
            .db
            .get_spool_by_id("atomic_slot_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool after assignment rollback".to_string())?;
        let overview = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let slot = overview[0]
            .slots
            .iter()
            .find(|slot| slot.slot_id == "atomic_slot_printer_ams_1_slot_1")
            .ok_or_else(|| "expected printer slot after rollback".to_string())?;
        let assignment_history_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'atomic_slot_spool'
                   AND event_type = 'ASSIGNED_TO_AMS'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert!(slot.spool_id.is_none());
        assert_eq!(spool.status, "IN_STOCK");
        assert_eq!(spool.location_id, spool.home_location_id);
        assert_eq!(
            location_name(&engine.db, spool.location_id.as_deref()).as_deref(),
            Some("Original atomic shelf")
        );
        assert_eq!(assignment_history_count, 0);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "assign_printer_slot_rolls_back_slot_and_spool_when_history_fails failed: {message}"
        );
    }
}

#[test]
fn printer_slot_operation_unweighed_load_preserves_weight_and_rejects_changed_placement() {
    let db_path = temp_db_path("unweighed-load");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|e| e.to_string())?;
        db.apply_schema().map_err(|e| e.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, _, incoming_id) =
            seed_printer_slot_operation_fixture(&engine, "unweighed_load")?;
        let input = PrinterSlotOperationInput {
            printer_id: printer_id.clone(),
            slot_id: slot_id.clone(),
            expected_current_spool_id: None,
            target_spool_id: Some(incoming_id.clone()),
            outgoing_measured_total_g: None,
            incoming_measured_total_g: None,
        };
        let occupied = printer_slot_operation_snapshot(&engine)?;
        assert!(engine.operate_printer_slot(input.clone()).is_err());
        assert_eq!(printer_slot_operation_snapshot(&engine)?, occupied);
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id,
                slot_id: slot_id.clone(),
                spool_id: None,
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|e| e.to_string())?;
        engine.db.connection().execute(
            "UPDATE filament_spools SET current_weight_g = 437, remaining_g = 437 WHERE id = ?1",
            [&incoming_id],
        ).map_err(|e| e.to_string())?;
        let before = printer_slot_operation_snapshot(&engine)?;
        engine
            .operate_printer_slot(input.clone())
            .map_err(|e| e.to_string())?;
        let spool = engine
            .db
            .get_spool_by_id(&incoming_id)
            .map_err(|e| e.to_string())?
            .unwrap();
        assert_eq!(spool.current_weight_g, Some(437));
        assert_eq!(spool.remaining_g, Some(437));
        assert_eq!(spool.status, "ASSIGNED");
        let assigned: String = engine
            .db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id = ?1",
                [&slot_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        assert_eq!(assigned, incoming_id);
        let after = printer_slot_operation_snapshot(&engine)?;
        for table in ["weight_readings", "print_jobs", "scales", "spool_loans"] {
            assert_eq!(
                after[table], before[table],
                "loading is not a weight measurement"
            );
        }
        assert_eq!(
            after["spool_history_events"].len(),
            before["spool_history_events"].len() + 1
        );
        assert!(engine.operate_printer_slot(input.clone()).is_err());
        assert_eq!(
            printer_slot_operation_snapshot(&engine)?,
            after,
            "retry cannot add history or move the spool"
        );
        engine
            .create_printer(CreatePrinterInput {
                id: "other_printer".into(),
                model: "P1S".into(),
                name: "Other printer".into(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|e| e.to_string())?;
        let before_move = printer_slot_operation_snapshot(&engine)?;
        assert!(engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: "other_printer".into(),
                slot_id: "other_printer_ams_1_slot_1".into(),
                ..input
            })
            .is_err());
        assert_eq!(printer_slot_operation_snapshot(&engine)?, before_move);
        Ok(())
    })();
    let _ = std::fs::remove_file(&db_path);
    result.unwrap();
}

#[test]
fn printer_slot_operation_unweighed_load_rolls_back_when_history_fails() {
    let db_path = temp_db_path("unweighed-load-rollback");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|e| e.to_string())?;
        db.apply_schema().map_err(|e| e.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, _, incoming_id) =
            seed_printer_slot_operation_fixture(&engine, "unweighed_rollback")?;
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                spool_id: None,
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|e| e.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_load_history BEFORE INSERT ON spool_history_events
             WHEN NEW.event_type = 'ASSIGNED_TO_AMS'
             BEGIN SELECT RAISE(ABORT, 'forced load history failure'); END;",
            )
            .map_err(|e| e.to_string())?;
        let before = printer_slot_operation_snapshot(&engine)?;
        let error = engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id,
                slot_id,
                expected_current_spool_id: None,
                target_spool_id: Some(incoming_id),
                outgoing_measured_total_g: None,
                incoming_measured_total_g: None,
            })
            .unwrap_err();
        assert!(error.to_string().contains("forced load history failure"));
        assert_eq!(printer_slot_operation_snapshot(&engine)?, before);
        Ok(())
    })();
    let _ = std::fs::remove_file(&db_path);
    result.unwrap();
}

#[test]
fn printer_slot_operation_measures_assigned_spool_once_without_reassigning() {
    let db_path = temp_db_path("slot-operation-same-spool");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, spool_id, _) =
            seed_printer_slot_operation_fixture(&engine, "atomic_same_spool")?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools
             SET current_weight_g = 500, remaining_g = 500, spool_tare_weight_g = 200,
                 rfid_tag = 'same-spool-tag', rfid_observed_at = '2026-09-01T12:00:00Z'
             WHERE id = ?1",
                [&spool_id],
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE ams_slots
             SET last_seen_at = '2026-09-01T12:00:00Z',
                 rfid_override_tray_uuid = 'same-spool-tray',
                 rfid_override_color_hex = '#123456',
                 live_cache_cleared_at = '2026-08-31T12:00:00Z'
             WHERE id = ?1",
                [&slot_id],
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "INSERT INTO bambu_estimated_slot_assignments(slot_id,spool_id) VALUES (?1,?2)",
                rusqlite::params![slot_id, spool_id],
            )
            .map_err(|e| e.to_string())?;
        let before = printer_slot_operation_snapshot(&engine)?;
        let old_spool = engine
            .db
            .get_spool_by_id(&spool_id)
            .map_err(|error| error.to_string())?
            .ok_or("missing assigned spool")?;
        let input = PrinterSlotOperationInput {
            printer_id: printer_id.clone(),
            slot_id,
            expected_current_spool_id: Some(spool_id.clone()),
            target_spool_id: Some(spool_id.clone()),
            outgoing_measured_total_g: None,
            incoming_measured_total_g: Some(600),
        };

        engine
            .operate_printer_slot(input.clone())
            .map_err(|error| error.to_string())?;

        let spool = engine
            .db
            .get_spool_by_id(&spool_id)
            .map_err(|error| error.to_string())?
            .ok_or("missing measured spool")?;
        assert_eq!(spool.current_weight_g, Some(400));
        assert_eq!(spool.remaining_g, Some(400));
        assert_eq!(spool.status, "ASSIGNED");
        assert_eq!(spool.location_id, old_spool.location_id);
        assert_eq!(spool.home_location_id, old_spool.home_location_id);
        assert_eq!(spool.rfid_tag, old_spool.rfid_tag);
        assert_eq!(spool.rfid_observed_at, old_spool.rfid_observed_at);
        let after = printer_slot_operation_snapshot(&engine)?;
        for table in [
            "ams_slots",
            "bambu_estimated_slot_assignments",
            "settings",
            "printer_live_events",
            "printer_live_usage_sessions",
            "printer_live_usage_session_spools",
        ] {
            assert_eq!(
                after[table], before[table],
                "{table} must not be reassigned or reset"
            );
        }
        assert_eq!(after["print_jobs"].len(), before["print_jobs"].len());
        assert_eq!(
            after["weight_readings"].len(),
            before["weight_readings"].len() + 1
        );
        assert_eq!(
            after["spool_history_events"].len(),
            before["spool_history_events"].len() + 1
        );

        engine
            .operate_printer_slot(input)
            .map_err(|error| error.to_string())?;
        assert_eq!(
            printer_slot_operation_snapshot(&engine)?,
            after,
            "retry must preserve full history, jobs, readings, spool state, and revisions"
        );
        Ok(())
    })();
    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("printer_slot_operation_measures_assigned_spool_once_without_reassigning failed: {message}");
    }
}

#[test]
fn printer_slot_operation_same_spool_increase_and_zero_preserve_assignment() {
    let db_path = temp_db_path("slot-operation-same-spool-increase-zero");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, spool_id, _) =
            seed_printer_slot_operation_fixture(&engine, "atomic_same_spool_bounds")?;
        let before = printer_slot_operation_snapshot(&engine)?;
        let mut input = PrinterSlotOperationInput {
            printer_id: printer_id.clone(),
            slot_id,
            expected_current_spool_id: Some(spool_id.clone()),
            target_spool_id: Some(spool_id.clone()),
            outgoing_measured_total_g: None,
            incoming_measured_total_g: Some(1300),
        };
        engine
            .operate_printer_slot(input.clone())
            .map_err(|error| error.to_string())?;
        let increased = engine
            .db
            .get_spool_by_id(&spool_id)
            .map_err(|error| error.to_string())?
            .ok_or("missing increased spool")?;
        assert_eq!(increased.remaining_g, Some(1050));
        assert_eq!(increased.status, "ASSIGNED");
        let after_increase = printer_slot_operation_snapshot(&engine)?;
        assert_eq!(after_increase["print_jobs"], before["print_jobs"]);
        assert_eq!(after_increase["ams_slots"], before["ams_slots"]);
        assert_eq!(
            after_increase["weight_readings"].len(),
            before["weight_readings"].len() + 1
        );
        assert_eq!(
            after_increase["spool_history_events"].len(),
            before["spool_history_events"].len() + 1
        );
        engine
            .operate_printer_slot(input.clone())
            .map_err(|error| error.to_string())?;
        assert_eq!(printer_slot_operation_snapshot(&engine)?, after_increase);

        input.incoming_measured_total_g = Some(0);
        engine
            .operate_printer_slot(input.clone())
            .map_err(|error| error.to_string())?;
        let empty = engine
            .db
            .get_spool_by_id(&spool_id)
            .map_err(|error| error.to_string())?
            .ok_or("missing empty spool")?;
        assert_eq!(empty.remaining_g, Some(0));
        assert_eq!(empty.current_weight_g, Some(0));
        assert_eq!(empty.status, "ASSIGNED");
        assert_eq!(empty.location_id, increased.location_id);
        let after_zero = printer_slot_operation_snapshot(&engine)?;
        assert_eq!(after_zero["ams_slots"], before["ams_slots"]);
        assert_eq!(after_zero["print_jobs"], before["print_jobs"]);
        engine
            .operate_printer_slot(input)
            .map_err(|error| error.to_string())?;
        assert_eq!(printer_slot_operation_snapshot(&engine)?, after_zero);
        Ok(())
    })();
    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("printer_slot_operation_same_spool_increase_and_zero_preserve_assignment failed: {message}");
    }
}

#[test]
fn printer_slot_operation_same_spool_rejects_invalid_stale_and_loaned_requests_without_writes() {
    let db_path = temp_db_path("slot-operation-same-spool-rejections");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, spool_id, other_spool_id) =
            seed_printer_slot_operation_fixture(&engine, "atomic_same_spool_rejections")?;
        let input = PrinterSlotOperationInput {
            printer_id: printer_id.clone(),
            slot_id: slot_id.clone(),
            expected_current_spool_id: Some(spool_id.clone()),
            target_spool_id: Some(spool_id.clone()),
            outgoing_measured_total_g: None,
            incoming_measured_total_g: Some(600),
        };
        let before = printer_slot_operation_snapshot(&engine)?;
        for invalid in [
            PrinterSlotOperationInput {
                incoming_measured_total_g: None,
                ..input.clone()
            },
            PrinterSlotOperationInput {
                outgoing_measured_total_g: Some(600),
                ..input.clone()
            },
            PrinterSlotOperationInput {
                incoming_measured_total_g: Some(-1),
                ..input.clone()
            },
            PrinterSlotOperationInput {
                slot_id: format!("{printer_id}_ext_slot_1"),
                expected_current_spool_id: None,
                target_spool_id: None,
                ..input.clone()
            },
        ] {
            assert!(matches!(
                engine.operate_printer_slot(invalid),
                Err(super::InventoryError::InvalidOperation {
                    code: "printers.slot_operation_invalid",
                    ..
                })
            ));
            assert_eq!(printer_slot_operation_snapshot(&engine)?, before);
        }
        let stale = PrinterSlotOperationInput {
            expected_current_spool_id: Some(other_spool_id.clone()),
            target_spool_id: Some(other_spool_id),
            ..input.clone()
        };
        assert!(matches!(
            engine.operate_printer_slot(stale),
            Err(super::InventoryError::InvalidOperation {
                code: "printers.slot_operation_stale",
                ..
            })
        ));
        assert_eq!(printer_slot_operation_snapshot(&engine)?, before);

        engine
            .lend_spool(super::LendSpoolInput {
                spool_id: spool_id.clone(),
                borrower_name: "Loan guard".to_string(),
                counterparty_contact: None,
                grams_out: Some(1000),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        // A legacy inconsistent slot must still respect its active outbound loan.
        engine
            .db
            .connection()
            .execute(
                "UPDATE ams_slots SET spool_id = ?1 WHERE id = ?2",
                [&spool_id, &slot_id],
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools SET status = 'ASSIGNED' WHERE id = ?1",
                [&spool_id],
            )
            .map_err(|error| error.to_string())?;
        let before_loan_rejection = printer_slot_operation_snapshot(&engine)?;
        assert!(matches!(
            engine.operate_printer_slot(input),
            Err(super::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            })
        ));
        assert_eq!(
            printer_slot_operation_snapshot(&engine)?,
            before_loan_rejection
        );
        Ok(())
    })();
    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("printer_slot_operation_same_spool_rejects_invalid_stale_and_loaned_requests_without_writes failed: {message}");
    }
}

#[test]
fn printer_slot_operation_same_spool_rolls_back_weight_when_history_fails() {
    let db_path = temp_db_path("slot-operation-same-spool-rollback");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, spool_id, _) =
            seed_printer_slot_operation_fixture(&engine, "atomic_same_spool_rollback")?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_same_spool_usage_history
             BEFORE INSERT ON spool_history_events
             WHEN NEW.event_type = 'WEIGHT_UPDATED'
             BEGIN
                 SELECT RAISE(ABORT, 'forced same spool history failure');
             END;",
            )
            .map_err(|error| error.to_string())?;
        let before = printer_slot_operation_snapshot(&engine)?;
        let error = engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id,
                slot_id,
                expected_current_spool_id: Some(spool_id.clone()),
                target_spool_id: Some(spool_id),
                outgoing_measured_total_g: None,
                incoming_measured_total_g: Some(600),
            })
            .expect_err("late history failure must roll back weight, readings, and revisions");
        assert!(error
            .to_string()
            .contains("forced same spool history failure"));
        assert_eq!(printer_slot_operation_snapshot(&engine)?, before);
        Ok(())
    })();
    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("printer_slot_operation_same_spool_rolls_back_weight_when_history_fails failed: {message}");
    }
}

#[test]
fn printer_slot_operation_legacy_clear_with_an_outgoing_measurement_records_consumption() {
    let db_path = temp_db_path("slot-operation-clear");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, outgoing_spool_id, _) =
            seed_printer_slot_operation_fixture(&engine, "atomic_clear")?;

        engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing_spool_id.clone()),
                target_spool_id: None,
                outgoing_measured_total_g: Some(850),
                incoming_measured_total_g: None,
            })
            .map_err(|error| error.to_string())?;

        let slot_spool_id: Option<String> = engine
            .db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id = ?1",
                [&slot_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let outgoing = engine
            .db
            .get_spool_by_id(&outgoing_spool_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing outgoing spool".to_string())?;
        let used_grams: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT material_used_g FROM print_jobs WHERE printer_id = ?1 AND spool_id = ?2",
                [&printer_id, &outgoing_spool_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(slot_spool_id, None);
        assert_eq!(outgoing.remaining_g, Some(600));
        assert_eq!(outgoing.current_weight_g, Some(600));
        assert_eq!(outgoing.status, "IN_STOCK");
        assert_eq!(outgoing.location_id, outgoing.home_location_id);
        assert_eq!(used_grams, 400);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "printer_slot_operation_legacy_clear_with_an_outgoing_measurement_records_consumption failed: {message}"
        );
    }
}

#[test]
fn printer_slot_operation_replaces_spool_and_applies_both_measured_totals() {
    let db_path = temp_db_path("slot-operation-replace");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, outgoing_spool_id, incoming_spool_id) =
            seed_printer_slot_operation_fixture(&engine, "atomic_replace")?;

        engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing_spool_id.clone()),
                target_spool_id: Some(incoming_spool_id.clone()),
                outgoing_measured_total_g: Some(850),
                incoming_measured_total_g: Some(900),
            })
            .map_err(|error| error.to_string())?;

        let slot_spool_id: Option<String> = engine
            .db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id = ?1",
                [&slot_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let outgoing = engine
            .db
            .get_spool_by_id(&outgoing_spool_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing outgoing spool".to_string())?;
        let incoming = engine
            .db
            .get_spool_by_id(&incoming_spool_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing incoming spool".to_string())?;
        let outgoing_used_grams: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT material_used_g FROM print_jobs WHERE printer_id = ?1 AND spool_id = ?2",
                [&printer_id, &outgoing_spool_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(slot_spool_id.as_deref(), Some(incoming_spool_id.as_str()));
        assert_eq!(outgoing.remaining_g, Some(600));
        assert_eq!(outgoing.status, "IN_STOCK");
        assert_eq!(outgoing_used_grams, 400);
        assert_eq!(incoming.remaining_g, Some(800));
        assert_eq!(incoming.current_weight_g, Some(800));
        assert_eq!(incoming.status, "ASSIGNED");
        assert_eq!(
            incoming.location_id,
            Some(format!("Printer:atomic_replace printer:{slot_id}"))
        );
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "printer_slot_operation_replaces_spool_and_applies_both_measured_totals failed: {message}"
        );
    }
}

#[test]
fn printer_slot_operation_rolls_back_outgoing_usage_assignment_and_incoming_weight() {
    let db_path = temp_db_path("slot-operation-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, outgoing_spool_id, incoming_spool_id) =
            seed_printer_slot_operation_fixture(&engine, "atomic_rollback")?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_incoming_weight_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'WEIGHT_UPDATED'
                  AND NEW.spool_id = 'atomic_rollback_incoming'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced incoming weight failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing_spool_id.clone()),
                target_spool_id: Some(incoming_spool_id.clone()),
                outgoing_measured_total_g: Some(850),
                incoming_measured_total_g: Some(900),
            })
            .expect_err("late incoming failure must roll back the entire slot operation");
        assert!(error.to_string().contains("forced incoming weight failure"));

        let slot_spool_id: Option<String> = engine
            .db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id = ?1",
                [&slot_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let outgoing = engine
            .db
            .get_spool_by_id(&outgoing_spool_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing outgoing spool".to_string())?;
        let incoming = engine
            .db
            .get_spool_by_id(&incoming_spool_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing incoming spool".to_string())?;
        let print_job_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM print_jobs WHERE spool_id = ?1",
                [&outgoing_spool_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(slot_spool_id.as_deref(), Some(outgoing_spool_id.as_str()));
        assert_eq!(outgoing.remaining_g, Some(1000));
        assert_eq!(outgoing.status, "ASSIGNED");
        assert_eq!(incoming.remaining_g, Some(1000));
        assert_eq!(incoming.status, "IN_STOCK");
        assert_eq!(print_job_count, 0);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "printer_slot_operation_rolls_back_outgoing_usage_assignment_and_incoming_weight failed: {message}"
        );
    }
}

#[test]
fn printer_slot_operation_rejects_stale_missing_negative_and_invalid_targets_without_writes() {
    let db_path = temp_db_path("slot-operation-validation");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        let (printer_id, slot_id, outgoing_spool_id, incoming_spool_id) =
            seed_printer_slot_operation_fixture(&engine, "atomic_validation")?;

        let stale = engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: None,
                target_spool_id: Some(incoming_spool_id.clone()),
                outgoing_measured_total_g: Some(850),
                incoming_measured_total_g: Some(900),
            })
            .expect_err("null expectation must fail closed for an occupied slot");
        assert!(matches!(
            stale,
            super::InventoryError::InvalidOperation {
                code: "printers.slot_operation_stale",
                ..
            }
        ));

        for invalid_input in [
            PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing_spool_id.clone()),
                target_spool_id: Some(incoming_spool_id.clone()),
                outgoing_measured_total_g: None,
                incoming_measured_total_g: Some(-1),
            },
            PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing_spool_id.clone()),
                target_spool_id: Some(incoming_spool_id.clone()),
                outgoing_measured_total_g: Some(-1),
                incoming_measured_total_g: Some(900),
            },
        ] {
            assert!(matches!(
                engine.operate_printer_slot(invalid_input),
                Err(super::InventoryError::InvalidOperation {
                    code: "printers.slot_operation_invalid",
                    ..
                })
            ));
        }

        let missing_target = engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing_spool_id.clone()),
                target_spool_id: Some("missing_target".to_string()),
                outgoing_measured_total_g: Some(850),
                incoming_measured_total_g: Some(900),
            })
            .expect_err("missing target must be rejected before writes");
        assert!(matches!(missing_target, super::InventoryError::NotFound));

        engine
            .update_spool_status(&incoming_spool_id, "EMPTY")
            .map_err(|error| error.to_string())?;
        let invalid_target = engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing_spool_id.clone()),
                target_spool_id: Some(incoming_spool_id.clone()),
                outgoing_measured_total_g: Some(850),
                incoming_measured_total_g: Some(900),
            })
            .expect_err("empty target must be rejected before writes");
        assert!(matches!(
            invalid_target,
            super::InventoryError::InvalidOperation {
                code: "printers.slot_operation_invalid",
                ..
            }
        ));

        let slot_spool_id: Option<String> = engine
            .db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id = ?1",
                [&slot_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let outgoing = engine
            .db
            .get_spool_by_id(&outgoing_spool_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing outgoing spool".to_string())?;
        let print_job_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM print_jobs WHERE spool_id = ?1",
                [&outgoing_spool_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(slot_spool_id.as_deref(), Some(outgoing_spool_id.as_str()));
        assert_eq!(outgoing.remaining_g, Some(1000));
        assert_eq!(outgoing.status, "ASSIGNED");
        assert_eq!(print_job_count, 0);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "printer_slot_operation_rejects_stale_missing_negative_and_invalid_targets_without_writes failed: {message}"
        );
    }
}

#[test]
fn return_spool_loan_rolls_back_loan_weight_and_reading_when_history_fails() {
    let db_path = temp_db_path("loan-return-atomic-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "atomic_loan_spool".to_string(),
                material: "PETG".to_string(),
                filament_name: "Atomic loan".to_string(),
                color_name: "Green".to_string(),
                hex_color: Some("#338844".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(900),
                location: Some("Loan shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "atomic_loan_spool".to_string(),
                borrower_name: "Atomic borrower".to_string(),
                counterparty_contact: None,
                grams_out: Some(850),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_loan_return_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'LOAN_RETURNED'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced loan-return history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id.clone(),
                returned_grams: 620,
                note: Some("Should roll back".to_string()),
            })
            .expect_err("history failure should abort loan return");
        assert!(error
            .to_string()
            .contains("forced loan-return history failure"));

        let loan_state: (String, Option<String>, Option<i64>) = engine
            .db
            .connection()
            .query_row(
                "SELECT loan_status, returned_at, returned_grams
                 FROM spool_loans
                 WHERE id = ?1",
                [&loan.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|error| error.to_string())?;
        let spool = engine
            .db
            .get_spool_by_id("atomic_loan_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool after loan rollback".to_string())?;
        let return_reading_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM weight_readings
                 WHERE spool_id = 'atomic_loan_spool' AND source = 'LOAN_RETURN'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        assert_eq!(loan_state, ("ACTIVE".to_string(), None, None));
        assert_eq!(spool.status, "BORROWED");
        assert_eq!(spool.current_weight_g, Some(850));
        assert_eq!(spool.remaining_g, Some(850));
        assert_eq!(return_reading_count, 0);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "return_spool_loan_rolls_back_loan_weight_and_reading_when_history_fails failed: {message}"
        );
    }
}

#[test]
fn active_printer_setting_rolls_back_when_revision_bump_fails() {
    let db_path = temp_db_path("active-printer-atomic-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_printer(CreatePrinterInput {
                id: "atomic_active_printer".to_string(),
                model: "P1S".to_string(),
                name: "Atomic active printer".to_string(),
                ams_units: Some(0),
                slots_per_ams: Some(4),
            })
            .map_err(|error| error.to_string())?;
        let revision_before = engine
            .db
            .library_domain_revisions()
            .map_err(|error| error.to_string())?
            .printers;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_active_printer_revision
                 BEFORE UPDATE ON library_domain_revisions
                 WHEN OLD.domain = 'printers'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced printer revision failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .set_active_printer(Some("atomic_active_printer"))
            .expect_err("revision failure should abort active-printer setting");
        assert!(error
            .to_string()
            .contains("forced printer revision failure"));

        assert_eq!(
            engine
                .get_active_printer()
                .map_err(|error| error.to_string())?,
            None
        );
        assert_eq!(
            engine
                .db
                .library_domain_revisions()
                .map_err(|error| error.to_string())?
                .printers,
            revision_before
        );
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("active_printer_setting_rolls_back_when_revision_bump_fails failed: {message}");
    }
}

#[test]
fn active_printer_changes_increment_printer_revision_once() {
    let db_path = temp_db_path("active-printer-revision");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "P1S".to_string(),
                name: "Workshop".to_string(),
                ams_units: Some(0),
                slots_per_ams: Some(4),
            })
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .library_domain_revisions()
            .map_err(|error| error.to_string())?
            .printers;

        engine
            .set_active_printer(Some(" printer_1 "))
            .map_err(|error| error.to_string())?;
        assert_eq!(
            engine
                .db
                .library_domain_revisions()
                .map_err(|error| error.to_string())?
                .printers,
            before + 1
        );
        engine
            .set_active_printer(Some("printer_1"))
            .map_err(|error| error.to_string())?;
        assert_eq!(
            engine
                .db
                .library_domain_revisions()
                .map_err(|error| error.to_string())?
                .printers,
            before + 1
        );
        engine
            .set_active_printer(None)
            .map_err(|error| error.to_string())?;
        assert_eq!(
            engine
                .db
                .library_domain_revisions()
                .map_err(|error| error.to_string())?
                .printers,
            before + 2
        );
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("active_printer_changes_increment_printer_revision_once failed: {message}");
    }
}

#[test]
fn create_manual_borrowed_in_spool_registers_inbound_loan() {
    let db_path = temp_db_path("create-manual-borrowed-in");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "borrowed_spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Sky Blue".to_string(),
                hex_color: Some("#88ccff".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("borrowed-qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Alice".to_string()),
                owner_contact: Some("alice@example.com".to_string()),
                ownership_note: Some("Return after the prototype batch".to_string()),
                initial_weight_g: Some(850),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let created_spool = engine
            .db
            .get_spool_by_id("borrowed_spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected borrowed spool to exist".to_string())?;
        assert_eq!(created_spool.ownership_type, "BORROWED_IN");
        assert_eq!(created_spool.owner_name.as_deref(), Some("Alice"));
        assert_eq!(
            created_spool.owner_contact.as_deref(),
            Some("alice@example.com")
        );

        let backup = engine
            .db
            .export_full_backup_json()
            .map_err(|error| error.to_string())?;
        let parsed: serde_json::Value =
            serde_json::from_str(&backup).map_err(|error| error.to_string())?;
        let loan_rows = parsed
            .get("tables")
            .and_then(|tables| tables.get("spool_loans"))
            .and_then(|rows| rows.as_array())
            .ok_or_else(|| "expected spool_loans table in backup export".to_string())?;
        let borrowed_in_loan = loan_rows
            .iter()
            .find(|row| {
                row.get("spool_id")
                    .and_then(|value| value.as_str())
                    .map(|value| value == "borrowed_spool_1")
                    .unwrap_or(false)
            })
            .ok_or_else(|| "expected inbound loan row for borrowed spool".to_string())?;

        assert_eq!(
            borrowed_in_loan
                .get("loan_direction")
                .and_then(|value| value.as_str()),
            Some("INBOUND")
        );
        assert_eq!(
            borrowed_in_loan
                .get("loan_status")
                .and_then(|value| value.as_str()),
            Some("ACTIVE")
        );
        assert_eq!(
            borrowed_in_loan
                .get("counterparty_name")
                .and_then(|value| value.as_str()),
            Some("Alice")
        );
        assert_eq!(
            borrowed_in_loan
                .get("grams_out")
                .and_then(|value| value.as_i64()),
            Some(850)
        );

        let outbound_loans = engine
            .list_spool_loans(20, true)
            .map_err(|error| error.to_string())?;
        assert!(outbound_loans.is_empty());

        let active_outbound_loans = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert!(active_outbound_loans.is_empty());

        let lend_result = engine.lend_spool(super::LendSpoolInput {
            spool_id: "borrowed_spool_1".to_string(),
            borrower_name: "Bob".to_string(),
            counterparty_contact: None,
            grams_out: Some(850),
            note: None,
            expected_return_at: None,
        });
        assert!(lend_result.is_err());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("create_manual_borrowed_in_spool_registers_inbound_loan test failed: {message}");
    }
}

#[test]
fn create_and_update_spool_status_write_canonical_tokens() {
    let db_path = temp_db_path("canonical-status-write-boundary");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_legacy_status".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#2563EB".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("legacy-status-qr".to_string()),
                status: Some("lost".to_string()),
                ownership_type: Some("borrowed-in".to_string()),
                owner_name: Some("Ada".to_string()),
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(900),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let created_spool = engine
            .db
            .get_spool_by_id("spool_legacy_status")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected created spool".to_string())?;
        assert_eq!(created_spool.status, "LOST");
        assert_eq!(created_spool.ownership_type, "BORROWED_IN");

        engine
            .update_spool_status("spool_legacy_status", "loaned out")
            .map_err(|error| error.to_string())?;
        let updated_spool = engine
            .db
            .get_spool_by_id("spool_legacy_status")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected updated spool".to_string())?;
        assert_eq!(updated_spool.status, "BORROWED");

        let history_rows = engine
            .list_spool_history("spool_legacy_status", 20)
            .map_err(|error| error.to_string())?;
        assert!(history_rows.iter().any(|row| {
            row.event_type == "STATUS_UPDATED"
                && row
                    .payload_json
                    .get("status")
                    .and_then(|value| value.as_str())
                    == Some("BORROWED")
        }));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("create_and_update_spool_status_write_canonical_tokens failed: {message}");
    }
}

#[test]
fn create_spool_with_location_persists_location_and_home_location() {
    let db_path = temp_db_path("create-spool-with-location");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        let master_id = engine
            .db
            .upsert_manual_master(ManualMasterInput {
                material: "PETG",
                filament_name: "HS",
                color_name: "Blue",
                hex_color: Some("#3366ff"),
                product_url: None,
                vendor: Some("eSUN"),
                default_weight: Some(1000),
            })
            .map_err(|error| error.to_string())?;

        engine
            .create_spool(CreateSpoolInput {
                id: "spool_1".to_string(),
                master_id,
                qr_code: None,
                status: "IN_STOCK".to_string(),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(1000),
                location_id: Some("Shelf G".to_string()),
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                purchase_currency: None,
                supplier_reference: None,
            })
            .map_err(|error| error.to_string())?;

        let spool = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected created spool".to_string())?;
        assert_eq!(spool.location_id, spool.home_location_id);
        assert_ne!(spool.location_id.as_deref(), Some("Shelf G"));
        assert_eq!(
            location_name(&engine.db, spool.location_id.as_deref()).as_deref(),
            Some("Shelf G")
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("create_spool_with_location_persists_location_and_home_location failed: {message}");
    }
}

#[test]
fn delete_spool_clears_printer_slot_assignment_and_remains_purgeable() {
    let db_path = temp_db_path("delete-spool-clears-slot");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "P1S".to_string(),
                name: "Bambu Lab P1S".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(4),
            })
            .map_err(|error| error.to_string())?;
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Green".to_string(),
                hex_color: Some("#00B140".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("delete-slot-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let original_home_location_id = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .and_then(|spool| spool.home_location_id)
            .ok_or_else(|| "expected original home location".to_string())?;

        let slot_id = "printer_1_ams_1_slot_1";
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: slot_id.to_string(),
                spool_id: Some("spool_1".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        engine
            .delete_spool(DeleteSpoolInput {
                spool_id: "spool_1".to_string(),
                reason: Some("Removed from active inventory".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let printer_overview = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let slot = printer_overview[0]
            .slots
            .iter()
            .find(|slot| slot.slot_id == slot_id)
            .ok_or_else(|| "expected assigned slot to exist".to_string())?;
        assert!(slot.spool_id.is_none());

        let stored_spool = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected soft-deleted spool to remain for history".to_string())?;
        assert_eq!(stored_spool.status, "DELETED");
        assert!(stored_spool.location_id.is_none());
        assert!(stored_spool.home_location_id.is_none());
        assert!(stored_spool.purchase_price_batch_locked);

        let active_spools = engine
            .list_spools(20, 0)
            .map_err(|error| error.to_string())?;
        assert!(active_spools.is_empty());

        let history_rows = engine
            .list_spool_history("spool_1", 20)
            .map_err(|error| error.to_string())?;
        let deleted_event = history_rows
            .iter()
            .find(|row| row.event_type == "DELETED")
            .ok_or_else(|| "expected deleted history event".to_string())?;
        assert_eq!(
            deleted_event.payload_json["snapshot"]["home_location_id"].as_str(),
            Some(original_home_location_id.as_str())
        );

        engine
            .purge_spool(PurgeSpoolInput {
                spool_id: "spool_1".to_string(),
                reason: Some("Permanent cleanup after review".to_string()),
            })
            .map_err(|error| error.to_string())?;
        assert!(engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .is_none());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "delete_spool_clears_printer_slot_assignment_and_remains_purgeable failed: {message}"
        );
    }
}

#[test]
fn purge_spool_waits_for_another_writer_to_finish() {
    let db_path = temp_db_path("purge-spool-waits-for-writer");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "contended_spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#2563EB".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let (locked, writer_is_active) = std::sync::mpsc::channel();
        let writer_path = db_path.clone();
        let writer = std::thread::spawn(move || {
            let writer = FilamentDatabase::open(&writer_path).expect("open second connection");
            writer
                .with_write_transaction(|_| {
                    locked.send(()).expect("report the write lock");
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    Ok(())
                })
                .expect("finish the other write");
        });
        writer_is_active.recv().map_err(|error| error.to_string())?;
        let purged = engine.purge_spool(PurgeSpoolInput {
            spool_id: "contended_spool".to_string(),
            reason: None,
        });
        writer
            .join()
            .map_err(|_| "the other writer panicked".to_string())?;

        purged.map_err(|error| error.to_string())?;
        assert!(engine
            .db
            .get_spool_by_id("contended_spool")
            .map_err(|error| error.to_string())?
            .is_none());
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("purge_spool_waits_for_another_writer_to_finish failed: {message}");
    }
}

#[test]
fn delete_and_purge_spool_reject_active_loan() {
    let db_path = temp_db_path("delete-spool-active-loan");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#2563EB".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("active-loan-delete-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;
        engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "spool_1".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: None,
                grams_out: Some(800),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;

        let delete_result = engine.delete_spool(DeleteSpoolInput {
            spool_id: "spool_1".to_string(),
            reason: Some("Accidental delete attempt".to_string()),
        });
        assert!(matches!(
            delete_result,
            Err(
                crate::backend::database_result::InventoryError::InvalidOperation {
                    code: "inventory.spool.active_loan",
                    ..
                }
            )
        ));

        let purge_result = engine.purge_spool(PurgeSpoolInput {
            spool_id: "spool_1".to_string(),
            reason: Some("Accidental permanent delete attempt".to_string()),
        });
        assert!(matches!(
            purge_result,
            Err(
                crate::backend::database_result::InventoryError::InvalidOperation {
                    code: "inventory.spool.active_loan",
                    ..
                }
            )
        ));

        let stored_spool = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected loaned spool to remain".to_string())?;
        assert_eq!(stored_spool.status, "BORROWED");
        assert_eq!(
            stored_spool.location_id.as_deref(),
            Some("Loaned to: Alice")
        );

        let active_loans = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active_loans.len(), 1);

        let history_rows = engine
            .list_spool_history("spool_1", 20)
            .map_err(|error| error.to_string())?;
        assert!(!history_rows.iter().any(|row| row.event_type == "DELETED"));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("delete_and_purge_spool_reject_active_loan test failed: {message}");
    }
}

#[test]
fn return_borrowed_in_spool_hands_back_and_hides_from_inventory() {
    let db_path = temp_db_path("return-borrowed-in");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "P1S".to_string(),
                name: "Bambu Lab P1S".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(4),
            })
            .map_err(|error| error.to_string())?;

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "borrowed_spool_2".to_string(),
                material: "PETG".to_string(),
                filament_name: "Translucent".to_string(),
                color_name: "Orange".to_string(),
                hex_color: Some("#ff9a3d".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("borrowed-qr-2".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Carla".to_string()),
                owner_contact: Some("carla@example.com".to_string()),
                ownership_note: Some("Return once fit-checks are done".to_string()),
                initial_weight_g: Some(820),
                location: Some("Shelf B".to_string()),
            })
            .map_err(|error| error.to_string())?;

        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: "printer_1_ext_slot_1".to_string(),
                spool_id: Some("borrowed_spool_2".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_weight("borrowed_spool_2", 610, None, WeightSource::Manual)
            .map_err(|error| error.to_string())?;

        let inbound_loans = engine
            .list_spool_loans_for_direction(20, true, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_loans.len(), 1);

        let returned = engine
            .return_inbound_spool_loan(ReturnSpoolLoanInput {
                loan_id: inbound_loans[0].loan.id.clone(),
                returned_grams: 610,
                note: Some("Owner picked it up".to_string()),
            })
            .map_err(|error| error.to_string())?;

        assert_eq!(returned.loan_direction, "INBOUND");
        assert_eq!(returned.loan_status, "RETURNED");
        assert_eq!(returned.returned_grams, Some(610));
        assert_eq!(returned.consumed_grams, Some(210));

        let repeated = engine
            .return_inbound_spool_loan(ReturnSpoolLoanInput {
                loan_id: returned.id.clone(),
                returned_grams: 610,
                note: Some("Owner picked it up".to_string()),
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(repeated.id, returned.id);
        let conflict = engine
            .return_inbound_spool_loan(ReturnSpoolLoanInput {
                loan_id: returned.id.clone(),
                returned_grams: 609,
                note: Some("Owner picked it up".to_string()),
            })
            .expect_err("different return details must remain a structured conflict");
        match conflict {
            crate::backend::database_result::InventoryError::InvalidOperation { code, .. } => {
                assert_eq!(code, "loans.already_returned")
            }
            other => return Err(format!("unexpected return conflict: {other}")),
        }

        let hidden_from_inventory = engine
            .list_spools(20, 0)
            .map_err(|error| error.to_string())?;
        assert!(hidden_from_inventory.is_empty());

        let stored_spool = engine
            .db
            .get_spool_by_id("borrowed_spool_2")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected handed-back spool row to remain for history".to_string())?;
        assert_eq!(stored_spool.status, "DELETED");
        assert_eq!(stored_spool.remaining_g, Some(610));
        assert!(stored_spool.purchase_price_batch_locked);

        let qr_lookup = engine
            .find_spool_by_qr("borrowed-qr-2")
            .map_err(|error| error.to_string())?;
        assert!(qr_lookup.is_none());

        let inbound_history = engine
            .list_spool_loans_for_direction(20, true, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_history.len(), 1);
        assert_eq!(inbound_history[0].loan.loan_status, "RETURNED");

        let outbound_history = engine
            .list_spool_loans(20, true)
            .map_err(|error| error.to_string())?;
        assert!(outbound_history.is_empty());

        let printer_overview = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let ext_slot = printer_overview[0]
            .slots
            .iter()
            .find(|slot| slot.slot_id == "printer_1_ext_slot_1")
            .ok_or_else(|| "expected printer ext slot to exist".to_string())?;
        assert!(ext_slot.spool_id.is_none());

        let history_rows = engine
            .list_spool_history("borrowed_spool_2", 20)
            .map_err(|error| error.to_string())?;
        assert!(history_rows
            .iter()
            .any(|row| row.event_type == "BORROWED_IN_RETURNED"));
        assert_eq!(
            history_rows
                .iter()
                .filter(|row| row.event_type == "BORROWED_IN_RETURNED")
                .count(),
            1
        );
        assert!(history_rows.iter().any(|row| {
            row.event_type == "PURCHASE_PRICE_BATCH_LOCK_UPDATED"
                && row.payload_json["source"] == "INBOUND_LOAN_RETURN"
        }));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "return_borrowed_in_spool_hands_back_and_hides_from_inventory test failed: {message}"
        );
    }
}

fn assert_assign_printer_slot_derives_unknown_live_rfid_override(
    test_name: &str,
    observed_rfid_tag: Option<&str>,
    tray_uuid: Option<&str>,
    expected_override: &str,
) {
    let db_path = temp_db_path(test_name);

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "P1S".to_string(),
                name: "Bambu Lab P1S".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Green".to_string(),
                hex_color: Some("#00FF00".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-host-override".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;

        engine
            .db
            .save_bambu_live_integration(
                "printer_1",
                &BambuLiveIntegrationRow {
                    enabled: true,
                    media_enabled: false,
                    host: Some("192.168.1.10".to_string()),
                    access_code: None,
                    access_code_configured: false,
                    access_code_binding_id: None,
                    access_code_stale_binding_ids: Vec::new(),
                    printer_serial: Some("SERIAL-1".to_string()),
                    last_error: None,
                    tls_identity: None,
                    observed_state: Some(BambuLiveObservedStateRow {
                        online: true,
                        last_seen_at: Some("2026-04-16T12:00:00Z".to_string()),
                        mqtt_connected: true,
                        progress_percent: None,
                        remaining_minutes: None,
                        prepare_percent: None,
                        print_stage: None,
                        print_error_code: None,
                        job_state_code: None,
                        gcode_state: None,
                        print_type: None,
                        subtask_id: None,
                        subtask_name: None,
                        job_activity_at: None,
                        job_details: None,
                        job_details_only: false,
                        fresh_rfid_trays: Default::default(),
                        fresh_blank_profile_trays: Default::default(),
                        active_ams_index: None,
                        active_tray_index: None,
                        nozzle_temp_c: None,
                        bed_temp_c: None,
                        ams_humidity_index: None,
                        ams_humidity_percent: None,
                        ams_zones: Vec::new(),
                        print_tools: Vec::new(),
                        ams_temperature_c: None,
                        ams_reading_bits: None,
                        ams_exist_bits: None,
                        ams_read_done_bits: None,
                        ams_bambu_bits: None,
                        ams_status_code: None,
                        ams_status_main: None,
                        ams_status_sub: None,
                        raw_status_note: None,
                        raw_payload_json: None,
                        trays: vec![BambuLiveObservedTrayRow {
                            ams_index: None,
                            tray_index: 0,
                            loaded: true,
                            filament_type: Some("PLA".to_string()),
                            filament_name: Some("Unknown".to_string()),
                            color_hex: Some("#00FF00".to_string()),
                            tray_weight_g: Some(1000),
                            remaining_percent: Some(82),
                            remaining_grams: Some(820),
                            last_weight_seen_at: None,
                            observed_rfid_tag: observed_rfid_tag.map(str::to_string),
                            tray_uuid: tray_uuid.map(str::to_string),
                            chip_id: None,
                            tray_info_idx: None,
                            tray_id_name: None,
                            nozzle_temp_min_c: None,
                            nozzle_temp_max_c: None,
                            last_metadata_seen_at: None,
                            last_identity_seen_at: Some("2026-04-16T12:00:00Z".to_string()),
                            last_empty_seen_at: None,
                            empty_observation_count: Some(0),
                            file_filament: None,
                            candidate_spool_ids: Vec::new(),
                            matched_inventory_spool_id: None,
                            matched_inventory_mode: None,
                            match_status: Some("unknown_rfid".to_string()),
                            match_note: Some("RFID not registered".to_string()),
                        }],
                    }),
                },
            )
            .map_err(|error| error.to_string())?;

        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: "printer_1_ams_1_slot_1".to_string(),
                spool_id: Some("spool_1".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        let printer_overview = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let slot = printer_overview[0]
            .slots
            .iter()
            .find(|slot| slot.slot_id == "printer_1_ams_1_slot_1")
            .ok_or_else(|| "expected ams slot".to_string())?;

        assert_eq!(slot.spool_id.as_deref(), Some("spool_1"));
        assert_eq!(
            slot.rfid_override_tray_uuid.as_deref(),
            Some(expected_override)
        );
        assert_eq!(slot.rfid_override_color_hex.as_deref(), Some("#00FF00"));
        assert!(slot.live_cache_cleared_at.is_none());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("{test_name} failed: {message}");
    }
}

#[test]
fn assign_printer_slot_derives_unknown_live_rfid_override_on_host() {
    assert_assign_printer_slot_derives_unknown_live_rfid_override(
        "derive-host-rfid-override",
        None,
        Some("tray-uuid-unknown"),
        "tray-uuid-unknown",
    );
}

#[test]
fn assign_printer_slot_derives_unknown_live_rfid_override_from_tag_uid_on_host() {
    assert_assign_printer_slot_derives_unknown_live_rfid_override(
        "derive-host-tag-uid-override",
        Some("tag-uid-unknown"),
        None,
        "tag-uid-unknown",
    );
}

#[test]
fn assign_printer_slot_derives_manual_clear_cache_suppression_on_host() {
    let db_path = temp_db_path("derive-host-clear-cache");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "P1S".to_string(),
                name: "Bambu Lab P1S".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#FFFFFF".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-host-clear".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf B".to_string()),
            })
            .map_err(|error| error.to_string())?;

        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: "printer_1_ams_1_slot_1".to_string(),
                spool_id: Some("spool_1".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: "printer_1_ams_1_slot_1".to_string(),
                spool_id: None,
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        let printer_overview = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let slot = printer_overview[0]
            .slots
            .iter()
            .find(|slot| slot.slot_id == "printer_1_ams_1_slot_1")
            .ok_or_else(|| "expected ams slot".to_string())?;

        assert!(slot.spool_id.is_none());
        assert!(slot.rfid_override_tray_uuid.is_none());
        assert!(slot.rfid_override_color_hex.is_none());
        assert!(slot.live_cache_cleared_at.is_some());
        let restored_spool = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected restored spool".to_string())?;
        assert_eq!(restored_spool.location_id, restored_spool.home_location_id);
        assert_eq!(
            location_name(&engine.db, restored_spool.location_id.as_deref()).as_deref(),
            Some("Shelf B")
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "assign_printer_slot_derives_manual_clear_cache_suppression_on_host failed: {message}"
        );
    }
}

#[test]
fn assign_printer_slot_derives_manual_reassignment_cache_suppression_on_host() {
    let db_path = temp_db_path("derive-host-reassign-cache");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "P1S".to_string(),
                name: "Bambu Lab P1S".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;

        for (spool_id, color_name, hex_color) in [
            ("spool_old", "Black", "#000000"),
            ("spool_new", "Orange", "#FF7A00"),
        ] {
            engine
                .create_manual_spool(CreateManualSpoolInput {
                    id: spool_id.to_string(),
                    material: "PLA".to_string(),
                    filament_name: "Basic".to_string(),
                    color_name: color_name.to_string(),
                    hex_color: Some(hex_color.to_string()),
                    product_url: None,
                    vendor: Some("Manual".to_string()),
                    default_weight_g: Some(1000),
                    qr_code: Some(format!("qr-{spool_id}")),
                    status: Some("IN_STOCK".to_string()),
                    ownership_type: Some("OWNED".to_string()),
                    owner_name: None,
                    owner_contact: None,
                    ownership_note: None,
                    initial_weight_g: Some(1000),
                    location: Some("Shelf C".to_string()),
                })
                .map_err(|error| error.to_string())?;
        }

        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: "printer_1_ams_1_slot_1".to_string(),
                spool_id: Some("spool_old".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: "printer_1_ams_1_slot_1".to_string(),
                spool_id: Some("spool_new".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        let printer_overview = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let slot = printer_overview[0]
            .slots
            .iter()
            .find(|slot| slot.slot_id == "printer_1_ams_1_slot_1")
            .ok_or_else(|| "expected ams slot".to_string())?;

        assert_eq!(slot.spool_id.as_deref(), Some("spool_new"));
        assert!(slot.rfid_override_tray_uuid.is_none());
        assert!(slot.rfid_override_color_hex.is_none());
        assert!(slot.live_cache_cleared_at.is_some());
        let old_spool = engine
            .db
            .get_spool_by_id("spool_old")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected previous spool".to_string())?;
        assert_eq!(old_spool.location_id, old_spool.home_location_id);
        assert_eq!(
            location_name(&engine.db, old_spool.location_id.as_deref()).as_deref(),
            Some("Shelf C")
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "assign_printer_slot_derives_manual_reassignment_cache_suppression_on_host failed: {message}"
        );
    }
}

#[test]
fn update_spool_details_syncs_home_location_to_current_location_when_unassigned() {
    let db_path = temp_db_path("sync-home-location-when-unassigned");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PETG".to_string(),
                filament_name: "Blue".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#2F6DFF".to_string()),
                product_url: None,
                vendor: Some("eSUN".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-sync-home".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: None,
            })
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "spool_1".to_string(),
                qr_code: Some("qr-sync-home".to_string()),
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: Some(Some("Shelf D".to_string())),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;

        let spool = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected updated spool".to_string())?;
        assert_eq!(spool.home_location_id, spool.location_id);
        assert_eq!(
            location_name(&engine.db, spool.location_id.as_deref()).as_deref(),
            Some("Shelf D")
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_details_syncs_home_location_to_current_location_when_unassigned failed: {message}"
        );
    }
}

#[test]
fn update_spool_details_blocks_home_location_add_for_outbound_loan_but_allows_receipt_update() {
    let db_path = temp_db_path("block-outbound-loan-home-location-add");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "loaned_spool_without_home".to_string(),
                material: "PETG".to_string(),
                filament_name: "HF".to_string(),
                color_name: "Green".to_string(),
                hex_color: Some("#00AE42".to_string()),
                product_url: None,
                vendor: Some("Bambu".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-loaned-no-home".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(790),
                location: None,
            })
            .map_err(|error| error.to_string())?;
        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "loaned_spool_without_home".to_string(),
                borrower_name: "BT Test".to_string(),
                counterparty_contact: None,
                grams_out: Some(790),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .get_spool_by_id("loaned_spool_without_home")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing loaned spool".to_string())?;
        assert_eq!(before.status, "BORROWED");
        assert_eq!(before.location_id.as_deref(), Some("Loaned to: BT Test"));
        assert!(before.home_location_id.is_none());

        let error = engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: before.id.clone(),
                qr_code: before.qr_code.clone(),
                status: before.status.clone(),
                location: before.location_id.clone(),
                home_location: Some(Some("Test Shelf".to_string())),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .expect_err("an outbound-loaned spool must not gain a home location");
        assert!(matches!(
            error,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let after_rejection = engine
            .db
            .get_spool_by_id("loaned_spool_without_home")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing loaned spool after rejected edit".to_string())?;
        assert_eq!(after_rejection.status, before.status);
        assert_eq!(after_rejection.location_id, before.location_id);
        assert_eq!(after_rejection.home_location_id, before.home_location_id);
        let rolled_back_location_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM inventory_locations WHERE name = 'Test Shelf'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(rolled_back_location_count, 0);

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: before.id.clone(),
                qr_code: before.qr_code.clone(),
                status: before.status.clone(),
                location: before.location_id.clone(),
                home_location: None,
                spool_tare_weight_g: Some(250),
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(349.0),
                    purchase_currency: Some("NOK".to_string()),
                    purchase_date: Some("2026-08-26".to_string()),
                    batch_code: None,
                    supplier_reference: Some("receipt-loaned-spool".to_string()),
                }),
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;
        let after_receipt = engine
            .db
            .get_spool_by_id("loaned_spool_without_home")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing loaned spool after receipt edit".to_string())?;
        assert_eq!(after_receipt.status, before.status);
        assert_eq!(after_receipt.location_id, before.location_id);
        assert_eq!(after_receipt.home_location_id, before.home_location_id);
        assert_eq!(after_receipt.purchase_price, Some(349.0));
        assert_eq!(after_receipt.purchase_currency.as_deref(), Some("NOK"));
        assert_eq!(after_receipt.spool_tare_weight_g, Some(250));

        let active_loans = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active_loans.len(), 1);
        assert_eq!(active_loans[0].loan.id, loan.id);
        assert_eq!(active_loans[0].loan.loan_status, "ACTIVE");
        assert!(active_loans[0].loan.returned_at.is_none());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_details_blocks_home_location_add_for_outbound_loan_but_allows_receipt_update failed: {message}"
        );
    }
}

#[test]
fn update_spool_details_blocks_home_location_change_and_clear_until_outbound_loan_returns() {
    let db_path = temp_db_path("block-outbound-loan-home-location-change-clear");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "loaned_spool_with_home".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#FFFFFF".to_string()),
                product_url: None,
                vendor: Some("Bambu".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-loaned-with-home".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(800),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "loaned_spool_with_home".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: None,
                grams_out: Some(800),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .get_spool_by_id("loaned_spool_with_home")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing loaned spool".to_string())?;
        assert_eq!(before.status, "BORROWED");
        assert_eq!(before.location_id.as_deref(), Some("Loaned to: Alice"));
        assert_eq!(
            location_name(&engine.db, before.home_location_id.as_deref()).as_deref(),
            Some("Shelf A")
        );

        for requested_home_location in [Some(Some("Shelf B".to_string())), Some(None)] {
            let error = engine
                .update_spool_details(UpdateSpoolDetailsInput {
                    spool_id: before.id.clone(),
                    qr_code: before.qr_code.clone(),
                    status: before.status.clone(),
                    location: before.location_id.clone(),
                    home_location: requested_home_location,
                    spool_tare_weight_g: None,
                    ownership: None,
                    purchase_metadata: None,
                    purchase_price_batch_locked: None,
                })
                .expect_err("an outbound-loaned spool must keep its home location");
            assert!(matches!(
                error,
                crate::backend::database_result::InventoryError::InvalidOperation {
                    code: "inventory.spool.loaned_edit_blocked",
                    ..
                }
            ));
        }

        let after_rejections = engine
            .db
            .get_spool_by_id("loaned_spool_with_home")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing loaned spool after rejected edits".to_string())?;
        assert_eq!(after_rejections.status, before.status);
        assert_eq!(after_rejections.location_id, before.location_id);
        assert_eq!(after_rejections.home_location_id, before.home_location_id);
        let active_loans = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active_loans.len(), 1);
        assert_eq!(active_loans[0].loan.id, loan.id);
        assert_eq!(active_loans[0].loan.loan_status, "ACTIVE");
        assert!(active_loans[0].loan.returned_at.is_none());

        engine
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id,
                returned_grams: 700,
                note: None,
            })
            .map_err(|error| error.to_string())?;
        let returned = engine
            .db
            .get_spool_by_id("loaned_spool_with_home")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing returned spool".to_string())?;
        assert_eq!(returned.status, "IN_STOCK");
        assert!(before.home_location_id.is_some());
        assert_eq!(returned.home_location_id, before.home_location_id);
        assert_eq!(returned.location_id, before.home_location_id);

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: returned.id.clone(),
                qr_code: returned.qr_code.clone(),
                status: returned.status.clone(),
                location: returned.location_id.clone(),
                home_location: Some(Some("Shelf B".to_string())),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;
        let after_return_edit = engine
            .db
            .get_spool_by_id("loaned_spool_with_home")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing returned spool after home-location edit".to_string())?;
        assert_eq!(after_return_edit.status, "IN_STOCK");
        assert_eq!(
            after_return_edit.location_id,
            after_return_edit.home_location_id
        );
        assert_eq!(
            location_name(&engine.db, after_return_edit.home_location_id.as_deref()).as_deref(),
            Some("Shelf B")
        );
        assert!(engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?
            .is_empty());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_details_blocks_home_location_change_and_clear_until_outbound_loan_returns failed: {message}"
        );
    }
}

#[test]
fn active_outbound_loan_blocks_every_manual_status_and_placement_entry_point_atomically() {
    let db_path = temp_db_path("block-all-outbound-loan-placement-writes");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "loan-lock-printer".to_string(),
                model: "P1S".to_string(),
                name: "Loan lock printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "loan_locked_spool".to_string(),
                material: "PETG".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#0066CC".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-loan-locked-spool".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(900),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "loan_locked_spool".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: None,
                grams_out: Some(900),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .get_spool_by_id("loan_locked_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing loan-locked spool".to_string())?;
        let history_count_before = engine
            .list_spool_history("loan_locked_spool", 100)
            .map_err(|error| error.to_string())?
            .len();
        let slot_id = "loan-lock-printer_ams_1_slot_1";

        let rejected_status_detail = engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: before.id.clone(),
                qr_code: before.qr_code.clone(),
                status: "IN_STOCK".to_string(),
                location: before.location_id.clone(),
                home_location: Some(before.home_location_id.clone()),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .expect_err("detail update must not change a loaned spool status");
        assert!(matches!(
            rejected_status_detail,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let rejected_location_detail = engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: before.id.clone(),
                qr_code: before.qr_code.clone(),
                status: before.status.clone(),
                location: Some("Shelf B".to_string()),
                home_location: Some(before.home_location_id.clone()),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .expect_err("detail update must not move a loaned spool");
        assert!(matches!(
            rejected_location_detail,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let rejected_ownership_detail = engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: before.id.clone(),
                qr_code: before.qr_code.clone(),
                status: before.status.clone(),
                location: before.location_id.clone(),
                home_location: Some(before.home_location_id.clone()),
                spool_tare_weight_g: None,
                ownership: Some(UpdateSpoolDetailsOwnershipInput {
                    ownership_type: "BORROWED_IN".to_string(),
                    owner_name: Some("External owner".to_string()),
                    owner_contact: None,
                    ownership_note: None,
                }),
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .expect_err("detail update must not change a loaned spool ownership");
        assert!(matches!(
            rejected_ownership_detail,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let rejected_direct_status = engine
            .update_spool_status("loan_locked_spool", "EMPTY")
            .expect_err("direct status update must not change a loaned spool");
        assert!(matches!(
            rejected_direct_status,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let rejected_direct_location = engine
            .assign_location("loan_locked_spool", Some("Shelf B"))
            .expect_err("direct location assignment must not move a loaned spool");
        assert!(matches!(
            rejected_direct_location,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let rejected_printer_assignment = engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "loan-lock-printer".to_string(),
                slot_id: slot_id.to_string(),
                spool_id: Some("loan_locked_spool".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .expect_err("printer assignment must not load a loaned spool");
        assert!(matches!(
            rejected_printer_assignment,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let after_rejections = engine
            .db
            .get_spool_by_id("loan_locked_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing loan-locked spool after rejections".to_string())?;
        assert_eq!(after_rejections.status, before.status);
        assert_eq!(after_rejections.location_id, before.location_id);
        assert_eq!(after_rejections.home_location_id, before.home_location_id);
        assert_eq!(after_rejections.current_weight_g, before.current_weight_g);
        assert_eq!(after_rejections.remaining_g, before.remaining_g);
        assert_eq!(
            engine
                .list_spool_history("loan_locked_spool", 100)
                .map_err(|error| error.to_string())?
                .len(),
            history_count_before
        );
        let active_loans = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active_loans.len(), 1);
        assert_eq!(active_loans[0].loan.id, loan.id);
        assert_eq!(active_loans[0].loan.loan_status, "ACTIVE");
        assert!(active_loans[0].loan.returned_at.is_none());
        let printer = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|row| row.printer.id == "loan-lock-printer")
            .ok_or_else(|| "missing loan-lock printer".to_string())?;
        assert!(printer.slots[0].spool_id.is_none());
        let rolled_back_location_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM inventory_locations WHERE name = 'Shelf B'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(rolled_back_location_count, 0);

        engine
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id,
                returned_grams: 800,
                note: None,
            })
            .map_err(|error| error.to_string())?;
        engine
            .update_spool_status("loan_locked_spool", "LOST")
            .map_err(|error| error.to_string())?;
        engine
            .update_spool_status("loan_locked_spool", "IN_STOCK")
            .map_err(|error| error.to_string())?;
        engine
            .assign_location("loan_locked_spool", Some("Shelf B"))
            .map_err(|error| error.to_string())?;
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "loan-lock-printer".to_string(),
                slot_id: slot_id.to_string(),
                spool_id: Some("loan_locked_spool".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;
        let unlocked = engine
            .db
            .get_spool_by_id("loan_locked_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing returned and assigned spool".to_string())?;
        assert_eq!(unlocked.status, "ASSIGNED");
        assert_eq!(
            location_name(&engine.db, unlocked.home_location_id.as_deref()).as_deref(),
            Some("Shelf B")
        );
        assert!(unlocked
            .location_id
            .as_deref()
            .is_some_and(|location| location.starts_with("Printer:")));
        assert!(engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?
            .is_empty());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "active_outbound_loan_blocks_every_manual_status_and_placement_entry_point_atomically failed: {message}"
        );
    }
}

#[test]
fn active_outbound_loan_blocks_printer_resize_and_delete_atomically() {
    let db_path = temp_db_path("block-loaned-printer-release");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "loaned-release-printer".to_string(),
                model: "P1S".to_string(),
                name: "Loaned release printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(2),
            })
            .map_err(|error| error.to_string())?;
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "legacy-assigned-loan".to_string(),
                material: "PETG".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Green".to_string(),
                hex_color: Some("#00AA66".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("legacy-assigned-loan-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(900),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let slot_id = "loaned-release-printer_ams_1_slot_2";
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "loaned-release-printer".to_string(),
                slot_id: slot_id.to_string(),
                spool_id: Some("legacy-assigned-loan".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;
        let printer_location_id = engine
            .db
            .get_spool_by_id("legacy-assigned-loan")
            .map_err(|error| error.to_string())?
            .and_then(|spool| spool.location_id)
            .ok_or_else(|| "expected printer location before loan".to_string())?;
        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "legacy-assigned-loan".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: None,
                grams_out: Some(850),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;

        // A supplied outgoing weight is authoritative and lending detaches the
        // spool. The desktop picker must not reuse a stale selection or draft.
        let loaned_spool = engine
            .db
            .get_spool_by_id("legacy-assigned-loan")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing newly loaned spool".to_string())?;
        assert_eq!(loaned_spool.remaining_g, Some(850));
        assert_eq!(loaned_spool.status, "BORROWED");
        let assigned_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM ams_slots WHERE spool_id = ?1",
                ["legacy-assigned-loan"],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(assigned_count, 0);

        engine
            .db
            .connection()
            .execute(
                "UPDATE ams_slots SET spool_id = ?1 WHERE id = ?2",
                ["legacy-assigned-loan", slot_id],
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools
                 SET status = 'ASSIGNED', location_id = ?2
                 WHERE id = ?1",
                ["legacy-assigned-loan", printer_location_id.as_str()],
            )
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .get_spool_by_id("legacy-assigned-loan")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy assigned loan".to_string())?;

        let resize_error = engine
            .create_printer(CreatePrinterInput {
                id: "loaned-release-printer".to_string(),
                model: "X1C".to_string(),
                name: "Changed printer name".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .expect_err("shrinking a slot with an active outbound loan must fail");
        assert!(matches!(
            resize_error,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let delete_error = engine
            .delete_printer("loaned-release-printer")
            .expect_err("deleting a printer with an active outbound loan must fail");
        assert!(matches!(
            delete_error,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let after = engine
            .db
            .get_spool_by_id("legacy-assigned-loan")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy assigned loan after rejected writes".to_string())?;
        assert_eq!(after.status, before.status);
        assert_eq!(after.location_id, before.location_id);
        assert_eq!(after.home_location_id, before.home_location_id);

        let printer = engine
            .db
            .get_printer_overview("loaned-release-printer")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "printer was deleted by rejected write".to_string())?;
        assert_eq!(printer.printer.model, "P1S");
        assert_eq!(printer.printer.name, "Loaned release printer");
        let slot = printer
            .slots
            .iter()
            .find(|slot| slot.slot_id == slot_id)
            .ok_or_else(|| "slot was removed by rejected resize".to_string())?;
        assert_eq!(slot.spool_id.as_deref(), Some("legacy-assigned-loan"));

        let active_loans = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active_loans.len(), 1);
        assert_eq!(active_loans[0].loan.id, loan.id);
        assert_eq!(active_loans[0].loan.loan_status, "ACTIVE");
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "active_outbound_loan_blocks_printer_resize_and_delete_atomically failed: {message}"
        );
    }
}

#[test]
fn active_outbound_loan_blocks_legacy_printer_usage_and_weight_paths_atomically() {
    let db_path = temp_db_path("block-legacy-loaned-printer-writes");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "legacy-loan-printer".to_string(),
                model: "P1S".to_string(),
                name: "Legacy loan printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "legacy_loaned_printer_spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Black".to_string(),
                hex_color: Some("#000000".to_string()),
                product_url: None,
                vendor: Some("Bambu".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-legacy-loaned-printer".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(600),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "legacy_loaned_printer_spool".to_string(),
                borrower_name: "Legacy borrower".to_string(),
                counterparty_contact: None,
                grams_out: Some(600),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        let slot_id = "legacy-loan-printer_ams_1_slot_1";
        engine
            .db
            .connection()
            .execute(
                "UPDATE ams_slots SET spool_id = ?1 WHERE id = ?2",
                ["legacy_loaned_printer_spool", slot_id],
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools SET status = 'ASSIGNED' WHERE id = ?1",
                ["legacy_loaned_printer_spool"],
            )
            .map_err(|error| error.to_string())?;

        let before = engine
            .db
            .get_spool_by_id("legacy_loaned_printer_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy loaned printer spool".to_string())?;
        assert_eq!(before.status, "ASSIGNED");
        let history_count_before = engine
            .list_spool_history("legacy_loaned_printer_spool", 100)
            .map_err(|error| error.to_string())?
            .len();
        let print_job_count_before: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM print_jobs WHERE spool_id = ?1",
                ["legacy_loaned_printer_spool"],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let weight_reading_count_before: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM weight_readings WHERE spool_id = ?1",
                ["legacy_loaned_printer_spool"],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        let rejected_print_usage = engine
            .record_print_usage(RecordPrintUsageInput {
                printer_id: "legacy-loan-printer".to_string(),
                spool_id: "legacy_loaned_printer_spool".to_string(),
                grams: 50,
                job_name: Some("Must not print".to_string()),
                success: Some(true),
            })
            .expect_err("legacy assigned spool with an active loan must not record usage");
        assert!(matches!(
            rejected_print_usage,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let rejected_weight_accept = engine
            .accept_bambu_live_weight_estimate(AcceptBambuLiveWeightEstimateInput {
                printer_id: "legacy-loan-printer".to_string(),
                slot_id: slot_id.to_string(),
                spool_id: "legacy_loaned_printer_spool".to_string(),
                expected_weight_seen_at: "2026-08-26T20:00:00Z".to_string(),
                expected_remaining_grams: 500,
                expected_current_grams: Some(600),
            })
            .expect_err("legacy assigned spool with an active loan must not accept AMS weight");
        assert!(matches!(
            rejected_weight_accept,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let rejected_slot_clear = engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "legacy-loan-printer".to_string(),
                slot_id: slot_id.to_string(),
                spool_id: None,
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .expect_err("clearing a legacy slot must not rewrite an actively loaned spool");
        assert!(matches!(
            rejected_slot_clear,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let after = engine
            .db
            .get_spool_by_id("legacy_loaned_printer_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy loaned printer spool after rejections".to_string())?;
        assert_eq!(after.status, before.status);
        assert_eq!(after.location_id, before.location_id);
        assert_eq!(after.home_location_id, before.home_location_id);
        assert_eq!(after.current_weight_g, before.current_weight_g);
        assert_eq!(after.remaining_g, before.remaining_g);
        assert_eq!(
            engine
                .list_spool_history("legacy_loaned_printer_spool", 100)
                .map_err(|error| error.to_string())?
                .len(),
            history_count_before
        );
        let print_job_count_after: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM print_jobs WHERE spool_id = ?1",
                ["legacy_loaned_printer_spool"],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(print_job_count_after, print_job_count_before);
        let weight_reading_count_after: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM weight_readings WHERE spool_id = ?1",
                ["legacy_loaned_printer_spool"],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(weight_reading_count_after, weight_reading_count_before);
        let printer = engine
            .db
            .list_printer_overview()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|row| row.printer.id == "legacy-loan-printer")
            .ok_or_else(|| "missing legacy loan printer".to_string())?;
        assert_eq!(
            printer.slots[0].spool_id.as_deref(),
            Some("legacy_loaned_printer_spool")
        );
        let active_loans = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active_loans.len(), 1);
        assert_eq!(active_loans[0].loan.id, loan.id);
        assert_eq!(active_loans[0].loan.loan_status, "ACTIVE");
        assert!(active_loans[0].loan.returned_at.is_none());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "active_outbound_loan_blocks_legacy_printer_usage_and_weight_paths_atomically failed: {message}"
        );
    }
}

#[test]
fn archived_location_stays_visible_on_spool_and_unchanged_detail_save_preserves_id() {
    let db_path = temp_db_path("archived-location-detail-save");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "archived-location-spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#3366ff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Archive Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .get_spool_by_id("archived-location-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool before archive".to_string())?;
        let location_id = before
            .location_id
            .clone()
            .ok_or_else(|| "missing location id".to_string())?;
        engine
            .db
            .archive_inventory_location(&location_id)
            .map_err(|error| error.to_string())?;

        let displayed = engine
            .db
            .get_spool_with_master_by_id("archived-location-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool detail".to_string())?;
        assert_eq!(displayed.location_name.as_deref(), Some("Archive Shelf"));
        assert_eq!(
            displayed.spool.location_id.as_deref(),
            Some(location_id.as_str())
        );

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "archived-location-spool".to_string(),
                qr_code: None,
                status: "IN_STOCK".to_string(),
                location: Some("Archive Shelf".to_string()),
                home_location: Some(Some("Archive Shelf".to_string())),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;
        let after = engine
            .db
            .get_spool_by_id("archived-location-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool after save".to_string())?;
        assert_eq!(after.location_id.as_deref(), Some(location_id.as_str()));
        assert_eq!(
            after.home_location_id.as_deref(),
            Some(location_id.as_str())
        );

        let assignment_error = engine
            .assign_location("archived-location-spool", Some(&location_id))
            .expect_err("archived id must not be assignable as a new choice");
        assert!(assignment_error.to_string().contains("Archived locations"));
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "archived_location_stays_visible_on_spool_and_unchanged_detail_save_preserves_id failed: {message}"
        );
    }
}

#[test]
fn stale_location_name_after_rename_preserves_id_when_detail_write_uses_reference() {
    let db_path = temp_db_path("renamed-location-stale-detail-save");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "renamed-location-spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#3366ff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Old Shelf Name".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .get_spool_by_id("renamed-location-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool before rename".to_string())?;
        let location_id = before
            .location_id
            .clone()
            .ok_or_else(|| "missing location id".to_string())?;
        engine
            .db
            .rename_inventory_location(&location_id, "New Shelf Name")
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "renamed-location-spool".to_string(),
                qr_code: None,
                status: "IN_STOCK".to_string(),
                location: Some(location_id.clone()),
                home_location: Some(Some(location_id.clone())),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;

        let after = engine
            .db
            .get_spool_by_id("renamed-location-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool after stale detail save".to_string())?;
        assert_eq!(after.location_id.as_deref(), Some(location_id.as_str()));
        assert_eq!(
            after.home_location_id.as_deref(),
            Some(location_id.as_str())
        );
        let locations = engine
            .db
            .list_inventory_locations(true)
            .map_err(|error| error.to_string())?;
        assert_eq!(locations.len(), 1);
        assert_eq!(locations[0].id, location_id);
        assert_eq!(locations[0].name, "New Shelf Name");
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "stale_location_name_after_rename_preserves_id_when_detail_write_uses_reference failed: {message}"
        );
    }
}

#[test]
fn update_spool_details_keeps_active_inbound_location_while_updating_home_location() {
    let db_path = temp_db_path("keep-active-inbound-location-when-updating-home");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "borrowed_spool_1".to_string(),
                material: "PETG".to_string(),
                filament_name: "Translucent".to_string(),
                color_name: "Orange".to_string(),
                hex_color: Some("#ff9a3d".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("borrowed-qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Carla".to_string()),
                owner_contact: Some("carla@example.com".to_string()),
                ownership_note: Some("Return once fit-checks are done".to_string()),
                initial_weight_g: Some(820),
                location: Some("Shelf B".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let borrowed_before = engine
            .db
            .get_spool_by_id("borrowed_spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected borrowed-in spool".to_string())?;

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "borrowed_spool_1".to_string(),
                qr_code: borrowed_before.qr_code.clone(),
                status: borrowed_before.status.clone(),
                location: None,
                home_location: Some(Some("Owner Shelf".to_string())),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;

        let borrowed_after = engine
            .db
            .get_spool_by_id("borrowed_spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected updated borrowed-in spool".to_string())?;
        assert_eq!(borrowed_after.location_id, borrowed_before.location_id);
        assert_eq!(
            location_name(&engine.db, borrowed_after.home_location_id.as_deref()).as_deref(),
            Some("Owner Shelf")
        );
        assert_eq!(
            location_name(&engine.db, borrowed_after.location_id.as_deref()).as_deref(),
            Some("Shelf B")
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_details_keeps_active_inbound_location_while_updating_home_location failed: {message}"
        );
    }
}

#[test]
fn update_spool_details_keeps_printer_location_while_updating_home_location() {
    let db_path = temp_db_path("keep-printer-location-when-updating-home");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "P1S".to_string(),
                name: "Brutus".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#FFFFFF".to_string()),
                product_url: None,
                vendor: Some("Bambu".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-keep-printer-location".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf E".to_string()),
            })
            .map_err(|error| error.to_string())?;

        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "printer_1".to_string(),
                slot_id: "printer_1_ams_1_slot_1".to_string(),
                spool_id: Some("spool_1".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;

        let assigned_before = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected assigned spool".to_string())?;

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "spool_1".to_string(),
                qr_code: assigned_before.qr_code.clone(),
                status: assigned_before.status.clone(),
                location: assigned_before.location_id.clone(),
                home_location: Some(Some("Shelf F".to_string())),
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;

        let spool = engine
            .db
            .get_spool_by_id("spool_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected updated spool".to_string())?;
        assert_eq!(
            location_name(&engine.db, spool.home_location_id.as_deref()).as_deref(),
            Some("Shelf F")
        );
        assert!(spool
            .location_id
            .as_deref()
            .is_some_and(|value| value.starts_with("Printer:")));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_details_keeps_printer_location_while_updating_home_location failed: {message}"
        );
    }
}

#[test]
fn update_spool_details_saves_common_fields_atomically() {
    let db_path = temp_db_path("save-common-spool-details-atomically");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_common_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#FFFFFF".to_string()),
                product_url: None,
                vendor: Some("Bambu Lab".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-common-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let before_failed = engine
            .db
            .get_spool_by_id("spool_common_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool before failed common save".to_string())?;

        let failed = engine.update_spool_details(UpdateSpoolDetailsInput {
            spool_id: "spool_common_1".to_string(),
            qr_code: Some("qr-common-1".to_string()),
            status: "IN_STOCK".to_string(),
            location: Some("Shelf A".to_string()),
            home_location: Some(Some("Shelf B".to_string())),
            spool_tare_weight_g: Some(275),
            ownership: Some(UpdateSpoolDetailsOwnershipInput {
                ownership_type: "BORROWED_IN".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
            }),
            purchase_metadata: None,
            purchase_price_batch_locked: None,
        });
        assert!(failed.is_err());

        let after_failed = engine
            .db
            .get_spool_by_id("spool_common_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool after failed common save".to_string())?;
        assert_eq!(
            after_failed.home_location_id,
            before_failed.home_location_id
        );
        assert_eq!(after_failed.location_id, before_failed.location_id);
        assert_eq!(
            location_name(&engine.db, after_failed.location_id.as_deref()).as_deref(),
            Some("Shelf A")
        );
        assert_eq!(
            after_failed.spool_tare_weight_g,
            before_failed.spool_tare_weight_g
        );
        assert_eq!(after_failed.ownership_type, "OWNED");

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "spool_common_1".to_string(),
                qr_code: Some("qr-common-1".to_string()),
                status: "IN_STOCK".to_string(),
                location: Some("Shelf A".to_string()),
                home_location: Some(Some("Shelf B".to_string())),
                spool_tare_weight_g: Some(275),
                ownership: Some(UpdateSpoolDetailsOwnershipInput {
                    ownership_type: "BORROWED_IN".to_string(),
                    owner_name: Some("Ada".to_string()),
                    owner_contact: Some("ada@example.test".to_string()),
                    ownership_note: Some("Return next month".to_string()),
                }),
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;

        let saved = engine
            .db
            .get_spool_by_id("spool_common_1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool after common save".to_string())?;
        assert_eq!(saved.home_location_id, saved.location_id);
        assert_eq!(
            location_name(&engine.db, saved.location_id.as_deref()).as_deref(),
            Some("Shelf B")
        );
        assert_eq!(saved.spool_tare_weight_g, Some(275));
        assert_eq!(saved.ownership_type, "BORROWED_IN");
        assert_eq!(saved.owner_name.as_deref(), Some("Ada"));
        let active = engine
            .list_spool_loans_for_direction(20, false, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert!(active.iter().any(|row| {
            row.loan.spool_id == "spool_common_1" && row.loan.loan_direction == "INBOUND"
        }));
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("update_spool_details_saves_common_fields_atomically failed: {message}");
    }
}

#[test]
fn update_spool_details_preserves_legacy_price_and_records_purchase_history() {
    let db_path = temp_db_path("update-purchase-metadata-legacy");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "legacy_purchase_spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Gray".to_string(),
                hex_color: None,
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("legacy-purchase-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: None,
            })
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools
                 SET purchase_price = 150.0, purchase_currency = NULL
                 WHERE id = 'legacy_purchase_spool'",
                [],
            )
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "legacy_purchase_spool".to_string(),
                qr_code: Some("legacy-purchase-qr".to_string()),
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(150.0),
                    purchase_currency: None,
                    purchase_date: Some("2026-08-01".to_string()),
                    batch_code: Some(" legacy-batch ".to_string()),
                    supplier_reference: Some(" po-legacy ".to_string()),
                }),
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;
        let legacy_saved = engine
            .db
            .get_spool_by_id("legacy_purchase_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy purchase spool".to_string())?;
        assert_eq!(legacy_saved.purchase_price, Some(150.0));
        assert_eq!(legacy_saved.purchase_currency, None);
        assert_eq!(legacy_saved.batch_code.as_deref(), Some("legacy-batch"));
        assert_eq!(
            legacy_saved.supplier_reference.as_deref(),
            Some("po-legacy")
        );

        let rejected = engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "legacy_purchase_spool".to_string(),
                qr_code: Some("legacy-purchase-qr".to_string()),
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(151.0),
                    purchase_currency: None,
                    purchase_date: Some("2026-08-01".to_string()),
                    batch_code: Some("should-not-save".to_string()),
                    supplier_reference: None,
                }),
                purchase_price_batch_locked: None,
            })
            .expect_err("changed legacy price without currency should fail");
        match rejected {
            crate::backend::database_result::InventoryError::InvalidOperation { code, .. } => {
                assert_eq!(code, "purchase_metadata.currency_required")
            }
            other => return Err(format!("unexpected error: {other}")),
        }
        let after_rejected = engine
            .db
            .get_spool_by_id("legacy_purchase_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool after rejected edit".to_string())?;
        assert_eq!(after_rejected.purchase_price, Some(150.0));
        assert_eq!(after_rejected.batch_code.as_deref(), Some("legacy-batch"));

        let revision_before_purchase_only_update: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT revision FROM library_domain_revisions WHERE domain = 'inventory'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "legacy_purchase_spool".to_string(),
                qr_code: Some("legacy-purchase-qr".to_string()),
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(151.0),
                    purchase_currency: Some(" usd ".to_string()),
                    purchase_date: Some("2026-08-02".to_string()),
                    batch_code: Some("new-batch".to_string()),
                    supplier_reference: Some("invoice-9".to_string()),
                }),
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;
        let saved = engine
            .db
            .get_spool_by_id("legacy_purchase_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing edited purchase spool".to_string())?;
        assert_eq!(saved.purchase_price, Some(151.0));
        assert_eq!(saved.purchase_currency.as_deref(), Some("USD"));
        let revision_after_purchase_only_update: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT revision FROM library_domain_revisions WHERE domain = 'inventory'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(
            revision_after_purchase_only_update,
            revision_before_purchase_only_update + 1,
            "a receipt-only edit should update the spool exactly once"
        );
        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "legacy_purchase_spool".to_string(),
                qr_code: Some("legacy-purchase-qr".to_string()),
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(151.0),
                    purchase_currency: Some("USD".to_string()),
                    purchase_date: Some("2026-08-02".to_string()),
                    batch_code: Some("new-batch".to_string()),
                    supplier_reference: Some("invoice-9".to_string()),
                }),
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;
        let revision_after_idempotent_save: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT revision FROM library_domain_revisions WHERE domain = 'inventory'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(
            revision_after_idempotent_save, revision_after_purchase_only_update,
            "an identical detail save must not advance the inventory revision"
        );
        let history = engine
            .list_spool_history("legacy_purchase_spool", 20)
            .map_err(|error| error.to_string())?;
        let purchase_events = history
            .iter()
            .filter(|event| event.event_type == "PURCHASE_METADATA_UPDATED")
            .collect::<Vec<_>>();
        assert_eq!(purchase_events.len(), 2);
        assert!(purchase_events.iter().any(|event| {
            event.payload_json["before"]["purchase_price"] == serde_json::json!(150.0)
                && event.payload_json["before"]["purchase_currency"].is_null()
                && event.payload_json["after"]["purchase_currency"] == serde_json::json!("USD")
        }));
        assert_eq!(
            history
                .iter()
                .filter(|event| event.event_type == "DETAILS_UPDATED")
                .count(),
            0,
            "receipt-only and idempotent saves must not create misleading detail history"
        );
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("update_spool_details_preserves_legacy_price_and_records_purchase_history failed: {message}");
    }
}

#[test]
fn update_spool_details_marks_manual_prices_and_saves_batch_lock_atomically() {
    let db_path = temp_db_path("update-purchase-price-batch-lock");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "manual_price_lock_spool".to_string(),
                material: "PLA".to_string(),
                filament_name: "Manual price lock".to_string(),
                color_name: "Black".to_string(),
                hex_color: None,
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: None,
            })
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "manual_price_lock_spool".to_string(),
                qr_code: None,
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(249.0),
                    purchase_currency: Some("NOK".to_string()),
                    purchase_date: Some("2026-08-25".to_string()),
                    batch_code: None,
                    supplier_reference: None,
                }),
                purchase_price_batch_locked: Some(true),
            })
            .map_err(|error| error.to_string())?;
        let saved = engine
            .db
            .get_spool_by_id("manual_price_lock_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing manually priced spool".to_string())?;
        assert_eq!(saved.purchase_price, Some(249.0));
        assert_eq!(saved.purchase_price_source.as_deref(), Some("MANUAL"));
        assert!(saved.purchase_price_batch_locked);
        let history = engine
            .list_spool_history("manual_price_lock_spool", 20)
            .map_err(|error| error.to_string())?;
        assert_eq!(
            history
                .iter()
                .filter(|event| event.event_type == "PURCHASE_PRICE_BATCH_LOCK_UPDATED")
                .count(),
            1
        );

        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_price_lock_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'PURCHASE_PRICE_BATCH_LOCK_UPDATED'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced price lock history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;
        let failed = engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "manual_price_lock_spool".to_string(),
                qr_code: None,
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(259.0),
                    purchase_currency: Some("NOK".to_string()),
                    purchase_date: Some("2026-08-25".to_string()),
                    batch_code: None,
                    supplier_reference: None,
                }),
                purchase_price_batch_locked: Some(false),
            })
            .expect_err("lock history failure must roll back price and lock together");
        assert!(failed
            .to_string()
            .contains("forced price lock history failure"));
        let rolled_back = engine
            .db
            .get_spool_by_id("manual_price_lock_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool after lock rollback".to_string())?;
        assert_eq!(rolled_back.purchase_price, Some(249.0));
        assert_eq!(rolled_back.purchase_price_source.as_deref(), Some("MANUAL"));
        assert!(rolled_back.purchase_price_batch_locked);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_details_marks_manual_prices_and_saves_batch_lock_atomically failed: {message}"
        );
    }
}

#[test]
fn update_spool_details_rolls_back_common_and_purchase_fields_when_history_fails() {
    let db_path = temp_db_path("update-purchase-metadata-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "purchase_rollback_spool".to_string(),
                material: "PETG".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: None,
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("purchase-rollback-before".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf Before".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let before = engine
            .db
            .get_spool_by_id("purchase_rollback_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing rollback spool".to_string())?;
        let history_before: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events WHERE spool_id = 'purchase_rollback_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_purchase_metadata_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'PURCHASE_METADATA_UPDATED'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced purchase history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "purchase_rollback_spool".to_string(),
                qr_code: Some("purchase-rollback-after".to_string()),
                status: "IN_STOCK".to_string(),
                location: Some("Shelf After".to_string()),
                home_location: Some(Some("Shelf After".to_string())),
                spool_tare_weight_g: Some(275),
                ownership: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(299.0),
                    purchase_currency: Some("NOK".to_string()),
                    purchase_date: Some("2026-08-21".to_string()),
                    batch_code: Some("rollback-batch".to_string()),
                    supplier_reference: Some("rollback-ref".to_string()),
                }),
                purchase_price_batch_locked: None,
            })
            .expect_err("forced history failure should abort detail save");
        assert!(error
            .to_string()
            .contains("forced purchase history failure"));

        let after = engine
            .db
            .get_spool_by_id("purchase_rollback_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing spool after rollback".to_string())?;
        assert_eq!(after.qr_code, before.qr_code);
        assert_eq!(after.location_id, before.location_id);
        assert_eq!(after.home_location_id, before.home_location_id);
        assert_eq!(after.spool_tare_weight_g, before.spool_tare_weight_g);
        assert_eq!(after.purchase_price, None);
        assert_eq!(after.purchase_currency, None);
        assert_eq!(after.supplier_reference, None);
        let history_after: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM spool_history_events WHERE spool_id = 'purchase_rollback_spool'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(history_after, history_before);
        let rolled_back_location_count: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM inventory_locations WHERE name = 'Shelf After'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(rolled_back_location_count, 0);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("update_spool_details_rolls_back_common_and_purchase_fields_when_history_fails failed: {message}");
    }
}

#[test]
fn update_borrowed_in_spool_updates_spool_and_active_inbound_loan() {
    let db_path = temp_db_path("update-borrowed-in");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "borrowed_spool_3".to_string(),
                material: "PLA".to_string(),
                filament_name: "Matte".to_string(),
                color_name: "Black".to_string(),
                hex_color: Some("#111111".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("borrowed-qr-3".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Alice".to_string()),
                owner_contact: Some("alice@example.com".to_string()),
                ownership_note: Some("Prototype batch".to_string()),
                initial_weight_g: Some(910),
                location: Some("Shelf C".to_string()),
            })
            .map_err(|error| error.to_string())?;

        engine
            .update_borrowed_in_spool(UpdateBorrowedInSpoolInput {
                spool_id: "borrowed_spool_3".to_string(),
                owner_name: "Carla".to_string(),
                owner_contact: Some("carla@example.com".to_string()),
                ownership_note: Some("Return after print-fit review".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let updated_spool = engine
            .db
            .get_spool_with_master_by_id("borrowed_spool_3")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected updated borrowed-in spool".to_string())?;
        assert_eq!(updated_spool.spool.owner_name.as_deref(), Some("Carla"));
        assert_eq!(
            updated_spool.spool.owner_contact.as_deref(),
            Some("carla@example.com")
        );
        assert_eq!(
            updated_spool.spool.ownership_note.as_deref(),
            Some("Return after print-fit review")
        );

        let inbound_loans = engine
            .list_spool_loans_for_direction(20, false, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_loans.len(), 1);
        assert_eq!(inbound_loans[0].loan.counterparty_name, "Carla");
        assert_eq!(
            inbound_loans[0].loan.counterparty_contact.as_deref(),
            Some("carla@example.com")
        );
        assert_eq!(
            inbound_loans[0].loan.counterparty_note.as_deref(),
            Some("Return after print-fit review")
        );

        let history_rows = engine
            .list_spool_history("borrowed_spool_3", 20)
            .map_err(|error| error.to_string())?;
        assert!(history_rows
            .iter()
            .any(|row| row.event_type == "DETAILS_UPDATED"));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_borrowed_in_spool_updates_spool_and_active_inbound_loan test failed: {message}"
        );
    }
}

#[test]
fn update_borrowed_in_spool_rejects_corrupt_outbound_loan_state_atomically() {
    let db_path = temp_db_path("borrowed-in-edit-outbound-lock");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "corrupt_outbound_borrowed_in".to_string(),
                material: "PETG".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Orange".to_string(),
                hex_color: Some("#FF7700".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("corrupt-outbound-borrowed-in-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(900),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "corrupt_outbound_borrowed_in".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: Some("alice@example.test".to_string()),
                grams_out: Some(850),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools
                 SET ownership_type = 'BORROWED_IN',
                     owner_name = 'Legacy owner',
                     owner_contact = 'legacy@example.test',
                     ownership_note = 'Legacy note'
                 WHERE id = ?1",
                ["corrupt_outbound_borrowed_in"],
            )
            .map_err(|error| error.to_string())?;

        let before = engine
            .db
            .get_spool_by_id("corrupt_outbound_borrowed_in")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing corrupt outbound spool".to_string())?;
        let history_count_before = engine
            .list_spool_history("corrupt_outbound_borrowed_in", 100)
            .map_err(|error| error.to_string())?
            .len();

        let standalone_error = engine
            .update_spool_ownership(UpdateSpoolOwnershipInput {
                spool_id: "corrupt_outbound_borrowed_in".to_string(),
                ownership_type: "BORROWED_IN".to_string(),
                owner_name: Some("Standalone changed owner".to_string()),
                owner_contact: Some("standalone@example.test".to_string()),
                ownership_note: Some("Standalone changed note".to_string()),
            })
            .expect_err("standalone ownership must not bypass an outbound loan lock");
        assert!(matches!(
            standalone_error,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let borrowed_in_error = engine
            .update_borrowed_in_spool(UpdateBorrowedInSpoolInput {
                spool_id: "corrupt_outbound_borrowed_in".to_string(),
                owner_name: "Changed owner".to_string(),
                owner_contact: Some("changed@example.test".to_string()),
                ownership_note: Some("Changed note".to_string()),
            })
            .expect_err("borrowed-in metadata must not bypass an outbound loan lock");
        assert!(matches!(
            borrowed_in_error,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));

        let after = engine
            .db
            .get_spool_by_id("corrupt_outbound_borrowed_in")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing corrupt outbound spool after rejection".to_string())?;
        assert_eq!(after.ownership_type, before.ownership_type);
        assert_eq!(after.owner_name, before.owner_name);
        assert_eq!(after.owner_contact, before.owner_contact);
        assert_eq!(after.ownership_note, before.ownership_note);
        assert_eq!(
            engine
                .list_spool_history("corrupt_outbound_borrowed_in", 100)
                .map_err(|error| error.to_string())?
                .len(),
            history_count_before
        );
        let active = engine
            .list_active_spool_loans()
            .map_err(|error| error.to_string())?;
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].loan.id, loan.id);
        assert_eq!(active[0].loan.counterparty_name, "Alice");
        assert_eq!(
            active[0].loan.counterparty_contact.as_deref(),
            Some("alice@example.test")
        );
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_borrowed_in_spool_rejects_corrupt_outbound_loan_state_atomically failed: {message}"
        );
    }
}

#[test]
fn update_spool_ownership_marks_owned_spool_as_borrowed_in() {
    let db_path = temp_db_path("update-owned-to-borrowed-in");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "owned_spool_to_borrow".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#3355ff".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(760),
                location: Some("Shelf D".to_string()),
            })
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_ownership(UpdateSpoolOwnershipInput {
                spool_id: "owned_spool_to_borrow".to_string(),
                ownership_type: "BORROWED_IN".to_string(),
                owner_name: Some("Nora".to_string()),
                owner_contact: Some("nora@example.com".to_string()),
                ownership_note: Some("Prototype spool".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let spool = engine
            .db
            .get_spool_with_master_by_id("owned_spool_to_borrow")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected updated spool".to_string())?;
        assert_eq!(spool.spool.ownership_type, "BORROWED_IN");
        assert_eq!(spool.spool.owner_name.as_deref(), Some("Nora"));

        let inbound_loans = engine
            .list_spool_loans_for_direction(20, false, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_loans.len(), 1);
        assert_eq!(inbound_loans[0].loan.counterparty_name, "Nora");
        assert_eq!(inbound_loans[0].loan.grams_out, 760);

        let history_rows = engine
            .list_spool_history("owned_spool_to_borrow", 20)
            .map_err(|error| error.to_string())?;
        assert!(history_rows
            .iter()
            .any(|row| row.event_type == "OWNERSHIP_UPDATED"));
        assert!(history_rows
            .iter()
            .any(|row| row.event_type == "BORROWED_IN_REGISTERED"));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("update_spool_ownership_marks_owned_spool_as_borrowed_in failed: {message}");
    }
}

#[test]
fn legacy_borrowed_status_blocks_ownership_and_deletion_without_side_effects() {
    let db_path = temp_db_path("update-ownership-legacy-borrowed-lock");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "legacy_borrowed_ownership".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Yellow".to_string(),
                hex_color: Some("#FFCC00".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("legacy-borrowed-ownership-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(900),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools SET status = 'BORROWED' WHERE id = ?1",
                ["legacy_borrowed_ownership"],
            )
            .map_err(|error| error.to_string())?;

        let before = engine
            .db
            .get_spool_by_id("legacy_borrowed_ownership")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy borrowed spool".to_string())?;
        let history_count_before = engine
            .list_spool_history("legacy_borrowed_ownership", 100)
            .map_err(|error| error.to_string())?
            .len();

        let error = engine
            .update_spool_ownership(UpdateSpoolOwnershipInput {
                spool_id: "legacy_borrowed_ownership".to_string(),
                ownership_type: "BORROWED_IN".to_string(),
                owner_name: Some("External owner".to_string()),
                owner_contact: None,
                ownership_note: None,
            })
            .expect_err("legacy BORROWED status must preserve the outbound-loan lock");
        assert!(matches!(
            error,
            crate::backend::database_result::InventoryError::InvalidOperation {
                code: "inventory.spool.loaned_edit_blocked",
                ..
            }
        ));
        for deletion in [
            engine.delete_spool(DeleteSpoolInput {
                spool_id: "legacy_borrowed_ownership".to_string(),
                reason: Some("Rejected legacy-state delete".to_string()),
            }),
            engine.purge_spool(PurgeSpoolInput {
                spool_id: "legacy_borrowed_ownership".to_string(),
                reason: Some("Rejected legacy-state purge".to_string()),
            }),
        ] {
            assert!(matches!(
                deletion,
                Err(
                    crate::backend::database_result::InventoryError::InvalidOperation {
                        code: "inventory.spool.active_loan",
                        ..
                    }
                )
            ));
        }

        let after = engine
            .db
            .get_spool_by_id("legacy_borrowed_ownership")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy borrowed spool after rejection".to_string())?;
        assert_eq!(after.status, before.status);
        assert_eq!(after.ownership_type, before.ownership_type);
        assert_eq!(after.owner_name, before.owner_name);
        assert_eq!(after.owner_contact, before.owner_contact);
        assert_eq!(after.ownership_note, before.ownership_note);
        assert_eq!(
            engine
                .list_spool_history("legacy_borrowed_ownership", 100)
                .map_err(|error| error.to_string())?
                .len(),
            history_count_before
        );
        assert!(engine
            .list_spool_loans_for_direction(20, true, None)
            .map_err(|error| error.to_string())?
            .is_empty());
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "legacy_borrowed_status_blocks_ownership_and_deletion_without_side_effects failed: {message}"
        );
    }
}

#[test]
fn update_spool_ownership_marks_borrowed_in_spool_as_owned_without_deleting_it() {
    let db_path = temp_db_path("update-borrowed-in-to-owned");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "borrowed_spool_to_own".to_string(),
                material: "PETG".to_string(),
                filament_name: "Prototype".to_string(),
                color_name: "Green".to_string(),
                hex_color: Some("#33aa55".to_string()),
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("borrowed-to-owned-qr".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Carla".to_string()),
                owner_contact: Some("carla@example.com".to_string()),
                ownership_note: Some("Fit check".to_string()),
                initial_weight_g: Some(880),
                location: Some("Shelf E".to_string()),
            })
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_weight("borrowed_spool_to_own", 710, None, WeightSource::Manual)
            .map_err(|error| error.to_string())?;

        engine
            .update_spool_ownership(UpdateSpoolOwnershipInput {
                spool_id: "borrowed_spool_to_own".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
            })
            .map_err(|error| error.to_string())?;

        let spool = engine
            .db
            .get_spool_by_id("borrowed_spool_to_own")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected preserved spool".to_string())?;
        assert_eq!(spool.ownership_type, "OWNED");
        assert_eq!(spool.status, "IN_STOCK");
        assert_eq!(spool.remaining_g, Some(710));
        assert!(spool.owner_name.is_none());

        let visible_spools = engine
            .list_spools(20, 0)
            .map_err(|error| error.to_string())?;
        assert_eq!(visible_spools.len(), 1);
        assert_eq!(visible_spools[0].spool.id, "borrowed_spool_to_own");

        let inbound_loans = engine
            .list_spool_loans_for_direction(20, true, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_loans.len(), 1);
        assert_eq!(inbound_loans[0].loan.loan_status, "RETURNED");
        assert_eq!(inbound_loans[0].loan.returned_grams, Some(710));
        assert_eq!(inbound_loans[0].loan.consumed_grams, Some(170));

        let history_rows = engine
            .list_spool_history("borrowed_spool_to_own", 20)
            .map_err(|error| error.to_string())?;
        assert!(history_rows
            .iter()
            .any(|row| row.event_type == "OWNERSHIP_UPDATED"));
        assert!(history_rows
            .iter()
            .any(|row| row.event_type == "BORROWED_IN_ACQUIRED"));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "update_spool_ownership_marks_borrowed_in_spool_as_owned_without_deleting_it failed: {message}"
        );
    }
}

#[test]
fn receive_wishlist_item_creates_exact_spools_and_tracks_remaining_quantity() {
    let db_path = temp_db_path("wishlist-partial-receipt");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let master_id = db
            .upsert_manual_master(ManualMasterInput {
                material: "PETG",
                filament_name: "Basic",
                color_name: "Ocean Blue",
                hex_color: Some("#2266aa"),
                product_url: None,
                vendor: Some("eSUN"),
                default_weight: Some(850),
            })
            .map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_wishlist_item(CreateWishlistItemInput {
                id: "wish_partial_1".to_string(),
                master_id: Some(master_id.clone()),
                material: "PETG".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Ocean Blue".to_string(),
                vendor: Some("eSUN".to_string()),
                quantity: Some(3),
                note: None,
            })
            .map_err(|error| error.to_string())?;
        engine
            .update_wishlist_item_status(UpdateWishlistStatusInput {
                item_id: "wish_partial_1".to_string(),
                status: "ON_ORDER".to_string(),
            })
            .map_err(|error| error.to_string())?;

        let partial = engine
            .receive_wishlist_item(ReceiveWishlistItemInput {
                request_id: None,
                item_id: "wish_partial_1".to_string(),
                quantity: 2,
                home_location: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(249.5),
                    purchase_currency: Some(" nok ".to_string()),
                    purchase_date: Some("2026-08-20".to_string()),
                    batch_code: Some(" batch-a ".to_string()),
                    supplier_reference: Some(" po-100 ".to_string()),
                }),
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(partial.received_quantity, 2);
        assert_eq!(partial.spool_ids.len(), 2);
        assert_eq!(partial.remaining_quantity, 1);
        assert_eq!(partial.status, "ON_ORDER");

        let partial_wishlist = engine
            .list_wishlist_items(10)
            .map_err(|error| error.to_string())?;
        assert_eq!(partial_wishlist[0].quantity, 1);
        assert_eq!(partial_wishlist[0].status, "ON_ORDER");
        let partial_spools = engine
            .list_spools(10, 0)
            .map_err(|error| error.to_string())?;
        assert_eq!(partial_spools.len(), 2);
        assert!(partial_spools.iter().all(|row| {
            row.spool.master_id == master_id
                && row.spool.initial_weight_g == Some(850)
                && row.spool.spool_tare_weight_g == Some(224)
                && row.spool.purchase_price == Some(249.5)
                && row.spool.purchase_currency.as_deref() == Some("NOK")
                && row.spool.purchase_date.as_deref() == Some("2026-08-20")
                && row.spool.batch_code.as_deref() == Some("batch-a")
                && row.spool.supplier_reference.as_deref() == Some("po-100")
        }));
        for spool_id in &partial.spool_ids {
            let history = engine
                .list_spool_history(spool_id, 20)
                .map_err(|error| error.to_string())?;
            let receipt = history
                .iter()
                .find(|event| event.event_type == "PURCHASE_RECEIPT_RECORDED")
                .ok_or_else(|| format!("missing receipt history for {spool_id}"))?;
            assert_eq!(
                receipt.payload_json["purchase_metadata"]["purchase_price"],
                serde_json::json!(249.5)
            );
            assert_eq!(
                receipt.payload_json["purchase_metadata"]["purchase_currency"],
                "NOK"
            );
            assert_eq!(receipt.payload_json["initial_weight_g"], 850);
        }

        let complete = engine
            .receive_wishlist_item(ReceiveWishlistItemInput {
                request_id: None,
                item_id: "wish_partial_1".to_string(),
                quantity: 1,
                home_location: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(199.0),
                    purchase_currency: Some("EUR".to_string()),
                    purchase_date: Some("2026-08-21".to_string()),
                    batch_code: Some("batch-b".to_string()),
                    supplier_reference: Some("invoice-22".to_string()),
                }),
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(complete.received_quantity, 1);
        assert_eq!(complete.remaining_quantity, 0);
        assert_eq!(complete.status, "RECEIVED");
        let final_spool = engine
            .db
            .get_spool_by_id(&complete.spool_ids[0])
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing final receipt spool".to_string())?;
        assert_eq!(final_spool.purchase_price, Some(199.0));
        assert_eq!(final_spool.purchase_currency.as_deref(), Some("EUR"));
        assert_eq!(final_spool.batch_code.as_deref(), Some("batch-b"));
        assert_eq!(
            engine
                .list_spools(10, 0)
                .map_err(|error| error.to_string())?
                .len(),
            3
        );

        let completed_wishlist = engine
            .list_wishlist_items(10)
            .map_err(|error| error.to_string())?;
        assert_eq!(completed_wishlist[0].quantity, 0);
        assert_eq!(completed_wishlist[0].status, "RECEIVED");
        assert!(engine
            .receive_wishlist_item(ReceiveWishlistItemInput {
                request_id: None,
                item_id: "wish_partial_1".to_string(),
                quantity: 1,
                home_location: None,
                purchase_metadata: None,
            })
            .is_err());
        assert!(engine
            .update_wishlist_item_status(UpdateWishlistStatusInput {
                item_id: "wish_partial_1".to_string(),
                status: "RECEIVED".to_string(),
            })
            .is_err());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("receive_wishlist_item_creates_exact_spools_and_tracks_remaining_quantity failed: {message}");
    }
}

#[test]
fn receive_wishlist_item_rolls_back_spools_and_quantity_together() {
    let db_path = temp_db_path("wishlist-receipt-rollback");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_wishlist_item(CreateWishlistItemInput {
                id: "wish_rollback_1".to_string(),
                master_id: None,
                material: "PLA".to_string(),
                filament_name: "Matte".to_string(),
                color_name: "Red".to_string(),
                vendor: Some("Generic".to_string()),
                quantity: Some(2),
                note: None,
            })
            .map_err(|error| error.to_string())?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_second_wishlist_receipt_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'PURCHASE_RECEIPT_RECORDED'
                  AND (SELECT COUNT(*) FROM spool_history_events
                       WHERE event_type = 'PURCHASE_RECEIPT_RECORDED') >= 1
                 BEGIN
                   SELECT RAISE(ABORT, 'forced receipt failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        assert!(engine
            .receive_wishlist_item(ReceiveWishlistItemInput {
                request_id: None,
                item_id: "wish_rollback_1".to_string(),
                quantity: 2,
                home_location: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(99.0),
                    purchase_currency: Some("NOK".to_string()),
                    purchase_date: Some("2026-08-21".to_string()),
                    batch_code: None,
                    supplier_reference: Some("rollback-po".to_string()),
                }),
            })
            .is_err());
        assert!(engine
            .list_spools(10, 0)
            .map_err(|error| error.to_string())?
            .is_empty());
        let wishlist = engine
            .list_wishlist_items(10)
            .map_err(|error| error.to_string())?;
        assert_eq!(wishlist[0].quantity, 2);
        assert_eq!(wishlist[0].status, "WISHLIST");
        let history_count: i64 = engine
            .db
            .connection()
            .query_row("SELECT COUNT(*) FROM spool_history_events", [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(history_count, 0);

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("receive_wishlist_item_rolls_back_spools_and_quantity_together failed: {message}");
    }
}

#[test]
fn receive_wishlist_item_rejects_invalid_metadata_without_side_effects() {
    let db_path = temp_db_path("wishlist-invalid-receipt-metadata");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);
        engine
            .create_wishlist_item(CreateWishlistItemInput {
                id: "wish_invalid_metadata".to_string(),
                master_id: None,
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Black".to_string(),
                vendor: Some("Generic".to_string()),
                quantity: Some(1),
                note: None,
            })
            .map_err(|error| error.to_string())?;

        let error = engine
            .receive_wishlist_item(ReceiveWishlistItemInput {
                request_id: None,
                item_id: "wish_invalid_metadata".to_string(),
                quantity: 1,
                home_location: None,
                purchase_metadata: Some(PurchaseReceiptMetadata {
                    purchase_price: Some(100.0),
                    ..Default::default()
                }),
            })
            .expect_err("price without currency should fail");
        match error {
            crate::backend::database_result::InventoryError::InvalidOperation { code, .. } => {
                assert_eq!(code, "purchase_metadata.currency_required")
            }
            other => return Err(format!("unexpected error: {other}")),
        }

        assert!(engine
            .list_spools(10, 0)
            .map_err(|error| error.to_string())?
            .is_empty());
        let wishlist = engine
            .list_wishlist_items(10)
            .map_err(|error| error.to_string())?;
        assert_eq!(wishlist[0].quantity, 1);
        assert_eq!(wishlist[0].status, "WISHLIST");
        let history_count: i64 = engine
            .db
            .connection()
            .query_row("SELECT COUNT(*) FROM spool_history_events", [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(history_count, 0);
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "receive_wishlist_item_rejects_invalid_metadata_without_side_effects failed: {message}"
        );
    }
}

#[test]
fn accept_bambu_live_weight_estimate_is_atomic_net_weight_correction_and_idempotent() {
    let db_path = temp_db_path("accept-bambu-live-weight");
    let result = (|| -> Result<(), String> {
        let (engine, input) = setup_acceptable_bambu_live_weight(&db_path)?;

        engine
            .accept_bambu_live_weight_estimate(input.clone())
            .map_err(|error| error.to_string())?;
        let spool = engine
            .db
            .get_spool_by_id("ams_weight_spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected accepted spool".to_string())?;
        assert_eq!(spool.current_weight_g, Some(300));
        assert_eq!(spool.remaining_g, Some(300));
        assert_eq!(spool.status, "ASSIGNED");

        let (reading_count, correction_count, print_count, live_session_count, live_spool_count): (
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = engine
            .db
            .connection()
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM weight_readings
                     WHERE spool_id = 'ams_weight_spool' AND source = 'BAMBU_AMS_ACCEPTED'),
                    (SELECT COUNT(*) FROM spool_history_events
                     WHERE spool_id = 'ams_weight_spool' AND event_type = 'WEIGHT_CORRECTED'),
                    (SELECT COUNT(*) FROM print_jobs WHERE spool_id = 'ams_weight_spool'),
                    (SELECT COUNT(*) FROM printer_live_usage_sessions
                     WHERE printer_id = 'ams_weight_printer'),
                    (SELECT COUNT(*) FROM printer_live_usage_session_spools
                     WHERE spool_id = 'ams_weight_spool')",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(
            (
                reading_count,
                correction_count,
                print_count,
                live_session_count,
                live_spool_count,
            ),
            (1, 1, 0, 0, 0)
        );

        let payload_json: String = engine
            .db
            .connection()
            .query_row(
                "SELECT payload_json FROM spool_history_events
                 WHERE spool_id = 'ams_weight_spool' AND event_type = 'WEIGHT_CORRECTED'
                 LIMIT 1",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let payload: serde_json::Value =
            serde_json::from_str(&payload_json).map_err(|error| error.to_string())?;
        assert_eq!(payload["source"], "BAMBU_AMS_ACCEPTED");
        assert_eq!(payload["printer_id"], "ams_weight_printer");
        assert_eq!(payload["slot_id"], "ams_weight_printer_ams_1_slot_1");
        assert_eq!(payload["remaining_percent"], 30);
        assert_eq!(payload["tray_weight_g"], 1000);

        engine
            .accept_bambu_live_weight_estimate(input)
            .map_err(|error| error.to_string())?;
        let counts_after_retry: (i64, i64) = engine
            .db
            .connection()
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM weight_readings
                     WHERE spool_id = 'ams_weight_spool' AND source = 'BAMBU_AMS_ACCEPTED'),
                    (SELECT COUNT(*) FROM spool_history_events
                     WHERE spool_id = 'ams_weight_spool' AND event_type = 'WEIGHT_CORRECTED')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(counts_after_retry, (1, 1));
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("accept_bambu_live_weight_estimate_is_atomic_net_weight_correction_and_idempotent failed: {message}");
    }
}

#[test]
fn accept_bambu_live_weight_estimate_uses_only_verified_direct_grams_for_a_sample() {
    let db_path = temp_db_path("direct-sample-ams-weight");
    let (engine, mut input) =
        setup_ams_weight_for_printer(&db_path, "Bambu Lab P3C", 33, 3).unwrap();
    let mut integration = engine
        .db
        .list_bambu_live_integrations()
        .unwrap()
        .remove(0)
        .config;
    let save = |config: &BambuLiveIntegrationRow| {
        engine
            .db
            .save_bambu_live_integration(&input.printer_id, config)
            .unwrap();
    };
    let tray = &mut integration.observed_state.as_mut().unwrap().trays[0];
    tray.tray_weight_g = Some(250);
    tray.remaining_percent = Some(24);
    tray.remaining_grams = Some(60);
    input.expected_remaining_grams = 60;
    save(&integration);
    assert!(engine
        .accept_bambu_live_weight_estimate(input.clone())
        .is_err());

    input.expected_remaining_grams = 247;
    integration.observed_state.as_mut().unwrap().trays[0].remaining_grams = Some(247);
    for fields in [
        serde_json::json!({}),
        serde_json::json!({"ams_33_tray_4_direct_grams_at":input.expected_weight_seen_at}),
        serde_json::json!({"ams_33_tray_3_direct_grams_at":"2000-01-01T00:00:00Z"}),
    ] {
        integration
            .observed_state
            .as_mut()
            .unwrap()
            .raw_payload_json = Some(serde_json::json!({"_bfm_observed_fields":fields}));
        save(&integration);
        assert!(engine
            .accept_bambu_live_weight_estimate(input.clone())
            .is_err());
    }
    assert_no_accepted_ams_weight_side_effects(&engine, Some(1000)).unwrap();

    integration
        .observed_state
        .as_mut()
        .unwrap()
        .raw_payload_json = Some(serde_json::json!({
        "_bfm_observed_fields":{"ams_33_tray_3_direct_grams_at":input.expected_weight_seen_at}
    }));
    save(&integration);
    engine
        .accept_bambu_live_weight_estimate(input.clone())
        .unwrap();
    engine
        .accept_bambu_live_weight_estimate(input.clone())
        .unwrap();
    let spool = engine.db.get_spool_by_id(&input.spool_id).unwrap().unwrap();
    assert_eq!(spool.initial_weight_g, Some(1000));
    assert_eq!(spool.remaining_g, Some(247));
    let counts: (i64, i64) = engine
        .db
        .connection()
        .query_row(
            "SELECT (SELECT count(*) FROM weight_readings WHERE source='BAMBU_AMS_ACCEPTED'),
                (SELECT count(*) FROM print_jobs)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (1, 0));
    drop(engine);
    let _ = std::fs::remove_file(db_path);
}

#[test]
fn accepting_an_ams_estimate_during_a_print_only_offsets_the_final_stock_deduction() {
    use crate::backend::bambu_print_plate::{BambuPrintPlate, BambuPrintPlateFilament};
    use crate::backend::database_plate_usage::{LivePlateObservation, LivePlateTerminal};
    use crate::backend::database_printer_usage_sessions::LiveUsageSessionInput;

    let path = temp_db_path("ams-stock-with-plate");
    let (engine, mut input) = setup_acceptable_bambu_live_weight(&path).unwrap();
    let db = &engine.db;
    db.update_spool_weight(&input.spool_id, Some(305), Some(305))
        .unwrap();
    input.expected_current_grams = Some(305);
    let at = input.expected_weight_seen_at.as_str();
    let key = "subtask:file";
    db.touch_live_usage_session(LiveUsageSessionInput {
        printer_id: &input.printer_id,
        session_key: key,
        job_name: Some("Plate"),
        print_type: Some("local"),
        observed_at: Some(at),
    })
    .unwrap();
    let plate = BambuPrintPlate {
        file_name: "plate.gcode.3mf".into(),
        content_sha256: "archive".into(),
        plate_index: 2,
        prediction_seconds: None,
        weight_g: 7.68,
        objects: vec![],
        filaments: vec![BambuPrintPlateFilament {
            filament_id: 1,
            material: Some("PLA".into()),
            profile_id: None,
            profile_name: None,
            vendor: None,
            color: None,
            used_g: 7.68,
            used_m: None,
        }],
    };
    db.observe_live_plate_usage(
        &input.printer_id,
        key,
        LivePlateObservation {
            feeder_slot: Some(&input.slot_id),
            plate: Some(&plate),
            ..Default::default()
        },
    )
    .unwrap();
    for _ in 0..2 {
        engine
            .accept_bambu_live_weight_estimate(input.clone())
            .unwrap();
    }
    assert_eq!(
        db.get_spool_by_id(&input.spool_id)
            .unwrap()
            .unwrap()
            .remaining_g,
        Some(300)
    );
    for _ in 0..2 {
        db.finish_live_usage_with_plate(
            &input.printer_id,
            key,
            Some(at),
            true,
            Some(LivePlateTerminal::default()),
        )
        .unwrap();
    }
    let ledger: (i64, i64) = db
        .connection()
        .query_row(
            "SELECT used_g,plate_added_mg FROM printer_live_usage_session_spools WHERE spool_id=?1",
            [&input.spool_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(ledger, (8, 7680));
    assert_eq!(
        db.get_spool_by_id(&input.spool_id)
            .unwrap()
            .unwrap()
            .remaining_g,
        Some(297)
    );
    drop(engine);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn replayed_manual_ams_acceptance_cannot_reverse_a_plate_debit_but_a_new_reading_can() {
    use crate::backend::database_plate_usage::{LivePlateObservation, LivePlateTerminal};
    use crate::backend::database_printer_usage_sessions::LiveUsageSessionInput;

    let path = temp_db_path("ams-accept-replay-after-finish");
    let (engine, mut input) = setup_acceptable_bambu_live_weight(&path).unwrap();
    let db = &engine.db;
    db.update_spool_weight(&input.spool_id, Some(292), Some(292))
        .unwrap();
    input.expected_current_grams = Some(292);
    engine
        .accept_bambu_live_weight_estimate(input.clone())
        .unwrap();

    let at = input.expected_weight_seen_at.as_str();
    let key = "subtask:replay";
    db.touch_live_usage_session(LiveUsageSessionInput {
        printer_id: &input.printer_id,
        session_key: key,
        job_name: None,
        print_type: None,
        observed_at: Some(at),
    })
    .unwrap();
    let plate = serde_json::from_value(serde_json::json!({
        "file_name":"test.3mf", "content_sha256":"archive", "plate_index":2,
        "weight_g":7.68,"objects":[],"filaments":[{"filament_id":1,"used_g":7.68}]
    }))
    .unwrap();
    db.finish_live_usage_with_plate(
        &input.printer_id,
        key,
        Some(at),
        true,
        Some(LivePlateTerminal {
            observation: LivePlateObservation {
                feeder_slot: Some(&input.slot_id),
                plate: Some(&plate),
                ..Default::default()
            },
            progress: None,
            report: None,
        }),
    )
    .unwrap();
    let saved = || {
        db.get_spool_by_id(&input.spool_id)
            .unwrap()
            .unwrap()
            .remaining_g
    };
    let readings = || {
        db.connection().query_row(
        "SELECT COUNT(*) FROM weight_readings WHERE spool_id=?1 AND source='BAMBU_AMS_ACCEPTED'",
        [&input.spool_id],|row|row.get::<_,i64>(0)).unwrap()
    };
    assert_eq!(saved(), Some(292));
    let error = engine
        .accept_bambu_live_weight_estimate(input.clone())
        .unwrap_err();
    assert!(error.to_string().contains("already accepted"));
    assert_eq!((saved(), readings()), (Some(292), 1));

    // Identical grams in a genuinely new AMS observation can still be explicitly accepted.
    let later: String = db
        .connection()
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ',?1,'+1 second')",
            [at],
            |r| r.get(0),
        )
        .unwrap();
    let mut integration = db
        .get_bambu_live_integration(&input.printer_id)
        .unwrap()
        .unwrap();
    let state = integration.observed_state.as_mut().unwrap();
    state.last_seen_at = Some(later.clone());
    state.trays[0].last_weight_seen_at = Some(later.clone());
    db.save_bambu_live_integration(&input.printer_id, &integration)
        .unwrap();
    input.expected_weight_seen_at = later;
    engine
        .accept_bambu_live_weight_estimate(input.clone())
        .unwrap();
    assert_eq!((saved(), readings()), (Some(300), 2));
    drop(engine);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn accept_bambu_live_weight_estimate_rejects_changed_stored_weight_without_side_effects() {
    let db_path = temp_db_path("reject-changed-bambu-live-weight");
    let result = (|| -> Result<(), String> {
        let (engine, input) = setup_acceptable_bambu_live_weight(&db_path)?;
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools SET current_weight_g = 900, remaining_g = 900
                 WHERE id = 'ams_weight_spool'",
                [],
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .accept_bambu_live_weight_estimate(input)
            .expect_err("changed stored weight must fail closed");
        assert_eq!(
            error.to_string(),
            "The stored spool weight changed. Refresh printer data and try again."
        );
        let (weight, readings, corrections): (Option<i64>, i64, i64) = engine
            .db
            .connection()
            .query_row(
                "SELECT remaining_g,
                    (SELECT COUNT(*) FROM weight_readings
                     WHERE spool_id = 'ams_weight_spool' AND source = 'BAMBU_AMS_ACCEPTED'),
                    (SELECT COUNT(*) FROM spool_history_events
                     WHERE spool_id = 'ams_weight_spool' AND event_type = 'WEIGHT_CORRECTED')
                 FROM filament_spools WHERE id = 'ams_weight_spool'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!((weight, readings, corrections), (Some(900), 0, 0));
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("accept_bambu_live_weight_estimate_rejects_changed_stored_weight_without_side_effects failed: {message}");
    }
}

#[test]
fn accept_bambu_live_weight_estimate_rolls_back_weight_and_reading_when_history_fails() {
    let db_path = temp_db_path("rollback-bambu-live-weight");
    let result = (|| -> Result<(), String> {
        let (engine, input) = setup_acceptable_bambu_live_weight(&db_path)?;
        engine
            .db
            .connection()
            .execute_batch(
                "CREATE TRIGGER fail_accepted_ams_weight_history
                 BEFORE INSERT ON spool_history_events
                 WHEN NEW.event_type = 'WEIGHT_CORRECTED'
                 BEGIN
                   SELECT RAISE(ABORT, 'forced AMS weight history failure');
                 END;",
            )
            .map_err(|error| error.to_string())?;

        let error = engine
            .accept_bambu_live_weight_estimate(input)
            .expect_err("history failure must abort the whole acceptance");
        assert!(error
            .to_string()
            .contains("forced AMS weight history failure"));
        let (current, remaining, readings, corrections, scale_count): (
            Option<i64>,
            Option<i64>,
            i64,
            i64,
            i64,
        ) = engine
            .db
            .connection()
            .query_row(
                "SELECT current_weight_g, remaining_g,
                    (SELECT COUNT(*) FROM weight_readings
                     WHERE spool_id = 'ams_weight_spool' AND source = 'BAMBU_AMS_ACCEPTED'),
                    (SELECT COUNT(*) FROM spool_history_events
                     WHERE spool_id = 'ams_weight_spool' AND event_type = 'WEIGHT_CORRECTED'),
                    (SELECT COUNT(*) FROM scales WHERE id = 'bambu-ams')
                 FROM filament_spools WHERE id = 'ams_weight_spool'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(
            (current, remaining, readings, corrections, scale_count),
            (Some(1000), Some(1000), 0, 0, 0)
        );
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("accept_bambu_live_weight_estimate_rolls_back_weight_and_reading_when_history_fails failed: {message}");
    }
}

#[test]
fn accept_bambu_live_weight_estimate_rejects_changed_live_snapshot() {
    let db_path = temp_db_path("reject-changed-live-ams-weight");
    let result = (|| -> Result<(), String> {
        let (engine, input) = setup_acceptable_bambu_live_weight(&db_path)?;
        let mut integration = engine
            .db
            .list_bambu_live_integrations()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|entry| entry.printer_id == "ams_weight_printer")
            .ok_or_else(|| "expected Bambu live integration".to_string())?
            .config;
        let tray = integration
            .observed_state
            .as_mut()
            .and_then(|state| state.trays.first_mut())
            .ok_or_else(|| "expected live tray".to_string())?;
        tray.remaining_percent = Some(25);
        tray.remaining_grams = Some(250);
        engine
            .db
            .save_bambu_live_integration("ams_weight_printer", &integration)
            .map_err(|error| error.to_string())?;

        let error = engine
            .accept_bambu_live_weight_estimate(input)
            .expect_err("changed live weight must fail closed");
        assert!(error.to_string().contains("AMS weight estimate changed"));
        assert_no_accepted_ams_weight_side_effects(&engine, Some(1000))?;
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("accept_bambu_live_weight_estimate_rejects_changed_live_snapshot failed: {message}");
    }
}

#[test]
fn accepted_ams_weight_matches_either_tag_alias_and_rejects_two_different_rolls() {
    for conflicting_roll in [false, true] {
        let path = temp_db_path("manual-ams-weight-aliases");
        let (engine, input) = setup_acceptable_bambu_live_weight(&path).unwrap();
        let db = &engine.db;
        let mut config = db
            .get_bambu_live_integration(&input.printer_id)
            .unwrap()
            .unwrap();
        let tray = &mut config.observed_state.as_mut().unwrap().trays[0];
        tray.tray_uuid = Some("different-tray-uuid".into());
        if conflicting_roll {
            let mut other = db.get_spool_by_id(&input.spool_id).unwrap().unwrap();
            other.id = "other".into();
            other.qr_code = None;
            other.rfid_tag = tray.tray_uuid.clone();
            other.status = "IN_STOCK".into();
            db.insert_spool(&other).unwrap();
        }
        db.save_bambu_live_integration(&input.printer_id, &config)
            .unwrap();
        let result = engine.accept_bambu_live_weight_estimate(input.clone());
        assert_eq!(result.is_err(), conflicting_roll, "{result:?}");
        assert_eq!(
            db.get_spool_by_id(&input.spool_id)
                .unwrap()
                .unwrap()
                .remaining_g,
            if conflicting_roll {
                Some(1000)
            } else {
                Some(300)
            }
        );
        drop(engine);
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn accept_bambu_live_weight_estimate_rejects_non_unique_rfid_and_busy_reader() {
    for (test_name, make_invalid) in [("duplicate-rfid", true), ("reading-busy", false)] {
        let db_path = temp_db_path(test_name);
        let result = (|| -> Result<(), String> {
            let (engine, input) = setup_acceptable_bambu_live_weight(&db_path)?;
            if make_invalid {
                engine
                    .create_manual_spool(CreateManualSpoolInput {
                        id: "duplicate_rfid_spool".to_string(),
                        material: "PETG".to_string(),
                        filament_name: "Duplicate RFID".to_string(),
                        color_name: "Black".to_string(),
                        hex_color: Some("#000000".to_string()),
                        product_url: None,
                        vendor: Some("Bambu Lab".to_string()),
                        default_weight_g: Some(1000),
                        qr_code: None,
                        status: Some("IN_STOCK".to_string()),
                        ownership_type: Some("OWNED".to_string()),
                        owner_name: None,
                        owner_contact: None,
                        ownership_note: None,
                        initial_weight_g: Some(1000),
                        location: None,
                    })
                    .map_err(|error| error.to_string())?;
                engine
                    .update_spool_rfid_tag(UpdateSpoolRfidTagInput {
                        spool_id: "duplicate_rfid_spool".to_string(),
                        rfid_tag: Some("rfid-ams-weight".to_string()),
                        rfid_observed_at: None,
                    })
                    .map_err(|error| error.to_string())?;
            } else {
                let mut integration = engine
                    .db
                    .list_bambu_live_integrations()
                    .map_err(|error| error.to_string())?
                    .into_iter()
                    .find(|entry| entry.printer_id == "ams_weight_printer")
                    .ok_or_else(|| "expected Bambu live integration".to_string())?
                    .config;
                integration
                    .observed_state
                    .as_mut()
                    .ok_or_else(|| "expected observed state".to_string())?
                    .ams_reading_bits = Some("1".to_string());
                engine
                    .db
                    .save_bambu_live_integration("ams_weight_printer", &integration)
                    .map_err(|error| error.to_string())?;
            }

            engine
                .accept_bambu_live_weight_estimate(input)
                .expect_err("unsafe live identity state must fail closed");
            assert_no_accepted_ams_weight_side_effects(&engine, Some(1000))?;
            Ok(())
        })();
        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!("{test_name} failed: {message}");
        }
    }
}

#[test]
fn accept_bambu_live_weight_estimate_rejects_stale_or_rebased_identity_snapshot() {
    for scenario in ["stale-identity", "manual-clear"] {
        let db_path = temp_db_path(scenario);
        let result = (|| -> Result<(), String> {
            let (engine, input) = setup_acceptable_bambu_live_weight(&db_path)?;
            let mut integration = engine
                .db
                .list_bambu_live_integrations()
                .map_err(|error| error.to_string())?
                .into_iter()
                .find(|entry| entry.printer_id == "ams_weight_printer")
                .ok_or_else(|| "expected Bambu live integration".to_string())?
                .config;
            let tray = integration
                .observed_state
                .as_mut()
                .and_then(|state| state.trays.first_mut())
                .ok_or_else(|| "expected live tray".to_string())?;
            match scenario {
                "stale-identity" => {
                    tray.last_identity_seen_at = Some("2020-01-01T00:00:00Z".to_string());
                }
                "manual-clear" => {
                    engine
                        .db
                        .connection()
                        .execute(
                            "UPDATE ams_slots
                             SET live_cache_cleared_at = datetime('now', '+1 second')
                             WHERE id = 'ams_weight_printer_ams_1_slot_1'",
                            [],
                        )
                        .map_err(|error| error.to_string())?;
                }
                _ => unreachable!(),
            }
            engine
                .db
                .save_bambu_live_integration("ams_weight_printer", &integration)
                .map_err(|error| error.to_string())?;

            engine
                .accept_bambu_live_weight_estimate(input)
                .expect_err("identity freshness binding must fail closed");
            assert_no_accepted_ams_weight_side_effects(&engine, Some(1000))?;
            Ok(())
        })();
        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!("{scenario} failed: {message}");
        }
    }
}

#[test]
fn accept_bambu_live_weight_estimate_rejects_offline_or_disconnected_state() {
    for scenario in ["offline", "mqtt-disconnected"] {
        let db_path = temp_db_path(scenario);
        let result = (|| -> Result<(), String> {
            let (engine, input) = setup_acceptable_bambu_live_weight(&db_path)?;
            let mut integration = engine
                .db
                .list_bambu_live_integrations()
                .map_err(|error| error.to_string())?
                .into_iter()
                .find(|entry| entry.printer_id == "ams_weight_printer")
                .ok_or_else(|| "expected Bambu live integration".to_string())?
                .config;
            let observed = integration
                .observed_state
                .as_mut()
                .ok_or_else(|| "expected observed state".to_string())?;
            if scenario == "offline" {
                observed.online = false;
            } else {
                observed.mqtt_connected = false;
            }
            engine
                .db
                .save_bambu_live_integration("ams_weight_printer", &integration)
                .map_err(|error| error.to_string())?;

            engine
                .accept_bambu_live_weight_estimate(input)
                .expect_err("offline live state must fail closed");
            assert_no_accepted_ams_weight_side_effects(&engine, Some(1000))?;
            Ok(())
        })();
        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!("{scenario} failed: {message}");
        }
    }
}

#[test]
fn historical_status_transitions_lock_batch_price_and_detail_reactivation_preserves_lock() {
    let db_path = temp_db_path("historical-status-price-lock");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        db.connection()
            .execute_batch(
                "INSERT INTO filament_master_list (
                    id, material, filament_name, color_name, default_weight, vendor
                 ) VALUES (
                    'historical-lock-master', 'PLA', 'Basic', 'Black', 1000, 'Generic'
                 );
                 INSERT INTO filament_spools (
                    id, master_id, status, ownership_type, initial_weight_g,
                    current_weight_g, remaining_g, purchase_price_batch_locked
                 ) VALUES
                    ('direct-history-lock', 'historical-lock-master', 'IN_STOCK', 'OWNED', 1000, 500, 500, 0),
                    ('detail-history-lock', 'historical-lock-master', 'IN_STOCK', 'OWNED', 1000, 500, 500, 0),
                    ('legacy-archived-reactivation', 'historical-lock-master', 'ARCHIVED', 'OWNED', 1000, 500, 500, 1),
                    ('borrowed-is-not-history', 'historical-lock-master', 'IN_STOCK', 'OWNED', 1000, 500, 500, 0),
                    ('print-history-lock', 'historical-lock-master', 'IN_STOCK', 'OWNED', 1000, 50, 50, 0);",
            )
            .map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .update_spool_status("direct-history-lock", "LOST")
            .map_err(|error| error.to_string())?;
        let direct = engine
            .db
            .get_spool_by_id("direct-history-lock")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing direct-transition spool".to_string())?;
        assert_eq!(direct.status, "LOST");
        assert!(direct.purchase_price_batch_locked);

        engine
            .update_spool_status("borrowed-is-not-history", "BORROWED")
            .map_err(|error| error.to_string())?;
        let borrowed = engine
            .db
            .get_spool_by_id("borrowed-is-not-history")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing borrowed spool".to_string())?;
        assert!(!borrowed.purchase_price_batch_locked);

        engine
            .create_printer(CreatePrinterInput {
                id: "historical-lock-printer".to_string(),
                model: "P1S".to_string(),
                name: "Historical lock printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: "historical-lock-printer".to_string(),
                slot_id: "historical-lock-printer_ams_1_slot_1".to_string(),
                spool_id: Some("print-history-lock".to_string()),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .map_err(|error| error.to_string())?;
        engine
            .record_print_usage(RecordPrintUsageInput {
                printer_id: "historical-lock-printer".to_string(),
                spool_id: "print-history-lock".to_string(),
                grams: 50,
                job_name: Some("Use the remainder".to_string()),
                success: Some(true),
            })
            .map_err(|error| error.to_string())?;
        let printed_empty = engine
            .db
            .get_spool_by_id("print-history-lock")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing print-empty spool".to_string())?;
        assert_eq!(printed_empty.status, "EMPTY");
        assert!(printed_empty.purchase_price_batch_locked);

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "detail-history-lock".to_string(),
                qr_code: None,
                status: "EMPTY".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: Some(false),
            })
            .map_err(|error| error.to_string())?;
        let historical = engine
            .db
            .get_spool_by_id("detail-history-lock")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing historical detail spool".to_string())?;
        assert_eq!(historical.status, "EMPTY");
        assert!(historical.purchase_price_batch_locked);

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "detail-history-lock".to_string(),
                qr_code: None,
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: Some(false),
            })
            .map_err(|error| error.to_string())?;
        let reactivated = engine
            .db
            .get_spool_by_id("detail-history-lock")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing reactivated detail spool".to_string())?;
        assert_eq!(reactivated.status, "IN_STOCK");
        assert!(reactivated.purchase_price_batch_locked);

        engine
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "legacy-archived-reactivation".to_string(),
                qr_code: None,
                status: "IN_STOCK".to_string(),
                location: None,
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: Some(false),
            })
            .map_err(|error| error.to_string())?;
        let legacy_reactivated = engine
            .db
            .get_spool_by_id("legacy-archived-reactivation")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing legacy archived spool".to_string())?;
        assert_eq!(legacy_reactivated.status, "IN_STOCK");
        assert!(legacy_reactivated.purchase_price_batch_locked);

        let mut statement = engine
            .db
            .connection()
            .prepare(
                "SELECT spool_id, json_extract(payload_json, '$.source')
                 FROM spool_history_events
                 WHERE event_type = 'PURCHASE_PRICE_BATCH_LOCK_UPDATED'
                 ORDER BY spool_id",
            )
            .map_err(|error| error.to_string())?;
        let lock_events = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        assert_eq!(
            lock_events,
            vec![
                (
                    "detail-history-lock".to_string(),
                    "SPOOL_DETAILS_UPDATE".to_string()
                ),
                (
                    "direct-history-lock".to_string(),
                    "SPOOL_STATUS_UPDATE".to_string()
                ),
                (
                    "print-history-lock".to_string(),
                    "PRINT_JOB_USAGE".to_string()
                ),
            ]
        );
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "historical_status_transitions_lock_batch_price_and_detail_reactivation_preserves_lock failed: {message}"
        );
    }
}

#[test]
fn zero_gram_outbound_return_locks_price_and_reactivation_keeps_it_locked() {
    let db_path = temp_db_path("zero-return-price-lock");
    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        db.connection()
            .execute_batch(
                "INSERT INTO filament_master_list (
                    id, material, filament_name, color_name, default_weight, vendor
                 ) VALUES ('zero-return-master', 'PETG', 'Basic', 'Blue', 1000, 'Generic');
                 INSERT INTO filament_spools (
                    id, master_id, status, ownership_type, initial_weight_g,
                    current_weight_g, remaining_g, purchase_price_batch_locked
                 ) VALUES (
                    'zero-return-spool', 'zero-return-master', 'IN_STOCK', 'OWNED',
                    1000, 500, 500, 0
                 );",
            )
            .map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        let loan = engine
            .lend_spool(super::LendSpoolInput {
                spool_id: "zero-return-spool".to_string(),
                borrower_name: "No filament left".to_string(),
                counterparty_contact: None,
                grams_out: Some(500),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;
        let borrowed = engine
            .db
            .get_spool_by_id("zero-return-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing borrowed spool".to_string())?;
        assert_eq!(borrowed.status, "BORROWED");
        assert!(!borrowed.purchase_price_batch_locked);

        engine
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id,
                returned_grams: 0,
                note: Some("Used completely".to_string()),
            })
            .map_err(|error| error.to_string())?;
        let returned = engine
            .db
            .get_spool_by_id("zero-return-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing returned spool".to_string())?;
        assert_eq!(returned.status, "EMPTY");
        assert!(returned.purchase_price_batch_locked);
        assert!(returned.home_location_id.is_none());
        assert!(returned.location_id.is_none());

        engine
            .update_spool_status("zero-return-spool", "IN_STOCK")
            .map_err(|error| error.to_string())?;
        let reactivated = engine
            .db
            .get_spool_by_id("zero-return-spool")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "missing reactivated spool".to_string())?;
        assert_eq!(reactivated.status, "IN_STOCK");
        assert!(reactivated.purchase_price_batch_locked);

        let source: String = engine
            .db
            .connection()
            .query_row(
                "SELECT json_extract(payload_json, '$.source')
                 FROM spool_history_events
                 WHERE spool_id = 'zero-return-spool'
                   AND event_type = 'PURCHASE_PRICE_BATCH_LOCK_UPDATED'",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        assert_eq!(source, "OUTBOUND_LOAN_RETURN");
        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "zero_gram_outbound_return_locks_price_and_reactivation_keeps_it_locked failed: {message}"
        );
    }
}

fn assert_no_accepted_ams_weight_side_effects(
    engine: &InventoryEngine,
    expected_remaining: Option<i64>,
) -> Result<(), String> {
    let (remaining, readings, corrections): (Option<i64>, i64, i64) = engine
        .db
        .connection()
        .query_row(
            "SELECT remaining_g,
                (SELECT COUNT(*) FROM weight_readings
                 WHERE spool_id = 'ams_weight_spool' AND source = 'BAMBU_AMS_ACCEPTED'),
                (SELECT COUNT(*) FROM spool_history_events
                 WHERE spool_id = 'ams_weight_spool' AND event_type = 'WEIGHT_CORRECTED')
             FROM filament_spools WHERE id = 'ams_weight_spool'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| error.to_string())?;
    if (remaining, readings, corrections) != (expected_remaining, 0, 0) {
        return Err(format!(
            "unexpected AMS acceptance side effects: {remaining:?}, {readings}, {corrections}"
        ));
    }
    Ok(())
}

fn setup_acceptable_bambu_live_weight(
    db_path: &std::path::Path,
) -> Result<(InventoryEngine, AcceptBambuLiveWeightEstimateInput), String> {
    setup_ams_weight_for_printer(db_path, "P1S", 0, 0)
}

fn setup_ams_weight_for_printer(
    db_path: &std::path::Path,
    model: &str,
    unit: i64,
    tray: i64,
) -> Result<(InventoryEngine, AcceptBambuLiveWeightEstimateInput), String> {
    let slot_id = format!("ams_weight_printer_ams_{}_slot_{}", unit + 1, tray + 1);
    let db = FilamentDatabase::open(db_path).map_err(|error| error.to_string())?;
    db.apply_schema().map_err(|error| error.to_string())?;
    let engine = InventoryEngine::new(db);
    engine
        .create_printer(CreatePrinterInput {
            id: "ams_weight_printer".to_string(),
            model: model.to_string(),
            name: "AMS weight printer".to_string(),
            ams_units: Some(1),
            slots_per_ams: Some(tray + 1),
        })
        .map_err(|error| error.to_string())?;
    engine
        .create_manual_spool(CreateManualSpoolInput {
            id: "ams_weight_spool".to_string(),
            material: "PLA".to_string(),
            filament_name: "Basic".to_string(),
            color_name: "Green".to_string(),
            hex_color: Some("#00FF00".to_string()),
            product_url: None,
            vendor: Some("Bambu Lab".to_string()),
            default_weight_g: Some(1000),
            qr_code: None,
            status: Some("IN_STOCK".to_string()),
            ownership_type: Some("OWNED".to_string()),
            owner_name: None,
            owner_contact: None,
            ownership_note: None,
            initial_weight_g: Some(1000),
            location: None,
        })
        .map_err(|error| error.to_string())?;
    engine
        .update_spool_rfid_tag(UpdateSpoolRfidTagInput {
            spool_id: "ams_weight_spool".to_string(),
            rfid_tag: Some("rfid-ams-weight".to_string()),
            rfid_observed_at: None,
        })
        .map_err(|error| error.to_string())?;
    engine
        .assign_printer_slot(AssignPrinterSlotInput {
            printer_id: "ams_weight_printer".to_string(),
            slot_id: slot_id.clone(),
            spool_id: Some("ams_weight_spool".to_string()),
            rfid_override_tray_uuid: None,
            rfid_override_color_hex: None,
            clear_live_cache_before_next_refresh: Some(false),
        })
        .map_err(|error| error.to_string())?;
    let observed_at: String = engine
        .db
        .connection()
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+1 second')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    engine
        .db
        .save_bambu_live_integration(
            "ams_weight_printer",
            &BambuLiveIntegrationRow {
                enabled: true,
                media_enabled: false,
                host: Some("192.168.1.10".to_string()),
                access_code: None,
                access_code_configured: true,
                access_code_binding_id: Some("test-binding".to_string()),
                access_code_stale_binding_ids: Vec::new(),
                printer_serial: Some("SERIAL-AMS-WEIGHT".to_string()),
                last_error: None,
                tls_identity: None,
                observed_state: Some(BambuLiveObservedStateRow {
                    online: true,
                    last_seen_at: Some(observed_at.clone()),
                    mqtt_connected: true,
                    progress_percent: None,
                    remaining_minutes: None,
                    prepare_percent: None,
                    print_stage: None,
                    print_error_code: None,
                    job_state_code: None,
                    gcode_state: None,
                    print_type: None,
                    subtask_id: None,
                    subtask_name: None,
                    job_activity_at: None,
                    job_details: None,
                    job_details_only: false,
                    fresh_rfid_trays: Default::default(),
                    fresh_blank_profile_trays: Default::default(),
                    active_ams_index: None,
                    active_tray_index: None,
                    nozzle_temp_c: None,
                    bed_temp_c: None,
                    ams_humidity_index: None,
                    ams_humidity_percent: None,
                    ams_zones: Vec::new(),
                    print_tools: Vec::new(),
                    ams_temperature_c: None,
                    ams_reading_bits: None,
                    ams_exist_bits: Some("1".to_string()),
                    ams_read_done_bits: Some("1".to_string()),
                    ams_bambu_bits: Some("1".to_string()),
                    ams_status_code: None,
                    ams_status_main: None,
                    ams_status_sub: None,
                    raw_status_note: None,
                    raw_payload_json: None,
                    trays: vec![BambuLiveObservedTrayRow {
                        ams_index: Some(unit),
                        tray_index: tray,
                        loaded: true,
                        filament_type: Some("PLA".to_string()),
                        filament_name: Some("Basic".to_string()),
                        color_hex: Some("#00FF00".to_string()),
                        tray_weight_g: Some(1000),
                        remaining_percent: Some(30),
                        remaining_grams: Some(300),
                        last_weight_seen_at: Some(observed_at.clone()),
                        observed_rfid_tag: Some("rfid-ams-weight".to_string()),
                        tray_uuid: Some("rfid-ams-weight".to_string()),
                        chip_id: None,
                        tray_info_idx: None,
                        tray_id_name: None,
                        nozzle_temp_min_c: None,
                        nozzle_temp_max_c: None,
                        last_metadata_seen_at: None,
                        last_identity_seen_at: Some(observed_at.clone()),
                        last_empty_seen_at: None,
                        empty_observation_count: Some(0),
                        file_filament: None,
                        candidate_spool_ids: Vec::new(),
                        matched_inventory_spool_id: Some("ams_weight_spool".to_string()),
                        matched_inventory_mode: Some("exact_rfid".to_string()),
                        match_status: Some("clear_match".to_string()),
                        match_note: None,
                    }],
                }),
            },
        )
        .map_err(|error| error.to_string())?;

    Ok((
        engine,
        AcceptBambuLiveWeightEstimateInput {
            printer_id: "ams_weight_printer".to_string(),
            slot_id,
            spool_id: "ams_weight_spool".to_string(),
            expected_weight_seen_at: observed_at,
            expected_remaining_grams: 300,
            expected_current_grams: Some(1000),
        },
    ))
}

fn mark_empty_input(engine: &InventoryEngine, spool_id: &str) -> super::InventoryBulkMutationInput {
    let spool = engine.db.get_spool_by_id(spool_id).unwrap().unwrap();
    let slot: Option<String> = engine
        .db
        .connection()
        .query_row(
            "SELECT id FROM ams_slots WHERE spool_id = ?1",
            [spool_id],
            |row| row.get(0),
        )
        .optional()
        .unwrap();
    super::InventoryBulkMutationInput::MarkEmpty {
        spool: super::InventoryBulkSpoolPrecondition {
            spool_id: spool_id.into(),
            expected_status: crate::backend::inventory_domain::SpoolStatus::from_raw(Some(
                &spool.status,
            )),
            expected_location_id: spool.location_id,
            expected_home_location_id: spool.home_location_id,
            expected_active_loan: false,
            expected_assigned_to_printer: slot.is_some(),
        },
        expected_slot_id: slot,
    }
}

#[test]
fn mark_empty_atomically_depletes_stock_and_assigned_rolls_without_measurements() {
    let path = temp_db_path("mark-empty");
    {
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let engine = InventoryEngine::new(db);
        let (_, slot, assigned, stock) =
            seed_printer_slot_operation_fixture(&engine, "empty").unwrap();
        for id in [&assigned, &stock] {
            let original = engine.db.get_spool_by_id(id).unwrap().unwrap();
            let before = printer_slot_operation_snapshot(&engine).unwrap();
            let input = mark_empty_input(&engine, id);
            let receipt = engine
                .execute_bulk_inventory_mutation(input.clone())
                .unwrap();
            assert_eq!(receipt.affected_count, 1);
            assert_eq!(receipt.history_spool_count, 1);
            assert!(receipt.committed);
            let after = engine.db.get_spool_by_id(id).unwrap().unwrap();
            assert_eq!(after.status, "EMPTY");
            assert_eq!(after.remaining_g, Some(0));
            assert_eq!(after.current_weight_g, Some(0));
            assert_eq!(after.spool_tare_weight_g, original.spool_tare_weight_g);
            assert_eq!(after.home_location_id, original.home_location_id);
            assert_eq!(after.location_id, original.home_location_id);
            assert!(after.purchase_price_batch_locked);
            let snapshot = printer_slot_operation_snapshot(&engine).unwrap();
            for table in ["print_jobs", "weight_readings", "scales", "spool_loans"] {
                assert_eq!(snapshot[table], before[table], "{table}");
            }
            assert!(
                engine.execute_bulk_inventory_mutation(input).is_err(),
                "stale retry rejected"
            );
            assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), snapshot);
            let receipt = engine
                .execute_bulk_inventory_mutation(mark_empty_input(&engine, id))
                .unwrap();
            assert_eq!(
                receipt.affected_count, 0,
                "current empty snapshot is a no-op"
            );
            assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), snapshot);
        }
        let occupant: Option<String> = engine
            .db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id = ?1",
                [&slot],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(occupant, None);
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn mark_empty_rejects_changed_slot_without_unloading_its_new_occupant() {
    let path = temp_db_path("mark-empty-stale");
    {
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let engine = InventoryEngine::new(db);
        let (printer, slot, assigned, stock) =
            seed_printer_slot_operation_fixture(&engine, "stale_empty").unwrap();
        let input = mark_empty_input(&engine, &assigned);
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: printer,
                slot_id: slot,
                spool_id: Some(stock),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .unwrap();
        let before = printer_slot_operation_snapshot(&engine).unwrap();
        assert!(engine.execute_bulk_inventory_mutation(input).is_err());
        assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
        let mut wrong_slot = mark_empty_input(&engine, &assigned);
        if let super::InventoryBulkMutationInput::MarkEmpty {
            expected_slot_id, ..
        } = &mut wrong_slot
        {
            *expected_slot_id = Some("other-slot".into());
        }
        assert!(engine.execute_bulk_inventory_mutation(wrong_slot).is_err());
        assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn mark_empty_rolls_back_slot_weight_price_and_history_on_late_failure() {
    for (name, trigger) in [
        (
            "weight",
            "BEFORE UPDATE OF current_weight_g ON filament_spools",
        ),
        (
            "history",
            "BEFORE INSERT ON spool_history_events WHEN NEW.event_type = 'USED_UP'",
        ),
    ] {
        let path = temp_db_path(&format!("mark-empty-{name}-rollback"));
        {
            let db = FilamentDatabase::open(&path).unwrap();
            db.apply_schema().unwrap();
            let engine = InventoryEngine::new(db);
            let (_, _, assigned, _) =
                seed_printer_slot_operation_fixture(&engine, "rollback_empty").unwrap();
            engine.db.connection().execute_batch(&format!(
                "CREATE TRIGGER fail_empty {trigger} BEGIN SELECT RAISE(ABORT, 'late mark empty failure'); END;"
            )).unwrap();
            let before = printer_slot_operation_snapshot(&engine).unwrap();
            let error = engine
                .execute_bulk_inventory_mutation(mark_empty_input(&engine, &assigned))
                .unwrap_err();
            assert!(error.to_string().contains("late mark empty failure"));
            assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
        }
        let _ = std::fs::remove_file(path);
    }
}

#[test]
fn mark_empty_preserves_inbound_loans_and_rejects_outbound_loans_or_removed_rolls() {
    for case in ["INBOUND", "OUTBOUND", "deleted", "missing"] {
        let path = temp_db_path(&format!("mark-empty-{case}"));
        {
            let db = FilamentDatabase::open(&path).unwrap();
            db.apply_schema().unwrap();
            let engine = InventoryEngine::new(db);
            let (_, _, _, stock) =
                seed_printer_slot_operation_fixture(&engine, "loan_empty").unwrap();
            if case == "deleted" || case == "missing" {
                let mut input = mark_empty_input(&engine, &stock);
                if let super::InventoryBulkMutationInput::MarkEmpty { spool, .. } = &mut input {
                    spool.expected_status = crate::backend::inventory_domain::SpoolStatus::from_raw(
                        Some(if case == "deleted" {
                            "DELETED"
                        } else {
                            "MISSING"
                        }),
                    );
                }
                engine.db.connection().execute(
                    "UPDATE filament_spools SET status = ?1, deleted_at = CASE WHEN ?1 = 'DELETED' THEN datetime('now') ELSE NULL END WHERE id = ?2",
                    rusqlite::params![if case == "deleted" { "DELETED" } else { "MISSING" }, stock],
                ).unwrap();
                let before = printer_slot_operation_snapshot(&engine).unwrap();
                assert!(engine.execute_bulk_inventory_mutation(input).is_err());
                assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
                drop(engine);
                let _ = std::fs::remove_file(&path);
                continue;
            }
            engine.db.connection().execute(
                "INSERT INTO spool_loans (id, spool_id, borrower_name, loan_direction, loan_status, grams_out)
                 VALUES ('loan', ?1, 'Owner', ?2, 'ACTIVE', 1000)",
                rusqlite::params![stock, case],
            ).unwrap();
            let mut input = mark_empty_input(&engine, &stock);
            if let super::InventoryBulkMutationInput::MarkEmpty { spool, .. } = &mut input {
                spool.expected_active_loan = true;
            }
            let before = printer_slot_operation_snapshot(&engine).unwrap();
            let result = engine.execute_bulk_inventory_mutation(input);
            let after = printer_slot_operation_snapshot(&engine).unwrap();
            if case == "INBOUND" {
                assert!(result.unwrap().committed);
                assert_eq!(after["spool_loans"], before["spool_loans"]);
                assert_eq!(
                    engine.db.get_spool_by_id(&stock).unwrap().unwrap().status,
                    "EMPTY"
                );
            } else {
                assert!(result.is_err());
                assert_eq!(after, before);
            }
        }
        let _ = std::fs::remove_file(path);
    }
}

#[test]
fn removal_rolls_back_slot_history_and_business_rows_on_late_failure() {
    for (operation, trigger) in [
        (
            "delete",
            "BEFORE INSERT ON spool_history_events WHEN NEW.event_type = 'DELETED'",
        ),
        ("purge", "BEFORE DELETE ON spool_history_events"),
        ("purge", "BEFORE DELETE ON filament_spools"),
    ] {
        let path = temp_db_path("removal-rollback");
        {
            let db = FilamentDatabase::open(&path).unwrap();
            db.apply_schema().unwrap();
            let engine = InventoryEngine::new(db);
            let (_, _, assigned, _) =
                seed_printer_slot_operation_fixture(&engine, "removal").unwrap();
            engine.db.connection().execute_batch(&format!(
                "CREATE TRIGGER fail_removal {trigger} BEGIN SELECT RAISE(ABORT, 'late removal failure'); END;"
            )).unwrap();
            let before = printer_slot_operation_snapshot(&engine).unwrap();
            let result = if operation == "delete" {
                engine.delete_spool(DeleteSpoolInput {
                    spool_id: assigned,
                    reason: None,
                })
            } else {
                engine.purge_spool(PurgeSpoolInput {
                    spool_id: assigned,
                    reason: None,
                })
            };
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("late removal failure"));
            assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
        }
        let _ = std::fs::remove_file(path);
    }
}

fn roll_status_input(
    engine: &InventoryEngine,
    id: &str,
    status: &str,
) -> super::InventoryBulkMutationInput {
    let super::InventoryBulkMutationInput::MarkEmpty {
        mut spool,
        expected_slot_id,
    } = mark_empty_input(engine, id)
    else {
        unreachable!()
    };
    spool.expected_active_loan = engine.db.spool_has_active_loan(id).unwrap();
    super::InventoryBulkMutationInput::RollStatus {
        spool,
        expected_slot_id,
        target_status: crate::backend::inventory_domain::SpoolStatus::from_raw(Some(status)),
    }
}

#[test]
fn roll_status_lost_and_found_preserve_weight_and_restore_home_location_atomically() {
    let path = temp_db_path("roll-status-lost-found");
    {
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let engine = InventoryEngine::new(db);
        let (_, _, assigned, other) =
            seed_printer_slot_operation_fixture(&engine, "roll_status").unwrap();
        let before = engine.db.get_spool_by_id(&assigned).unwrap().unwrap();
        let other_before =
            serde_json::to_value(engine.db.get_spool_by_id(&other).unwrap()).unwrap();
        let request = roll_status_input(&engine, &assigned, "LOST");
        assert_eq!(
            engine
                .execute_bulk_inventory_mutation(request.clone())
                .unwrap()
                .affected_count,
            1
        );
        let lost = engine.db.get_spool_by_id(&assigned).unwrap().unwrap();
        assert_eq!(lost.status, "LOST");
        assert_eq!(lost.location_id, before.home_location_id);
        assert_eq!(lost.current_weight_g, before.current_weight_g);
        assert_eq!(lost.remaining_g, before.remaining_g);
        assert_eq!(lost.qr_code, before.qr_code);
        assert_eq!(lost.spool_tare_weight_g, before.spool_tare_weight_g);
        assert!(!engine.db.spool_assigned_to_printer(&assigned).unwrap());
        let saved = printer_slot_operation_snapshot(&engine).unwrap();
        assert!(engine.execute_bulk_inventory_mutation(request).is_err());
        assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), saved);
        engine
            .execute_bulk_inventory_mutation(roll_status_input(&engine, &assigned, "IN_STOCK"))
            .unwrap();
        let found = engine.db.get_spool_by_id(&assigned).unwrap().unwrap();
        assert_eq!(found.status, "IN_STOCK");
        assert_eq!(found.location_id, before.home_location_id);
        assert_eq!(found.remaining_g, before.remaining_g);
        assert_eq!(found.current_weight_g, before.current_weight_g);
        assert_eq!(
            serde_json::to_value(engine.db.get_spool_by_id(&other).unwrap()).unwrap(),
            other_before
        );
        let history = engine.list_spool_history(&assigned, 100).unwrap();
        assert_eq!(
            history
                .iter()
                .filter(|row| row.event_type == "CLEARED_FROM_AMS")
                .count(),
            1
        );
        assert_eq!(
            history
                .iter()
                .filter(|row| row.event_type == "STATUS_UPDATED"
                    && row.payload_json["source"] == "ROLL_STATUS")
                .count(),
            2
        );
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn roll_status_stale_slot_never_unloads_a_replacement_roll() {
    let path = temp_db_path("roll-status-stale-slot");
    {
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let engine = InventoryEngine::new(db);
        let (printer, slot, assigned, other) =
            seed_printer_slot_operation_fixture(&engine, "stale_status").unwrap();
        let request = roll_status_input(&engine, &assigned, "LOST");
        engine
            .assign_printer_slot(AssignPrinterSlotInput {
                printer_id: printer,
                slot_id: slot,
                spool_id: Some(other),
                rfid_override_tray_uuid: None,
                rfid_override_color_hex: None,
                clear_live_cache_before_next_refresh: None,
            })
            .unwrap();
        let before = printer_slot_operation_snapshot(&engine).unwrap();
        assert!(engine.execute_bulk_inventory_mutation(request).is_err());
        assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn roll_status_late_history_failure_rolls_back_slot_status_and_price() {
    let path = temp_db_path("roll-status-rollback");
    {
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let engine = InventoryEngine::new(db);
        let (_, _, assigned, _) =
            seed_printer_slot_operation_fixture(&engine, "rollback_status").unwrap();
        engine.db.connection().execute_batch("CREATE TRIGGER fail_roll_status BEFORE INSERT ON spool_history_events WHEN NEW.event_type='STATUS_UPDATED' BEGIN SELECT RAISE(ABORT,'late status failure'); END;").unwrap();
        let before = printer_slot_operation_snapshot(&engine).unwrap();
        let error = engine
            .execute_bulk_inventory_mutation(roll_status_input(&engine, &assigned, "LOST"))
            .unwrap_err();
        assert!(error.to_string().contains("late status failure"));
        assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn roll_status_reactivation_checks_authoritative_weight_and_preserves_inbound_loan() {
    let path = temp_db_path("roll-status-reactivate");
    {
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let engine = InventoryEngine::new(db);
        let (_, _, _, stock) =
            seed_printer_slot_operation_fixture(&engine, "reactivate_status").unwrap();
        engine.db.connection().execute("UPDATE filament_spools SET status='EMPTY',remaining_g=0,current_weight_g=200 WHERE id=?1",[&stock]).unwrap();
        let request = roll_status_input(&engine, &stock, "IN_STOCK");
        let before = printer_slot_operation_snapshot(&engine).unwrap();
        assert!(engine.execute_bulk_inventory_mutation(request).is_err());
        assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools SET remaining_g=400,current_weight_g=600 WHERE id=?1",
                [&stock],
            )
            .unwrap();
        engine.db.connection().execute("INSERT INTO spool_loans (id,spool_id,borrower_name,loan_direction,loan_status,grams_out) VALUES ('inbound',?1,'Owner','INBOUND','ACTIVE',400)",[&stock]).unwrap();
        engine
            .execute_bulk_inventory_mutation(roll_status_input(&engine, &stock, "IN_STOCK"))
            .unwrap();
        let stored = engine.db.get_spool_by_id(&stock).unwrap().unwrap();
        assert_eq!(stored.status, "IN_STOCK");
        assert_eq!(stored.remaining_g, Some(400));
        assert_eq!(stored.current_weight_g, Some(600));
        assert!(engine.db.spool_has_active_loan(&stock).unwrap());
        engine
            .execute_bulk_inventory_mutation(roll_status_input(&engine, &stock, "LOST"))
            .unwrap();
        assert!(engine.db.spool_has_active_loan(&stock).unwrap());
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn roll_status_outbound_loans_removed_rolls_and_invalid_targets_are_unchanged() {
    for case in ["outbound", "deleted", "missing", "invalid"] {
        let path = temp_db_path("roll-status-rejection");
        {
            let db = FilamentDatabase::open(&path).unwrap();
            db.apply_schema().unwrap();
            let engine = InventoryEngine::new(db);
            let (_, _, _, stock) =
                seed_printer_slot_operation_fixture(&engine, "reject_status").unwrap();
            match case {
                "outbound" => {
                    engine.db.connection().execute("INSERT INTO spool_loans (id,spool_id,borrower_name,loan_direction,loan_status,grams_out) VALUES ('outbound',?1,'Borrower','OUTBOUND','ACTIVE',400)",[&stock]).unwrap();
                }
                "deleted" => {
                    engine.db.connection().execute("UPDATE filament_spools SET status='DELETED',deleted_at=datetime('now') WHERE id=?1",[&stock]).unwrap();
                }
                "missing" => {
                    engine
                        .db
                        .connection()
                        .execute(
                            "UPDATE filament_spools SET status='MISSING' WHERE id=?1",
                            [&stock],
                        )
                        .unwrap();
                }
                _ => {}
            }
            let before = printer_slot_operation_snapshot(&engine).unwrap();
            assert!(
                engine
                    .execute_bulk_inventory_mutation(roll_status_input(
                        &engine,
                        &stock,
                        if case == "invalid" { "EMPTY" } else { "LOST" }
                    ))
                    .is_err(),
                "{case}"
            );
            assert_eq!(
                printer_slot_operation_snapshot(&engine).unwrap(),
                before,
                "{case}"
            );
        }
        let _ = std::fs::remove_file(path);
    }
}

fn roll_weight_input(
    engine: &InventoryEngine,
    id: &str,
    total: i64,
) -> super::InventoryBulkMutationInput {
    let super::InventoryBulkMutationInput::MarkEmpty {
        mut spool,
        expected_slot_id,
    } = mark_empty_input(engine, id)
    else {
        unreachable!()
    };
    spool.expected_active_loan = engine.db.spool_has_active_loan(id).unwrap();
    let stored = engine.db.get_spool_by_id(id).unwrap().unwrap();
    let tare = stored.spool_tare_weight_g.unwrap_or(0);
    super::InventoryBulkMutationInput::RollWeight {
        spool,
        expected_slot_id,
        expected_remaining_g: stored.remaining_g,
        expected_tare_g: tare,
        measured_total_g: total,
    }
}

fn with_roll_weight_fixture(run: impl FnOnce(&InventoryEngine, &str, &str, &str, &str)) {
    static NEXT_FIXTURE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let serial = NEXT_FIXTURE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = temp_db_path(&format!("roll-weight-{}-{serial}", std::process::id()));
    {
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let engine = InventoryEngine::new(db);
        let (printer, slot, assigned, stock) =
            seed_printer_slot_operation_fixture(&engine, "weight").unwrap();
        run(&engine, &printer, &slot, &assigned, &stock);
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn roll_weight_printer_usage_uses_authoritative_net_weight_and_preserves_slot() {
    with_roll_weight_fixture(|engine, _, _, assigned, stock| {
        let original = engine.db.get_spool_by_id(assigned).unwrap().unwrap();
        let before = printer_slot_operation_snapshot(engine).unwrap();
        let input = roll_weight_input(engine, assigned, 850);
        let receipt = engine
            .execute_bulk_inventory_mutation(input.clone())
            .unwrap();
        assert!(receipt.committed);
        assert_eq!(receipt.affected_count, 1);
        let row = engine.db.get_spool_by_id(assigned).unwrap().unwrap();
        assert_eq!(row.remaining_g, Some(600));
        assert_eq!(row.current_weight_g, Some(600));
        assert_eq!(row.status, "ASSIGNED");
        assert_eq!(row.location_id, original.location_id);
        assert_eq!(row.home_location_id, original.home_location_id);
        assert_eq!(row.qr_code, original.qr_code);
        let used: i64 = engine
            .db
            .connection()
            .query_row(
                "SELECT material_used_g FROM print_jobs WHERE spool_id=?1",
                [assigned],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(used, original.remaining_g.unwrap() - 600);
        let after = printer_slot_operation_snapshot(engine).unwrap();
        assert_eq!(after["ams_slots"], before["ams_slots"]);
        assert!(engine.execute_bulk_inventory_mutation(input).is_err());
        assert_eq!(printer_slot_operation_snapshot(engine).unwrap(), after);
        assert_eq!(
            engine
                .db
                .get_spool_by_id(stock)
                .unwrap()
                .unwrap()
                .remaining_g,
            Some(1000)
        );
        let no_op = engine
            .execute_bulk_inventory_mutation(roll_weight_input(engine, assigned, 850))
            .unwrap();
        assert_eq!(no_op.affected_count, 0);
        assert_eq!(no_op.history_spool_count, 0);
        assert_eq!(printer_slot_operation_snapshot(engine).unwrap(), after);
        for correction in [
            "current_weight_g=900",
            "current_weight_g=NULL,remaining_g=NULL",
        ] {
            engine
                .db
                .connection()
                .execute(
                    &format!("UPDATE filament_spools SET {correction} WHERE id=?1"),
                    [assigned],
                )
                .unwrap();
            engine
                .execute_bulk_inventory_mutation(roll_weight_input(engine, assigned, 850))
                .unwrap();
            let corrected = engine.db.get_spool_by_id(assigned).unwrap().unwrap();
            assert_eq!(corrected.current_weight_g, Some(600));
            assert_eq!(corrected.remaining_g, Some(600));
            let corrected_snapshot = printer_slot_operation_snapshot(engine).unwrap();
            assert_eq!(corrected_snapshot["print_jobs"], after["print_jobs"]);
            assert_eq!(corrected_snapshot["ams_slots"], after["ams_slots"]);
        }
    });
}

#[test]
fn roll_weight_zero_and_reactivation_preserve_assignment_and_historical_price_lock() {
    with_roll_weight_fixture(|engine, _, _, assigned, _| {
        engine
            .execute_bulk_inventory_mutation(roll_weight_input(engine, assigned, 200))
            .unwrap();
        let empty = engine.db.get_spool_by_id(assigned).unwrap().unwrap();
        assert_eq!(empty.remaining_g, Some(0));
        assert_eq!(empty.status, "EMPTY");
        assert!(empty.purchase_price_batch_locked);
        assert!(engine.db.spool_assigned_to_printer(assigned).unwrap());
        let before = printer_slot_operation_snapshot(engine).unwrap();
        engine
            .execute_bulk_inventory_mutation(roll_weight_input(engine, assigned, 750))
            .unwrap();
        let full = engine.db.get_spool_by_id(assigned).unwrap().unwrap();
        assert_eq!(full.status, "ASSIGNED");
        assert_eq!(full.remaining_g, Some(500));
        assert!(full.purchase_price_batch_locked);
        let after = printer_slot_operation_snapshot(engine).unwrap();
        assert_eq!(before["ams_slots"], after["ams_slots"]);
        assert_eq!(before["print_jobs"], after["print_jobs"]);
    });
}

#[test]
fn roll_weight_stock_reactivation_preserves_inbound_loan_and_lost_roll_stays_lost() {
    with_roll_weight_fixture(|engine, _, _, _, stock| {
        engine.db.connection().execute("UPDATE filament_spools SET status='EMPTY',remaining_g=0,current_weight_g=0,ownership_type='BORROWED_IN' WHERE id=?1",[stock]).unwrap();
        engine.db.connection().execute("INSERT INTO spool_loans (id,spool_id,borrower_name,loan_direction,loan_status,grams_out) VALUES ('weight-inbound',?1,'Synthetic Owner','INBOUND','ACTIVE',400)",[stock]).unwrap();
        let before = printer_slot_operation_snapshot(engine).unwrap();
        engine
            .execute_bulk_inventory_mutation(roll_weight_input(engine, stock, 500))
            .unwrap();
        let full = engine.db.get_spool_by_id(stock).unwrap().unwrap();
        assert_eq!(full.status, "IN_STOCK");
        assert_eq!(full.remaining_g, Some(400));
        let after = printer_slot_operation_snapshot(engine).unwrap();
        assert_eq!(before["spool_loans"], after["spool_loans"]);
        assert_eq!(before["print_jobs"], after["print_jobs"]);
        engine
            .db
            .connection()
            .execute(
                "UPDATE filament_spools SET status='LOST' WHERE id=?1",
                [stock],
            )
            .unwrap();
        engine
            .execute_bulk_inventory_mutation(roll_weight_input(engine, stock, 600))
            .unwrap();
        assert_eq!(
            engine.db.get_spool_by_id(stock).unwrap().unwrap().status,
            "LOST"
        );
    });
}

#[test]
fn roll_weight_stale_weight_tare_and_slot_reject_without_changes() {
    for case in ["weight", "tare", "slot", "vendor-default"] {
        with_roll_weight_fixture(|engine, printer, slot, assigned, stock| {
            let input = roll_weight_input(engine, assigned, 850);
            match case {
                "weight" => {
                    engine
                        .update_spool_weight(assigned, 950, None, WeightSource::Manual)
                        .unwrap();
                }
                "tare" => {
                    engine.update_spool_tare_weight(assigned, 260).unwrap();
                }
                "slot" => {
                    engine
                        .assign_printer_slot(AssignPrinterSlotInput {
                            printer_id: printer.into(),
                            slot_id: slot.into(),
                            spool_id: Some(stock.into()),
                            rfid_override_tray_uuid: None,
                            rfid_override_color_hex: None,
                            clear_live_cache_before_next_refresh: None,
                        })
                        .unwrap();
                }
                _ => {
                    engine
                        .db
                        .connection()
                        .execute(
                            "UPDATE filament_spools SET spool_tare_weight_g=NULL WHERE id=?1",
                            [assigned],
                        )
                        .unwrap();
                }
            }
            let before = printer_slot_operation_snapshot(engine).unwrap();
            assert!(
                engine.execute_bulk_inventory_mutation(input).is_err(),
                "{case}"
            );
            assert_eq!(
                printer_slot_operation_snapshot(engine).unwrap(),
                before,
                "{case}"
            );
        });
    }
}

#[test]
fn roll_weight_last_history_failure_rolls_back_usage_weight_and_reactivation() {
    for event in ["PRINT_JOB_RECORDED", "WEIGHT_UPDATED", "STATUS_UPDATED"] {
        with_roll_weight_fixture(|engine, _, _, assigned, stock| {
            let id = if event == "PRINT_JOB_RECORDED" {
                assigned
            } else {
                stock
            };
            if event == "STATUS_UPDATED" {
                engine.db.connection().execute("UPDATE filament_spools SET status='EMPTY',remaining_g=0,current_weight_g=0 WHERE id=?1",[id]).unwrap();
            }
            engine.db.connection().execute_batch(&format!("CREATE TRIGGER reject_weight_history BEFORE INSERT ON spool_history_events WHEN NEW.event_type='{event}' BEGIN SELECT RAISE(ABORT,'injected final write failure'); END;")).unwrap();
            let before = printer_slot_operation_snapshot(engine).unwrap();
            assert!(
                engine
                    .execute_bulk_inventory_mutation(roll_weight_input(engine, id, 650))
                    .is_err(),
                "{event}"
            );
            assert_eq!(
                printer_slot_operation_snapshot(engine).unwrap(),
                before,
                "{event}"
            );
        });
    }
}

#[test]
fn roll_weight_rejects_outbound_removed_and_invalid_measurements() {
    for case in ["outbound", "deleted", "missing", "negative", "unsafe"] {
        with_roll_weight_fixture(|engine, _, _, _, stock| {
            match case {
                "outbound" => {
                    engine.db.connection().execute("INSERT INTO spool_loans (id,spool_id,borrower_name,loan_direction,loan_status,grams_out) VALUES ('weight-outbound',?1,'Synthetic Borrower','OUTBOUND','ACTIVE',400)",[stock]).unwrap();
                }
                "deleted" => {
                    engine.db.connection().execute("UPDATE filament_spools SET deleted_at=datetime('now'),status='DELETED' WHERE id=?1",[stock]).unwrap();
                }
                "missing" => {
                    engine
                        .db
                        .connection()
                        .execute(
                            "UPDATE filament_spools SET status='MISSING' WHERE id=?1",
                            [stock],
                        )
                        .unwrap();
                }
                _ => {}
            }
            let total = match case {
                "negative" => -1,
                "unsafe" => i64::MAX,
                _ => 650,
            };
            let before = printer_slot_operation_snapshot(engine).unwrap();
            assert!(
                engine
                    .execute_bulk_inventory_mutation(roll_weight_input(engine, stock, total))
                    .is_err(),
                "{case}"
            );
            assert_eq!(printer_slot_operation_snapshot(engine).unwrap(), before);
        });
    }
}

#[test]
fn printer_slot_operation_legacy_replace_with_outgoing_weight_preserves_incoming_weight() {
    for rollback in [false, true] {
        let path = temp_db_path("unweighed-replacement");
        {
            let db = FilamentDatabase::open(&path).unwrap();
            db.apply_schema().unwrap();
            let engine = InventoryEngine::new(db);
            let (printer_id, slot_id, outgoing, incoming) =
                seed_printer_slot_operation_fixture(&engine, "unweighed_replacement").unwrap();
            engine
                .db
                .connection()
                .execute(
                    "UPDATE filament_spools SET current_weight_g=824, remaining_g=824 WHERE id=?1",
                    [&incoming],
                )
                .unwrap();
            let input = PrinterSlotOperationInput {
                printer_id: printer_id.clone(),
                slot_id: slot_id.clone(),
                expected_current_spool_id: Some(outgoing.clone()),
                target_spool_id: Some(incoming.clone()),
                outgoing_measured_total_g: None,
                incoming_measured_total_g: None,
            };
            let before = printer_slot_operation_snapshot(&engine).unwrap();
            if rollback {
                engine.db.connection().execute_batch("CREATE TRIGGER fail_replace_history BEFORE INSERT ON spool_history_events WHEN NEW.event_type='ASSIGNED_TO_AMS' BEGIN SELECT RAISE(ABORT,'forced replace failure'); END;").unwrap();
            }
            let result = engine.operate_printer_slot(PrinterSlotOperationInput {
                outgoing_measured_total_g: Some(850),
                ..input
            });
            if rollback {
                assert!(result.is_err());
                assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
            } else {
                result.unwrap();
                let old = engine.db.get_spool_by_id(&outgoing).unwrap().unwrap();
                let new = engine.db.get_spool_by_id(&incoming).unwrap().unwrap();
                assert_eq!(old.remaining_g, Some(600)); // 850 total minus 250 tare.
                assert_eq!(new.remaining_g, Some(824));
                assert_eq!(new.current_weight_g, Some(824));
                let overview = engine
                    .db
                    .get_printer_overview(&printer_id)
                    .unwrap()
                    .unwrap();
                assert_eq!(
                    overview
                        .slots
                        .iter()
                        .find(|s| s.slot_id == slot_id)
                        .unwrap()
                        .spool_id
                        .as_deref(),
                    Some(incoming.as_str())
                );
                let used: i64 = engine
                    .db
                    .connection()
                    .query_row(
                        "SELECT SUM(material_used_g) FROM print_jobs WHERE printer_id=?1",
                        [&printer_id],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(
                    used, 400,
                    "only measured outgoing consumption belongs to this printer"
                );
                let incoming_readings: i64 = engine
                    .db
                    .connection()
                    .query_row(
                        "SELECT COUNT(*) FROM weight_readings WHERE spool_id=?1",
                        [&incoming],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(
                    incoming_readings, 0,
                    "loading the stored roll is not a fresh measurement"
                );
            }
        }
        let _ = std::fs::remove_file(path);
    }
}

#[test]
fn manual_ams_unload_accepts_registered_unknown_or_absent_rfid_without_touching_weight_or_usage() {
    for evidence in [
        "registered_offline",
        "unknown",
        "tag_uid_only",
        "old",
        "cleared",
        "reading",
        "wrong_slot",
        "zeros",
        "untagged",
        "offline",
    ] {
        for replace in [false, true] {
            let path = temp_db_path("manual-rfid-unload");
            let (engine, input) = setup_acceptable_bambu_live_weight(&path).unwrap();
            let db = &engine.db;
            let conn = db.connection();
            let registered = evidence == "registered_offline";
            if !registered {
                conn.execute("UPDATE filament_spools SET rfid_tag=NULL, remaining_g=510, current_weight_g=510 WHERE id=?1", [&input.spool_id]).unwrap();
            }
            let mut config = db
                .get_bambu_live_integration(&input.printer_id)
                .unwrap()
                .unwrap();
            let observed = config.observed_state.as_mut().unwrap();
            let tray = &mut observed.trays[0];
            tray.match_status = Some("unknown_rfid".into());
            tray.matched_inventory_mode = None;
            tray.matched_inventory_spool_id = None;
            tray.tray_uuid = Some("white-tray".into());
            tray.observed_rfid_tag = Some("white-tag".into());
            tray.remaining_grams = Some(980);
            tray.remaining_percent = Some(98);
            match evidence {
                "registered_offline" | "offline" => observed.mqtt_connected = false,
                "tag_uid_only" => {
                    tray.tray_uuid = Some("0000".into());
                    tray.remaining_grams = None;
                }
                "old" => tray.last_identity_seen_at = Some("2000-01-01T00:00:00Z".into()),
                "cleared" => {
                    conn.execute(
                        "UPDATE ams_slots SET live_cache_cleared_at=?1 WHERE id=?2",
                        rusqlite::params![tray.last_identity_seen_at, input.slot_id],
                    )
                    .unwrap();
                }
                "reading" => observed.ams_reading_bits = Some("1".into()),
                "wrong_slot" => tray.tray_index += 1,
                "zeros" => {
                    tray.tray_uuid = Some("00000000".into());
                    tray.observed_rfid_tag = None;
                }
                "untagged" => {
                    tray.tray_uuid = None;
                    tray.observed_rfid_tag = None;
                    tray.match_status = Some("configured_metadata".into());
                }
                _ => {}
            }
            db.save_bambu_live_integration(&input.printer_id, &config)
                .unwrap();
            assert!(
                db.can_unload_without_weighing(&input.printer_id, &input.slot_id, &input.spool_id)
                    .unwrap(),
                "{evidence}"
            );
            assert!(!db
                .can_unload_without_weighing("different-printer", &input.slot_id, &input.spool_id)
                .unwrap());
            let outgoing = db.get_spool_by_id(&input.spool_id).unwrap().unwrap();
            if replace {
                engine.create_spool(serde_json::from_value(serde_json::json!({
                    "id":"replacement","master_id":outgoing.master_id,"status":"IN_STOCK","initial_weight_g":1000
                })).unwrap()).unwrap();
            }
            let counts = || {
                conn.query_row(
                "SELECT (SELECT COUNT(*) FROM weight_readings), (SELECT COUNT(*) FROM print_jobs)", [],
                |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?)),
            ).unwrap()
            };
            let before = counts();
            let result = engine.operate_printer_slot(PrinterSlotOperationInput {
                printer_id: input.printer_id.clone(),
                slot_id: input.slot_id.clone(),
                expected_current_spool_id: Some(input.spool_id.clone()),
                target_spool_id: replace.then(|| "replacement".into()),
                outgoing_measured_total_g: None,
                incoming_measured_total_g: None,
            });
            result.unwrap();
            let after_slot = db
                .get_printer_overview(&input.printer_id)
                .unwrap()
                .unwrap()
                .slots
                .into_iter()
                .find(|s| s.slot_id == input.slot_id)
                .unwrap()
                .spool_id;
            assert_eq!(after_slot.as_deref(), replace.then_some("replacement"));
            assert_eq!(
                db.get_spool_by_id(&input.spool_id)
                    .unwrap()
                    .unwrap()
                    .remaining_g,
                outgoing.remaining_g
            );
            assert_eq!(counts(), before);
            drop(engine);
            std::fs::remove_file(path).unwrap();
        }
    }
}

#[test]
fn manual_ams_unload_preserves_confirmed_weight_without_new_measurements() {
    for replace in [false, true] {
        let path = temp_db_path("manual-ams-unload");
        {
            let (engine, input) = setup_acceptable_bambu_live_weight(&path).unwrap();
            engine.db.connection().execute(
                "UPDATE filament_master_list SET vendor='Other' WHERE id=(SELECT master_id FROM filament_spools WHERE id=?1)",
                [&input.spool_id],
            ).unwrap();
            assert!(engine
                .db
                .can_unload_without_weighing(&input.printer_id, &input.slot_id, &input.spool_id)
                .unwrap());
            engine
                .accept_bambu_live_weight_estimate(input.clone())
                .unwrap();
            assert!(engine
                .db
                .can_unload_without_weighing(&input.printer_id, &input.slot_id, &input.spool_id)
                .unwrap());
            if replace {
                let spool = engine.db.get_spool_by_id(&input.spool_id).unwrap().unwrap();
                engine.create_spool(serde_json::from_value(serde_json::json!({
                    "id":"replacement", "master_id":spool.master_id,"status":"IN_STOCK","initial_weight_g":1000,
                })).unwrap()).unwrap();
            }
            let readings: i64 = engine
                .db
                .connection()
                .query_row("SELECT COUNT(*) FROM weight_readings", [], |r| r.get(0))
                .unwrap();
            engine
                .operate_printer_slot(PrinterSlotOperationInput {
                    printer_id: input.printer_id.clone(),
                    slot_id: input.slot_id.clone(),
                    expected_current_spool_id: Some(input.spool_id.clone()),
                    target_spool_id: replace.then(|| "replacement".into()),
                    outgoing_measured_total_g: None,
                    incoming_measured_total_g: None,
                })
                .unwrap();
            let overview = engine
                .db
                .get_printer_overview(&input.printer_id)
                .unwrap()
                .unwrap();
            assert_eq!(
                overview
                    .slots
                    .iter()
                    .find(|s| s.slot_id == input.slot_id)
                    .unwrap()
                    .spool_id
                    .as_deref(),
                if replace { Some("replacement") } else { None }
            );
            let outgoing = engine.db.get_spool_by_id(&input.spool_id).unwrap().unwrap();
            assert_eq!(outgoing.remaining_g, Some(300));
            assert_eq!(outgoing.status, "IN_STOCK");
            assert_eq!(
                engine
                    .db
                    .connection()
                    .query_row("SELECT COUNT(*) FROM weight_readings", [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                readings,
                "no fabricated manual measurement"
            );
        }
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn manual_clear_remembers_the_physical_profile_after_restart() {
    let path = temp_db_path("slot-clear-profile");
    let (engine, input) = setup_acceptable_bambu_live_weight(&path).unwrap();
    let mut config = engine
        .db
        .get_bambu_live_integration(&input.printer_id)
        .unwrap()
        .unwrap();
    let state = config.observed_state.as_mut().unwrap();
    let original = {
        let tray = &mut state.trays[0];
        tray.observed_rfid_tag = None;
        tray.tray_uuid = None;
        tray.tray_info_idx = Some("Pa000bc2".into());
        tray.filament_type = Some("PLA".into());
        tray.color_hex = Some("#F85E0B".into());
        let prefix = format!(
            "ams_{}_tray_{}",
            tray.ams_index.unwrap_or(0),
            tray.tray_index
        );
        let at = state.last_seen_at.clone().unwrap();
        state.raw_payload_json = Some(serde_json::json!({"_bfm_observed_fields": {
            format!("{prefix}_metadata_at"): at,
            format!("{prefix}_untagged_profile_at"): at,
            format!("{prefix}_untagged_preset_at"): at
        }}));
        tray.clone()
    };
    engine
        .db
        .save_bambu_live_integration(&input.printer_id, &config)
        .unwrap();
    engine
        .operate_printer_slot(PrinterSlotOperationInput {
            printer_id: input.printer_id.clone(),
            slot_id: input.slot_id.clone(),
            expected_current_spool_id: Some(input.spool_id.clone()),
            target_spool_id: None,
            incoming_measured_total_g: None,
            outgoing_measured_total_g: None,
        })
        .unwrap();
    drop(engine);
    let db = FilamentDatabase::open(&path).unwrap();
    // Later MQTT writes can replace the saved observation without changing the user's decision.
    config.observed_state = None;
    db.save_bambu_live_integration(&input.printer_id, &config)
        .unwrap();
    let slot = db
        .get_printer_overview(&input.printer_id)
        .unwrap()
        .unwrap()
        .slots
        .into_iter()
        .find(|s| s.slot_id == input.slot_id)
        .unwrap();
    let differs = |tray: &BambuLiveObservedTrayRow| {
        db.manual_clear_profile_differs(&input.printer_id, &slot, tray)
            .unwrap()
    };
    assert!(!differs(&original));
    let mut changed = original.clone();
    changed.color_hex = Some("#B92600".into());
    assert!(differs(&changed));
    changed = original.clone();
    changed.tray_info_idx = Some("Panother".into());
    assert!(differs(&changed));
    changed.tray_info_idx = None;
    assert!(!differs(&changed));
    changed.color_hex = Some("#B92600".into());
    changed.observed_rfid_tag = Some("other-physical-roll".into());
    assert!(!differs(&changed));
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn manual_ams_unload_preserves_inventory_despite_uncertain_live_evidence() {
    for reason in [
        "unaccepted",
        "duplicate",
        "missing_rfid",
        "stale",
        "offline",
        "reading",
        "removed",
        "changed_weight",
        "changed_identity",
    ] {
        let path = temp_db_path("manual-ams-unload-guard");
        {
            let (engine, input) = setup_acceptable_bambu_live_weight(&path).unwrap();
            engine.db.connection().execute(
                "UPDATE filament_master_list SET vendor='Other' WHERE id=(SELECT master_id FROM filament_spools WHERE id=?1)",
                [&input.spool_id],
            ).unwrap();
            if reason != "unaccepted" {
                engine
                    .accept_bambu_live_weight_estimate(input.clone())
                    .unwrap();
            }
            if reason == "duplicate" {
                let mut duplicate = engine.db.get_spool_by_id(&input.spool_id).unwrap().unwrap();
                duplicate.id = "duplicate".into();
                duplicate.qr_code = None;
                duplicate.status = "IN_STOCK".into();
                engine.db.insert_spool(&duplicate).unwrap();
            }
            if reason == "missing_rfid" {
                engine
                    .update_spool_rfid_tag(UpdateSpoolRfidTagInput {
                        spool_id: input.spool_id.clone(),
                        rfid_tag: None,
                        rfid_observed_at: None,
                    })
                    .unwrap();
            }
            let mut integration = engine
                .db
                .list_bambu_live_integrations()
                .unwrap()
                .remove(0)
                .config;
            let observed = integration.observed_state.as_mut().unwrap();
            match reason {
                "stale" => {
                    observed.trays[0].last_weight_seen_at = Some("2000-01-01T00:00:00Z".into())
                }
                "offline" => observed.mqtt_connected = false,
                "reading" => observed.ams_reading_bits = Some("1".into()),
                "removed" => observed.trays[0].loaded = false,
                "changed_weight" => {
                    observed.trays[0].remaining_grams = Some(290);
                    observed.trays[0].remaining_percent = Some(29);
                }
                "changed_identity" => {
                    observed.trays[0].tray_uuid = Some("replacement-tray".into());
                    observed.trays[0].observed_rfid_tag = Some("replacement-tag".into());
                }
                _ => {}
            }
            engine
                .db
                .save_bambu_live_integration(&input.printer_id, &integration)
                .unwrap();
            let before = engine
                .db
                .get_spool_by_id(&input.spool_id)
                .unwrap()
                .unwrap()
                .remaining_g;
            assert!(
                engine
                    .db
                    .can_unload_without_weighing(&input.printer_id, &input.slot_id, &input.spool_id)
                    .unwrap(),
                "{reason}"
            );
            assert!(
                engine
                    .operate_printer_slot(PrinterSlotOperationInput {
                        printer_id: input.printer_id.clone(),
                        slot_id: input.slot_id.clone(),
                        expected_current_spool_id: Some(input.spool_id.clone()),
                        target_spool_id: None,
                        outgoing_measured_total_g: None,
                        incoming_measured_total_g: None,
                    })
                    .is_ok(),
                "{reason}"
            );
            assert_eq!(
                engine
                    .db
                    .get_spool_by_id(&input.spool_id)
                    .unwrap()
                    .unwrap()
                    .remaining_g,
                before
            );
            assert_eq!(
                engine
                    .db
                    .get_printer_overview(&input.printer_id)
                    .unwrap()
                    .unwrap()
                    .slots[0]
                    .spool_id
                    .as_deref(),
                None
            );
        }
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn printer_rename_repairs_loaded_locations_and_preserves_home_and_slot_history() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    let engine = InventoryEngine::new(db);
    let (id, slot, spool, other) = seed_printer_slot_operation_fixture(&engine, "rename").unwrap();
    let save = |name: &str, units| {
        engine.save_printer_configuration(CreatePrinterInput {
            id: id.clone(),
            name: name.into(),
            model: "P1S".into(),
            ams_units: Some(units),
            slots_per_ams: Some(1),
        })
    };
    let roll = |id: &str| engine.db.get_spool_by_id(id).unwrap().unwrap();
    let before = roll(&spool);
    let ext = format!("{id}_ext_slot_1");
    engine
        .assign_printer_slot(AssignPrinterSlotInput {
            printer_id: id.clone(),
            slot_id: ext.clone(),
            spool_id: Some(other.clone()),
            rfid_override_tray_uuid: None,
            rfid_override_color_hex: None,
            clear_live_cache_before_next_refresh: None,
        })
        .unwrap();
    let ext_before = roll(&other);
    let events = engine
        .db
        .list_spool_history_events(&spool, 100)
        .unwrap()
        .len();
    let snapshot = printer_slot_operation_snapshot(&engine).unwrap();
    engine
        .db
        .connection()
        .execute_batch(
            "CREATE TRIGGER reject_relocation BEFORE UPDATE OF location_id ON filament_spools
        BEGIN SELECT RAISE(ABORT,'interrupted rename'); END;",
        )
        .unwrap();
    assert!(save("Lab:North", 1).is_err());
    assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), snapshot);
    assert_eq!(
        engine
            .db
            .get_printer_overview(&id)
            .unwrap()
            .unwrap()
            .printer
            .name,
        "rename printer"
    );
    engine
        .db
        .connection()
        .execute_batch("DROP TRIGGER reject_relocation")
        .unwrap();
    assert!(save("Lab:North", 1).unwrap());
    assert!(!save("Lab:North", 1).unwrap());
    for (id, slot_id, previous) in [(&spool, &slot, &before), (&other, &ext, &ext_before)] {
        let current = roll(id);
        let location = format!("Printer:Lab:North:{slot_id}");
        assert_eq!(current.location_id.as_deref(), Some(location.as_str()));
        assert_eq!(
            location_name(&engine.db, current.location_id.as_deref()),
            Some(location)
        );
        assert_eq!(
            location_name(&engine.db, previous.location_id.as_deref()),
            None
        );
        assert_eq!(current.home_location_id, previous.home_location_id);
        assert_eq!(current.status, previous.status);
        assert_eq!(current.remaining_g, previous.remaining_g);
    }
    assert_eq!(
        engine
            .db
            .list_spool_history_events(&spool, 100)
            .unwrap()
            .len(),
        events
    );
    // Simulate a library last renamed under an older version.
    engine
        .db
        .connection()
        .execute("UPDATE printers SET name='Legacy' WHERE id=?1", [&id])
        .unwrap();
    assert!(save("Legacy", 1).unwrap());
    assert_eq!(
        roll(&spool).location_id,
        Some(format!("Printer:Legacy:{slot}"))
    );
    // Rename and remove the internal AMS together; retain the external roll.
    assert!(save("Workshop", 0).unwrap());
    assert_eq!(roll(&spool).location_id, before.home_location_id);
    assert_eq!(
        roll(&other).location_id,
        Some(format!("Printer:Workshop:{ext}"))
    );
    engine
        .assign_printer_slot(AssignPrinterSlotInput {
            printer_id: id,
            slot_id: ext,
            spool_id: None,
            rfid_override_tray_uuid: None,
            rfid_override_color_hex: None,
            clear_live_cache_before_next_refresh: None,
        })
        .unwrap();
    assert_eq!(roll(&other).location_id, ext_before.home_location_id);
}

#[test]
fn printer_rename_protects_existing_location_references_and_user_owned_ids() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    let engine = InventoryEngine::new(db);
    let (id, slot, spool, other) =
        seed_printer_slot_operation_fixture(&engine, "protected").unwrap();
    let conn = engine.db.connection();
    let old = engine
        .db
        .get_spool_by_id(&spool)
        .unwrap()
        .unwrap()
        .location_id
        .unwrap();
    let destination = format!("Printer:Office:{slot}");
    let save = || {
        engine.save_printer_configuration(CreatePrinterInput {
            id: id.clone(),
            name: "Office".into(),
            model: "P1S".into(),
            ams_units: Some(1),
            slots_per_ams: Some(1),
        })
    };
    conn.execute(
        "INSERT INTO inventory_locations (id,name,type) VALUES (?1,'Private shelf','GENERIC')",
        [&destination],
    )
    .unwrap();
    let before = printer_slot_operation_snapshot(&engine).unwrap();
    assert!(save().is_err());
    assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), before);
    conn.execute(
        "DELETE FROM inventory_locations WHERE id=?1",
        [&destination],
    )
    .unwrap();
    // Old imports can refer to system locations through a home or parent link.
    conn.execute(
        "UPDATE filament_spools SET home_location_id=?1 WHERE id=?2",
        rusqlite::params![old, other],
    )
    .unwrap();
    assert!(save().unwrap());
    assert_eq!(location_name(&engine.db, Some(&old)), Some(old.clone()));
    assert_eq!(
        engine
            .db
            .get_spool_by_id(&other)
            .unwrap()
            .unwrap()
            .home_location_id,
        Some(old)
    );
    assert_eq!(
        engine
            .db
            .get_spool_by_id(&spool)
            .unwrap()
            .unwrap()
            .location_id,
        Some(destination)
    );
}

#[test]
fn removing_empty_ams_retires_its_location_and_reports_the_change() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    let engine = InventoryEngine::new(db);
    let (id, slot, spool, _) = seed_printer_slot_operation_fixture(&engine, "resize").unwrap();
    let before = engine.db.get_spool_by_id(&spool).unwrap().unwrap();
    engine
        .assign_printer_slot(AssignPrinterSlotInput {
            printer_id: id.clone(),
            slot_id: slot,
            spool_id: None,
            rfid_override_tray_uuid: None,
            rfid_override_color_hex: None,
            clear_live_cache_before_next_refresh: None,
        })
        .unwrap();
    let resize = || {
        engine
            .save_printer_configuration(CreatePrinterInput {
                id: id.clone(),
                model: "P1S".into(),
                name: "resize printer".into(),
                ams_units: Some(0),
                slots_per_ams: Some(1),
            })
            .unwrap()
    };
    assert!(location_name(&engine.db, before.location_id.as_deref()).is_some());
    assert!(resize());
    assert!(!resize());
    assert!(location_name(&engine.db, before.location_id.as_deref()).is_none());
    assert_eq!(
        engine
            .db
            .get_spool_by_id(&spool)
            .unwrap()
            .unwrap()
            .location_id,
        before.home_location_id
    );
}

#[test]
fn deleting_printer_retires_loaded_slot_atomically_and_keeps_referenced_locations() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    let engine = InventoryEngine::new(db);
    let (id, _, spool, _) = seed_printer_slot_operation_fixture(&engine, "retire").unwrap();
    let before = engine.db.get_spool_by_id(&spool).unwrap().unwrap();
    let conn = engine.db.connection();
    // The assigned location predates a rename performed by an older Host.
    conn.execute("UPDATE printers SET name='Workshop' WHERE id=?1", [&id])
        .unwrap();
    let external = format!("Printer:Workshop:{id}_ext_slot_1");
    conn.execute(
        "INSERT INTO inventory_locations (id,name,type) VALUES (?1,?1,'PRINTER_SLOT')",
        [&external],
    )
    .unwrap();
    conn.execute("INSERT INTO inventory_locations (id,name,type,parent_id) VALUES ('child','Child','GENERIC',?1)", [&external]).unwrap();
    conn.execute_batch("CREATE TRIGGER reject_slot_cleanup BEFORE DELETE ON inventory_locations BEGIN SELECT RAISE(ABORT,'cleanup failed'); END;").unwrap();
    let snapshot = printer_slot_operation_snapshot(&engine).unwrap();
    assert!(engine.delete_printer(&id).is_err());
    assert_eq!(printer_slot_operation_snapshot(&engine).unwrap(), snapshot);
    assert!(engine.db.get_printer_overview(&id).unwrap().is_some());
    conn.execute_batch("DROP TRIGGER reject_slot_cleanup")
        .unwrap();
    engine.delete_printer(&id).unwrap();
    assert!(engine.db.get_printer_overview(&id).unwrap().is_none());
    assert!(location_name(&engine.db, before.location_id.as_deref()).is_none());
    assert_eq!(location_name(&engine.db, Some(&external)), Some(external));
    let after = engine.db.get_spool_by_id(&spool).unwrap().unwrap();
    assert_eq!(after.location_id, before.home_location_id);
    assert_eq!(after.remaining_g, before.remaining_g);
}
