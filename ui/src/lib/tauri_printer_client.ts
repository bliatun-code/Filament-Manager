import type { SpoolWithMasterRow } from "./tauri_inventory_client";
import { invoke } from "./tauri_invoke";

export type PrinterRow = {
  id: string;
  model: string;
  name: string;
  created_at: string;
  updated_at: string;
};

export type PrinterUsageRow = {
  total_jobs: number;
  successful_jobs: number;
  failed_jobs: number;
  total_used_g: number;
  last_job_at?: string | null;
};

export type PrinterAmsSlotRow = {
  slot_id: string;
  ams_id: string;
  slot_index: number;
  spool_id?: string | null;
  assigned_spool_details?: {
    master_id: string;
    vendor: string;
    default_weight: number;
    initial_weight_g: number | null;
    spool_tare_weight_g: number | null;
    low_stock_threshold_g: number;
  } | null;
  spool_status?: string | null;
  spool_ownership_type?: string | null;
  spool_owner_name?: string | null;
  spool_remaining_g?: number | null;
  spool_rfid_tag?: string | null;
  spool_material?: string | null;
  spool_filament_name?: string | null;
  spool_color_name?: string | null;
  spool_hex_color?: string | null;
  rfid_override_tray_uuid?: string | null;
  rfid_override_color_hex?: string | null;
  live_cache_cleared_at?: string | null;
  live_loaded?: boolean | null;
  live_observed_rfid_tag?: string | null;
  live_tray_uuid?: string | null;
  live_chip_id?: string | null;
  live_tray_info_idx?: string | null;
  live_tray_id_name?: string | null;
  live_nozzle_temp_min_c?: number | null;
  live_nozzle_temp_max_c?: number | null;
  live_filament_type?: string | null;
  live_filament_name?: string | null;
  live_color_hex?: string | null;
  live_tray_weight_g?: number | null;
  live_remaining_percent?: number | null;
  live_remaining_grams?: number | null;
  live_weight_seen_at?: string | null;
  live_weight_is_direct?: boolean;
  live_weight_review_samples?: number | null;
  live_can_unload_without_weighing?: boolean | null;
  live_last_identity_seen_at?: string | null;
  live_last_metadata_seen_at?: string | null;
  live_match_status?: string | null;
  live_match_note?: string | null;
  live_matched_inventory_spool_id?: string | null;
  live_matched_inventory_mode?: string | null;
  live_candidate_spool_ids?: string[];
  live_can_correct_estimated_assignment?: boolean;
  live_is_active?: boolean | null;
  live_progress_percent?: number | null;
  live_remaining_minutes?: number | null;
  live_nozzle_temp_c?: number | null;
  live_bed_temp_c?: number | null;
  live_ams_humidity_index?: number | null;
  live_ams_humidity_percent?: number | null;
  live_ams_temperature_c?: number | null;
  live_print_tool?: import("../../../src-tauri/companion_browser/printer_print_tool.js").PrintTool | null;
  live_printer_last_seen_at?: string | null;
  live_mqtt_connected?: boolean | null;
  live_ams_exist_bits?: string | null;
  live_ams_read_done_bits?: string | null;
  live_ams_bambu_bits?: string | null;
};

export type PrinterOverviewRow = {
  printer: PrinterRow;
  usage: PrinterUsageRow;
  slots: PrinterAmsSlotRow[];
};

export type BambuLiveObservedTray = {
  ams_index?: number | null;
  tray_index: number;
  loaded: boolean;
  filament_type?: string | null;
  filament_name?: string | null;
  color_hex?: string | null;
  tray_weight_g?: number | null;
  remaining_percent?: number | null;
  remaining_grams?: number | null;
  last_weight_seen_at?: string | null;
  observed_rfid_tag?: string | null;
  tray_uuid?: string | null;
  chip_id?: string | null;
  tray_info_idx?: string | null;
  tray_id_name?: string | null;
  nozzle_temp_min_c?: number | null;
  nozzle_temp_max_c?: number | null;
  last_identity_seen_at?: string | null;
  last_metadata_seen_at?: string | null;
  last_empty_seen_at?: string | null;
  empty_observation_count?: number | null;
  candidate_spool_ids?: string[];
  matched_inventory_spool_id?: string | null;
  matched_inventory_mode?: string | null;
  match_status?: string | null;
  match_note?: string | null;
};

