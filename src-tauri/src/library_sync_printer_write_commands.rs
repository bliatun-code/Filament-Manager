use crate::app_error::coded_command_error;
use crate::backend::filament_database::PrinterOverviewRow;
use crate::catalog_commands::{CatalogRefreshResult, CatalogSourceAuditResult};
use crate::companion_models::VENDOR_CATALOG_DISCOVERY_CAPABILITY;
use crate::library_sync_blocking_executor::run_library_sync_blocking;
use crate::library_sync_cache_refresh::{
    refresh_library_sync_printer_cache, refresh_library_sync_spool_cache,
};
use crate::library_sync_command_support::{
    encode_library_sync_path_segment, library_sync_host_input, prepare_library_sync_host_write,
    prepare_library_sync_host_write_for_generation, save_library_sync_success,
    save_library_sync_success_without_message, trimmed_non_empty,
};
use crate::library_sync_host_client::{
    get_library_sync_host_json_authenticated_for_target, perform_library_sync_host_write,
    perform_library_sync_host_write_and_parse, write_library_sync_host_with_receipt,
    HostWriteFailure,
};
use crate::library_sync_models::{
    LibrarySyncAcceptBambuLiveWeightEstimateInput, LibrarySyncAssignPrinterSlotInput,
    LibrarySyncAuditCatalogInput, LibrarySyncCreatePrinterInput,
    LibrarySyncDeleteBambuLiveIntegrationInput, LibrarySyncDeletePrinterInput,
    LibrarySyncRecordPrintUsageInput, LibrarySyncRefreshCatalogInput,
    LibrarySyncSaveBambuLiveIntegrationInput, LibrarySyncUpdateMasterCatalogEntryInput,
};
use crate::state::AppState;

#[tauri::command]
pub(crate) async fn assign_library_sync_host_printer_slot(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncAssignPrinterSlotInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || assign_library_sync_host_printer_slot_blocking(&state, input))
        .await
}

pub(crate) fn assign_library_sync_host_printer_slot_blocking(
    state: &AppState,
    input: LibrarySyncAssignPrinterSlotInput,
) -> Result<(), String> {
    let host_input = library_sync_host_input(&input.base_url, input.expected_library_id.as_deref());
    let (_, _, target) = prepare_library_sync_host_write_for_generation(
        state,
        &host_input,
        input.expected_target_generation,
    )?;

    let printer_id = input.printer_id.trim();
    let slot_id = input.slot_id.trim();
    if printer_id.is_empty() || slot_id.is_empty() {
        return Err("Printer id and slot id are required.".to_string());
    }
    let printer_id = encode_library_sync_path_segment(printer_id);
    let slot_id = encode_library_sync_path_segment(slot_id);

    perform_library_sync_host_write(
        state,
        &format!("/api/v1/printers/{printer_id}/slots/{slot_id}/assignment"),
        &serde_json::json!({
            "spool_id": trimmed_non_empty(input.spool_id.as_deref()),
            "rfid_override_tray_uuid": trimmed_non_empty(input.rfid_override_tray_uuid.as_deref()),
            "rfid_override_color_hex": trimmed_non_empty(input.rfid_override_color_hex.as_deref()),
            "clear_live_cache_before_next_refresh": input.clear_live_cache_before_next_refresh.unwrap_or(false),
        }),
        &target,
    )?;

    refresh_library_sync_printer_cache(state, &target);
    refresh_library_sync_spool_cache(state, &target);
    save_library_sync_success(state, &target, "Host printer slot updated.", None)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn record_library_sync_host_print_usage(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncRecordPrintUsageInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || record_library_sync_host_print_usage_blocking(&state, input))
        .await
}

