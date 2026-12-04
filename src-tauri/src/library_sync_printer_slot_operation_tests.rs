use super::*;
use crate::app_services::CompanionService;
use crate::backend::filament_database::FilamentDatabase;
use crate::backend::inventory_engine::{
    AssignPrinterSlotInput, CreateManualSpoolInput, CreatePrinterInput, InventoryEngine,
    PrinterSlotOperationInput,
};
use crate::companion_session::random_hex_token;
use crate::credential_store::CredentialStore;
use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
use crate::printer_slot_write_commands::operate_printer_slot_blocking;
use crate::state::{CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT};
use rusqlite::types::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;

const LIBRARY_ID: &str = "synthetic-slot-host";
type RequestLog = Vec<(String, String)>;
// Network scenarios share the process HTTP client and authority gate. Keep the
// synthetic listeners serial so setup contention cannot consume a health deadline.
static NETWORK_TEST_LOCK: Mutex<()> = Mutex::new(());

struct TestDirectory(PathBuf);
impl TestDirectory {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("printer-slot-operation-{}", random_hex_token(16)));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Copy, Default)]
enum TransitionAt {
    #[default]
    Never,
    Health,
    Post,
    Cache,
}

struct SyntheticHost {
    base_url: String,
    db_path: PathBuf,
    stopped: Arc<AtomicBool>,
    transition: Arc<Mutex<(TransitionAt, Option<String>)>>,
    server: Option<std::thread::JoinHandle<RequestLog>>,
    _directory: TestDirectory,
}

fn seed(path: &std::path::Path, spool_id: &str) -> String {
    let db = FilamentDatabase::open(path).unwrap();
    db.apply_schema().unwrap();
    let engine = InventoryEngine::new(db);
    engine
        .create_manual_spool(CreateManualSpoolInput {
            id: spool_id.into(),
            material: "PLA".into(),
            filament_name: "Synthetic basic".into(),
            color_name: "White".into(),
            hex_color: Some("#ffffff".into()),
            product_url: None,
            vendor: Some("Manual".into()),
            default_weight_g: Some(1000),
            qr_code: None,
            status: Some("IN_STOCK".into()),
            ownership_type: Some("OWNED".into()),
            owner_name: None,
            owner_contact: None,
            ownership_note: None,
            initial_weight_g: Some(1000),
            location: Some("Original shelf".into()),
        })
        .unwrap();
    FilamentDatabase::open(path)
        .unwrap()
        .get_spool_by_id(spool_id)
        .unwrap()
        .unwrap()
        .master_id
}

fn seed_slot_operation_library(path: &std::path::Path) {
    seed(path, "original-host-roll");
    seed(path, "incoming-host-roll");
    let engine = InventoryEngine::new(FilamentDatabase::open(path).unwrap());
    engine
        .create_printer(CreatePrinterInput {
            id: "printer / one".into(),
            model: "Bambu X1C".into(),
            name: "Synthetic slot printer".into(),
            ams_units: Some(1),
            slots_per_ams: Some(1),
        })
        .unwrap();
    engine
        .assign_printer_slot(AssignPrinterSlotInput {
            printer_id: "printer / one".into(),
            slot_id: "printer / one_ams_1_slot_1".into(),
            spool_id: Some("original-host-roll".into()),
            rfid_override_tray_uuid: None,
            rfid_override_color_hex: None,
            clear_live_cache_before_next_refresh: None,
        })
        .unwrap();
    drop(engine);
}

impl SyntheticHost {
    fn start(capable: bool, acknowledgment: serde_json::Value) -> Self {
        Self::with_weight_correction(capable, capable, acknowledgment)
    }

