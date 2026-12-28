use crate::active_library_gateway::{
    require_reviewed_local_library_under_gate, LocalLibraryReview,
};
use crate::app_error::{
    coded_command_error, document_command_error, document_inventory_error_to_command_string,
};
use crate::backend::database_backup_import::PreparedFullBackup;
use crate::backend::database_import::{prepare_data_import, PreparedDataImport};
use crate::backend::filament_database::{BackupValidationStats, FilamentDatabase, ImportDataStats};
use crate::inventory_command_support::ExportPayload;
use crate::inventory_maintenance_commands::{
    clear_pending_credential_cleanup, persist_pending_credential_cleanup,
    retry_pending_credential_cleanup_under_gate, StoredCredentialScopes,
};
use crate::library_sync_target_guard::LibraryReadTarget;
use crate::saved_label_exports::{registry as saved_label_exports, SavedLabelKind};
use crate::secure_credential_mutation::lock_secure_credential_mutation;
use crate::sqlite_recovery::{
    sanitize_app_recovery_snapshot_credentials, RecoveryReason, RecoverySnapshot,
};
use crate::state::AppState;
use crate::trusted_lan_runtime_commands::reload_trusted_lan_runtime_after_library_change;
use base64::Engine;
use serde::Serialize;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use tauri::Manager;

pub(crate) async fn export_local_rows(
    state: AppState,
    review: LocalLibraryReview,
    export: impl FnOnce(&FilamentDatabase) -> crate::backend::database_result::InventoryResult<String>
        + Send
        + 'static,
) -> Result<ExportPayload, String> {
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        with_reviewed_local_export(&state, &review, || {
            with_document_db(&state, export).map(|content| ExportPayload { content })
        })
    })
    .await
}

fn with_reviewed_local_export<T>(
    state: &AppState,
    review: &LocalLibraryReview,
    export: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let check = || {
        let _gate = lock_secure_credential_mutation()?;
        require_reviewed_local_library_under_gate(
            state,
            &review.library_id,
            review.target_generation,
        )
    };
    check()?;
    let result = export()?;
    check()?;
    Ok(result)
}

#[tauri::command]
pub(crate) async fn recover_project(
    state: tauri::State<'_, AppState>,
    review: LocalLibraryReview,
    content: String,
    selected: Option<String>,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    let state = state.inner().clone();
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        let backup = PreparedFullBackup::from_json(&content)
            .map_err(document_inventory_error_to_command_string)?;
        let _gate = lock_secure_credential_mutation()?;
        require_reviewed_local_library_under_gate(
            &state,
            &review.library_id,
            review.target_generation,
        )?;
        with_document_db(&state, |db| backup.recover_project(db, selected.as_deref()))
    })
    .await
}

#[tauri::command]
pub(crate) async fn export_inventory_csv(
    state: tauri::State<'_, AppState>,
    review: LocalLibraryReview,
) -> Result<ExportPayload, String> {
    export_local_rows(
        state.inner().clone(),
        review,
        FilamentDatabase::export_spools_csv,
    )
    .await
}

#[tauri::command]
pub(crate) async fn export_inventory_json(
    state: tauri::State<'_, AppState>,
    review: LocalLibraryReview,
) -> Result<ExportPayload, String> {
    export_local_rows(
        state.inner().clone(),
        review,
        FilamentDatabase::export_spools_json,
    )
    .await
}

#[derive(Serialize)]
pub(crate) struct ValidatedBackupExport {
    pub(crate) content: String,
    pub(crate) validation: BackupValidationStats,
}

#[tauri::command]
pub(crate) async fn export_validated_backup(
    state: tauri::State<'_, AppState>,
    target: LibraryReadTarget,
) -> Result<ValidatedBackupExport, String> {
    let state = state.inner().clone();
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        export_validated_backup_blocking(&state, target)
    })
    .await
}

pub(crate) fn export_validated_backup_blocking(
    state: &AppState,
    target: LibraryReadTarget,
) -> Result<ValidatedBackupExport, String> {
    if target.expected_library_id.trim().is_empty() {
        return Err(coded_command_error("common.invalid_request"));
    }
    if let Some(url) = target.base_url {
        use crate::library_sync_command_support::{
            library_sync_host_input, prepare_library_sync_host_write_for_generation,
            save_library_sync_success,
        };
        let input = library_sync_host_input(&url, Some(&target.expected_library_id));
        let (_, _, guard) = prepare_library_sync_host_write_for_generation(
            state,
            &input,
            Some(target.target_generation),
        )?;
        let backup = crate::library_sync_host_client::read_full_backup_for_target(state, &guard)?;
        let result = validate_export(backup.content)?;
        save_library_sync_success(state, &guard, "Host full backup exported.", None)?;
        Ok(result)
    } else {
        let review = LocalLibraryReview {
            library_id: target.expected_library_id,
            target_generation: target.target_generation,
        };
        with_reviewed_local_export(state, &review, || {
            validate_export(with_document_db(
                state,
                FilamentDatabase::export_full_backup_json,
            )?)
        })
    }
}

fn validate_export(content: String) -> Result<ValidatedBackupExport, String> {
    let validation = PreparedFullBackup::from_json(&content)
        .map_err(document_inventory_error_to_command_string)?
        .stats();
    Ok(ValidatedBackupExport {
        content,
        validation,
    })
}

#[tauri::command]
pub(crate) async fn import_full_backup_json(
    state: tauri::State<'_, AppState>,
    content: String,
    review: LocalLibraryReview,
) -> Result<(), String> {
    let state = state.inner().clone();
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        import_full_backup_json_inner(&state, content, &review)
    })
    .await
}

fn import_full_backup_json_inner(
    state: &AppState,
    content: String,
    review: &LocalLibraryReview,
) -> Result<(), String> {
    import_reviewed_document(state, review, ImportIntent::Restore, || {
        PreparedFullBackup::from_json(&content).map(PreparedDataImport::FullBackup)
    })
    .map(|_| ())
}

