import { comparePlate, stem } from "./inventory_project_match";
import { integratedAmsForModel } from "./printer_profiles";
import { projectMaterialType } from "./project_filament";
import { calibrationTask } from "./project_history_identity";
import { unslicedStudioModel, validEstimateProfile, validEstimateTotal, validEstimateWeight, validPrinterSupport,
  withoutPrinterEstimates, type PrinterEstimate } from "./project_printer_estimates";
import type { ActiveProjectRun, BambuLiveJobDetails, BambuLiveObservedState } from "./tauri_printer_client";
import type { SelectedProject } from "./tauri_project_client";

type Color = { id: number; color: string; material: string };
export type PrinterProof = { file: string; estimate: PrinterEstimate };

const hash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const rgb = (value: unknown) => typeof value === "string" && /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(value)
  ? value.slice(0, 7).toUpperCase() : undefined;
const filename = (value: unknown) => typeof value === "string" ? value.normalize("NFC").toLowerCase() : undefined;

export type RunningSlice = {
  id: string; started: string; plate: NonNullable<BambuLiveJobDetails["print_plate"]>;
};

// An MQTT update can omit the immutable archive. Only the same open
// execution, independently identified by the local ledger, can reuse it.
// Never carry a mapping, a tray or the previous decision about a match.
export function runningSlice(run?: ActiveProjectRun | null, observed?: BambuLiveObservedState | null, prior?: RunningSlice) {
  const job = observed?.job_details;
  const previous = prior?.id === run?.id && prior?.started === run?.started ? prior?.plate : undefined;
  const plate = job?.print_plate ?? previous;
  const fresh = (at?: string | null) => Math.abs(Date.now() - Date.parse(at ?? "")) < 90000;
  const paused = /^PAUSED?$/i.test(observed?.gcode_state?.trim() ?? "");
  if (!run?.id || !run.started || !job || !plate || !hash(run.artwork_digest) || run.artwork_digest !== plate.content_sha256 ||
      !observed?.online || !observed.mqtt_connected || (observed.gcode_state !== "RUNNING" && !paused) ||
      !fresh(run.seen) || !(Date.parse(run.started) <= Date.parse(run.seen)) ||
      run.plate !== job.plate_index || run.plate !== plate.plate_index || run.name !== observed.subtask_name ||
      !plate.file_name || job.gcode_file !== plate.file_name || (run.file && run.file !== job.gcode_file &&
        run.file !== "plate_" + run.plate + ".gcode") || (!job.print_plate && job.planned_weight_g !== plate.weight_g)) return;
  // A pause may corroborate an existing session, never start one. Require
  // fresh job activity as well as the same archive in the local ledger.
  if (paused && (previous?.content_sha256 !== run.artwork_digest || !run.name || stem(run.name) !== stem(plate.file_name) ||
      !fresh(observed.last_seen_at) || !fresh(observed.job_activity_at) ||
      (job.planned_weight_g != null && job.planned_weight_g !== plate.weight_g))) return;
  return { id: run.id, started: run.started, plate };
}

// Keep the slicer's filament IDs independent of XML order.
function readPlate(plate: BambuLiveJobDetails["print_plate"]) {
  if (!plate || !positive(plate.plate_index) || !hash(plate.content_sha256) || !validEstimateWeight(plate.weight_g) ||
      !positive(plate.prediction_seconds) || !Array.isArray(plate.objects) || !plate.objects.length ||
      !Array.isArray(plate.filaments) || !plate.filaments.length || plate.filaments.length > 256) return;
  const lines = new Map<number, Color & { grams: number; profileId: string }>();
  let sum = 0;
  for (const item of plate.filaments) {
    const id = item?.filament_id;
    if (!positive(id) || id > 256 || lines.has(id) || !validEstimateWeight(item.used_g)) return;
    const color = rgb(item.color);
    const material = projectMaterialType({ material: item.material ?? null, profileId: item.profile_id });
    if (!color || !material) return;
    sum += Math.round(item.used_g * 1000);
    const profileId = typeof item.profile_id === "string" ? item.profile_id.trim().toUpperCase() : "";
    lines.set(id, { id, grams: item.used_g, color, material, profileId });
  }
  if (!validEstimateTotal(sum, plate.weight_g, lines.size)) return;
  return { digest: plate.content_sha256, index: plate.plate_index, seconds: plate.prediction_seconds,
    grams: plate.weight_g, parts: plate.objects.length, lines: [...lines.values()].sort((a, b) => a.id - b.id) };
}

function mappedColors(observed: BambuLiveObservedState, profile: string, colors: Color[]) {
  const mapping = observed.job_details?.tray_mapping;
  if (!mapping) return colors.length === 1;
  if (!Array.isArray(mapping.slots) || !Array.isArray(observed.trays) ||
      (mapping.source !== "mapping" && mapping.source !== "ams_mapping")) return false;
  const rack = integratedAmsForModel(profile);
  return colors.every(({ id, color, material }) => {
    const slot = mapping.slots[id - 1];
    if (slot?.kind !== "ams") return false;
    const { ams_index: unit, tray_index: index } = slot;
    if (unit == null || index == null || !Number.isSafeInteger(unit) || !Number.isSafeInteger(index)) return false;
    const capacity = unit === rack?.unit_id ? rack.slots : unit >= 0 && unit <= 3 ? 4 : unit >= 128 && unit <= 135 ? 1 : 0;
    if (index < 0 || index >= capacity) return false;
    const trays = observed.trays.filter(t => t?.ams_index === unit && t.tray_index === index);
    const tray = trays[0];
    // One physical slot cannot satisfy two different palette colors.
    return trays.length === 1 && tray.loaded === true && rgb(tray.color_hex) === color &&
      projectMaterialType({ material: tray.filament_type ?? null, profileId: tray.tray_info_idx }) === material;
  });
}

