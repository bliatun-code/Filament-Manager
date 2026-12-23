use super::CompanionService;
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveIntegrationRow, BambuLiveObservedStateRow, BambuLiveObservedTrayRow, FilamentDatabase,
    ManualMasterInput, SpoolRow,
};
use crate::backend::inventory_engine::{
    CreateManualSpoolInput, CreatePrinterInput, InventoryEngine, LendSpoolInput,
    ReturnSpoolLoanInput, UpdateBorrowedInSpoolInput, UpdateSpoolDetailsInput, WeightSource,
};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn temp_db_path(test_name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!("filament-manager-companion-{test_name}-{nanos}.db"))
}

fn rust_function_body<'a>(source: &'a str, signature: &str) -> &'a str {
    let start = source
        .find(signature)
        .unwrap_or_else(|| panic!("missing function signature: {signature}"));
    let brace = source[start..]
        .find('{')
        .map(|offset| start + offset)
        .expect("function body start");
    let mut depth = 0usize;
    for (offset, byte) in source.as_bytes()[brace..].iter().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return &source[brace..=brace + offset];
                }
            }
            _ => {}
        }
    }
    panic!("unterminated function body: {signature}");
}

#[test]
fn companion_service_rejects_local_library_mutations_in_client_mode() {
    let db_path = temp_db_path("client-write-guard");
    let db = FilamentDatabase::open(&db_path).expect("open db");
    db.apply_schema().expect("apply schema");
    db.set_setting("library_sync_mode", "CLIENT")
        .expect("set client mode");
    drop(db);

    let service = CompanionService::new(db_path.to_string_lossy().to_string());
    let error = service
        .create_printer(CreatePrinterInput {
            id: "client-shadow-printer".to_string(),
            model: "Bambu Lab P1S".to_string(),
            name: "Must not persist".to_string(),
            ams_units: Some(1),
            slots_per_ams: Some(4),
        })
        .expect_err("client mode must reject a local service mutation");

    match error {
        InventoryError::InvalidOperation { code, .. } => assert_eq!(code, "common.forbidden"),
        other => panic!("unexpected authority error: {other:?}"),
    }
    assert!(service
        .list_printer_overview()
        .expect("read local shadow")
        .is_empty());

    let _ = std::fs::remove_file(db_path);
}

#[test]
fn library_snapshot_reads_its_forecast_without_opening_spool_cache() {
    let path = temp_db_path("stock-summary");
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.set_setting("library_sync_cached_spools_json", "invalid cached list")
        .unwrap();
    let service = CompanionService::new(path.to_string_lossy().into_owned());
    service.require_bound_authority().unwrap();
    let snapshot = service.library_snapshot(false).unwrap();
    assert_eq!(snapshot.inventory.owned_on_hand_grams, Some(0));
    assert_eq!(
        snapshot.identity.library_id,
        db.get_library_sync_library_id().unwrap()
    );
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn compound_companion_reads_keep_one_database_snapshot() {
    let source = include_str!("app_services.rs");
    for signature in [
        "pub fn library_snapshot(",
        "pub fn get_spool_detail(",
        "pub fn list_printer_overview(",
    ] {
        let body = rust_function_body(source, signature);
        assert!(
            body.contains(".with_read_transaction("),
            "{signature} must retain one read transaction"
        );
        assert_eq!(
            body.matches("FilamentDatabase::open").count(),
            1,
            "{signature} must open exactly one database connection"
        );
        if signature == "pub fn library_snapshot(" {
            assert!(
                body.find("get_library_sync_library_id") < body.find(".with_read_transaction("),
                "library ID initialization must stay outside the read transaction"
            );
        }
    }
}

#[test]
fn companion_server_binding_rejects_same_process_after_library_identity_switch() {
    let db_path = temp_db_path("server-library-binding");
    let db = FilamentDatabase::open(&db_path).expect("open Companion database");
    db.apply_schema().expect("apply Companion schema");
    let mut settings = db
        .get_library_sync_settings()
        .expect("load library settings");
    settings.mode = "HOST".to_string();
    db.save_library_sync_settings(&settings)
        .expect("save Host role");
    drop(db);

    let service =
        CompanionService::new_bound_to_current_library(db_path.to_string_lossy().to_string());
    service
        .require_bound_authority()
        .expect("unchanged Host library remains authoritative");

    let db = FilamentDatabase::open(&db_path).expect("reopen Companion database");
    let mut settings = db
        .get_library_sync_settings()
        .expect("reload library settings");
    settings.library_id = "replacement-library".to_string();
    db.save_library_sync_settings(&settings)
        .expect("switch Host library identity");
    drop(db);

    assert!(
        service.require_bound_authority().is_err(),
        "an already-running Companion server must not follow a replacement library",
    );
    let _ = std::fs::remove_file(db_path);
}

#[test]
fn companion_server_binding_rejects_restored_credential_profile() {
    let db_path = temp_db_path("server-credential-profile-binding");
    let db = FilamentDatabase::open(&db_path).expect("open Companion database");
    db.apply_schema().expect("apply Companion schema");
    let service =
        CompanionService::new_bound_to_current_library(db_path.to_string_lossy().to_string());
    service
        .require_bound_authority()
        .expect("initial credential profile remains authoritative");
    db.connection()
        .execute(
            "INSERT INTO settings (key, value) VALUES ('credential_store_profile_id', ?1)\
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ["credential_profile_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
        )
        .expect("replace credential profile as a restore would");
    drop(db);

    assert!(
        service.require_bound_authority().is_err(),
        "an already-running Companion server must not follow a restored credential profile",
    );
    let _ = std::fs::remove_file(db_path);
}

#[test]
fn companion_service_returns_spool_detail_and_updates_weight() {
    let db_path = temp_db_path("spool-detail");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#ffffff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());

        let before = service
            .get_spool_detail("spool_1", Some(50), Some(200))
            .map_err(|error| error.to_string())?;
        assert_eq!(before.spool.spool.id, "spool_1");
        assert!(!before.history.is_empty());

        service
            .update_spool_weight("spool_1", 780, None, WeightSource::Manual)
            .map_err(|error| error.to_string())?;

        let after = service
            .get_spool_detail("spool_1", Some(50), Some(200))
            .map_err(|error| error.to_string())?;
        assert_eq!(after.spool.spool.remaining_g, Some(780));
        assert!(after
            .history
            .iter()
            .any(|row| row.event_type == "WEIGHT_UPDATED"));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_returns_spool_detail_and_updates_weight failed: {message}");
    }
}