fn restore_prepared_backup_under_gate(
    state: &AppState,
    backup: PreparedFullBackup,
) -> Result<ImportDataStats, String> {
    retry_pending_full_restore_credential_cleanup(state)?;
    let db = open_exclusive_document_database(&state.db_path)?;
    let credential_scopes = StoredCredentialScopes::from_database(&db)
        .map_err(document_inventory_error_to_command_string)?;
    prepare_full_restore_credential_cleanup(state, &credential_scopes)?;
    let recovery_snapshot = create_full_restore_recovery_snapshot(Path::new(&state.db_path))
        .map_err(|error| {
            let _ = clear_pending_credential_cleanup(Path::new(&state.db_path));
            document_command_error(
                "common.internal",
                "Create recovery snapshot before full backup restore",
                error,
            )
        })?;
    let restore_result = db
        .restore_prepared_backup(backup)
        .map_err(document_inventory_error_to_command_string);
    drop(db);
    finish_full_restore_and_purge_credentials(
        state,
        credential_scopes,
        recovery_snapshot,
        restore_result,
    )
}

#[tauri::command]
pub(crate) async fn import_data_file(
    state: tauri::State<'_, AppState>,
    content: String,
    review: LocalLibraryReview,
    intent: ImportIntent,
) -> Result<ImportDataStats, String> {
    let state = state.inner().clone();
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        import_data_file_inner(&state, content, &review, intent)
    })
    .await
}

#[derive(serde::Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum ImportIntent {
    Merge,
    Restore,
}

fn import_data_file_inner(
    state: &AppState,
    content: String,
    review: &LocalLibraryReview,
    intent: ImportIntent,
) -> Result<ImportDataStats, String> {
    import_reviewed_document(state, review, intent, || prepare_data_import(&content))
}

fn import_reviewed_document(
    state: &AppState,
    review: &LocalLibraryReview,
    intent: ImportIntent,
    prepare: impl FnOnce() -> crate::backend::database_result::InventoryResult<PreparedDataImport>,
) -> Result<ImportDataStats, String> {
    let check_review = || {
        require_reviewed_local_library_under_gate(
            state,
            &review.library_id,
            review.target_generation,
        )
    };
    {
        let _gate = lock_secure_credential_mutation()?;
        check_review()?;
    }
    // Rehearse and parse in isolation. Role changes can proceed while this runs.
    let document = prepare().map_err(document_inventory_error_to_command_string)?;
    let _gate = lock_secure_credential_mutation()?;
    check_review()?;
    match (intent, document) {
        (ImportIntent::Restore, PreparedDataImport::FullBackup(backup)) => {
            restore_prepared_backup_under_gate(state, backup)
        }
        (ImportIntent::Merge, PreparedDataImport::Inventory(inventory)) => {
            with_document_db(state, |db| db.import_prepared_inventory(inventory))
        }
        _ => Err(coded_command_error("common.invalid_request")),
    }
}

fn with_document_db<Func, Output>(state: &AppState, func: Func) -> Result<Output, String>
where
    Func: FnOnce(&FilamentDatabase) -> crate::backend::database_result::InventoryResult<Output>,
{
    let db = FilamentDatabase::open(&state.db_path)
        .map_err(document_inventory_error_to_command_string)?;
    func(&db).map_err(document_inventory_error_to_command_string)
}

fn open_exclusive_document_database(path: &str) -> Result<FilamentDatabase, String> {
    FilamentDatabase::open_exclusive_maintenance(path)
        .map_err(document_inventory_error_to_command_string)
}

fn create_full_restore_recovery_snapshot(source_path: &Path) -> Result<RecoverySnapshot, String> {
    RecoverySnapshot::create(source_path, RecoveryReason::FullRestore)
}

fn prepare_full_restore_credential_cleanup(
    state: &AppState,
    credential_scopes: &StoredCredentialScopes,
) -> Result<(), String> {
    let db_path = Path::new(&state.db_path);
    persist_pending_credential_cleanup(db_path, &state.credentials, credential_scopes).map_err(
        |error| {
            document_command_error(
                "common.internal",
                "Persist secure credential cleanup before full restore",
                error,
            )
        },
    )
}

fn retry_pending_full_restore_credential_cleanup(state: &AppState) -> Result<(), String> {
    retry_pending_credential_cleanup_under_gate(
        Path::new(&state.db_path),
        &state.credentials,
        &state.library_sync_auth,
    )
    .map(|_| ())
    .map_err(|error| {
        document_command_error(
            "common.internal",
            "Retry pending secure credential cleanup before full restore",
            error,
        )
    })
}

fn finish_full_restore<T>(
    recovery_snapshot: RecoverySnapshot,
    result: Result<T, String>,
) -> Result<T, String> {
    match result {
        Ok(value) => {
            recovery_snapshot.mark_operation_succeeded();
            Ok(value)
        }
        Err(error) => {
            recovery_snapshot.mark_operation_failed();
            Err(error)
        }
    }
}

fn finish_full_restore_and_purge_credentials<T>(
    state: &AppState,
    _credential_scopes: StoredCredentialScopes,
    recovery_snapshot: RecoverySnapshot,
    result: Result<T, String>,
) -> Result<T, String> {
    let restore_result = finish_full_restore(recovery_snapshot, result);
    let snapshot_sanitize_result =
        sanitize_app_recovery_snapshot_credentials(Path::new(&state.db_path));

    match restore_result {
        Ok(value) => {
            let mut first_error = None;
            let purge_result = retry_pending_credential_cleanup_under_gate(
                Path::new(&state.db_path),
                &state.credentials,
                &state.library_sync_auth,
            );
            if let Err(error) = purge_result {
                first_error = Some(document_command_error(
                    "common.internal",
                    "Remove machine-local credentials after full restore",
                    error,
                ));
            }
            if let Err(error) = snapshot_sanitize_result {
                let error = document_command_error(
                    "common.internal",
                    "Sanitize recovery snapshots after full restore",
                    error,
                );
                first_error.get_or_insert(error);
            }
            if let Err(error) = reload_trusted_lan_runtime_after_library_change(state) {
                let error = document_command_error(
                    "common.internal",
                    "Reload local network state after full restore",
                    error,
                );
                first_error.get_or_insert(error);
            }
            first_error.map_or(Ok(value), Err)
        }
        Err(error) => {
            if let Err(cleanup_error) = clear_pending_credential_cleanup(Path::new(&state.db_path))
            {
                let _ = document_command_error(
                    "common.internal",
                    "Cancel secure credential cleanup after failed full restore",
                    cleanup_error,
                );
            }
            if let Err(snapshot_error) = snapshot_sanitize_result {
                let _ = document_command_error(
                    "common.internal",
                    "Sanitize failed full-restore recovery snapshot",
                    snapshot_error,
                );
            }
            Err(error)
        }
    }
}