    fn with_weight_correction(
        capable: bool,
        weight_correction: bool,
        acknowledgment: serde_json::Value,
    ) -> Self {
        let directory = TestDirectory::new();
        let db_path = directory.0.join("host.db");
        seed_slot_operation_library(&db_path);
        let db = FilamentDatabase::open(&db_path).unwrap();
        db.set_setting("library_sync_library_id", LIBRARY_ID)
            .unwrap();
        drop(db);
        let service = CompanionService::new(db_path.to_string_lossy().into_owned());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = Arc::clone(&stopped);
        let transition = Arc::new(Mutex::new((TransitionAt::Never, None::<String>)));
        let transition_state = Arc::clone(&transition);
        let mut capabilities = if capable {
            vec![
                PRINTER_SLOT_OPERATIONS_CAPABILITY,
                crate::companion_models::INVENTORY_BULK_MUTATION_CAPABILITY,
                crate::companion_models::INVENTORY_MARK_EMPTY_CAPABILITY,
                crate::companion_models::INVENTORY_ROLL_STATUS_CAPABILITY,
                crate::companion_models::INVENTORY_ROLL_WEIGHT_CAPABILITY,
            ]
        } else {
            Vec::new()
        };
        if weight_correction {
            capabilities.push(PRINTER_SLOT_WEIGHT_CORRECTION_CAPABILITY);
        }
        let host_path = db_path.clone();
        let server = std::thread::spawn(move || {
            let mut printer_saved = false;
            let mut requests = Vec::new();
            while !stop.load(Ordering::Acquire) {
                let mut stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(error) => panic!("synthetic Host accept: {error}"),
                };
                // macOS inherits the listener's nonblocking flag. The HTTP
                // reader must wait for bytes even when accept wins that race.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let (request_line, payload) = {
                    let mut reader = BufReader::new(&mut stream);
                    let mut request_line = String::new();
                    reader.read_line(&mut request_line).unwrap();
                    let mut content_length = 0;
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                            break;
                        }
                        if let Some(value) =
                            line.to_ascii_lowercase().strip_prefix("content-length:")
                        {
                            content_length = value.trim().parse::<usize>().unwrap();
                        }
                    }
                    assert!(content_length < 64 * 1024);
                    let mut body = vec![0; content_length];
                    reader.read_exact(&mut body).unwrap();
                    (
                        request_line.trim().to_string(),
                        String::from_utf8(body).unwrap(),
                    )
                };
                let health = request_line.starts_with("GET /api/v1/health ");
                let slot_post = request_line
                    == format!(
                        "POST /api/v1/printers/{}/slots/{}/operation HTTP/1.1",
                        encode_library_sync_path_segment("printer / one"),
                        encode_library_sync_path_segment("printer / one_ams_1_slot_1")
                    );
                let bulk_post = request_line == "POST /api/v1/inventory/bulk-mutations HTTP/1.1";
                let delete_post =
                    request_line == "POST /api/v1/spools/original-host-roll/delete HTTP/1.1";
                let purge_post =
                    request_line == "POST /api/v1/spools/original-host-roll/purge HTTP/1.1";
                let estimate_post = request_line.starts_with("POST /api/v1/printers/")
                    && request_line.ends_with("/bambu-live-weight-estimate/accept HTTP/1.1");
                let printer_post = request_line == "POST /api/v1/printers HTTP/1.1";
                let printer_delete = request_line
                    == format!(
                        "POST /api/v1/printers/{}/delete HTTP/1.1",
                        encode_library_sync_path_segment("printer / one")
                    );
                let post = printer_delete
                    || slot_post
                    || bulk_post
                    || delete_post
                    || purge_post
                    || estimate_post
                    || printer_post;
                let (status, body) = if health {
                    ("200 OK", serde_json::json!({"ok":true,"api_version":"v1",
                        "capabilities": capabilities,
                        "auth_mode":"pairing-session","access_mode":"trusted-lan", "library_id":LIBRARY_ID,
                        "device_name":"Synthetic slot Host","sync_mode":"HOST"}).to_string())
                } else if printer_delete {
                    service
                        .delete_printer_under_authority_gate("printer / one")
                        .unwrap();
                    printer_saved = true;
                    (
                        "200 OK",
                        serde_json::json!({"ok":true,"message":"Printer deleted"}).to_string(),
                    )
                } else if printer_post && acknowledgment["reject_create"] == true {
                    ("400 Bad Request", "{}".into())
                } else if printer_post {
                    let request: crate::companion_models::SavePrinterRequest =
                        serde_json::from_str(&payload).unwrap();
                    let changed = if request.require_existing {
                        service.update_printer(&request.printer)
                    } else {
                        service.create_printer(request.printer)
                    }
                    .unwrap();
                    printer_saved = true;
                    let receipt = if capable {
                        serde_json::json!({"ok":true,"placements_changed":changed})
                    } else {
                        serde_json::json!({"ok":true,"message":"Printer saved"})
                    };
                    ("200 OK", receipt.to_string())
                } else if printer_saved && request_line == "GET /api/v1/library/printers HTTP/1.1" {
                    match acknowledgment["readback"].as_str() {
                        Some("offline") => ("503 Service Unavailable", "{}".into()),
                        _ => {
                            let mut printers = service.list_printer_overview().unwrap();
                            if acknowledgment["readback"] == "other" {
                                printers.retain(|row| row.printer.id == "printer / one");
                            }
                            ("200 OK", serde_json::to_string(&printers).unwrap())
                        }
                    }
                } else if printer_saved && request_line.starts_with("GET /api/v1/library/spools?") {
                    (
                        "200 OK",
                        serde_json::to_string(&service.list_spools(2500, 0).unwrap()).unwrap(),
                    )
                } else if printer_saved
                    && request_line.starts_with("GET /api/v1/library/locations?")
                {
                    let rows = FilamentDatabase::open(&host_path)
                        .unwrap()
                        .list_inventory_locations(true)
                        .unwrap();
                    ("200 OK", serde_json::to_string(&rows).unwrap())
                } else if estimate_post {
                    ("200 OK", acknowledgment.to_string())
                } else if delete_post || purge_post {
                    let mut value: serde_json::Value = serde_json::from_str(&payload).unwrap();
                    value["spool_id"] = "original-host-roll".into();
                    let result = if delete_post {
                        service.delete_spool(serde_json::from_value(value).unwrap())
                    } else {
                        service.purge_spool(serde_json::from_value(value).unwrap())
                    };
                    match result {
                        Ok(()) => ("200 OK", acknowledgment.to_string()),
                        Err(_) => (
                            "409 Conflict",
                            serde_json::json!({"code":"inventory.spool.active_loan"}).to_string(),
                        ),
                    }
                } else if bulk_post {
                    let input = serde_json::from_str(&payload).unwrap();
                    match service.execute_inventory_bulk_mutation(input) {
                        Ok(receipt) => (
                            "200 OK",
                            acknowledgment
                                .get("bulk_receipt")
                                .map(serde_json::Value::to_string)
                                .unwrap_or_else(|| serde_json::to_string(&receipt).unwrap()),
                        ),
                        Err(error) => (
                            "400 Bad Request",
                            crate::app_error::inventory_error_to_command_string(error),
                        ),
                    }
                } else if slot_post {
                    let mut value: serde_json::Value = serde_json::from_str(&payload).unwrap();
                    value["printer_id"] = "printer / one".into();
                    value["slot_id"] = "printer / one_ams_1_slot_1".into();
                    let input: PrinterSlotOperationInput = serde_json::from_value(value).unwrap();
                    service.operate_printer_slot(input).unwrap();
                    ("200 OK", acknowledgment.to_string())
                } else {
                    // Failed inventory/location reads exercise best-effort cache refresh.
                    (
                        "500 Internal Server Error",
                        serde_json::json!({"code":"common.internal"}).to_string(),
                    )
                };
                requests.push((request_line, payload));
                let mut pending = transition_state.lock().unwrap();
                if matches!(
                    (pending.0, health, post),
                    (TransitionAt::Health, true, _)
                        | (TransitionAt::Post, _, true)
                        | (TransitionAt::Cache, false, false)
                ) {
                    cycle_target(pending.1.as_deref().unwrap());
                    pending.0 = TransitionAt::Never;
                }
                drop(pending);
                if printer_post && acknowledgment["drop_create_reply"] == true {
                    continue;
                }
                write!(stream,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
                stream.flush().unwrap();
            }
            requests
        });
        Self {
            base_url,
            db_path,
            stopped,
            transition,
            server: Some(server),
            _directory: directory,
        }
    }

    fn transition_at(&self, at: TransitionAt, state: &AppState) {
        *self.transition.lock().unwrap() = (at, Some(state.db_path.clone()));
    }

    fn finish(&mut self) -> RequestLog {
        self.stopped.store(true, Ordering::Release);
        self.server.take().unwrap().join().unwrap()
    }
}
impl Drop for SyntheticHost {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
    }
}