export type BambuLiveJobDetails = {
  planned_weight_g?: number | null;
  print_plate?: {
    weight_g?: number;
    plate_index?: number;
    file_name?: string;
    content_sha256?: string;
    prediction_seconds?: number | null;
    objects?: { name: string | null }[];
    filaments?: {
      filament_id: number;
      used_g: number;
      color: string | null;
      material?: string | null;
      profile_id?: string | null;
    }[];
  } | null;
  tray_mapping?: {
    source: "mapping" | "ams_mapping";
    observed_at?: string | null;
    slots: {
      kind: "ams" | "external" | "unused" | "unknown";
      ams_index: number | null;
      tray_index: number | null;
    }[];
  } | null;
  gcode_file?: string | null;
  plate_index?: number | null;
  current_layer?: number | null;
  total_layers?: number | null;
};

export type BambuLiveObservedState = {
  online: boolean;
  last_seen_at?: string | null;
  mqtt_connected: boolean;
  job_activity_at?: string | null;
  progress_percent?: number | null;
  remaining_minutes?: number | null;
  prepare_percent?: number | null;
  print_stage?: number | null;
  print_error_code?: number | null;
  job_state_code?: number | null;
  gcode_state?: string | null;
  print_type?: string | null;
  subtask_id?: string | null;
  subtask_name?: string | null;
  job_details?: BambuLiveJobDetails | null;
  active_ams_index?: number | null;
  active_tray_index?: number | null;
  nozzle_temp_c?: number | null;
  bed_temp_c?: number | null;
  ams_humidity_index?: number | null;
  ams_humidity_percent?: number | null;
  ams_temperature_c?: number | null;
  ams_reading_bits?: string | null;
  ams_exist_bits?: string | null;
  ams_read_done_bits?: string | null;
  ams_bambu_bits?: string | null;
  ams_status_code?: number | null;
  ams_status_main?: number | null;
  ams_status_sub?: number | null;
  raw_status_note?: string | null;
  raw_payload_json?: unknown;
  trays: BambuLiveObservedTray[];
};

export type BambuAccessCodeAction = "KEEP" | "REPLACE" | "CLEAR";
export type BambuTlsTrustState = "UNPAIRED" | "TRUSTED" | "CHANGED";
export type BambuTlsTrustAction = "KEEP" | "TRUST_CURRENT" | "CLEAR";

export type BambuLiveIntegrationSettings = {
  enabled: boolean;
  media_enabled?: boolean;
  media_available?: boolean;
  media_identity?: { connection: string; started?: string | null; task?: string | null; archive?: string | null };
  host?: string | null;
  access_code_configured?: boolean;
  printer_serial?: string | null;
  tls_trust_state?: BambuTlsTrustState;
  tls_certificate_fingerprint?: string | null;
  tls_spki_fingerprint?: string | null;
  last_error?: string | null;
  observed_state?: BambuLiveObservedState | null;
};

export type BambuLiveIntegrationEntry = {
  printer_id: string;
  config: BambuLiveIntegrationSettings;
};

export type ProjectRun = {
  filaments?: string[];
  colors?: string[];
  seconds?: number | null;
  estimated?: boolean | null;
  cost?: Record<string, number> | null;
  id: string;
  name: string | null;
  file: string | null;
  plate: number | null;
  // Local history repairs only carry a digest if the live execution was
  // independently verified during recovery.
  history_only?: true;
  plate_digest?: string;
  // Local only. A failed single-feeder settlement cannot prove a successful print.
  failed_plate_digest?: string;
  // Only from the local execution archive. A model can have many plate digests.
  model_key?: string;
  preview_key?: string;
  standard_cost?: Record<string, number>;
  started?: string;
  finished: string;
  archived_plate?: boolean;
  recovery_layers?: number;
  planned_grams?: number | null;
  grams: number | null;
  success: boolean;
};

export type ActiveProjectRun = Pick<ProjectRun, "id" | "name" | "file" | "plate"> & {
  started: string; seen: string; artwork_digest?: string; has_design?: boolean;
};
export type ClosedProjectRun = Pick<ProjectRun, "id" | "finished" | "success">;

export type PrinterSettingsSnapshot = {
  active_project_run?: ActiveProjectRun | null;
  closed_project_runs?: ClosedProjectRun[];
  project_runs?: ProjectRun[];
  active_printer_id?: string | null;
  printers: PrinterRow[];
  printer_models: string[];
  bambu_live_integrations: BambuLiveIntegrationEntry[];
};