fn record_library_sync_host_print_usage_blocking(
    state: &AppState,
    input: LibrarySyncRecordPrintUsageInput,
) -> Result<(), String> {
    let host_input = library_sync_host_input(&input.base_url, input.expected_library_id.as_deref());
    let (_, _, target) = prepare_library_sync_host_write(state, &host_input)?;

    let printer_id = input.printer_id.trim();
    let spool_id = input.spool_id.trim();
    if printer_id.is_empty() || spool_id.is_empty() {
        return Err("Printer id and spool id are required.".to_string());
    }
    if input.grams <= 0 {
        return Err("Used grams must be greater than zero.".to_string());
    }
    let printer_id = encode_library_sync_path_segment(printer_id);
    let spool_id = encode_library_sync_path_segment(spool_id);

    perform_library_sync_host_write(
        state,
        &format!("/api/v1/printers/{printer_id}/spools/{spool_id}/usage"),
        &serde_json::json!({
            "grams": input.grams,
            "job_name": trimmed_non_empty(input.job_name.as_deref()),
            "success": input.success.unwrap_or(true),
        }),
        &target,
    )?;

    refresh_library_sync_printer_cache(state, &target);
    refresh_library_sync_spool_cache(state, &target);
    save_library_sync_success(state, &target, "Host print usage recorded.", None)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn accept_library_sync_host_bambu_live_weight_estimate(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncAcceptBambuLiveWeightEstimateInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        accept_library_sync_host_bambu_live_weight_estimate_blocking(&state, input)
    })
    .await
}

pub(crate) fn accept_library_sync_host_bambu_live_weight_estimate_blocking(
    state: &AppState,
    input: LibrarySyncAcceptBambuLiveWeightEstimateInput,
) -> Result<(), String> {
    if input.expected_library_id.trim().is_empty() {
        return Err(crate::app_error::coded_command_error(
            "common.invalid_request",
        ));
    }
    let host_input = library_sync_host_input(&input.base_url, Some(&input.expected_library_id));
    let (_, _, target) = prepare_library_sync_host_write_for_generation(
        state,
        &host_input,
        Some(input.expected_target_generation),
    )?;
    let printer_id = input.printer_id.trim();
    let slot_id = input.slot_id.trim();
    let spool_id = input.spool_id.trim();
    let expected_weight_seen_at = input.expected_weight_seen_at.trim();
    if printer_id.is_empty()
        || slot_id.is_empty()
        || spool_id.is_empty()
        || expected_weight_seen_at.is_empty()
    {
        return Err("Printer id, slot id, spool id and weight timestamp are required.".to_string());
    }
    if input.expected_remaining_grams < 0
        || input.expected_current_grams.is_some_and(|grams| grams < 0)
    {
        return Err("Weight snapshot values must not be negative.".to_string());
    }

    let acknowledgment: serde_json::Value = perform_library_sync_host_write_and_parse(
        state,
        &bambu_live_weight_estimate_accept_path(printer_id, slot_id, spool_id),
        &bambu_live_weight_estimate_accept_payload(
            expected_weight_seen_at,
            input.expected_remaining_grams,
            input.expected_current_grams,
        ),
        &target,
    )?;

    if acknowledgment
        .get("ok")
        .and_then(serde_json::Value::as_bool)
        != Some(true)
    {
        return Err(crate::app_error::coded_command_error("common.internal"));
    }

    refresh_library_sync_printer_cache(state, &target);
    refresh_library_sync_spool_cache(state, &target);
    let _ = save_library_sync_success_without_message(state, &target, None);
    Ok(())
}

fn bambu_live_weight_estimate_accept_path(
    printer_id: &str,
    slot_id: &str,
    spool_id: &str,
) -> String {
    let printer_id = encode_library_sync_path_segment(printer_id);
    let slot_id = encode_library_sync_path_segment(slot_id);
    let spool_id = encode_library_sync_path_segment(spool_id);
    format!(
        "/api/v1/printers/{printer_id}/slots/{slot_id}/spools/{spool_id}/bambu-live-weight-estimate/accept"
    )
}

fn bambu_live_weight_estimate_accept_payload(
    expected_weight_seen_at: &str,
    expected_remaining_grams: i64,
    expected_current_grams: Option<i64>,
) -> serde_json::Value {
    serde_json::json!({
        "expected_weight_seen_at": expected_weight_seen_at,
        "expected_remaining_grams": expected_remaining_grams,
        "expected_current_grams": expected_current_grams,
    })
}

#[tauri::command]
pub(crate) async fn create_library_sync_host_printer(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncCreatePrinterInput,
) -> Result<bool, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || create_library_sync_host_printer_blocking(&state, input))
        .await
}