#[test]
fn companion_service_creates_borrowed_in_manual_spool() {
    let db_path = temp_db_path("borrowed-in-create");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        service
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_borrowed_1".to_string(),
                material: "PETG".to_string(),
                filament_name: "Prototype".to_string(),
                color_name: "Blue".to_string(),
                hex_color: None,
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(850),
                qr_code: None,
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Carla".to_string()),
                owner_contact: Some("carla@example.com".to_string()),
                ownership_note: Some("Return after fit-checks".to_string()),
                initial_weight_g: Some(850),
                location: Some("Borrowed Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let detail = service
            .get_spool_detail("spool_borrowed_1", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        assert_eq!(detail.spool.spool.ownership_type, "BORROWED_IN");
        assert_eq!(detail.spool.spool.owner_name.as_deref(), Some("Carla"));
        assert_eq!(detail.spool.spool.remaining_g, Some(850));
        assert_eq!(
            detail
                .active_loan
                .as_ref()
                .map(|row| row.loan.loan_direction.as_str()),
            Some("INBOUND")
        );
        assert!(detail
            .history
            .iter()
            .any(|row| row.event_type == "BORROWED_IN_REGISTERED"));

        let inbound_loans = service
            .list_spool_loans(20, false, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_loans.len(), 1);
        assert_eq!(inbound_loans[0].loan.spool_id, "spool_borrowed_1");
        assert_eq!(inbound_loans[0].loan.loan_direction, "INBOUND");
        assert_eq!(inbound_loans[0].loan.loan_status, "ACTIVE");

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_creates_borrowed_in_manual_spool failed: {message}");
    }
}

#[test]
fn companion_service_finds_old_active_inbound_loan_in_spool_detail() {
    let db_path = temp_db_path("borrowed-in-detail-old-active-loan");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;

        let master_id = db
            .upsert_manual_master(ManualMasterInput {
                material: "PETG",
                filament_name: "Shared",
                color_name: "Blue",
                hex_color: Some("#2563EB"),
                product_url: None,
                vendor: Some("Generic"),
                default_weight: Some(1000),
            })
            .map_err(|error| error.to_string())?;

        let make_spool = |id: &str| SpoolRow {
            id: id.to_string(),
            master_id: master_id.clone(),
            qr_code: None,
            rfid_tag: None,
            rfid_observed_at: None,
            status: "IN_STOCK".to_string(),
            ownership_type: "BORROWED_IN".to_string(),
            owner_name: Some("Carla".to_string()),
            owner_contact: None,
            ownership_note: None,
            initial_weight_g: Some(1000),
            current_weight_g: Some(1000),
            remaining_g: Some(1000),
            spool_tare_weight_g: None,
            location_id: None,
            home_location_id: None,
            purchase_date: None,
            purchase_price: None,
            batch_code: None,
            last_used_at: None,
            purchase_currency: None,
            supplier_reference: None,
            purchase_price_batch_locked: false,
            purchase_price_source: None,
        };

        db.insert_spool(&make_spool("target_borrowed_spool"))
            .map_err(|error| error.to_string())?;
        db.create_inbound_spool_loan("target_borrowed_spool", "Carla", None, None, 1000)
            .map_err(|error| error.to_string())?;

        std::thread::sleep(Duration::from_secs(1));

        for index in 0..251 {
            let spool_id = format!("recent_borrowed_spool_{index}");
            db.insert_spool(&make_spool(&spool_id))
                .map_err(|error| error.to_string())?;
            db.create_inbound_spool_loan(&spool_id, "Carla", None, None, 1000)
                .map_err(|error| error.to_string())?;
        }

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let detail = service
            .get_spool_detail("target_borrowed_spool", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        let active_loan = detail
            .active_loan
            .ok_or_else(|| "missing old active inbound loan in spool detail".to_string())?;
        assert_eq!(active_loan.loan.spool_id, "target_borrowed_spool");
        assert_eq!(active_loan.loan.loan_direction, "INBOUND");

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_finds_old_active_inbound_loan_in_spool_detail failed: {message}");
    }
}

#[test]
fn companion_service_finds_spool_by_qr() {
    let db_path = temp_db_path("find-by-qr");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_qr_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#ffffff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("lookup-qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let matched = service
            .find_spool_by_qr("lookup-qr-1")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected spool link lookup to find spool".to_string())?;

        assert_eq!(matched.spool.id, "spool_qr_1");
        assert_eq!(matched.spool.qr_code.as_deref(), Some("lookup-qr-1"));
        assert_eq!(matched.master.filament_name, "Basic");
        assert!(service
            .find_spool_by_qr("missing-qr")
            .map_err(|error| error.to_string())?
            .is_none());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_finds_spool_by_qr failed: {message}");
    }
}

#[test]
fn companion_service_finds_spool_row_by_id_when_qr_code_is_missing() {
    let db_path = temp_db_path("find-row-by-qr-or-id");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_qr_2".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Black".to_string(),
                hex_color: Some("#111111".to_string()),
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
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let matched = service
            .find_spool_row_by_qr_or_id("spool_qr_2")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected QR/id lookup to find spool".to_string())?;

        assert_eq!(matched.id, "spool_qr_2");
        assert_eq!(matched.qr_code, None);

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_finds_spool_row_by_id_when_qr_code_is_missing failed: {message}");
    }
}

#[test]
fn companion_service_finds_spool_detail_by_id_when_qr_code_is_missing() {
    let db_path = temp_db_path("find-detail-by-qr-or-id");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_qr_3".to_string(),
                material: "PETG".to_string(),
                filament_name: "Tough".to_string(),
                color_name: "Blue".to_string(),
                hex_color: Some("#2563EB".to_string()),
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
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let matched = service
            .find_spool_by_qr("spool_qr_3")
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "expected QR/id lookup to find spool detail".to_string())?;

        assert_eq!(matched.spool.id, "spool_qr_3");
        assert_eq!(matched.spool.qr_code, None);
        assert_eq!(matched.master.material, "PETG");

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_service_finds_spool_detail_by_id_when_qr_code_is_missing failed: {message}"
        );
    }
}