#[tauri::command]
pub(crate) async fn validate_full_backup_json(
    content: String,
) -> Result<BackupValidationStats, String> {
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        PreparedFullBackup::from_json(&content)
            .map(|backup| backup.stats())
            .map_err(document_inventory_error_to_command_string)
    })
    .await
}

#[tauri::command]
pub(crate) async fn preview_data_import(content: String) -> Result<ImportIntent, String> {
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        match prepare_data_import(&content).map_err(document_inventory_error_to_command_string)? {
            PreparedDataImport::FullBackup(_) => Ok(ImportIntent::Restore),
            PreparedDataImport::Inventory(_) => Ok(ImportIntent::Merge),
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn export_label_png(
    app: tauri::AppHandle,
    png_base64: String,
    filename_stem: String,
) -> Result<String, String> {
    save_label(app, png_base64, filename_stem, SavedLabelKind::Png).await
}

#[tauri::command]
pub(crate) async fn export_inventory_label_sheet_pdf(
    app: tauri::AppHandle,
    pdf_base64: String,
    filename_stem: String,
) -> Result<String, String> {
    save_label(app, pdf_base64, filename_stem, SavedLabelKind::Pdf).await
}

async fn save_label(
    app: tauri::AppHandle,
    payload: String,
    filename_stem: String,
    kind: SavedLabelKind,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let downloads = app.path().download_dir().map_err(|error| {
            document_command_error(
                "export.downloads_unavailable",
                "Locate Downloads folder for label export",
                error,
            )
        })?;
        let (bytes, fallback) = match kind {
            SavedLabelKind::Png => {
                let encoded = payload.trim();
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(
                        encoded
                            .strip_prefix("data:image/png;base64,")
                            .unwrap_or(encoded),
                    )
                    .map_err(|_| coded_command_error("export.invalid_payload"))?;
                (png_with_dpi(&decoded, 300)?, "filament-label")
            }
            SavedLabelKind::Pdf => (
                decode_pdf_payload(&payload)?,
                "filament-inventory-label-sheet",
            ),
        };
        std::fs::create_dir_all(&downloads).map_err(|error| {
            document_command_error("export.write_failed", "Create Downloads folder", error)
        })?;
        let stem = sanitize_generated_filename_stem(&filename_stem, fallback);
        let path = write_generated_file(
            &downloads,
            &format!("{stem}-{}", chrono_id()),
            kind,
            |file| file.write_all(&bytes),
        )
        .map_err(|error| {
            document_command_error("export.write_failed", "Save exported label", error)
        })?;
        saved_label_exports().register(&downloads, &path, &bytes, kind)?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| document_command_error("export.write_failed", "Run label export", error))?
}

#[tauri::command]
pub(crate) async fn open_exported_label_file(
    app: tauri::AppHandle,
    path: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let downloads = app
            .path()
            .download_dir()
            .map_err(|_| coded_command_error("export.saved_file_unavailable"))?;
        saved_label_exports().open_with(&downloads, Path::new(&path), |validated| {
            open::that_detached(validated)
        })
    })
    .await
    .map_err(|error| document_command_error("export.open_failed", "Open exported label", error))?
}

fn decode_pdf_payload(pdf_base64: &str) -> Result<Vec<u8>, String> {
    let encoded = pdf_base64
        .trim()
        .strip_prefix("data:application/pdf;base64,")
        .unwrap_or(pdf_base64.trim());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| coded_command_error("export.invalid_payload"))?;
    if !bytes.starts_with(b"%PDF-") || !bytes.trim_ascii_end().ends_with(b"%%EOF") {
        return Err(coded_command_error("export.invalid_payload"));
    }
    Ok(bytes)
}

fn write_generated_file(
    directory: &Path,
    stem: &str,
    kind: SavedLabelKind,
    write: impl FnOnce(&mut File) -> std::io::Result<()>,
) -> std::io::Result<std::path::PathBuf> {
    let mut staged = tempfile::Builder::new()
        .prefix(".filament-label-")
        .tempfile_in(directory)?;
    write(staged.as_file_mut())?;
    staged.as_file().sync_all()?;
    let extension = kind.extension();
    let mut path = directory.join(format!("{stem}.{extension}"));
    loop {
        match staged.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                staged = error.file;
                path = directory.join(format!("{stem}-{:016x}.{extension}", rand::random::<u64>()));
            }
            Err(error) => return Err(error.error),
        }
    }
}

fn sanitize_generated_filename_stem(value: &str, fallback: &str) -> String {
    let normalized = value
        .trim()
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '-'
            }
        })
        .collect::<String>();
    let mut compact = normalized
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    // Leave room for the timestamp, collision suffix and extension on desktop filesystems.
    compact.truncate(200); // The normalized stem is ASCII.
    if compact.is_empty() {
        fallback.to_string()
    } else {
        compact
    }
}