fn client(host: &SyntheticHost, authenticated: bool) -> (TestDirectory, AppState, u64) {
    let directory = TestDirectory::new();
    let path = directory.0.join("client.db");
    seed(&path, "client-shadow-roll");
    let db = FilamentDatabase::open(&path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "CLIENT".into();
    settings.library_id = LIBRARY_ID.into();
    settings.host_base_url = Some(host.base_url.clone());
    let generation = db
        .save_library_sync_settings(&settings)
        .unwrap()
        .target_generation;
    drop(db);
    let state = AppState {
        db_path: path.to_string_lossy().into_owned(),
        companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
            TRUSTED_LAN_DEFAULT_PORT,
        )),
        credentials: CredentialStore::in_memory(),
        library_sync_auth: LibrarySyncRuntimeAuth::new(),
    };
    if authenticated {
        state
            .library_sync_auth
            .replace_authenticated(&host.base_url, "session", "csrf", "device")
            .unwrap();
    }
    (directory, state, generation)
}

fn operation() -> DesktopPrinterSlotOperationInput {
    serde_json::from_value(serde_json::json!({
        "printer_id": "printer / one", "slot_id": "printer / one_ams_1_slot_1",
        "expected_current_spool_id": "original-host-roll", "target_spool_id": "incoming-host-roll",
        "outgoing_measured_total_g": 850, "incoming_measured_total_g": 700,
    }))
    .unwrap()
}

fn input(host: &SyntheticHost, generation: u64) -> LibrarySyncPrinterSlotOperationInput {
    LibrarySyncPrinterSlotOperationInput {
        base_url: host.base_url.clone(),
        expected_library_id: LIBRARY_ID.into(),
        expected_target_generation: generation,
        operation: operation(),
    }
}

fn snapshot(path: &str) -> Vec<Vec<Vec<Value>>> {
    let db = FilamentDatabase::open(path).unwrap();
    [
        "filament_master_list",
        "filament_spools",
        "spool_loans",
        "inventory_locations",
        "spool_history_events",
        "library_domain_revisions",
        "printers",
        "ams_units",
        "ams_slots",
    ]
    .iter()
    .map(|table| {
        let mut statement = db
            .connection()
            .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
            .unwrap();
        let columns = statement.column_count();
        statement
            .query_map([], |row| (0..columns).map(|i| row.get(i)).collect())
            .unwrap()
            .collect::<Result<Vec<Vec<Value>>, _>>()
            .unwrap()
    })
    .collect()
}

fn cycle_target(path: &str) {
    let _gate = crate::secure_credential_mutation::lock_secure_credential_mutation().unwrap();
    let db = FilamentDatabase::open(path).unwrap();
    let original = db.get_library_sync_settings().unwrap();
    let mut next = original.clone();
    next.library_id = "another-library".into();
    next.host_base_url = Some("http://another.local:4278".into());
    db.save_library_sync_settings(&next).unwrap();
    db.save_library_sync_settings(&original).unwrap();
}