export type CreatePrinterInput = {
  id: string;
  model: string;
  name: string;
  ams_units?: number | null;
  slots_per_ams?: number | null;
};

export type SaveBambuLiveIntegrationInput = {
  printer_id: string;
  enabled: boolean;
  media_enabled?: boolean;
  host?: string | null;
  access_code_action: BambuAccessCodeAction;
  access_code?: string | null;
  printer_serial?: string | null;
  tls_trust_action: BambuTlsTrustAction;
  expected_tls_certificate_sha256?: string | null;
  expected_tls_spki_sha256?: string | null;
};

export type InspectBambuLiveTlsIdentityInput = {
  host: string;
  printer_serial: string;
};

export type BambuLiveTlsIdentityInspection = {
  certificate_sha256: string;
  spki_sha256: string;
};

export type BambuPrinterDiscoveryCandidate = {
  host: string;
  printer_serial: string;
  model?: string | null;
  name?: string | null;
};

export type RecoverBambuLiveHostInput = {
  printer_id: string;
  host: string;
};

export type BambuLiveHostRecovery = {
  host: string;
  printer_serial: string;
  certificate_sha256: string;
  spki_sha256: string;
};

export type AssignPrinterSlotInput = {
  printer_id: string;
  slot_id: string;
  spool_id?: string | null;
  rfid_override_tray_uuid?: string | null;
  rfid_override_color_hex?: string | null;
  clear_live_cache_before_next_refresh?: boolean | null;
};

export type PrinterSlotOperationInput = {
  printer_id: string;
  slot_id: string;
  expected_current_spool_id: string | null;
  target_spool_id: string | null;
  outgoing_measured_total_g: number | null;
  incoming_measured_total_g: number | null;
};

export type RecordPrintUsageInput = {
  printer_id: string;
  spool_id: string;
  grams: number;
  job_name?: string | null;
  success?: boolean | null;
};

export type AcceptBambuLiveWeightEstimateInput = {
  printer_id: string;
  slot_id: string;
  spool_id: string;
  expected_weight_seen_at: string;
  expected_remaining_grams: number;
  expected_current_grams: number | null;
};

export async function getPrinterSettings(historyPrinter?: string) {
  return invoke<PrinterSettingsSnapshot>("get_printer_settings", historyPrinter ? { historyPrinter } : undefined);
}

export type PrinterPickerPage = {
  rows: SpoolWithMasterRow[];
  total: number;
  current_match: string | null;
  revisions: [number, number, number];
};

export type PrinterPickerQuery = {
  candidate_spool_ids?: string[];
  slot_id: string;
  search: string;
  offset: number;
};

type PrinterPickerPlacements = {
  slots: Record<string, string>;
  unassigned: string;
  loaned_to: string;
  ext: string;
  slot: string;
  channel: string;
  toolhead: string;
};

export function getPrinterPickerPage(
  query: PrinterPickerQuery & { locale: string; placements?: PrinterPickerPlacements },
  target: { base_url: string | null; expected_library_id: string; target_generation: number },
) {
  return invoke<PrinterPickerPage | null>("get_printer_picker_page", { query, target });
}

export async function listPrinterOverview() {
  return invoke<PrinterOverviewRow[]>("list_printer_overview");
}

export async function acceptBambuLiveWeightEstimate(
  input: AcceptBambuLiveWeightEstimateInput, expectedLibraryId: string, expectedTargetGeneration: number,
) {
  return invoke<void>("accept_bambu_live_weight_estimate", { input, expectedLibraryId, expectedTargetGeneration });
}

export async function acceptLibrarySyncHostBambuLiveWeightEstimate(
  baseUrl: string,
  expectedLibraryId: string,
  input: AcceptBambuLiveWeightEstimateInput,
  expectedTargetGeneration: number,
) {
  return invoke<void>("accept_library_sync_host_bambu_live_weight_estimate", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId,
      expected_target_generation: expectedTargetGeneration,
      ...input,
    },
  });
}

export async function createPrinter(input: CreatePrinterInput, review?: LocalPrinterReview) {
  return invoke<void>("create_printer", { input, review });
}

export async function saveBambuLiveIntegration(input: SaveBambuLiveIntegrationInput, review?: LocalPrinterReview) {
  return invoke<void>("save_bambu_live_integration", { input, review });
}

export async function inspectBambuLiveTlsIdentity(
  input: InspectBambuLiveTlsIdentityInput,
) {
  return invoke<BambuLiveTlsIdentityInspection>(
    "inspect_bambu_live_tls_identity",
    { input },
  );
}