#[test]
fn companion_service_updates_borrowed_in_spool_metadata() {
    let db_path = temp_db_path("borrowed-in-update");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_borrowed_edit_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Sample".to_string(),
                color_name: "Green".to_string(),
                hex_color: None,
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("borrowed-edit-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Carla".to_string()),
                owner_contact: Some("carla@example.com".to_string()),
                ownership_note: Some("Original owner note".to_string()),
                initial_weight_g: Some(1000),
                location: Some("Borrowed Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        service
            .update_borrowed_in_spool(UpdateBorrowedInSpoolInput {
                spool_id: "spool_borrowed_edit_1".to_string(),
                owner_name: "Nora".to_string(),
                owner_contact: Some("nora@example.com".to_string()),
                ownership_note: Some("Return after finishing the sample set".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let detail = service
            .get_spool_detail("spool_borrowed_edit_1", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        assert_eq!(detail.spool.spool.owner_name.as_deref(), Some("Nora"));
        assert_eq!(
            detail.spool.spool.owner_contact.as_deref(),
            Some("nora@example.com")
        );
        assert_eq!(
            detail.spool.spool.ownership_note.as_deref(),
            Some("Return after finishing the sample set")
        );
        assert!(detail
            .history
            .iter()
            .any(|row| row.event_type == "DETAILS_UPDATED"));

        let inbound_loans = service
            .list_spool_loans(20, false, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_loans.len(), 1);
        assert_eq!(inbound_loans[0].loan.spool_id, "spool_borrowed_edit_1");
        assert_eq!(inbound_loans[0].loan.counterparty_name, "Nora");
        assert_eq!(
            inbound_loans[0].loan.counterparty_contact.as_deref(),
            Some("nora@example.com")
        );
        assert_eq!(
            inbound_loans[0].loan.counterparty_note.as_deref(),
            Some("Return after finishing the sample set")
        );
        assert_eq!(
            inbound_loans[0].loan.lent_note.as_deref(),
            Some("Return after finishing the sample set")
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_updates_borrowed_in_spool_metadata failed: {message}");
    }
}

#[test]
fn companion_service_updates_spool_details() {
    let db_path = temp_db_path("spool-details-update");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_detail_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "Silver".to_string(),
                hex_color: Some("#cccccc".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("detail-qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf A".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        service
            .update_spool_details(UpdateSpoolDetailsInput {
                spool_id: "spool_detail_1".to_string(),
                qr_code: Some("detail-qr-2".to_string()),
                status: "LOST".to_string(),
                location: Some("Archive Bin".to_string()),
                home_location: None,
                spool_tare_weight_g: None,
                ownership: None,
                purchase_metadata: None,
                purchase_price_batch_locked: None,
            })
            .map_err(|error| error.to_string())?;

        let detail = service
            .get_spool_detail("spool_detail_1", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        assert_eq!(detail.spool.spool.status, "LOST");
        assert_eq!(detail.spool.location_name.as_deref(), Some("Archive Bin"));
        assert!(detail
            .spool
            .spool
            .location_id
            .as_deref()
            .is_some_and(|location_id| location_id.starts_with("location_")));
        assert_eq!(detail.spool.spool.qr_code.as_deref(), Some("detail-qr-2"));
        assert!(detail
            .history
            .iter()
            .any(|row| row.event_type == "DETAILS_UPDATED"));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_updates_spool_details failed: {message}");
    }
}

#[test]
fn companion_service_assigns_and_clears_printer_slot() {
    let db_path = temp_db_path("assign-slot");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#ffffff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-1".to_string()),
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
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "Bambu X1C".to_string(),
                name: "Bench Printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let printer = service
            .list_printer_overview()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|row| row.printer.id == "printer_1")
            .ok_or_else(|| "missing printer overview".to_string())?;
        let slot_id = printer
            .slots
            .first()
            .map(|slot| slot.slot_id.clone())
            .ok_or_else(|| "missing printer slot".to_string())?;

        service
            .assign_printer_slot("printer_1", &slot_id, Some("spool_1"), None, None, false)
            .map_err(|error| error.to_string())?;

        let after_assign = service
            .get_spool_detail("spool_1", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        assert_eq!(after_assign.spool.spool.status, "ASSIGNED");
        assert_eq!(
            after_assign.spool.spool.location_id,
            Some(format!("Printer:Bench Printer:{slot_id}"))
        );

        service
            .assign_printer_slot("printer_1", &slot_id, None, None, None, false)
            .map_err(|error| error.to_string())?;

        let cleared_printer = service
            .list_printer_overview()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|row| row.printer.id == "printer_1")
            .ok_or_else(|| "missing printer overview after clear".to_string())?;
        assert!(cleared_printer
            .slots
            .iter()
            .all(|slot| slot.slot_id != slot_id || slot.spool_id.is_none()));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_assigns_and_clears_printer_slot failed: {message}");
    }
}

#[test]
fn local_print_overview_follows_the_reported_feeder_through_partial_ams_updates() {
    use crate::bambu_live_observation::{
        default_offline_state, merge_idle_observation, merge_poll_payload, now_iso_string,
    };
    use serde_json::json;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("host.db");
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    InventoryEngine::new(db)
        .create_printer(CreatePrinterInput {
            id: "p1s".into(),
            model: "Bambu Lab P1S".into(),
            name: "P1S".into(),
            ams_units: Some(1),
            slots_per_ams: Some(4),
        })
        .unwrap();
    let db = FilamentDatabase::open(&path).unwrap();
    let service = CompanionService::new(path.to_string_lossy().into_owned());
    let mut integration: BambuLiveIntegrationRow =
        serde_json::from_value(json!({"enabled":true})).unwrap();
    let warmup = json!({
        "gcode_state":"RUNNING","print_type":"local","mc_percent":0,"mc_remaining_time":61,
        "ams":{"tray_now":"255","tray_pre":"1","tray_tar":"1","tray_exist_bits":"f","ams":[
            {"id":"0","tray":[{"id":"1","tray_type":"ABS","tray_info_idx":"GFB00","tray_color":"FFC72CFF","remain":46,"tray_weight":"1000"}]}
        ]}
    });
    for (report, expected) in [
        (warmup, None),
        (json!({"ams":{"tray_tar":"1"}}), None),
        (json!({"ams":{"tray_now":"1"}}), Some("p1s_ams_1_slot_2")),
        (
            json!({"bed_temper":90,"ams":{"tray_pre":"254","tray_tar":"254"}}),
            Some("p1s_ams_1_slot_2"),
        ),
        (json!({"ams":{"tray_now":"255"}}), None),
        (json!({"ams":{"tray_now":"254"}}), Some("p1s_ext_slot_1")),
        (json!({"ams":{"tray_now":"1"}}), Some("p1s_ams_1_slot_2")),
    ] {
        let previous = integration.observed_state.as_ref();
        let mut next = BambuLiveObservedStateRow {
            last_seen_at: Some(now_iso_string()),
            online: true,
            mqtt_connected: true,
            ..default_offline_state()
        };
        assert!(merge_poll_payload(
            &mut next,
            &json!({"print":report}),
            previous
        ));
        integration.observed_state = Some(merge_idle_observation(previous, next));
        db.save_bambu_live_integration("p1s", &integration).unwrap();
        let printer = service.list_printer_overview().unwrap().remove(0);
        let active: Vec<_> = printer
            .slots
            .iter()
            .filter(|s| s.live_is_active == Some(true))
            .map(|s| s.slot_id.as_str())
            .collect();
        assert_eq!(active, expected.into_iter().collect::<Vec<_>>(), "{report}");
        let a2 = printer
            .slots
            .iter()
            .find(|s| s.slot_id == "p1s_ams_1_slot_2")
            .unwrap();
        assert_eq!(a2.live_color_hex.as_deref(), Some("#FFC72C"));
        assert_eq!(a2.live_remaining_percent, Some(46));
    }
}

#[test]
fn companion_service_list_printer_overview_exposes_live_slot_snapshot() {
    let db_path = temp_db_path("printer-live-overview");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "Bambu X1C".to_string(),
                name: "Bench Printer".to_string(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.save_bambu_live_integration(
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
                    last_seen_at: Some("2026-04-16T14:00:00Z".to_string()),
                    mqtt_connected: true,
                    progress_percent: Some(27),
                    remaining_minutes: Some(18),
                    prepare_percent: None,
                    print_stage: None,
                    print_error_code: None,
                    job_state_code: None,
                    gcode_state: Some("RUNNING".to_string()),
                    print_type: Some("local".to_string()),
                    subtask_id: Some("benchy-1".to_string()),
                    subtask_name: Some("Benchy".to_string()),
                    job_activity_at: None,
                    job_details: None,
                    job_details_only: false,
                    fresh_rfid_trays: Default::default(),
                    fresh_blank_profile_trays: Default::default(),
                    active_ams_index: None,
                    active_tray_index: Some(0),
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
                        observed_rfid_tag: None,
                        tray_uuid: Some("tray-uuid-unknown".to_string()),
                        chip_id: None,
                        tray_info_idx: None,
                        tray_id_name: None,
                        nozzle_temp_min_c: None,
                        nozzle_temp_max_c: None,
                        last_metadata_seen_at: None,
                        last_identity_seen_at: Some("2026-04-16T14:00:00Z".to_string()),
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

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let overview = service
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let slot = overview[0]
            .slots
            .iter()
            .find(|row| row.slot_id == "printer_1_ams_1_slot_1")
            .ok_or_else(|| "missing printer slot".to_string())?;

        assert_eq!(slot.live_tray_uuid.as_deref(), Some("tray-uuid-unknown"));
        assert_eq!(slot.live_color_hex.as_deref(), Some("#00FF00"));
        assert_eq!(slot.live_match_status.as_deref(), Some("unknown_rfid"));
        assert_eq!(
            slot.live_last_identity_seen_at.as_deref(),
            Some("2026-04-16T14:00:00Z")
        );
        assert_eq!(slot.live_is_active, Some(true));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_service_list_printer_overview_exposes_live_slot_snapshot failed: {message}"
        );
    }
}

#[test]
fn companion_service_keeps_flat_bambu_live_tray_on_first_ams_only() {
    let db_path = temp_db_path("printer-live-flat-tray-first-ams-only");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "Bambu X1C".to_string(),
                name: "Bench Printer".to_string(),
                ams_units: Some(2),
                slots_per_ams: Some(4),
            })
            .map_err(|error| error.to_string())?;

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.save_bambu_live_integration(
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
                    last_seen_at: Some("2026-04-16T14:00:00Z".to_string()),
                    mqtt_connected: true,
                    progress_percent: Some(27),
                    remaining_minutes: Some(18),
                    prepare_percent: None,
                    print_stage: None,
                    print_error_code: None,
                    job_state_code: None,
                    gcode_state: Some("RUNNING".to_string()),
                    print_type: Some("local".to_string()),
                    subtask_id: Some("benchy-1".to_string()),
                    subtask_name: Some("Benchy".to_string()),
                    job_activity_at: None,
                    job_details: None,
                    job_details_only: false,
                    fresh_rfid_trays: Default::default(),
                    fresh_blank_profile_trays: Default::default(),
                    active_ams_index: None,
                    active_tray_index: Some(0),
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
                        filament_name: Some("AMS 1 spool".to_string()),
                        color_hex: Some("#00FF00".to_string()),
                        tray_weight_g: Some(1000),
                        remaining_percent: Some(82),
                        remaining_grams: Some(820),
                        last_weight_seen_at: None,
                        observed_rfid_tag: None,
                        tray_uuid: Some("tray-uuid-ams-1".to_string()),
                        chip_id: None,
                        tray_info_idx: None,
                        tray_id_name: None,
                        nozzle_temp_min_c: None,
                        nozzle_temp_max_c: None,
                        last_metadata_seen_at: None,
                        last_identity_seen_at: Some("2026-04-16T14:00:00Z".to_string()),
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

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let overview = service
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let ams_1_slot_1 = overview[0]
            .slots
            .iter()
            .find(|row| row.slot_id == "printer_1_ams_1_slot_1")
            .ok_or_else(|| "missing AMS 1 slot".to_string())?;
        let ams_2_slot_1 = overview[0]
            .slots
            .iter()
            .find(|row| row.slot_id == "printer_1_ams_2_slot_1")
            .ok_or_else(|| "missing AMS 2 slot".to_string())?;

        assert_eq!(
            ams_1_slot_1.live_tray_uuid.as_deref(),
            Some("tray-uuid-ams-1")
        );
        assert_eq!(ams_1_slot_1.live_is_active, Some(true));
        assert!(ams_2_slot_1.live_tray_uuid.is_none());
        assert!(ams_2_slot_1.live_filament_name.is_none());
        assert_eq!(ams_2_slot_1.live_is_active, Some(false));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_keeps_flat_bambu_live_tray_on_first_ams_only failed: {message}");
    }
}

#[test]
fn companion_service_maps_indexed_bambu_live_tray_to_second_ams() {
    let db_path = temp_db_path("printer-live-indexed-tray-second-ams");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "Bambu X1C".to_string(),
                name: "Bench Printer".to_string(),
                ams_units: Some(2),
                slots_per_ams: Some(4),
            })
            .map_err(|error| error.to_string())?;

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.save_bambu_live_integration(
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
                    last_seen_at: Some("2026-04-16T14:00:00Z".to_string()),
                    mqtt_connected: true,
                    progress_percent: Some(27),
                    remaining_minutes: Some(18),
                    prepare_percent: None,
                    print_stage: None,
                    print_error_code: None,
                    job_state_code: None,
                    gcode_state: Some("RUNNING".to_string()),
                    print_type: Some("local".to_string()),
                    subtask_id: Some("benchy-1".to_string()),
                    subtask_name: Some("Benchy".to_string()),
                    job_activity_at: None,
                    job_details: None,
                    job_details_only: false,
                    fresh_rfid_trays: Default::default(),
                    fresh_blank_profile_trays: Default::default(),
                    active_ams_index: Some(1),
                    active_tray_index: Some(0),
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
                        ams_index: Some(1),
                        tray_index: 0,
                        loaded: true,
                        filament_type: Some("PLA".to_string()),
                        filament_name: Some("AMS 2 spool".to_string()),
                        color_hex: Some("#FF0000".to_string()),
                        tray_weight_g: Some(1000),
                        remaining_percent: Some(82),
                        remaining_grams: Some(820),
                        last_weight_seen_at: None,
                        observed_rfid_tag: None,
                        tray_uuid: Some("tray-uuid-ams-2".to_string()),
                        chip_id: None,
                        tray_info_idx: None,
                        tray_id_name: None,
                        nozzle_temp_min_c: None,
                        nozzle_temp_max_c: None,
                        last_metadata_seen_at: None,
                        last_identity_seen_at: Some("2026-04-16T14:00:00Z".to_string()),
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

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let overview = service
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let ams_1_slot_1 = overview[0]
            .slots
            .iter()
            .find(|row| row.slot_id == "printer_1_ams_1_slot_1")
            .ok_or_else(|| "missing AMS 1 slot".to_string())?;
        let ams_2_slot_1 = overview[0]
            .slots
            .iter()
            .find(|row| row.slot_id == "printer_1_ams_2_slot_1")
            .ok_or_else(|| "missing AMS 2 slot".to_string())?;

        assert!(ams_1_slot_1.live_tray_uuid.is_none());
        assert_eq!(ams_1_slot_1.live_is_active, Some(false));
        assert_eq!(
            ams_2_slot_1.live_tray_uuid.as_deref(),
            Some("tray-uuid-ams-2")
        );
        assert_eq!(
            ams_2_slot_1.live_filament_name.as_deref(),
            Some("AMS 2 spool")
        );
        assert_eq!(ams_2_slot_1.live_is_active, Some(true));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_maps_indexed_bambu_live_tray_to_second_ams failed: {message}");
    }
}

#[test]
fn companion_service_list_printer_overview_maps_bambu_external_live_tray() {
    let db_path = temp_db_path("printer-live-external-overview");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_printer(CreatePrinterInput {
                id: "printer_1".to_string(),
                model: "Bambu X1C".to_string(),
                name: "Bench Printer".to_string(),
                ams_units: Some(0),
                slots_per_ams: Some(1),
            })
            .map_err(|error| error.to_string())?;

        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.save_bambu_live_integration(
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
                    last_seen_at: Some("2026-04-16T14:00:00Z".to_string()),
                    mqtt_connected: true,
                    progress_percent: Some(27),
                    remaining_minutes: Some(18),
                    prepare_percent: None,
                    print_stage: None,
                    print_error_code: None,
                    job_state_code: Some(4),
                    gcode_state: Some("RUNNING".to_string()),
                    print_type: Some("local".to_string()),
                    subtask_id: Some("benchy-1".to_string()),
                    subtask_name: Some("Benchy".to_string()),
                    job_activity_at: None,
                    job_details: None,
                    job_details_only: false,
                    fresh_rfid_trays: Default::default(),
                    fresh_blank_profile_trays: Default::default(),
                    active_ams_index: None,
                    active_tray_index: Some(254),
                    nozzle_temp_c: None,
                    bed_temp_c: None,
                    ams_humidity_index: None,
                    ams_humidity_percent: None,
                    ams_zones: Vec::new(),
                    print_tools: Vec::new(),
                    ams_temperature_c: None,
                    ams_reading_bits: None,
                    ams_exist_bits: Some("0010".to_string()),
                    ams_read_done_bits: None,
                    ams_bambu_bits: None,
                    ams_status_code: None,
                    ams_status_main: None,
                    ams_status_sub: None,
                    raw_status_note: None,
                    raw_payload_json: None,
                    trays: vec![BambuLiveObservedTrayRow {
                        ams_index: None,
                        tray_index: 255,
                        loaded: true,
                        filament_type: Some("PLA".to_string()),
                        filament_name: Some("External spool".to_string()),
                        color_hex: Some("#2255AA".to_string()),
                        tray_weight_g: Some(1000),
                        remaining_percent: Some(82),
                        remaining_grams: Some(820),
                        last_weight_seen_at: None,
                        observed_rfid_tag: None,
                        tray_uuid: None,
                        chip_id: None,
                        tray_info_idx: Some("EXTERNAL_PRESET".to_string()),
                        tray_id_name: Some("Bambu PLA Basic @BBL P1S 0.4 nozzle".to_string()),
                        nozzle_temp_min_c: Some(190.0),
                        nozzle_temp_max_c: Some(240.0),
                        last_metadata_seen_at: None,
                        last_identity_seen_at: None,
                        last_empty_seen_at: None,
                        empty_observation_count: Some(0),
                        file_filament: None,
                        candidate_spool_ids: Vec::new(),
                        matched_inventory_spool_id: None,
                        matched_inventory_mode: None,
                        match_status: Some("unknown_from_printer".to_string()),
                        match_note: Some(
                            "AMS reported an RFID/AMS identity that is not registered in inventory."
                                .to_string(),
                        ),
                    }],
                }),
            },
        )
        .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let overview = service
            .list_printer_overview()
            .map_err(|error| error.to_string())?;
        let slot = overview[0]
            .slots
            .iter()
            .find(|row| row.slot_id == "printer_1_ext_slot_1")
            .ok_or_else(|| "missing external printer slot".to_string())?;

        assert_eq!(slot.live_filament_type.as_deref(), Some("PLA"));
        assert_eq!(slot.live_filament_name.as_deref(), Some("External spool"));
        assert_eq!(slot.live_color_hex.as_deref(), Some("#2255AA"));
        assert_eq!(slot.live_tray_info_idx.as_deref(), Some("EXTERNAL_PRESET"));
        assert_eq!(slot.live_ams_exist_bits.as_deref(), Some("0010"));
        assert_eq!(
            slot.live_tray_id_name.as_deref(),
            Some("Bambu PLA Basic @BBL P1S 0.4 nozzle")
        );
        assert_eq!(slot.live_nozzle_temp_min_c, Some(190.0));
        assert_eq!(slot.live_nozzle_temp_max_c, Some(240.0));
        assert!(slot.live_last_identity_seen_at.is_none());
        assert_eq!(slot.live_is_active, Some(true));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!(
            "companion_service_list_printer_overview_maps_bambu_external_live_tray failed: {message}"
        );
    }
}