#[test]
fn printer_slot_boundary_requires_both_nullable_ids_and_rejects_blank_values() {
    let complete = serde_json::json!({
        "printer_id":"printer", "slot_id":"slot", "expected_current_spool_id":null,
        "target_spool_id":null, "outgoing_measured_total_g":null, "incoming_measured_total_g":null,
    });
    assert!(
        serde_json::from_value::<DesktopPrinterSlotOperationInput>(complete.clone())
            .unwrap()
            .into_operation()
            .is_ok()
    );
    for field in ["expected_current_spool_id", "target_spool_id"] {
        for missing in [true, false] {
            let mut value = complete.clone();
            if missing {
                value.as_object_mut().unwrap().remove(field);
            } else {
                value[field] = "   ".into();
            }
            let error = serde_json::from_value::<DesktopPrinterSlotOperationInput>(value)
                .unwrap()
                .into_operation()
                .unwrap_err();
            assert!(error.contains("common.invalid_request"));
        }
    }
}

#[test]
fn printer_slot_local_command_rejects_client_shadow_mutation() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
    let (_directory, state, _) = client(&host, true);
    let before = snapshot(&state.db_path);
    let error = operate_printer_slot_blocking(&state, operation(), LIBRARY_ID, 0).unwrap_err();
    assert!(error.contains("common.forbidden"));
    assert_eq!(snapshot(&state.db_path), before);
    assert!(host.finish().is_empty());
}

#[test]
fn local_printer_slot_rejects_old_library_and_a_b_a_even_when_slot_and_spools_match() {
    let directory = TestDirectory::new();
    let path = directory.0.join("local.db");
    seed_slot_operation_library(&path);
    let state = AppState {
        db_path: path.to_string_lossy().into_owned(),
        companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
            TRUSTED_LAN_DEFAULT_PORT,
        )),
        credentials: CredentialStore::in_memory(),
        library_sync_auth: LibrarySyncRuntimeAuth::new(),
    };
    let db = FilamentDatabase::open(&state.db_path).unwrap();
    let reviewed = db.get_library_sync_page_status().unwrap();
    cycle_target(&state.db_path);
    let current = db.get_library_sync_page_status().unwrap();
    assert_eq!(reviewed.library_id, current.library_id);
    assert!(current.target_generation > reviewed.target_generation);
    let before = snapshot(&state.db_path);
    for (library, generation) in [
        ("other-library", current.target_generation),
        (&reviewed.library_id, reviewed.target_generation),
    ] {
        let error =
            operate_printer_slot_blocking(&state, operation(), library, generation).unwrap_err();
        assert!(error.contains("common.invalid_request"));
        assert_eq!(snapshot(&state.db_path), before);
    }
    operate_printer_slot_blocking(
        &state,
        operation(),
        &current.library_id,
        current.target_generation,
    )
    .unwrap();
    assert!(db.spool_assigned_to_printer("incoming-host-roll").unwrap());
    assert!(!db.spool_assigned_to_printer("original-host-roll").unwrap());
}

#[test]
fn printer_slot_wrong_target_or_generation_fails_before_network() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    for wrong in ["library", "url", "generation", "blank-library"] {
        let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
        let (_directory, state, generation) = client(&host, true);
        let before = snapshot(&state.db_path);
        let mut request = input(&host, generation);
        match wrong {
            "library" => request.expected_library_id = "another-library".into(),
            "url" => request.base_url = "http://127.0.0.1:1".into(),
            "generation" => request.expected_target_generation += 1,
            _ => request.expected_library_id = " ".into(),
        }
        let error = operate_library_sync_host_printer_slot_blocking(&state, request).unwrap_err();
        assert!(error.contains("common.invalid_request"), "{wrong}: {error}");
        assert_eq!(snapshot(&state.db_path), before);
        assert!(host.finish().is_empty());
    }
}

#[test]
fn printer_slot_legacy_host_fails_before_authentication_or_post() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    let mut host = SyntheticHost::start(false, serde_json::json!({"ok":true}));
    let (_directory, state, generation) = client(&host, false);
    let before = snapshot(&state.db_path);
    let error = operate_library_sync_host_printer_slot_blocking(&state, input(&host, generation))
        .unwrap_err();
    assert!(error.contains("printers.slot_operation_host_unsupported"));
    assert_eq!(
        host.finish(),
        vec![("GET /api/v1/health HTTP/1.1".into(), String::new())]
    );
    assert_eq!(snapshot(&state.db_path), before);
}