pub(crate) fn create_library_sync_host_printer_blocking(
    state: &AppState,
    input: LibrarySyncCreatePrinterInput,
) -> Result<bool, String> {
    if (input.onboarding_generation.is_some() || input.expected_target_generation.is_some())
        && trimmed_non_empty(input.expected_library_id.as_deref()).is_none()
    {
        return Err(crate::app_error::coded_command_error(
            "common.invalid_request",
        ));
    }
    let host_input = library_sync_host_input(&input.base_url, input.expected_library_id.as_deref());
    let (_, _, target) = prepare_library_sync_host_write_for_generation(
        state,
        &host_input,
        input
            .onboarding_generation
            .or(input.expected_target_generation),
    )?;

    let id = input.id.trim();
    let model = input.model.trim();
    let name = input.name.trim();
    if id.is_empty() || model.is_empty() || name.is_empty() {
        return Err("Printer id, model and name are required.".to_string());
    }

    let receipt: Result<crate::companion_models::SavePrinterResponse, _> =
        write_library_sync_host_with_receipt(
            state,
            "/api/v1/printers",
            &serde_json::json!({
                "id": id,
                "model": model,
                "name": name,
                "ams_units": input.ams_units,
                "slots_per_ams": input.slots_per_ams,
                "require_existing": input.expected_target_generation.is_some() && input.onboarding_generation.is_none(),
            }),
            &target,
            None,
        );
    let receipt =
        match receipt {
            Ok(receipt) => receipt,
            Err(HostWriteFailure::Unconfirmed(_)) if input.onboarding_generation.is_some() => {
                // The Host may already have committed. Only fresh rows from the original
                // target can confirm this generated identity. Never replay the upsert.
                let request = crate::library_sync_target_guard::with_current_library_sync_target(
                    state,
                    &target,
                    |engine| Ok(engine.begin_printer_request().ok()),
                );
                let Ok(request) = request else {
                    return Ok(false);
                };
                let rows = get_library_sync_host_json_authenticated_for_target::<
                    Vec<PrinterOverviewRow>,
                >(state, "/api/v1/library/printers", &target);
                let Ok(rows) = rows else { return Ok(false) };
                let matches_printer = |row: &PrinterOverviewRow| {
                    row.printer.id == id && row.printer.name == name && row.printer.model == model
                };
                let found = rows.iter().any(matches_printer);
                return Ok(
                    crate::library_sync_target_guard::with_current_library_sync_target(
                        state,
                        &target,
                        |engine| {
                            if let Some(request) = request
                                && let Ok(latest) = engine.finish_printer_request(rows, request)
                            {
                                return Ok(latest.iter().any(matches_printer));
                            }
                            // Local cache failure cannot invalidate direct Host evidence.
                            Ok(found)
                        },
                    )
                    .unwrap_or(false),
                );
            }
            Err(error) => return Err(error.into_message()),
        };
    if !receipt.ok {
        return Err(crate::app_error::coded_command_error("common.internal"));
    }
    if receipt.placements_changed.unwrap_or(true) {
        refresh_library_sync_spool_cache(state, &target);
        crate::library_sync_location_commands::refresh_location_cache_best_effort(state, &target);
    }
    refresh_library_sync_printer_cache(state, &target);
    let _ = save_library_sync_success(state, &target, "Host printer saved.", None);
    Ok(true)
}

#[tauri::command]
pub(crate) async fn update_library_sync_host_master_catalog_entry(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncUpdateMasterCatalogEntryInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        update_library_sync_host_master_catalog_entry_blocking(&state, input)
    })
    .await
}

