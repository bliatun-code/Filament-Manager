import type { SpoolDataSourceOptions } from "../lib/spool_data_source";
import { loadInventoryRowsForExport } from "../lib/inventory_export_source";
import { buildInventoryExportCsv, buildInventoryExportJson } from "../lib/inventory_export";
import { resolveSettingsInventoryExportSource, type SettingsInventoryExportFormat } from "./settings_backup_model";
import { exportInventoryCsv, exportInventoryJson } from "../lib/tauri_client";

export async function settingsInventoryExportContent(format: SettingsInventoryExportFormat, options: SpoolDataSourceOptions) {
  if (resolveSettingsInventoryExportSource(options.clientReadOnly) === "localCommand") {
    if (!options.clientLibraryId || options.clientTargetGeneration == null) {
      throw new Error("Library details are missing for inventory export.");
    }
    const review = { library_id: options.clientLibraryId, target_generation: options.clientTargetGeneration };
    const payload = format === "csv" ? await exportInventoryCsv(review) : await exportInventoryJson(review);
    return payload.content;
  }
  const rows = await loadInventoryRowsForExport(options);
  return format === "csv" ? buildInventoryExportCsv(rows) : buildInventoryExportJson(rows);
}