// Called only for a fresh, trusted local observation. The model digest and
// slicer archive digest identify different files, even for the same design.
function confirmedSlice(project: SelectedProject, plate: number, printerModel: string,
  observed: BambuLiveObservedState) {
  project = withoutPrinterEstimates(project);
  const model = unslicedStudioModel(project);
  const job = observed.job_details;
  const file = job?.print_plate?.file_name;
  if (!model || !positive(plate) || !job || job.plate_index !== plate ||
      !validEstimateProfile(printerModel) || !file || typeof observed.subtask_name !== "string" ||
      observed.gcode_state?.trim().toUpperCase() !== "RUNNING") return;
  // An inner G-code member can corroborate the plate number only. Always
  // require both the confirmed archive and the printer's task name.
  const name = stem(project.filename);
  const task = stem(observed.subtask_name);
  if (!/^[\p{L}\p{N} _-]+ - cs-[a-f0-9]{12}$/u.test(name) || calibrationTask(name.replace(/ - cs-[a-f0-9]{12}$/, "")) ||
      filename(file) !== task + ".gcode.3mf" ||
      comparePlate(project)({ name: task, file, plate }, task !== name)?.kind !== "match" ||
      (job.gcode_file !== "plate_" + plate + ".gcode" && filename(job.gcode_file) !== filename(file))) return;
  const matches = project.plates.filter(p => p?.index === plate);
  const base = matches[0];
  const data = readPlate(job.print_plate);
  if (matches.length !== 1 || !data || data.index !== plate || base.parts !== data.parts ||
      !hash(base.exportKey) || !Array.isArray(base.materials) || !base.materials.length || data.lines.length > base.materials.length + 1 ||
      (job.planned_weight_g != null && (!validEstimateWeight(job.planned_weight_g) ||
        Math.round(data.grams * 100) !== Math.round(job.planned_weight_g * 100))) ||
      (job.total_layers != null && !positive(job.total_layers))) return;
  const expected = new Map(base.materials.map(m => [m?.id, m]));
  if (expected.size !== base.materials.length) return;
  const materials: PrinterEstimate["materials"] = [];
  for (const { id, grams, material, color, profileId } of data.lines) {
    const original = expected.get(id);
    if (original) {
      if (rgb(original.color) !== color || projectMaterialType(original) !== material) return;
      expected.delete(id);
      materials.push({ id, grams });
    } else {
      const support = { material, color, profileId };
      if (!validPrinterSupport(support)) return;
      materials.push({ id, grams, support });
    }
  }
  if (expected.size) return;
  return { file, lines: data.lines,
    estimate: { model, exportKey: base.exportKey, index: plate, digest: data.digest, profile: printerModel,
      grams: data.grams, seconds: data.seconds, ...(job.total_layers && { layers: job.total_layers }),
      materials } };
}

export function printerProof(project: SelectedProject, plate: number, printerModel: string,
  observed: BambuLiveObservedState): PrinterProof | undefined {
  const slice = confirmedSlice(project, plate, printerModel, observed);
  if (slice && mappedColors(observed, printerModel, slice.lines)) return { file: slice.file, estimate: slice.estimate };
}

// This observation is only for recording waste. It must never stand in for
// a palette match, become a saved estimate, or count as a successful copy.
export type FailedPrinterProof = { id: string; started: string; color: string; slice: PrinterProof };

export function failedPrinterProof(project: SelectedProject, plate: number, printerModel: string,
  observed: BambuLiveObservedState, running: RunningSlice): FailedPrinterProof | undefined {
  const mapping = observed.job_details?.tray_mapping;
  const unit = observed.active_ams_index;
  const tray = observed.active_tray_index;
  if (!Array.isArray(mapping?.slots) || !Array.isArray(observed.trays) || unit == null || tray == null ||
      !running.id.trim() || !(Date.parse(running.started) <= Date.parse(observed.job_activity_at ?? ""))) return;
  const slice = confirmedSlice(project, plate, printerModel, observed);
  if (!slice || running.plate.content_sha256 !== slice.estimate.digest || running.plate.plate_index !== plate ||
      running.plate.file_name !== slice.file || !slice.lines.every(({ id }) => {
        const slot = mapping.slots[id - 1];
        return slot?.kind === "ams" && slot.ams_index === unit && slot.tray_index === tray;
      })) return;
  const actual = observed.trays.find(t => t?.ams_index === unit && t.tray_index === tray);
  const color = rgb(actual?.color_hex);
  if (!color || !(Math.abs(Date.now() - Date.parse(actual?.last_metadata_seen_at ?? "")) < 90000) ||
      !mappedColors(observed, printerModel, slice.lines.map(line => ({ ...line, color })))) return;
  return { id: running.id, started: running.started, color, slice: { file: slice.file, estimate: slice.estimate } };
}