export async function discoverBambuLivePrinters(interfaceAddress: string) {
  return invoke<BambuPrinterDiscoveryCandidate[]>("discover_bambu_live_printers", {
    input: { interface_address: interfaceAddress },
  });
}

export async function recoverBambuLiveHost(input: RecoverBambuLiveHostInput, review: LocalPrinterReview) {
  return invoke<BambuLiveHostRecovery>("recover_bambu_live_host", { input, review });
}

export async function saveLibrarySyncHostBambuLiveIntegration(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  input: SaveBambuLiveIntegrationInput,
) {
  return invoke<void>("save_library_sync_host_bambu_live_integration", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      printer_id: input.printer_id,
      enabled: input.enabled,
      host: input.host ?? null,
      access_code_action: input.access_code_action,
      access_code: input.access_code ?? null,
      printer_serial: input.printer_serial ?? null,
      tls_trust_action: input.tls_trust_action,
      expected_tls_certificate_sha256:
        input.expected_tls_certificate_sha256 ?? null,
      expected_tls_spki_sha256: input.expected_tls_spki_sha256 ?? null,
    },
  });
}

export async function deleteBambuLiveIntegration(printerId: string) {
  return invoke<void>("delete_bambu_live_integration", {
    printerId,
    printer_id: printerId,
  });
}

export async function deleteLibrarySyncHostBambuLiveIntegration(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  printerId: string,
) {
  return invoke<void>("delete_library_sync_host_bambu_live_integration", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      printer_id: printerId,
    },
  });
}

export async function createLibrarySyncHostPrinter(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  input: CreatePrinterInput,
  review?: { onboarding_generation: number } | { expected_target_generation: number },
) {
  return invoke<boolean>("create_library_sync_host_printer", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      ...review,
      ...input,
      ams_units: input.ams_units ?? null,
      slots_per_ams: input.slots_per_ams ?? null,
    },
  });
}

type LocalPrinterReview = { library_id: string; target_generation: number };

export async function deletePrinter(printerId: string, review?: LocalPrinterReview) {
  return invoke<void>("delete_printer", {
    review,
    printerId,
    printer_id: printerId,
  });
}

export async function deleteLibrarySyncHostPrinter(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  printerId: string,
  expectedTargetGeneration?: number,
) {
  return invoke<void>("delete_library_sync_host_printer", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      printer_id: printerId,
      expected_target_generation: expectedTargetGeneration,
    },
  });
}

export async function assignPrinterSlot(input: AssignPrinterSlotInput) {
  return invoke<void>("assign_printer_slot", { input });
}

export async function operatePrinterSlot(input: PrinterSlotOperationInput, expectedLibraryId: string, expectedTargetGeneration: number) {
  return invoke<void>("operate_printer_slot", { input, expectedLibraryId, expectedTargetGeneration });
}

export async function operateLibrarySyncHostPrinterSlot(
  baseUrl: string,
  expectedLibraryId: string,
  expectedTargetGeneration: number,
  operation: PrinterSlotOperationInput,
) {
  return invoke<void>("operate_library_sync_host_printer_slot", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId,
      expected_target_generation: expectedTargetGeneration,
      operation,
    },
  });
}

export async function assignLibrarySyncHostPrinterSlot(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  input: AssignPrinterSlotInput,
  expectedTargetGeneration?: number,
) {
  return invoke<void>("assign_library_sync_host_printer_slot", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      ...(expectedTargetGeneration === undefined ? {} : { expected_target_generation: expectedTargetGeneration }),
      printer_id: input.printer_id,
      slot_id: input.slot_id,
      spool_id: input.spool_id ?? null,
      rfid_override_tray_uuid: input.rfid_override_tray_uuid ?? null,
      rfid_override_color_hex: input.rfid_override_color_hex ?? null,
      clear_live_cache_before_next_refresh: input.clear_live_cache_before_next_refresh ?? false,
    },
  });
}

export async function recordPrintUsage(input: RecordPrintUsageInput) {
  return invoke<void>("record_print_usage", { input });
}

export async function recordLibrarySyncHostPrintUsage(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  input: RecordPrintUsageInput,
) {
  return invoke<void>("record_library_sync_host_print_usage", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      printer_id: input.printer_id,
      spool_id: input.spool_id,
      grams: input.grams,
      job_name: input.job_name ?? null,
      success: input.success,
    },
  });
}
