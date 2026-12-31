import type { DashboardStockPreviewRow } from "./tauri_library_sync_client";
import { isSpoolLowStock, resolveSpoolStockGrams } from "./inventory_domain";
import { resolveSpoolLowStockThreshold } from "./low_stock_policy";
import { normalizePrinterJobDetails } from "./printer_job_details";
import { projectPrinterColorConflict } from "./printer_color_conflict";
import type { NormalizedSpoolWithMasterRow } from "./spool_row_normalization";
import type { BambuLiveIntegrationEntry } from "./tauri_client";

export type { DashboardStockPreviewRow } from "./tauri_library_sync_client";

export function buildDashboardLowStockPreview(
  rows: NormalizedSpoolWithMasterRow[],
): DashboardStockPreviewRow[] {
  return rows.flatMap((row) => {
    const remainingG = resolveSpoolStockGrams({
      status: row.spool.normalized_status,
      remainingGrams: row.spool.remaining_g,
      currentWeightGrams: row.spool.current_weight_g,
      initialWeightGrams: row.spool.initial_weight_g,
    });
    if (remainingG === null || !isSpoolLowStock(
      { status: row.spool.normalized_status, remainingGrams: remainingG },
      resolveSpoolLowStockThreshold(row).thresholdGrams,
    )) return [];
    return [{
      spoolId: row.spool.id,
      vendor: row.master.vendor,
      material: row.master.material,
      filamentName: row.master.filament_name,
      colorName: row.master.color_name,
      hexColor: row.master.hex_color ?? null,
      remainingG,
      locationLabel: row.location_name?.trim() || null,
    }];
  }).sort((left, right) => left.remainingG - right.remainingG || (left.spoolId < right.spoolId ? -1 : left.spoolId > right.spoolId ? 1 : 0))
    .slice(0, 4);
}

/** Keep only the fields needed by the compact read-only live-status cards. */
export function sanitizeDashboardBambuLiveIntegrations(
  entries: BambuLiveIntegrationEntry[],
  source: "local-live" | "snapshot" = "snapshot",
): BambuLiveIntegrationEntry[] {
  return entries.map(({ printer_id, config }) => {
    const observed = config.observed_state;
    return {
      printer_id,
      config: {
        enabled: config.enabled,
        media_available: config.media_available === true,
        ...(config.media_available && config.media_identity && { media_identity: {
          connection: config.media_identity.connection,
          started: config.media_identity.started,
          task: config.media_identity.task,
          archive: config.media_identity.archive,
        } }),
        tls_trust_state: config.tls_trust_state,
        observed_state: observed ? {
          online: observed.online,
          mqtt_connected: observed.mqtt_connected,
          last_seen_at: observed.last_seen_at,
          job_activity_at: observed.job_activity_at,
          gcode_state: observed.gcode_state,
          print_type: observed.print_type,
          progress_percent: observed.progress_percent,
          remaining_minutes: observed.remaining_minutes,
          subtask_name: observed.subtask_name,
          job_details: normalizePrinterJobDetails(observed.job_details),
          ...(source === "local-live" && projectPrinterColorConflict(config)),
          nozzle_temp_c: observed.nozzle_temp_c,
          bed_temp_c: observed.bed_temp_c,
          ams_temperature_c: observed.ams_temperature_c,
          ams_humidity_index: observed.ams_humidity_index,
          ams_humidity_percent: observed.ams_humidity_percent,
          trays: [],
        } : null,
      },
    };
  });
}