#[test]
fn printer_slot_weight_correction_requires_new_host_semantics_before_post() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    for supported in [false, true] {
        let mut host =
            SyntheticHost::with_weight_correction(true, supported, serde_json::json!({"ok":true}));
        let (_directory, state, generation) = client(&host, true);
        FilamentDatabase::open(&host.db_path)
            .unwrap()
            .connection()
            .execute(
                "UPDATE filament_spools SET spool_tare_weight_g=250 WHERE id='original-host-roll'",
                [],
            )
            .unwrap();
        let before_client = snapshot(&state.db_path);
        let before_host = snapshot(host.db_path.to_str().unwrap());
        let mut request = input(&host, generation);
        request.operation = serde_json::from_value(serde_json::json!({
            "printer_id":"printer / one","slot_id":"printer / one_ams_1_slot_1",
            "expected_current_spool_id":"original-host-roll","target_spool_id":"original-host-roll",
            "incoming_measured_total_g":450
        }))
        .unwrap();
        let result = operate_library_sync_host_printer_slot_blocking(&state, request);
        if supported {
            result.unwrap();
            let db = FilamentDatabase::open(&host.db_path).unwrap();
            let jobs: i64 = db
                .connection()
                .query_row("SELECT count(*) FROM print_jobs", [], |r| r.get(0))
                .unwrap();
            assert_eq!(jobs, 0);
            let measured = db.get_spool_by_id("original-host-roll").unwrap().unwrap();
            assert_eq!(measured.remaining_g, Some(200));
            assert_eq!(measured.status, "ASSIGNED");
        } else {
            assert!(result
                .unwrap_err()
                .contains("printers.slot_operation_host_unsupported"));
            assert_eq!(
                host.finish(),
                [(String::from("GET /api/v1/health HTTP/1.1"), String::new())]
            );
            assert_eq!(snapshot(host.db_path.to_str().unwrap()), before_host);
        }
        assert_eq!(snapshot(&state.db_path), before_client);
    }
}

#[test]
fn printer_slot_replace_clear_and_load_without_weights_preserve_host_stock_and_client_rows() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
    let db = FilamentDatabase::open(&host.db_path).unwrap();
    let original = "original-host-roll";
    let incoming = "incoming-host-roll";
    let slot = "printer / one_ams_1_slot_1";
    db.connection()
        .execute(
            "UPDATE filament_spools SET current_weight_g=437, remaining_g=437 WHERE id=?1",
            [incoming],
        )
        .unwrap();
    let accounting_counts = || {
        db.connection().query_row(
        "SELECT (SELECT count(*) FROM weight_readings), (SELECT count(*) FROM print_jobs),
            (SELECT count(*) FROM printer_live_usage_sessions), (SELECT count(*) FROM printer_live_usage_session_spools)",
        [], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?)),
    ).unwrap()
    };
    let counts_before = accounting_counts();
    let (_directory, state, generation) = client(&host, true);
    let before_client = snapshot(&state.db_path);
    let operations = [
        (Some(original), Some(incoming)),
        (Some(incoming), None),
        (None, Some(original)),
    ];
    for (previous, target) in operations {
        let mut request = input(&host, generation);
        request.operation = serde_json::from_value(serde_json::json!({
            "printer_id":"printer / one","slot_id": slot,
            "expected_current_spool_id":previous, "target_spool_id":target,
        }))
        .unwrap();
        operate_library_sync_host_printer_slot_blocking(&state, request).unwrap();
        let assigned = db
            .connection()
            .query_row(
                "SELECT spool_id FROM ams_slots WHERE id=?1",
                [slot],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap();
        assert_eq!(assigned.as_deref(), target);
        for (id, grams) in [(original, 1000), (incoming, 437)] {
            let spool = db.get_spool_by_id(id).unwrap().unwrap();
            assert_eq!(
                (spool.current_weight_g, spool.remaining_g),
                (Some(grams), Some(grams))
            );
            assert_eq!(
                spool.status,
                if Some(id) == target {
                    "ASSIGNED"
                } else {
                    "IN_STOCK"
                }
            );
        }
        assert_eq!(accounting_counts(), counts_before);
        assert_eq!(snapshot(&state.db_path), before_client);
    }
    let requests = host.finish();
    let posts: Vec<_> = requests
        .iter()
        .filter(|(line, _)| line.starts_with("POST "))
        .collect();
    assert_eq!(posts.len(), operations.len());
    for ((line, body), (previous, target)) in posts.into_iter().zip(operations) {
        assert!(line.ends_with("/operation HTTP/1.1"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body).unwrap(),
            serde_json::json!({
                "expected_current_spool_id":previous, "target_spool_id":target,
                "outgoing_measured_total_g":null, "incoming_measured_total_g":null,
            })
        );
    }
}

#[test]
fn printer_slot_current_host_gets_one_atomic_post_and_refresh_failure_preserves_success() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true, "message":"saved"}));
    let (_directory, state, generation) = client(&host, true);
    let before = snapshot(&state.db_path);
    FilamentDatabase::open(&state.db_path)
        .unwrap()
        .connection()
        .execute_batch(
            "CREATE TRIGGER reject_slot_status BEFORE INSERT ON settings
         WHEN NEW.key = 'library_sync_last_checked_at'
         BEGIN SELECT RAISE(ABORT, 'synthetic status failure'); END;",
        )
        .unwrap();
    operate_library_sync_host_printer_slot_blocking(&state, input(&host, generation)).unwrap();
    assert_eq!(snapshot(&state.db_path), before);
    let db = FilamentDatabase::open(&host.db_path).unwrap();
    let actual: String = db
        .connection()
        .query_row(
            "SELECT spool_id FROM ams_slots WHERE id = 'printer / one_ams_1_slot_1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(actual, "incoming-host-roll");
    let requests = host.finish();
    let posts: Vec<_> = requests
        .iter()
        .filter(|(line, _)| line.starts_with("POST "))
        .collect();
    assert_eq!(posts.len(), 1);
    assert!(posts[0].0.contains("printer%20%2F%20one"));
    assert!(posts[0].0.ends_with("/operation HTTP/1.1"));
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&posts[0].1).unwrap(),
        serde_json::json!({
            "expected_current_spool_id":"original-host-roll", "target_spool_id":"incoming-host-roll",
            "outgoing_measured_total_g":850, "incoming_measured_total_g":700,
        })
    );
    assert!(requests
        .iter()
        .any(|(line, _)| line.starts_with("GET /api/v1/library/printers ")));
    assert!(requests
        .iter()
        .any(|(line, _)| line.starts_with("GET /api/v1/library/spools?")));
}