pub(crate) fn update_library_sync_host_master_catalog_entry_blocking(
    state: &AppState,
    input: LibrarySyncUpdateMasterCatalogEntryInput,
) -> Result<(), String> {
    let host_input = library_sync_host_input(&input.base_url, input.expected_library_id.as_deref());
    let (_, _, target) = prepare_library_sync_host_write_for_generation(
        state,
        &host_input,
        input.expected_target_generation,
    )?;

    let master_id = input.master_id.trim();
    let material = input.material.trim();
    let filament_name = input.filament_name.trim();
    let color_name = input.color_name.trim();
    if master_id.is_empty()
        || material.is_empty()
        || filament_name.is_empty()
        || color_name.is_empty()
    {
        return Err("Master id, material, filament name and color name are required.".to_string());
    }
    let master_id = encode_library_sync_path_segment(master_id);

    let _: serde_json::Value = write_library_sync_host_with_receipt(
        state,
        &format!("/api/v1/catalog/masters/{master_id}/details"),
        &serde_json::json!({
            "material": material,
            "filament_name": filament_name,
            "color_name": color_name,
            "hex_color": trimmed_non_empty(input.hex_color.as_deref()),
            "product_url": trimmed_non_empty(input.product_url.as_deref()),
            "vendor": trimmed_non_empty(input.vendor.as_deref()),
            "default_weight": input.default_weight,
        }),
        &target,
        None,
    )
    .map_err(|failure| match failure {
        HostWriteFailure::Rejected(message) => message,
        HostWriteFailure::Unconfirmed(_) => coded_command_error("catalog.update.unconfirmed"),
    })?;

    let _ = save_library_sync_success(state, &target, "Host catalog entry updated.", None);
    Ok(())
}

#[tauri::command]
pub(crate) async fn refresh_library_sync_host_vendor_catalog(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncRefreshCatalogInput,
) -> Result<CatalogRefreshResult, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        refresh_library_sync_host_vendor_catalog_blocking(&state, input)
    })
    .await
}

fn refresh_library_sync_host_vendor_catalog_blocking(
    state: &AppState,
    input: LibrarySyncRefreshCatalogInput,
) -> Result<CatalogRefreshResult, String> {
    let host_input = library_sync_host_input(&input.base_url, input.expected_library_id.as_deref());
    let (_, _, target) = prepare_library_sync_host_write(state, &host_input)?;

    let vendor = input.vendor.trim();
    if !vendor.eq_ignore_ascii_case("Bambu") && !vendor.eq_ignore_ascii_case("eSUN") {
        return Err("Vendor must be Bambu or eSUN.".to_string());
    }

    let mut material_types: Vec<String> = input
        .material_types
        .unwrap_or_default()
        .into_iter()
        .map(|value| value.trim().to_uppercase())
        .filter(|value| !value.is_empty())
        .collect();
    material_types.sort();
    material_types.dedup();
    if material_types.len() != 1 {
        return Err("Choose exactly one material type for catalog refresh.".to_string());
    }

    let summary = perform_library_sync_host_write_and_parse(
        state,
        "/api/v1/catalog/refresh",
        &serde_json::json!({
            "vendor": vendor,
            "material_types": material_types,
        }),
        &target,
    )?;

    save_library_sync_success(state, &target, "Host catalog refreshed.", None)?;
    Ok(summary)
}

#[tauri::command]
pub(crate) async fn audit_library_sync_host_vendor_catalog(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncAuditCatalogInput,
) -> Result<CatalogSourceAuditResult, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        audit_library_sync_host_vendor_catalog_blocking(&state, input)
    })
    .await
}

fn audit_library_sync_host_vendor_catalog_blocking(
    state: &AppState,
    input: LibrarySyncAuditCatalogInput,
) -> Result<CatalogSourceAuditResult, String> {
    let host_input = library_sync_host_input(&input.base_url, input.expected_library_id.as_deref());
    let (_, health, target) = prepare_library_sync_host_write(state, &host_input)?;
    require_vendor_catalog_discovery_capability(&health.capabilities)?;

    let vendor = input.vendor.trim();
    if !vendor.eq_ignore_ascii_case("Bambu") && !vendor.eq_ignore_ascii_case("eSUN") {
        return Err("Vendor must be Bambu or eSUN.".to_string());
    }

    let summary = perform_library_sync_host_write_and_parse(
        state,
        "/api/v1/catalog/audit",
        &serde_json::json!({ "vendor": vendor }),
        &target,
    )?;
    save_library_sync_success(state, &target, "Host catalog source checked.", None)?;
    Ok(summary)
}