#[test]
fn companion_service_hands_back_borrowed_in_spool() {
    let db_path = temp_db_path("borrowed-in-hand-back");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_borrowed_return_1".to_string(),
                material: "PETG".to_string(),
                filament_name: "Borrowed".to_string(),
                color_name: "Black".to_string(),
                hex_color: None,
                product_url: None,
                vendor: Some("Generic".to_string()),
                default_weight_g: Some(820),
                qr_code: Some("borrowed-return-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("BORROWED_IN".to_string()),
                owner_name: Some("Carla".to_string()),
                owner_contact: Some("carla@example.com".to_string()),
                ownership_note: Some("Return after fixture print".to_string()),
                initial_weight_g: Some(820),
                location: Some("Borrowed Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let detail = service
            .get_spool_detail("spool_borrowed_return_1", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        let loan_id = detail
            .active_loan
            .as_ref()
            .map(|row| row.loan.id.clone())
            .ok_or_else(|| "missing active inbound loan".to_string())?;

        let returned = service
            .return_inbound_spool_loan(ReturnSpoolLoanInput {
                loan_id,
                returned_grams: 760,
                note: Some("Handed back after fixture print".to_string()),
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(returned.loan_direction, "INBOUND");
        assert_eq!(returned.loan_status, "RETURNED");
        assert_eq!(returned.returned_grams, Some(760));

        let hidden_spool = service
            .get_spool("spool_borrowed_return_1")
            .map_err(|error| error.to_string())?;
        assert!(hidden_spool.is_none());

        let inbound_loans = service
            .list_spool_loans(20, true, Some("INBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(inbound_loans.len(), 1);
        assert_eq!(
            inbound_loans[0].loan.return_note.as_deref(),
            Some("Handed back after fixture print")
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_hands_back_borrowed_in_spool failed: {message}");
    }
}

#[test]
fn companion_service_lends_spool() {
    let db_path = temp_db_path("lend-spool");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#ffffff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let loan = service
            .lend_spool(LendSpoolInput {
                spool_id: "spool_1".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: Some("alice@example.test".to_string()),
                grams_out: Some(720),
                note: Some("Prototype batch".to_string()),
                expected_return_at: Some("2026-09-05".to_string()),
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(loan.borrower_name, "Alice");
        assert_eq!(loan.grams_out, 720);
        assert_eq!(
            loan.counterparty_contact.as_deref(),
            Some("alice@example.test")
        );
        assert_eq!(loan.expected_return_at.as_deref(), Some("2026-09-05"));

        let detail = service
            .get_spool_detail("spool_1", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        assert_eq!(detail.spool.spool.status, "BORROWED");
        assert_eq!(detail.spool.spool.remaining_g, Some(720));
        assert_eq!(
            detail.spool.spool.location_id.as_deref(),
            Some("Loaned to: Alice")
        );
        let active_loan = detail.active_loan.as_ref().expect("active loan details");
        assert_eq!(
            active_loan.loan.counterparty_contact.as_deref(),
            Some("alice@example.test")
        );
        assert_eq!(
            active_loan.loan.expected_return_at.as_deref(),
            Some("2026-09-05")
        );
        assert!(detail
            .history
            .iter()
            .any(|row| row.event_type == "LOANED_OUT"));

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_lends_spool failed: {message}");
    }
}

#[test]
fn companion_service_returns_outbound_loan() {
    let db_path = temp_db_path("return-loan");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#ffffff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());
        let loan = service
            .lend_spool(LendSpoolInput {
                spool_id: "spool_1".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: None,
                grams_out: Some(720),
                note: None,
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;

        let returned = service
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id.clone(),
                returned_grams: 660,
                note: Some("Returned after test print".to_string()),
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(returned.loan_status, "RETURNED");
        assert_eq!(returned.returned_grams, Some(660));

        let repeated = service
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id.clone(),
                returned_grams: 660,
                note: Some("Returned after test print".to_string()),
            })
            .map_err(|error| error.to_string())?;
        assert_eq!(repeated.id, returned.id);

        let conflict = service
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id.clone(),
                returned_grams: 659,
                note: Some("Returned after test print".to_string()),
            })
            .expect_err("different retry details must remain a structured conflict");
        match conflict {
            crate::backend::database_result::InventoryError::InvalidOperation { code, .. } => {
                assert_eq!(code, "loans.already_returned")
            }
            other => return Err(format!("unexpected return conflict: {other}")),
        }

        let detail = service
            .get_spool_detail("spool_1", Some(20), Some(50))
            .map_err(|error| error.to_string())?;
        assert_eq!(detail.spool.spool.status, "IN_STOCK");
        assert_eq!(detail.spool.spool.remaining_g, Some(660));
        assert!(detail.active_loan.is_none());
        assert!(detail
            .history
            .iter()
            .any(|row| row.event_type == "LOAN_RETURNED"));
        assert_eq!(
            detail
                .history
                .iter()
                .filter(|row| row.event_type == "LOAN_RETURNED")
                .count(),
            1
        );

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_returns_outbound_loan failed: {message}");
    }
}

#[test]
fn companion_service_lists_outbound_loan_history() {
    let db_path = temp_db_path("loan-history");

    let result = (|| -> Result<(), String> {
        let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
        db.apply_schema().map_err(|error| error.to_string())?;
        let engine = InventoryEngine::new(db);

        engine
            .create_manual_spool(CreateManualSpoolInput {
                id: "spool_1".to_string(),
                material: "PLA".to_string(),
                filament_name: "Basic".to_string(),
                color_name: "White".to_string(),
                hex_color: Some("#ffffff".to_string()),
                product_url: None,
                vendor: Some("Manual".to_string()),
                default_weight_g: Some(1000),
                qr_code: Some("qr-1".to_string()),
                status: Some("IN_STOCK".to_string()),
                ownership_type: Some("OWNED".to_string()),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                location: Some("Shelf".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let service = CompanionService::new(db_path.to_string_lossy().to_string());

        let loan = service
            .lend_spool(LendSpoolInput {
                spool_id: "spool_1".to_string(),
                borrower_name: "Alice".to_string(),
                counterparty_contact: None,
                grams_out: Some(700),
                note: Some("Prototype loan".to_string()),
                expected_return_at: None,
            })
            .map_err(|error| error.to_string())?;

        let active_only = service
            .list_spool_loans(20, false, Some("OUTBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(active_only.len(), 1);
        assert_eq!(active_only[0].loan.id, loan.id);
        assert_eq!(active_only[0].loan.loan_status, "ACTIVE");

        service
            .return_spool_loan(ReturnSpoolLoanInput {
                loan_id: loan.id.clone(),
                returned_grams: 660,
                note: Some("Returned later".to_string()),
            })
            .map_err(|error| error.to_string())?;

        let completed = service
            .list_spool_loans(20, true, Some("OUTBOUND"))
            .map_err(|error| error.to_string())?;
        assert_eq!(completed.len(), 1);
        assert_eq!(completed[0].loan.id, loan.id);
        assert_eq!(completed[0].loan.loan_status, "RETURNED");

        let active_after_return = service
            .list_spool_loans(20, false, Some("OUTBOUND"))
            .map_err(|error| error.to_string())?;
        assert!(active_after_return.is_empty());

        Ok(())
    })();

    let _ = std::fs::remove_file(&db_path);
    if let Err(message) = result {
        panic!("companion_service_lists_outbound_loan_history failed: {message}");
    }
}

#[test]
fn printer_reads_reconcile_saved_rfid_without_a_new_mqtt_observation_or_writes() {
    for create_after_observation in [false, true] {
        let path = temp_db_path("rfid-read-reconciliation");
        let db = FilamentDatabase::open(&path).expect("open");
        db.apply_schema().expect("schema");
        let service = CompanionService::new(path.to_string_lossy().into_owned());
        service
            .create_printer(CreatePrinterInput {
                id: "printer_1".into(),
                model: "Bambu Lab P1S".into(),
                name: "Printer".into(),
                ams_units: Some(1),
                slots_per_ams: Some(4),
            })
            .expect("printer");
        let master_id = db
            .upsert_manual_master(ManualMasterInput {
                material: "PLA",
                filament_name: "PLA Matte",
                color_name: "Black",
                hex_color: Some("#000000"),
                product_url: None,
                vendor: Some("Bambu"),
                default_weight: Some(1000),
            })
            .expect("catalog master");
        let create_roll = |id: &str| {
            service.create_spool(serde_json::from_value(serde_json::json!({
                "id": id, "master_id": master_id, "status": "IN_STOCK", "initial_weight_g": 1000,
            })).expect("create input")).expect("create roll");
        };
        if !create_after_observation {
            create_roll("selected-roll");
        }
        let observation: BambuLiveIntegrationRow = serde_json::from_value(serde_json::json!({
            "enabled": true,
            "observed_state": {
                "online": true, "mqtt_connected": true, "last_seen_at": "2026-10-26T20:31:59Z",
                "trays": [{
                    "ams_index": 0, "tray_index": 3, "loaded": true,
                    "tray_uuid": "observed-rfid", "filament_type": "PLA", "color_hex": "#000000",
                    "last_identity_seen_at": "2026-10-26T20:31:59Z",
                    "match_status": "unknown_rfid", "remaining_grams": 824,
                }],
            },
        }))
        .expect("observation");
        db.save_bambu_live_integration("printer_1", &observation)
            .expect("save observation");
        let read_slot = || {
            service.list_printer_overview().expect("read overview")[0]
                .slots
                .iter()
                .find(|slot| slot.slot_index == 4)
                .expect("slot 4")
                .clone()
        };
        assert_eq!(
            read_slot().live_match_status.as_deref(),
            Some("unknown_rfid")
        );
        if create_after_observation {
            create_roll("selected-roll");
        }
        service
            .update_spool_rfid_tag(
                serde_json::from_value(serde_json::json!({
                    "spool_id": "selected-roll", "rfid_tag": "observed-rfid",
                }))
                .expect("RFID input"),
            )
            .expect("save RFID");
        service
            .assign_printer_slot(
                "printer_1",
                "printer_1_ams_1_slot_4",
                Some("selected-roll"),
                None,
                None,
                false,
            )
            .expect("assign slot");
        let revisions = db.library_domain_revisions().expect("revisions");
        let history_count = db
            .list_spool_history_events("selected-roll", 100)
            .expect("history")
            .len();
        let slot = read_slot();
        assert_eq!(slot.live_match_status.as_deref(), Some("clear_match"));
        assert_eq!(
            slot.live_matched_inventory_mode.as_deref(),
            Some("exact_rfid")
        );
        assert_eq!(
            slot.live_matched_inventory_spool_id.as_deref(),
            Some("selected-roll")
        );
        assert_eq!(
            slot.live_last_identity_seen_at.as_deref(),
            Some("2026-10-26T20:31:59Z")
        );
        assert_eq!(
            slot.spool_remaining_g,
            Some(1000),
            "a read must not apply the AMS estimate"
        );

        // Both desktop and Companion settings use this same read-only reconciliation.
        let entries =
            crate::bambu_live_sync::printer_display_integrations(&db).expect("settings match");
        let tray = &entries[0].config.observed_state.as_ref().unwrap().trays[0];
        assert_eq!(tray.match_status.as_deref(), Some("clear_match"));
        assert_eq!(
            tray.matched_inventory_spool_id.as_deref(),
            Some("selected-roll")
        );
        assert_eq!(
            entries[0]
                .config
                .observed_state
                .as_ref()
                .unwrap()
                .last_seen_at,
            observation.observed_state.as_ref().unwrap().last_seen_at
        );
        assert_eq!(
            db.list_bambu_live_integrations().expect("persisted")[0].config,
            observation,
            "reading must not persist a fabricated printer observation"
        );
        assert_eq!(
            db.library_domain_revisions().expect("revisions after read"),
            revisions
        );
        assert_eq!(
            db.list_spool_history_events("selected-roll", 100)
                .expect("history after read")
                .len(),
            history_count
        );

        create_roll("duplicate-roll");
        service
            .update_spool_rfid_tag(
                serde_json::from_value(serde_json::json!({
                    "spool_id": "duplicate-roll", "rfid_tag": "observed-rfid",
                }))
                .unwrap(),
            )
            .expect("duplicate identity");
        assert_eq!(
            read_slot().live_match_status.as_deref(),
            Some("ambiguous"),
            "a newly conflicting identity must not be silently accepted"
        );
        service
            .update_spool_rfid_tag(
                serde_json::from_value(serde_json::json!({
                    "spool_id": "duplicate-roll", "rfid_tag": null,
                }))
                .unwrap(),
            )
            .expect("remove duplicate");
        assert_eq!(
            read_slot().live_match_status.as_deref(),
            Some("clear_match")
        );
        assert_eq!(read_slot().spool_remaining_g, Some(1000));
        assert_eq!(read_slot().spool_id.as_deref(), Some("selected-roll"));
        service
            .update_spool_rfid_tag(
                serde_json::from_value(serde_json::json!({
                    "spool_id": "selected-roll", "rfid_tag": "a-different-identity",
                }))
                .unwrap(),
            )
            .expect("change identity");
        assert_eq!(
            read_slot().live_match_status.as_deref(),
            Some("unknown_rfid")
        );
        assert_eq!(
            read_slot().spool_id.as_deref(),
            Some("selected-roll"),
            "reading does not clear or replace the assigned roll"
        );
        drop(db);
        std::fs::remove_file(path).expect("cleanup");
    }
}

#[test]
fn printer_overview_reads_fresh_weight_outliers_with_the_application_schema() {
    let path = temp_db_path("weight-review-real-schema");
    let db = FilamentDatabase::open(&path).expect("open");
    db.apply_schema().expect("application schema");
    let service = CompanionService::new(path.to_string_lossy().into_owned());
    service
        .create_printer(CreatePrinterInput {
            id: "printer".into(),
            model: "Bambu Lab P1S".into(),
            name: "Printer".into(),
            ams_units: Some(1),
            slots_per_ams: Some(4),
        })
        .expect("printer");
    let master_id = db
        .upsert_manual_master(ManualMasterInput {
            material: "PLA",
            filament_name: "PLA Basic",
            color_name: "Black",
            hex_color: Some("#000000"),
            product_url: None,
            vendor: Some("Bambu"),
            default_weight: Some(1000),
        })
        .expect("master");
    service
        .create_spool(
            serde_json::from_value(serde_json::json!({
                "id":"roll", "master_id":master_id, "status":"IN_STOCK", "initial_weight_g":1000,
            }))
            .unwrap(),
        )
        .expect("spool");
    service
        .update_spool_rfid_tag(
            serde_json::from_value(serde_json::json!({
                "spool_id":"roll", "rfid_tag":"RFID",
            }))
            .unwrap(),
        )
        .expect("RFID");
    service
        .assign_printer_slot(
            "printer",
            "printer_ams_1_slot_1",
            Some("roll"),
            None,
            None,
            false,
        )
        .expect("assign");
    db.connection()
        .execute(
            "UPDATE filament_spools SET updated_at=datetime('now','-1 hour') WHERE id='roll'",
            [],
        )
        .unwrap();
    // The live observations occur after the initial manual slot assignment.
    db.connection().execute("UPDATE ams_slots SET live_cache_cleared_at=datetime('now','-2 minutes') WHERE id='printer_ams_1_slot_1'",[]).unwrap();
    let now: String = db
        .connection()
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now','+1 second')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let observation: BambuLiveIntegrationRow = serde_json::from_value(serde_json::json!({
        "enabled":true, "observed_state":{"online":true,"mqtt_connected":true,"last_seen_at":now,
            "trays":[{"ams_index":0,"tray_index":0,"loaded":true,"tray_uuid":"RFID",
            "last_identity_seen_at":now,"last_weight_seen_at":now,"remaining_grams":600,
            "tray_weight_g":1000,"remaining_percent":60,
            "match_status":"clear_match","matched_inventory_mode":"exact_rfid","matched_inventory_spool_id":"roll"}]},
    }))
    .unwrap();
    db.save_bambu_live_integration("printer", &observation)
        .unwrap();
    let read_slot = || {
        service
            .list_printer_overview()
            .expect("overview with fresh rejected weight")
            .into_iter()
            .find(|p| p.printer.id == "printer")
            .unwrap()
            .slots
            .into_iter()
            .find(|s| s.spool_id.as_deref() == Some("roll"))
            .unwrap()
    };
    assert_eq!(read_slot().live_weight_review_samples, None);
    for age in [60, 30, 0] {
        let at: String = db
            .connection()
            .query_row(
                "SELECT datetime('now',?1)",
                [format!("-{age} seconds")],
                |r| r.get(0),
            )
            .unwrap();
        db.insert_printer_live_event("printer","LIVE_AUTO_WEIGHT_REJECTED",&serde_json::json!({
            "spool_id":"roll","reason":"drop_outlier","current_grams":1000,"remaining_grams":600,
            "tray_uuid":"RFID","weight_observed_at":at,
        })).unwrap();
    }
    let revisions = db.library_domain_revisions().unwrap();
    let slot = read_slot();
    assert_eq!(slot.live_weight_review_samples, Some(3), "{slot:?}");
    assert_eq!(
        slot.spool_remaining_g,
        Some(1000),
        "reading a warning never accepts the AMS estimate"
    );
    assert_eq!(
        slot.live_matched_inventory_mode.as_deref(),
        Some("exact_rfid")
    );
    assert_eq!(slot.live_can_unload_without_weighing, Some(true));
    assert_eq!(
        db.library_domain_revisions().unwrap(),
        revisions,
        "warning reads do not write inventory"
    );

    db.connection()
        .execute(
            "UPDATE filament_spools SET current_weight_g=600, remaining_g=600 WHERE id='roll'",
            [],
        )
        .unwrap();
    let corrected_revisions = db.library_domain_revisions().unwrap();
    assert_eq!(read_slot().live_can_unload_without_weighing, Some(true));

    assert_eq!(
        db.library_domain_revisions().unwrap(),
        corrected_revisions,
        "capability reads do not write inventory"
    );
    drop(db);
    std::fs::remove_file(path).expect("cleanup");
}
