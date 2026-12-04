import type { BambuLiveJobDetails } from "./tauri_printer_client";

function reportedInteger(value: unknown, minimum: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum ? value : null;
}

/** Whitelist the public job fields before caching or displaying Host observations. */
export function normalizePrinterJobDetails(details?: BambuLiveJobDetails | null) {
  if (!details) return null;
  const rawFile = typeof details.gcode_file === "string" ? details.gcode_file.trim() : "";
  const basename = rawFile.includes("://") ? "" : rawFile.split(/[?#]/, 1)[0].split(/[\\/]/).pop()?.trim();
  const file = basename && basename !== "." && basename !== ".." ? basename : null;
  const plate = reportedInteger(details.plate_index ?? details.print_plate?.plate_index, 1);
  const grams = details.planned_weight_g ?? details.print_plate?.weight_g;
  const knownWeight = typeof grams === "number" && Number.isFinite(grams) && grams >= 0;
  let current = reportedInteger(details.current_layer, 0);
  let total = reportedInteger(details.total_layers, 1);
  if (current !== null && total !== null && current > total) {
    current = null;
    total = null;
  }
  return file || plate !== null || current !== null || total !== null || knownWeight
    ? { gcode_file: file, plate_index: plate, current_layer: current, total_layers: total, ...(knownWeight && { planned_weight_g: grams }) }
    : null;
}