#[test]
fn printer_slot_target_cycle_during_health_prevents_post() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
    let (_directory, state, generation) = client(&host, true);
    host.transition_at(TransitionAt::Health, &state);
    let error = operate_library_sync_host_printer_slot_blocking(&state, input(&host, generation))
        .unwrap_err();
    assert!(error.contains("common.invalid_request"));
    assert_eq!(
        host.finish(),
        vec![("GET /api/v1/health HTTP/1.1".into(), String::new())]
    );
}

#[test]
fn printer_slot_stale_acknowledgment_cannot_refresh_the_new_target_scope() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
    let (_directory, state, generation) = client(&host, true);
    let before = snapshot(&state.db_path);
    host.transition_at(TransitionAt::Post, &state);
    let error = operate_library_sync_host_printer_slot_blocking(&state, input(&host, generation))
        .unwrap_err();
    assert!(error.contains("common.invalid_request"));
    assert_eq!(host.finish().len(), 2);
    assert_eq!(snapshot(&state.db_path), before);
    let settings = FilamentDatabase::open(&state.db_path)
        .unwrap()
        .get_library_sync_settings()
        .unwrap();
    assert!(settings.cached_spools.is_none());
    assert!(settings.cached_printers.is_none());
    assert!(settings.last_validation_message.is_none());
}

#[test]
fn printer_slot_confirmed_commit_survives_target_change_during_refresh() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
    let (_directory, state, generation) = client(&host, true);
    let before = snapshot(&state.db_path);
    host.transition_at(TransitionAt::Cache, &state);
    operate_library_sync_host_printer_slot_blocking(&state, input(&host, generation)).unwrap();
    assert_eq!(snapshot(&state.db_path), before);
    // The spool refresh must retain the original guard, not recapture A after A -> B -> A.
    let requests = host.finish();
    assert_eq!(requests.len(), 3);
    let settings = FilamentDatabase::open(&state.db_path)
        .unwrap()
        .get_library_sync_settings()
        .unwrap();
    assert!(settings.cached_spools.is_none());
    assert!(settings.cached_printers.is_none());
    assert!(settings.last_validation_message.is_none());
}

#[test]
fn printer_slot_requires_a_well_formed_positive_acknowledgment() {
    let _network_test = NETWORK_TEST_LOCK.lock().unwrap();
    for acknowledgment in [
        serde_json::json!({"ok":false}),
        serde_json::json!({}),
        serde_json::json!({"ok":"true"}),
        serde_json::json!(null),
    ] {
        let mut host = SyntheticHost::start(true, acknowledgment);
        let (_directory, state, generation) = client(&host, true);
        assert!(
            operate_library_sync_host_printer_slot_blocking(&state, input(&host, generation))
                .is_err()
        );
        assert_eq!(host.finish().len(), 2);
    }
}

#[path = "library_sync_mark_empty_tests.rs"]
mod mark_empty_tests;

#[path = "library_sync_removal_tests.rs"]
mod removal_tests;

#[path = "library_sync_roll_status_tests.rs"]
mod roll_status_tests;

#[path = "library_sync_roll_weight_tests.rs"]
mod roll_weight_tests;

#[path = "library_sync_bulk_selection_tests.rs"]
mod bulk_selection_tests;

#[test]
fn ams_estimate_pins_target_before_network_during_health_and_after_confirmation() {
    use crate::library_sync_models::LibrarySyncAcceptBambuLiveWeightEstimateInput;
    use crate::library_sync_printer_write_commands::accept_library_sync_host_bambu_live_weight_estimate_blocking as accept;
    let _serial = NETWORK_TEST_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    for phase in ["before", "health", "refresh", "invalid-ack"] {
        let mut host =
            SyntheticHost::start(false, serde_json::json!({"ok": phase != "invalid-ack"}));
        let (_directory, state, generation) = client(&host, true);
        match phase {
            "before" => cycle_target(&state.db_path),
            "health" => host.transition_at(TransitionAt::Health, &state),
            "refresh" => host.transition_at(TransitionAt::Cache, &state),
            _ => {}
        }
        let input = LibrarySyncAcceptBambuLiveWeightEstimateInput {
            base_url: host.base_url.clone(),
            expected_library_id: LIBRARY_ID.into(),
            expected_target_generation: generation,
            printer_id: "printer".into(),
            slot_id: "slot".into(),
            spool_id: "spool".into(),
            expected_weight_seen_at: "2026-01-01T00:00:00Z".into(),
            expected_remaining_grams: 200,
            expected_current_grams: Some(400),
        };
        let result = accept(&state, input);
        let requests = host.finish();
        let posts: Vec<_> = requests
            .iter()
            .filter(|(line, _)| line.starts_with("POST "))
            .collect();
        if phase == "refresh" {
            result.unwrap();
            assert_eq!(posts.len(), 1);
            assert_eq!(posts[0].0,"POST /api/v1/printers/printer/slots/slot/spools/spool/bambu-live-weight-estimate/accept HTTP/1.1");
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&posts[0].1).unwrap(),
                serde_json::json!({
                    "expected_weight_seen_at":"2026-01-01T00:00:00Z","expected_remaining_grams":200,"expected_current_grams":400
                })
            );
        } else if phase == "invalid-ack" {
            assert!(result.unwrap_err().contains("common.internal"));
            assert_eq!(posts.len(), 1);
            assert_eq!(requests.last(), posts.first().copied());
        } else {
            assert!(result.unwrap_err().contains("common.invalid_request"));
            assert!(posts.is_empty());
            if phase == "before" {
                assert!(requests.is_empty());
            }
        }
        let settings = FilamentDatabase::open(&state.db_path)
            .unwrap()
            .get_library_sync_settings()
            .unwrap();
        if phase != "invalid-ack" {
            assert!(settings.target_generation > generation);
        }
        assert!(settings.cached_spools.is_none());
    }
}

