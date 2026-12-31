import { integratedAmsForUnit } from "../../../src-tauri/companion_browser/printer_ams_catalog.js";
import { isRecentPrinterJobActivity } from "./printer_live_display";
import type { BambuLiveIntegrationSettings, BambuLiveObservedState } from "./tauri_printer_client";

export type PrinterColorConflict = {
  colors: string[];
  ams: number;
  slot: number;
  liveColor?: string;
};

// Only local live cards can carry this projection. Neither JSON from a Host
// nor a cached dashboard snapshot can supply it.
const projected = Symbol("printerColorConflict");
type Evidence = PrinterColorConflict & { liveColorAt?: string };
type Observation = BambuLiveObservedState & { [projected]?: Evidence };

function rgb(value: unknown) {
  return typeof value === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)
    ? value.slice(0, 7).toUpperCase() : undefined;
}

// Match the coordinates decoded by bambu_live_job_details::decode_slot.
function slotCount(ams: number) {
  if (ams >= 0 && ams <= 3) return 4;
  if (ams >= 128 && ams <= 135) return 1;
  return integratedAmsForUnit(ams)?.slots ?? 0;
}

function evidence(config: BambuLiveIntegrationSettings): Evidence | undefined {
  const observed: Observation | null | undefined = config.observed_state;
  if (!config.enabled || config.tls_trust_state !== "TRUSTED" ||
      !observed?.online || !observed.mqtt_connected ||
      !isRecentPrinterJobActivity(observed.last_seen_at) || !isRecentPrinterJobActivity(observed.job_activity_at) ||
      !["RUNNING", "PREPARE", "PREPARING", "SLICING", "PAUSE", "PAUSED"].includes(observed.gcode_state?.trim().toUpperCase() ?? "")) return;
  if (observed[projected]) return observed[projected];

  const job = observed.job_details;
  const plate = job?.print_plate;
  const mapping = job?.tray_mapping;
  // Rust resolves plate_N.gcode to its confirmed archive name for display.
  // The mapping is retained for the execution, even when sent only at start.
  if (!job || !plate || !mapping || !Number.isSafeInteger(job.plate_index) || !job.plate_index || job.plate_index < 1 ||
      job.plate_index !== plate.plate_index || !job.gcode_file || job.gcode_file !== plate.file_name ||
      !Array.isArray(plate.filaments) || plate.filaments.length > 256 || !Array.isArray(mapping.slots) ||
      (mapping.source !== "mapping" && mapping.source !== "ams_mapping")) return;

  const ids = new Set<number>();
  const groups = new Map<string, PrinterColorConflict>();
  for (const filament of plate.filaments) {
    const id = filament?.filament_id;
    if (!Number.isSafeInteger(id) || id < 1 || id > 256 || ids.has(id)) return;
    ids.add(id);
    const color = rgb(filament.color);
    if (!color || !Number.isFinite(filament.used_g) || filament.used_g <= 0) continue;
    const target = mapping.slots[id - 1];
    if (target?.kind !== "ams") continue;
    const { ams_index: unit, tray_index: tray } = target;
    if (unit == null || tray == null || !Number.isSafeInteger(unit) || !Number.isSafeInteger(tray) ||
        tray < 0 || tray >= slotCount(unit)) continue;
    const key = `${unit}/${tray}`;
    const group = groups.get(key) ?? { ams: unit + 1, slot: tray + 1, colors: [] as string[] };
    if (!group.colors.includes(color)) group.colors.push(color);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.colors.length < 2) continue;
    const trays = observed.trays?.filter(tray =>
      tray?.ams_index === group.ams - 1 && tray.tray_index === group.slot - 1);
    const tray = trays?.length === 1 ? trays[0] : null;
    const liveColor = tray?.loaded && rgb(tray.color_hex);
    return liveColor && tray?.last_metadata_seen_at && isRecentPrinterJobActivity(tray.last_metadata_seen_at)
      ? { ...group, liveColor, liveColorAt: tray.last_metadata_seen_at } : group;
  }
}

export function projectPrinterColorConflict(config: BambuLiveIntegrationSettings) {
  const conflict = evidence(config);
  return conflict ? { [projected]: conflict } : {};
}

export function printerColorConflict(config: BambuLiveIntegrationSettings): PrinterColorConflict | undefined {
  const conflict = evidence(config);
  if (!conflict) return;
  const { ams, slot, colors, liveColor, liveColorAt } = conflict;
  return { ams, slot, colors: [...colors], ...(liveColor && isRecentPrinterJobActivity(liveColorAt) && { liveColor }) };
}