fn require_vendor_catalog_discovery_capability(capabilities: &[String]) -> Result<(), String> {
    if capabilities
        .iter()
        .any(|capability| capability == VENDOR_CATALOG_DISCOVERY_CAPABILITY)
    {
        return Ok(());
    }
    Err(
        "The Host must be updated before it can safely discover vendor catalog materials."
            .to_string(),
    )
}

#[tauri::command]
pub(crate) fn save_library_sync_host_bambu_live_integration(
    _state: tauri::State<'_, AppState>,
    _input: LibrarySyncSaveBambuLiveIntegrationInput,
) -> Result<(), String> {
    Err("Bambu credentials and TLS trust can only be changed on the host desktop.".to_string())
}

#[tauri::command]
pub(crate) fn delete_library_sync_host_bambu_live_integration(
    _state: tauri::State<'_, AppState>,
    _input: LibrarySyncDeleteBambuLiveIntegrationInput,
) -> Result<(), String> {
    Err("Bambu credentials and TLS trust can only be changed on the host desktop.".to_string())
}

#[tauri::command]
pub(crate) async fn delete_library_sync_host_printer(
    state: tauri::State<'_, AppState>,
    input: LibrarySyncDeletePrinterInput,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || delete_library_sync_host_printer_blocking(&state, input))
        .await
}

pub(crate) fn delete_library_sync_host_printer_blocking(
    state: &AppState,
    input: LibrarySyncDeletePrinterInput,
) -> Result<(), String> {
    if input.expected_target_generation.is_some()
        && trimmed_non_empty(input.expected_library_id.as_deref()).is_none()
    {
        return Err(crate::app_error::coded_command_error(
            "common.invalid_request",
        ));
    }
    let host_input = library_sync_host_input(&input.base_url, input.expected_library_id.as_deref());
    let (_, _, target) = prepare_library_sync_host_write_for_generation(
        state,
        &host_input,
        input.expected_target_generation,
    )?;

    let printer_id = input.printer_id.trim();
    if printer_id.is_empty() {
        return Err("Printer id is required.".to_string());
    }
    let printer_id = encode_library_sync_path_segment(printer_id);

    perform_library_sync_host_write(
        state,
        &format!("/api/v1/printers/{printer_id}/delete"),
        &serde_json::json!({}),
        &target,
    )?;

    refresh_library_sync_printer_cache(state, &target);
    refresh_library_sync_spool_cache(state, &target);
    crate::library_sync_location_commands::refresh_location_cache_best_effort(state, &target);
    save_library_sync_success(state, &target, "Host printer deleted.", None)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        bambu_live_weight_estimate_accept_path, bambu_live_weight_estimate_accept_payload,
        require_vendor_catalog_discovery_capability,
    };
    use crate::companion_models::VENDOR_CATALOG_DISCOVERY_CAPABILITY;

    #[test]
    fn accepted_ams_weight_host_request_uses_companion_path_and_optimistic_snapshot_payload() {
        assert_eq!(
            bambu_live_weight_estimate_accept_path("printer_1", "slot_1", "spool_1"),
            "/api/v1/printers/printer_1/slots/slot_1/spools/spool_1/bambu-live-weight-estimate/accept"
        );
        assert_eq!(
            bambu_live_weight_estimate_accept_path("printer/&", "slot ?", "legacy/id#%"),
            "/api/v1/printers/printer%2F%26/slots/slot%20%3F/spools/legacy%2Fid%23%25/bambu-live-weight-estimate/accept"
        );
        assert_eq!(
            bambu_live_weight_estimate_accept_payload("2026-08-12T12:00:00Z", 300, Some(1000),),
            serde_json::json!({
                "expected_weight_seen_at": "2026-08-12T12:00:00Z",
                "expected_remaining_grams": 300,
                "expected_current_grams": 1000,
            })
        );
    }

    #[test]
    fn catalog_discovery_fails_closed_against_legacy_host() {
        assert!(require_vendor_catalog_discovery_capability(&[]).is_err());
        assert!(require_vendor_catalog_discovery_capability(&[
            VENDOR_CATALOG_DISCOVERY_CAPABILITY.to_string()
        ])
        .is_ok());
    }
}