#[test]
fn printer_rename_refreshes_paired_placements_and_skips_inventory_on_an_unchanged_save() {
    use crate::library_sync_models::LibrarySyncCreatePrinterInput;
    use crate::library_sync_printer_write_commands::create_library_sync_host_printer_blocking;
    let _serial = NETWORK_TEST_LOCK
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    for modern in [true, false] {
        let mut host = SyntheticHost::start(modern, serde_json::json!({"ok":true}));
        let (_directory, state, _) = client(&host, true);
        for _ in 0..2 {
            create_library_sync_host_printer_blocking(
                &state,
                LibrarySyncCreatePrinterInput {
                    expected_target_generation: None,
                    onboarding_generation: None,
                    base_url: host.base_url.clone(),
                    expected_library_id: Some(LIBRARY_ID.into()),
                    id: "printer / one".into(),
                    model: "P1S".into(),
                    name: "Lab:North".into(),
                    ams_units: Some(1),
                    slots_per_ams: Some(1),
                },
            )
            .unwrap();
        }
        let requests = host.finish();
        let expected_reads = if modern { 1 } else { 2 };
        for path in [
            "GET /api/v1/library/spools?",
            "GET /api/v1/library/locations?",
        ] {
            assert_eq!(
                requests
                    .iter()
                    .filter(|(line, _)| line.starts_with(path))
                    .count(),
                expected_reads
            );
        }
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        let rolls = db
            .get_library_sync_settings()
            .unwrap()
            .cached_spools
            .unwrap()
            .rows;
        let placed = rolls
            .iter()
            .find(|row| row.spool.id == "original-host-roll")
            .unwrap();
        let location = "Printer:Lab:North:printer / one_ams_1_slot_1";
        assert_eq!(placed.spool.location_id.as_deref(), Some(location));
        let cached = db.get_library_sync_cached_locations().unwrap().unwrap();
        assert!(cached
            .rows
            .iter()
            .any(|row| row.id == location && row.linked_spool_count == Some(1)));
    }
}

#[test]
fn paired_printer_deletion_refreshes_home_shelf_and_retires_offline_slot() {
    use crate::library_sync_models::{
        LibrarySyncCreatePrinterInput, LibrarySyncDeletePrinterInput,
    };
    use crate::library_sync_printer_write_commands::{
        create_library_sync_host_printer_blocking, delete_library_sync_host_printer_blocking,
    };
    let _serial = NETWORK_TEST_LOCK
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
    let (_directory, state, _) = client(&host, true);
    create_library_sync_host_printer_blocking(
        &state,
        LibrarySyncCreatePrinterInput {
            expected_target_generation: None,
            onboarding_generation: None,
            base_url: host.base_url.clone(),
            expected_library_id: Some(LIBRARY_ID.into()),
            id: "printer / one".into(),
            model: "P1S".into(),
            name: "Workshop".into(),
            ams_units: Some(1),
            slots_per_ams: Some(1),
        },
    )
    .unwrap();
    let db = FilamentDatabase::open(&state.db_path).unwrap();
    let slot = "Printer:Workshop:printer / one_ams_1_slot_1";
    let cached_locations = || {
        db.get_library_sync_cached_locations()
            .unwrap()
            .unwrap()
            .rows
    };
    assert!(cached_locations().iter().any(|row| row.id == slot));
    delete_library_sync_host_printer_blocking(
        &state,
        LibrarySyncDeletePrinterInput {
            expected_target_generation: None,
            base_url: host.base_url.clone(),
            expected_library_id: Some(LIBRARY_ID.into()),
            printer_id: "printer / one".into(),
        },
    )
    .unwrap();
    host.finish();
    let rolls = db
        .get_library_sync_settings()
        .unwrap()
        .cached_spools
        .unwrap()
        .rows;
    let roll = &rolls
        .iter()
        .find(|row| row.spool.id == "original-host-roll")
        .unwrap()
        .spool;
    let home = roll.home_location_id.as_ref().unwrap();
    assert_eq!(roll.location_id.as_ref(), Some(home));
    let locations = cached_locations();
    assert!(locations.iter().any(|row| row.id == *home));
    assert!(locations.iter().all(|row| row.id != slot));
}