fn png_with_dpi(bytes: &[u8], dpi: u32) -> Result<Vec<u8>, String> {
    const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err(coded_command_error("export.invalid_payload"));
    }

    let pixels_per_meter = ((dpi as f64) / 0.0254).round() as u32;
    let mut phys_data = Vec::with_capacity(9);
    phys_data.extend_from_slice(&pixels_per_meter.to_be_bytes());
    phys_data.extend_from_slice(&pixels_per_meter.to_be_bytes());
    phys_data.push(1);
    let phys_chunk = png_chunk(*b"pHYs", &phys_data);

    let mut output = Vec::with_capacity(bytes.len() + phys_chunk.len());
    output.extend_from_slice(PNG_SIGNATURE);
    let mut offset = PNG_SIGNATURE.len();
    let mut inserted = false;
    let mut has_image_data = false;
    while offset + 12 <= bytes.len() {
        let length = u32::from_be_bytes(
            bytes[offset..offset + 4]
                .try_into()
                .map_err(|_| coded_command_error("export.invalid_payload"))?,
        ) as usize;
        let chunk_end = offset
            .checked_add(12 + length)
            .filter(|end| *end <= bytes.len())
            .ok_or_else(|| coded_command_error("export.invalid_payload"))?;
        let chunk_type = &bytes[offset + 4..offset + 8];
        let checksum = png_crc32(&bytes[offset + 4..chunk_end - 4]);
        if bytes[chunk_end - 4..chunk_end] != checksum.to_be_bytes() {
            return Err(coded_command_error("export.invalid_payload"));
        }
        has_image_data |= chunk_type == b"IDAT" && length > 0;
        if (!inserted && chunk_type != b"IHDR")
            || (chunk_type == b"IHDR" && (inserted || length != 13))
        {
            return Err(coded_command_error("export.invalid_payload"));
        }
        if chunk_type != b"pHYs" {
            output.extend_from_slice(&bytes[offset..chunk_end]);
        }
        if chunk_type == b"IHDR" && !inserted {
            output.extend_from_slice(&phys_chunk);
            inserted = true;
        }
        offset = chunk_end;
        if chunk_type == b"IEND" {
            if has_image_data && length == 0 && offset == bytes.len() {
                return Ok(output);
            }
            break;
        }
    }
    Err(coded_command_error("export.invalid_payload"))
}

fn png_chunk(chunk_type: [u8; 4], data: &[u8]) -> Vec<u8> {
    let mut chunk = Vec::with_capacity(data.len() + 12);
    chunk.extend_from_slice(&(data.len() as u32).to_be_bytes());
    chunk.extend_from_slice(&chunk_type);
    chunk.extend_from_slice(data);
    let checksum = png_crc32(&chunk[4..]);
    chunk.extend_from_slice(&checksum.to_be_bytes());
    chunk
}

fn png_crc32(bytes: &[u8]) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(bytes);
    crc.sum()
}