#[test]
fn paired_onboarding_reconciles_a_lost_reply_only_from_the_original_host() {
    use crate::library_sync_models::LibrarySyncCreatePrinterInput;
    use crate::library_sync_printer_write_commands::create_library_sync_host_printer_blocking;

    let _serial = NETWORK_TEST_LOCK
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    for (readback, transition, expected) in [
        ("present", TransitionAt::Never, true),
        ("other", TransitionAt::Never, false),
        ("offline", TransitionAt::Never, false),
        ("present", TransitionAt::Cache, false),
    ] {
        let mut host = SyntheticHost::start(
            false,
            serde_json::json!({"drop_create_reply":true, "readback":readback}),
        );
        let (_dir, state, generation) = client(&host, true);
        host.transition_at(transition, &state);
        let confirmed = create_library_sync_host_printer_blocking(
            &state,
            LibrarySyncCreatePrinterInput {
                expected_target_generation: None,
                onboarding_generation: Some(generation),
                base_url: host.base_url.clone(),
                expected_library_id: Some(LIBRARY_ID.into()),
                id: "new-printer".into(),
                model: "Bambu X1C".into(),
                name: "Synthetic slot printer".into(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            },
        )
        .unwrap();
        assert_eq!(confirmed, expected, "{readback}");
        let requests = host.finish();
        assert_eq!(
            requests
                .iter()
                .filter(|(line, _)| line.starts_with("POST "))
                .count(),
            1
        );
        assert_eq!(
            requests
                .iter()
                .filter(|(line, _)| line.starts_with("GET /api/v1/library/printers "))
                .count(),
            1
        );
        assert!(FilamentDatabase::open(&host.db_path)
            .unwrap()
            .printer_exists("new-printer")
            .unwrap());
    }
}

#[test]
fn paired_onboarding_rejects_a_stale_dialog_and_preserves_an_explicit_host_rejection() {
    use crate::library_sync_models::LibrarySyncCreatePrinterInput;
    use crate::library_sync_printer_write_commands::create_library_sync_host_printer_blocking;
    let _serial = NETWORK_TEST_LOCK
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let mut host = SyntheticHost::start(true, serde_json::json!({"reject_create":true}));
    let (_dir, state, generation) = client(&host, true);
    let submit = || {
        create_library_sync_host_printer_blocking(
            &state,
            LibrarySyncCreatePrinterInput {
                expected_target_generation: None,
                onboarding_generation: Some(generation),
                base_url: host.base_url.clone(),
                expected_library_id: Some(LIBRARY_ID.into()),
                id: "new-printer".into(),
                name: "New".into(),
                model: "P1S".into(),
                ams_units: None,
                slots_per_ams: None,
            },
        )
    };
    assert!(submit().unwrap_err().contains("400"));
    cycle_target(&state.db_path);
    assert!(submit().is_err());
    let requests = host.finish();
    assert_eq!(
        requests
            .iter()
            .filter(|(line, _)| line.starts_with("POST "))
            .count(),
        1
    );
    assert!(requests
        .iter()
        .all(|(line, _)| !line.starts_with("GET /api/v1/library/printers ")));
}

#[test]
fn reviewed_printer_settings_edit_and_delete_reject_old_generation_before_http() {
    use crate::library_sync_models::{
        LibrarySyncCreatePrinterInput, LibrarySyncDeletePrinterInput,
    };
    use crate::library_sync_printer_write_commands::{
        create_library_sync_host_printer_blocking, delete_library_sync_host_printer_blocking,
    };
    let _serial = NETWORK_TEST_LOCK
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let mut host = SyntheticHost::start(true, serde_json::json!({"ok":true}));
    let (_directory, state, generation) = client(&host, true);
    let edit = || {
        create_library_sync_host_printer_blocking(
            &state,
            LibrarySyncCreatePrinterInput {
                expected_target_generation: Some(generation),
                onboarding_generation: None,
                base_url: host.base_url.clone(),
                expected_library_id: Some(LIBRARY_ID.into()),
                id: "printer / one".into(),
                name: "Workshop".into(),
                model: "P1S".into(),
                ams_units: Some(1),
                slots_per_ams: Some(1),
            },
        )
    };
    assert!(edit().unwrap());
    cycle_target(&state.db_path);
    assert!(edit().is_err());
    assert!(delete_library_sync_host_printer_blocking(
        &state,
        LibrarySyncDeletePrinterInput {
            expected_target_generation: Some(generation),
            base_url: host.base_url.clone(),
            expected_library_id: Some(LIBRARY_ID.into()),
            printer_id: "printer / one".into(),
        }
    )
    .is_err());
    let log = host.finish();
    let posts = log
        .iter()
        .filter(|(line, _)| line.starts_with("POST "))
        .collect::<Vec<_>>();
    assert_eq!(posts.len(), 1);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&posts[0].1).unwrap()["require_existing"],
        true
    );
    assert!(FilamentDatabase::open(&host.db_path)
        .unwrap()
        .printer_exists("printer / one")
        .unwrap());
}