/// The current time in nanoseconds, moved forward when needed so that no two
/// calls in this process get the same ID. The macOS clock only counts whole
/// microseconds, so parallel calls can read the same time.
pub(crate) fn chrono_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LAST: AtomicU64 = AtomicU64::new(0);

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64;
    let mut last = LAST.load(Ordering::Relaxed);
    loop {
        let id = now.max(last + 1);
        match LAST.compare_exchange_weak(last, id, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => return id.to_string(),
            Err(newer) => last = newer,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        chrono_id, create_full_restore_recovery_snapshot, decode_pdf_payload, finish_full_restore,
        import_data_file_inner, import_full_backup_json_inner, png_with_dpi,
        sanitize_generated_filename_stem, write_generated_file, ImportIntent, LocalLibraryReview,
    };
    use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
    use crate::credential_store::{CredentialKey, CredentialStore, SecretValue};
    use crate::inventory_maintenance_commands::retry_pending_credential_cleanup;
    use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
    use crate::state::{
        AppState, CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT,
    };
    use base64::Engine;
    use std::path::Path;
    use std::sync::{mpsc, Arc, Barrier};
    use std::time::Duration;

    #[test]
    fn parallel_ids_are_unique() {
        let start = Arc::new(Barrier::new(8));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let start = Arc::clone(&start);
                std::thread::spawn(move || {
                    start.wait();
                    (0..500).map(|_| chrono_id()).collect::<Vec<_>>()
                })
            })
            .collect();
        let ids: std::collections::HashSet<_> = threads
            .into_iter()
            .flat_map(|thread| thread.join().unwrap())
            .collect();
        assert_eq!(ids.len(), 8 * 500);
    }

    fn credential_test_state(label: &str) -> AppState {
        credential_test_state_with_store(label, CredentialStore::in_memory())
    }

    fn credential_test_state_with_store(label: &str, credentials: CredentialStore) -> AppState {
        let db_path = std::env::temp_dir().join(format!(
            "filament-manager-{label}-{}-{}.sqlite",
            std::process::id(),
            chrono_id()
        ));
        let db = FilamentDatabase::open(&db_path).expect("create test database");
        db.apply_schema().expect("apply schema");
        AppState {
            db_path: db_path.to_string_lossy().into_owned(),
            companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
                TRUSTED_LAN_DEFAULT_PORT,
            )),
            credentials,
            library_sync_auth: LibrarySyncRuntimeAuth::new(),
        }
    }

    fn current_review(state: &AppState) -> LocalLibraryReview {
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        let status = db.get_library_sync_page_status().unwrap();
        LocalLibraryReview {
            library_id: status.library_id,
            target_generation: status.target_generation,
        }
    }

    fn seed_machine_local_credentials(state: &AppState) -> (CredentialKey, CredentialKey) {
        let printer_id = "printer_1";
        let library_host = "http://library-host.local:4278";
        let db = FilamentDatabase::open(&state.db_path).expect("open test database");
        db.upsert_printer_with_ams(printer_id, "Bambu Lab P1S", "Printer", 1, 4)
            .expect("create printer");
        db.save_bambu_live_integration(
            printer_id,
            &BambuLiveIntegrationRow {
                enabled: true,
                media_enabled: false,
                host: Some("192.168.1.42".to_string()),
                access_code: None,
                access_code_configured: true,
                access_code_binding_id: Some("11111111111111111111111111111111".to_string()),
                access_code_stale_binding_ids: Vec::new(),
                printer_serial: Some("SERIAL".to_string()),
                last_error: None,
                tls_identity: None,
                observed_state: None,
            },
        )
        .expect("save Bambu integration");
        let mut settings = db
            .get_library_sync_settings()
            .expect("read library settings");
        // Restore tests need an authoritative local role while still carrying
        // stale machine-local Client credentials that the restore must purge.
        settings.mode = "HOST".to_string();
        settings.host_base_url = Some(library_host.to_string());
        db.save_library_sync_settings(&settings)
            .expect("save library settings");
        drop(db);

        let bambu_key =
            CredentialKey::bambu_access_code(printer_id, "11111111111111111111111111111111")
                .expect("Bambu key");
        state
            .credentials
            .set(
                &bambu_key,
                &SecretValue::from_utf8("access-code".to_string()),
            )
            .expect("store Bambu credential");
        let library_key =
            CredentialKey::library_sync_client_device_token(library_host).expect("library key");
        state
            .credentials
            .set(
                &library_key,
                &SecretValue::from_utf8("device-token".to_string()),
            )
            .expect("store library credential");
        state
            .library_sync_auth
            .replace(library_host, "session", "csrf")
            .expect("store runtime auth");
        (bambu_key, library_key)
    }

    fn empty_full_backup() -> String {
        let path = std::env::temp_dir().join(format!(
            "filament-manager-empty-backup-{}-{}.sqlite",
            std::process::id(),
            chrono_id()
        ));
        let db = FilamentDatabase::open(&path).expect("create source database");
        db.apply_schema().expect("apply source schema");
        let content = db.export_full_backup_json().expect("export source backup");
        drop(db);
        let _ = std::fs::remove_file(path);
        content
    }

    fn remove_test_database_and_snapshots(state: &AppState) {
        let path = std::path::Path::new(&state.db_path);
        let base_name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or_default();
        if let Some(parent) = path.parent()
            && let Ok(entries) = std::fs::read_dir(parent)
        {
            for entry in entries.flatten() {
                if entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(&format!("{base_name}.recovery-"))
                {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        let mut cleanup_manifest_name = path.file_name().map_or_else(
            || std::ffi::OsString::from("filament-manager.db"),
            std::ffi::OsString::from,
        );
        cleanup_manifest_name.push(".pending-credential-cleanup-v1.json");
        let _ = std::fs::remove_file(path.with_file_name(cleanup_manifest_name));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn concurrent_label_exports_keep_both_complete_files() {
        let dir = tempfile::tempdir().unwrap();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let saves: Vec<_> = [b"first".as_slice(), b"second"]
                .into_iter()
                .map(|bytes| {
                    let barrier = &barrier;
                    let dir = dir.path();
                    scope.spawn(move || {
                        let path =
                            write_generated_file(dir, "same", super::SavedLabelKind::Pdf, |file| {
                                use std::io::Write;
                                file.write_all(bytes)?;
                                barrier.wait();
                                Ok(())
                            })
                            .unwrap();
                        assert_eq!(std::fs::read(&path).unwrap(), bytes);
                        path
                    })
                })
                .collect();
            let paths: Vec<_> = saves.into_iter().map(|save| save.join().unwrap()).collect();
            assert_ne!(paths[0], paths[1]);
        });
        assert_eq!(dir.path().read_dir().unwrap().count(), 2);
    }

    #[test]
    fn interrupted_label_export_preserves_existing_file_and_cleans_staging() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let existing = dir.path().join("same.png");
        std::fs::write(&existing, b"original").unwrap();
        write_generated_file(dir.path(), "same", super::SavedLabelKind::Png, |file| {
            file.write_all(b"partial")?;
            Err(std::io::Error::other("interrupted"))
        })
        .unwrap_err();
        assert_eq!(std::fs::read(existing).unwrap(), b"original");
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn incomplete_or_misordered_label_png_is_rejected() {
        let header = super::png_chunk(*b"IHDR", &[0; 13]);
        let end = super::png_chunk(*b"IEND", &[]);
        for chunks in [
            header.clone(),
            end.clone(),
            [header.clone(), header.clone(), end.clone()].concat(),
            [header.clone(), end[..6].to_vec()].concat(),
            [header, end, vec![1]].concat(),
        ] {
            let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
            png.extend(chunks);
            assert!(png_with_dpi(&png, 300)
                .unwrap_err()
                .contains("export.invalid_payload"));
        }
    }

    #[test]
    fn generated_label_filename_stays_portable() {
        assert_eq!(
            sanitize_generated_filename_stem(" filament label #248216 / 24 mm ", "filament-label",),
            "filament-label-248216-24-mm"
        );
        assert_eq!(
            sanitize_generated_filename_stem("...", "filament-label"),
            "filament-label"
        );
        assert_eq!(
            sanitize_generated_filename_stem("...", "filament-inventory-label-sheet"),
            "filament-inventory-label-sheet"
        );
    }

    #[test]
    fn data_import_selects_the_restore_path_only_for_a_complete_supported_backup() {
        use super::{prepare_data_import, PreparedDataImport};
        assert!(matches!(
            prepare_data_import(&format!("\u{feff}  {}", empty_full_backup())),
            Ok(PreparedDataImport::FullBackup(_))
        ));
        assert!(matches!(
            prepare_data_import(r#"{"spools":[]}"#),
            Ok(PreparedDataImport::Inventory(_))
        ));
        assert!(
            prepare_data_import(r#"{"format":"filament-manager-backup-v2","spools":[]}"#).is_err()
        );
        assert!(
            prepare_data_import(r#"{"format":"filament-manager-backup-v1","spools":[]}"#).is_err()
        );
    }

    #[test]
    fn full_restore_recovery_snapshot_is_complete_and_valid() {
        let source_path = std::env::temp_dir().join(format!(
            "filament-manager-recovery-source-{}.db",
            chrono_id()
        ));
        let result = (|| -> Result<(), String> {
            let source =
                rusqlite::Connection::open(&source_path).map_err(|error| error.to_string())?;
            source
                .execute_batch(
                    "CREATE TABLE recovery_probe (value TEXT NOT NULL);\n\
                     INSERT INTO recovery_probe (value) VALUES ('before restore');",
                )
                .map_err(|error| error.to_string())?;
            drop(source);

            let snapshot_path =
                create_full_restore_recovery_snapshot(&source_path)?.mark_operation_succeeded();
            assert!(snapshot_path.exists());
            assert!(snapshot_path
                .file_name()
                .and_then(|value| value.to_str())
                .is_some_and(|value| value.contains("recovery-full-restore-successful-")));
            let snapshot =
                rusqlite::Connection::open(&snapshot_path).map_err(|error| error.to_string())?;
            let value: String = snapshot
                .query_row("SELECT value FROM recovery_probe", [], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            assert_eq!(value, "before restore");
            let quick_check: String = snapshot
                .query_row("PRAGMA quick_check", [], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            assert_eq!(quick_check, "ok");
            drop(snapshot);
            std::fs::remove_file(snapshot_path).map_err(|error| error.to_string())?;
            Ok(())
        })();

        let _ = std::fs::remove_file(&source_path);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn full_restore_maintenance_keeps_concurrent_writer_out_of_the_restore_gap() {
        let source_path = std::env::temp_dir().join(format!(
            "filament-manager-serialized-restore-source-{}.db",
            chrono_id()
        ));
        let result = (|| -> Result<(), String> {
            let source =
                rusqlite::Connection::open(&source_path).map_err(|error| error.to_string())?;
            source
                .execute_batch(
                    "CREATE TABLE recovery_probe (value TEXT NOT NULL);\n\
                     INSERT INTO recovery_probe (value) VALUES ('before restore');",
                )
                .map_err(|error| error.to_string())?;
            drop(source);

            let maintenance = FilamentDatabase::open_exclusive_maintenance(&source_path)
                .map_err(|error| error.to_string())?;
            let snapshot = create_full_restore_recovery_snapshot(&source_path)?;

            let barrier = Arc::new(Barrier::new(2));
            let writer_barrier = Arc::clone(&barrier);
            let writer_path = source_path.clone();
            let (committed_tx, committed_rx) = mpsc::channel();
            let writer = std::thread::spawn(move || -> Result<(), String> {
                writer_barrier.wait();
                let db = FilamentDatabase::open(&writer_path).map_err(|error| error.to_string())?;
                db.connection()
                    .execute(
                        "INSERT INTO recovery_probe (value) VALUES ('concurrent writer')",
                        [],
                    )
                    .map_err(|error| error.to_string())?;
                committed_tx.send(()).map_err(|error| error.to_string())?;
                Ok(())
            });

            barrier.wait();
            assert!(
                committed_rx
                    .recv_timeout(Duration::from_millis(200))
                    .is_err(),
                "writer committed while the verified recovery point was being restored"
            );
            maintenance
                .connection()
                .execute("DELETE FROM recovery_probe", [])
                .map_err(|error| error.to_string())?;
            let snapshot_path = snapshot.mark_operation_succeeded();
            drop(maintenance);

            committed_rx
                .recv_timeout(Duration::from_secs(2))
                .map_err(|error| error.to_string())?;
            writer
                .join()
                .map_err(|_| "concurrent writer panicked".to_string())??;

            let restored =
                rusqlite::Connection::open(&source_path).map_err(|error| error.to_string())?;
            let values = restored
                .prepare("SELECT value FROM recovery_probe ORDER BY rowid")
                .map_err(|error| error.to_string())?
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;
            assert_eq!(values, vec!["concurrent writer"]);
            drop(restored);

            let recovery =
                rusqlite::Connection::open(&snapshot_path).map_err(|error| error.to_string())?;
            let recovery_value: String = recovery
                .query_row("SELECT value FROM recovery_probe", [], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            assert_eq!(recovery_value, "before restore");
            drop(recovery);
            std::fs::remove_file(snapshot_path).map_err(|error| error.to_string())?;
            Ok(())
        })();

        let _ = std::fs::remove_file(&source_path);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn failed_full_restore_keeps_failed_recovery_snapshot() {
        let source_path = std::env::temp_dir().join(format!(
            "filament-manager-failed-restore-source-{}.db",
            chrono_id()
        ));
        let result = (|| -> Result<(), String> {
            let source =
                rusqlite::Connection::open(&source_path).map_err(|error| error.to_string())?;
            source
                .execute_batch("CREATE TABLE recovery_probe (value TEXT NOT NULL);")
                .map_err(|error| error.to_string())?;
            drop(source);

            let snapshot = create_full_restore_recovery_snapshot(&source_path)?;
            let error =
                finish_full_restore::<()>(snapshot, Err("restore failed".to_string())).unwrap_err();
            assert_eq!(error, "restore failed");
            let parent = source_path
                .parent()
                .ok_or_else(|| "temporary database has no parent".to_string())?;
            let base_name = source_path
                .file_name()
                .and_then(|value| value.to_str())
                .ok_or_else(|| "temporary database has no file name".to_string())?;
            let failed_snapshot = std::fs::read_dir(parent)
                .map_err(|error| error.to_string())?
                .filter_map(Result::ok)
                .find(|entry| {
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with(&format!("{base_name}.recovery-full-restore-failed-"))
                })
                .map(|entry| entry.path())
                .ok_or_else(|| "missing failed full-restore snapshot".to_string())?;
            std::fs::remove_file(failed_snapshot).map_err(|error| error.to_string())?;
            Ok(())
        })();

        let _ = std::fs::remove_file(&source_path);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn successful_full_restore_removes_machine_local_credentials() {
        let state = credential_test_state("restore-credential-cleanup");
        let (bambu_key, library_key) = seed_machine_local_credentials(&state);
        let result = (|| -> Result<(), String> {
            import_full_backup_json_inner(&state, empty_full_backup(), &current_review(&state))?;

            assert!(state
                .credentials
                .get(&bambu_key)
                .map_err(|error| error.to_string())?
                .is_none());
            assert!(state
                .credentials
                .get(&library_key)
                .map_err(|error| error.to_string())?
                .is_none());
            assert!(state.library_sync_auth.current()?.is_none());
            let db = FilamentDatabase::open(&state.db_path).map_err(|error| error.to_string())?;
            assert!(db
                .list_bambu_live_integrations()
                .map_err(|error| error.to_string())?
                .is_empty());
            let runtime = state.companion.trusted_lan.snapshot();
            assert!(!runtime.enabled);
            assert!(runtime
                .advertised_hostname
                .as_deref()
                .is_some_and(|value| value.starts_with("fm-") && value.ends_with(".local")));
            Ok(())
        })();

        remove_test_database_and_snapshots(&state);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn stale_imports_and_mismatched_intents_preserve_the_destination() {
        let state = credential_test_state("reviewed-import");
        let (printer_key, host_key) = seed_machine_local_credentials(&state);
        let backup = empty_full_backup();
        let inventory = r#"{"spools":[]}"#;
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        db.set_setting("theme_mode", "dark").unwrap();
        drop(db);
        let review = current_review(&state);

        for (content, intent) in [
            (&backup[..], ImportIntent::Merge),
            (inventory, ImportIntent::Restore),
        ] {
            let error =
                import_data_file_inner(&state, content.into(), &review, intent).unwrap_err();
            assert!(error.contains("common.invalid_request"));
        }

        for (content, intent) in [
            (&backup[..], ImportIntent::Restore),
            (inventory, ImportIntent::Merge),
        ] {
            let reviewed = current_review(&state);
            let error = super::import_reviewed_document(&state, &reviewed, intent, || {
                let prepared = super::prepare_data_import(content)?;
                // A real target switch can acquire the authority gate during preparation.
                let _gate = super::lock_secure_credential_mutation().unwrap();
                let db = FilamentDatabase::open(&state.db_path)?;
                let original = db.get_library_sync_settings()?;
                let mut other = original.clone();
                other.library_id = "intervening-library".into();
                db.save_library_sync_settings(&other)?;
                db.save_library_sync_settings(&original)?;
                Ok(prepared)
            })
            .unwrap_err();
            assert!(error.contains("common.invalid_request"));
        }

        let error = import_full_backup_json_inner(&state, backup, &review).unwrap_err();
        assert!(error.contains("common.invalid_request"));
        assert!(state.credentials.get(&printer_key).unwrap().is_some());
        assert!(state.credentials.get(&host_key).unwrap().is_some());
        assert!(state.library_sync_auth.current().unwrap().is_some());
        assert_eq!(
            FilamentDatabase::open(&state.db_path)
                .unwrap()
                .get_setting("theme_mode")
                .unwrap()
                .as_deref(),
            Some("dark")
        );
        remove_test_database_and_snapshots(&state);
    }

    #[test]
    fn same_library_restore_cannot_be_replayed_with_the_previous_confirmation() {
        let state = credential_test_state("reviewed-repeat-restore");
        let review = current_review(&state);
        let content = FilamentDatabase::open(&state.db_path)
            .unwrap()
            .export_full_backup_json()
            .unwrap();
        import_full_backup_json_inner(&state, content.clone(), &review).unwrap();
        let replacement = current_review(&state);
        assert_eq!(replacement.library_id, review.library_id);
        assert_eq!(replacement.target_generation, review.target_generation + 1);
        assert!(import_data_file_inner(&state, content, &review, ImportIntent::Restore).is_err());
        assert_eq!(
            current_review(&state).target_generation,
            replacement.target_generation
        );
        remove_test_database_and_snapshots(&state);
    }

    #[test]
    fn local_export_rechecks_the_review_after_reading_and_rejects_a_client_shadow() {
        let state = credential_test_state("export-library-review");
        let review = current_review(&state);
        let db = FilamentDatabase::open(&state.db_path).unwrap();
        let original = db.get_library_sync_settings().unwrap();
        let mut client = original.clone();
        client.mode = "CLIENT".into();
        let result = super::with_reviewed_local_export(&state, &review, || {
            let rows = db.export_spools_json().unwrap();
            let _gate = super::lock_secure_credential_mutation()?;
            db.save_library_sync_settings(&client).unwrap();
            db.save_library_sync_settings(&original).unwrap();
            Ok(rows)
        });
        assert!(result.unwrap_err().contains("common.invalid_request"));
        assert!(
            super::with_reviewed_local_export(&state, &review, || -> Result<(), String> {
                panic!("stale review reached the export")
            })
            .is_err()
        );
        let current = current_review(&state);
        let csv = super::with_reviewed_local_export(&state, &current, || {
            db.export_loans_csv_for_direction(true, Some("ALL"))
                .map_err(|e| e.to_string())
        })
        .unwrap();
        assert!(csv.starts_with("loan_id,"));
        db.save_library_sync_settings(&client).unwrap();
        let client_review = current_review(&state);
        assert!(super::with_reviewed_local_export(
            &state,
            &client_review,
            || -> Result<(), String> { panic!("Client read its local shadow") }
        )
        .unwrap_err()
        .contains("common.forbidden"));
        drop(db);
        remove_test_database_and_snapshots(&state);
    }

    #[test]
    fn client_role_rejects_full_and_lightweight_imports_before_local_mutation() {
        let state = credential_test_state("client-import-authority-guard");
        let db = FilamentDatabase::open(&state.db_path).expect("open db");
        db.upsert_printer_with_ams("printer_guard_probe", "Bambu Lab P1S", "Must remain", 1, 4)
            .expect("seed local shadow");
        let mut settings = db
            .get_library_sync_settings()
            .expect("read library settings");
        settings.mode = "CLIENT".to_string();
        db.save_library_sync_settings(&settings)
            .expect("set Client role");
        drop(db);

        for result in [
            import_full_backup_json_inner(&state, empty_full_backup(), &current_review(&state)),
            import_data_file_inner(
                &state,
                r#"{"spools":[]}"#.to_string(),
                &current_review(&state),
                ImportIntent::Merge,
            )
            .map(|_| ()),
        ] {
            let error = result.expect_err("Client import must fail closed");
            assert!(error.contains("common.forbidden"));
        }
        assert!(FilamentDatabase::open(&state.db_path)
            .expect("reopen db")
            .printer_exists("printer_guard_probe")
            .expect("query printer"));

        remove_test_database_and_snapshots(&state);
    }

    #[test]
    fn successful_full_backup_import_through_data_file_removes_credentials() {
        let state = credential_test_state("data-file-credential-cleanup");
        let (bambu_key, library_key) = seed_machine_local_credentials(&state);
        let result = (|| -> Result<(), String> {
            let stats = import_data_file_inner(
                &state,
                empty_full_backup(),
                &current_review(&state),
                ImportIntent::Restore,
            )?;
            assert_eq!(stats.detected_format, "FULL_BACKUP");
            assert!(state
                .credentials
                .get(&bambu_key)
                .map_err(|error| error.to_string())?
                .is_none());
            assert!(state
                .credentials
                .get(&library_key)
                .map_err(|error| error.to_string())?
                .is_none());
            assert!(state.library_sync_auth.current()?.is_none());
            Ok(())
        })();

        remove_test_database_and_snapshots(&state);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn failed_post_restore_purge_is_retained_and_retried_durably() {
        let state = credential_test_state_with_store(
            "restore-pending-credential-cleanup",
            CredentialStore::in_memory_with_delete_failures(1),
        );
        let (bambu_key, library_key) = seed_machine_local_credentials(&state);
        let result = (|| -> Result<(), String> {
            state.companion.trusted_lan.apply_loaded_config(
                true,
                Some(("Old interface".to_string(), "192.168.1.42".to_string())),
                TRUSTED_LAN_DEFAULT_PORT,
                "filament-manager-old-runtime.local",
            );
            import_full_backup_json_inner(&state, empty_full_backup(), &current_review(&state))
                .expect_err("injected credential deletion must fail restore cleanup");

            let restored_db =
                FilamentDatabase::open(&state.db_path).map_err(|error| error.to_string())?;
            assert!(restored_db
                .list_printers()
                .map_err(|error| error.to_string())?
                .is_empty());
            drop(restored_db);

            let runtime = state.companion.trusted_lan.snapshot();
            assert!(!runtime.enabled);
            assert_ne!(
                runtime.advertised_hostname.as_deref(),
                Some("filament-manager-old-runtime.local")
            );

            assert!(retry_pending_credential_cleanup(
                Path::new(&state.db_path),
                &state.credentials,
                &state.library_sync_auth,
            )?);
            assert!(state
                .credentials
                .get(&bambu_key)
                .map_err(|error| error.to_string())?
                .is_none());
            assert!(state
                .credentials
                .get(&library_key)
                .map_err(|error| error.to_string())?
                .is_none());
            assert!(!retry_pending_credential_cleanup(
                Path::new(&state.db_path),
                &state.credentials,
                &state.library_sync_auth,
            )?);
            Ok(())
        })();

        remove_test_database_and_snapshots(&state);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn rejected_full_restore_keeps_existing_credentials_and_runtime_auth() {
        let state = credential_test_state("failed-restore-credential-preservation");
        let (bambu_key, library_key) = seed_machine_local_credentials(&state);
        let result = (|| -> Result<(), String> {
            let error = import_full_backup_json_inner(
                &state,
                r#"{"format":"filament-manager-backup-v1","tables":{}}"#.to_string(),
                &current_review(&state),
            )
            .expect_err("incomplete backup must be rejected");
            assert!(!error.is_empty());
            assert!(state
                .credentials
                .get(&bambu_key)
                .map_err(|error| error.to_string())?
                .is_some());
            assert!(state
                .credentials
                .get(&library_key)
                .map_err(|error| error.to_string())?
                .is_some());
            assert!(state.library_sync_auth.current()?.is_some());
            Ok(())
        })();

        remove_test_database_and_snapshots(&state);
        if let Err(error) = result {
            panic!("{error}");
        }
    }

    #[test]
    fn inventory_label_sheet_pdf_requires_a_header_and_complete_file_marker() {
        let document = b"%PDF-1.7\n1 0 obj\nendobj\n%%EOF\r\n";
        let encoded = base64::engine::general_purpose::STANDARD.encode(document);
        for payload in [
            encoded.clone(),
            format!("data:application/pdf;base64,{encoded}"),
        ] {
            assert_eq!(decode_pdf_payload(&payload).unwrap(), document);
        }
        for invalid in [
            b"not a pdf".as_slice(),
            b"%PDF-1.7\nunfinished",
            b"%PDF-1.7\n%%EOF\nunexpected",
        ] {
            let encoded = base64::engine::general_purpose::STANDARD.encode(invalid);
            let error = decode_pdf_payload(&encoded).unwrap_err();
            let parsed: serde_json::Value = serde_json::from_str(&error).unwrap();
            assert_eq!(parsed["code"], "export.invalid_payload");
        }
    }

    #[test]
    fn label_png_gets_300_dpi_physical_resolution() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&super::png_chunk(*b"IHDR", &[0; 13]));
        png.extend_from_slice(&super::png_chunk(*b"IDAT", &[1]));
        png.extend_from_slice(&super::png_chunk(*b"IEND", &[]));
        let result = png_with_dpi(&png, 300).expect("PNG metadata should be written");
        assert_eq!(png_with_dpi(&result, 300).unwrap(), result);
        let last = png.len() - 1;
        png[last] ^= 1;
        assert!(png_with_dpi(&png, 300).is_err());
        let position = result
            .windows(4)
            .position(|window| window == b"pHYs")
            .expect("pHYs chunk should exist");
        assert_eq!(
            &result[position + 4..position + 8],
            &11_811_u32.to_be_bytes()
        );
        assert_eq!(
            &result[position + 8..position + 12],
            &11_811_u32.to_be_bytes()
        );
        assert_eq!(result[position + 12], 1);
    }
}
