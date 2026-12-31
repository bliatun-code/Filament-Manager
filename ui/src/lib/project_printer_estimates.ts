import { printCount, readJournal } from "./inventory_plate_plan";
import type { LocalPreferenceStorage } from "./local_preference_storage";
import { listSupportedPrinterModels } from "./printer_profiles";
import { projectMaterialType } from "./project_filament";
import { checkedCurrentRound, journalKey } from "./project_rounds";
import { isStudioCopy, type SelectedProject } from "./tauri_project_client";

type Plate = SelectedProject["plates"][number];
type Support = { color: string; material: string; profileId: string };
export type PrinterEstimate = {
  model: string; exportKey: string; index: number; digest: string; profile: string;
  grams: number; seconds: number; layers?: number; materials: { id: number; grams: number; support?: Support }[];
};
const profiles = new Set(listSupportedPrinterModels().filter(name => name.startsWith("Bambu Lab ")));
const hash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

export function validEstimateProfile(value: string) {
  return profiles.has(value);
}

export function validEstimateWeight(n: unknown): n is number {
  return typeof n === "number" && n > 0 && n <= 1_000_000 && Math.round(n * 100) > 0;
}

// Each line and the total are rounded independently to a centigram.
export function validEstimateTotal(milligrams: number, totalGrams: number, count: number) {
  return Math.abs(milligrams - Math.round(totalGrams * 1000)) <= 5 * (count + 1);
}

// The model only lists painted parts. A slice may add a dedicated support
// preset, even when it has the same white swatch as a model filament.
export function validPrinterSupport(value: Support) {
  return !!value && (value.profileId === "GFS02" || value.profileId === "GFS05") &&
    typeof value.color === "string" && /^#[0-9A-F]{6}$/.test(value.color) &&
    value.material === projectMaterialType({ material: "PLA", profileId: value.profileId });
}

// A damaged optional estimate must not discard a valid production record.
function estimatedPlate(plate: Plate, model: string, estimate: PrinterEstimate): Plate | undefined {
  if (estimate.model !== model || !hash(estimate.digest) || !validEstimateProfile(estimate.profile) ||
      !hash(plate.exportKey) || plate.exportKey !== estimate.exportKey || plate.index !== estimate.index ||
      !validEstimateWeight(estimate.grams) || !positive(estimate.seconds) ||
      (estimate.layers !== undefined && !positive(estimate.layers)) ||
      !plate.materials.length || !Array.isArray(estimate.materials) || estimate.materials.length > 256) return;
  const weights = new Map<number, number>();
  let extra: Plate["materials"][number] | undefined;
  let total = 0;
  for (const line of estimate.materials) {
    if (!line) return;
    const { id, grams, support } = line;
    if (!positive(id) || id > 256 || weights.has(id) || id === extra?.id || !validEstimateWeight(grams)) return;
    if (support !== undefined) {
      if (extra || !validPrinterSupport(support)) return;
      extra = { id, grams, color: support.color, material: support.material, profileId: support.profileId };
    } else weights.set(id, grams);
    total += Math.round(grams * 1000);
  }
  if (weights.size !== plate.materials.length || !validEstimateTotal(total, estimate.grams, estimate.materials.length)) return;
  const materials: Plate["materials"] = [];
  for (const material of plate.materials) {
    const grams = weights.get(material.id);
    if (grams === undefined) return;
    weights.delete(material.id);
    materials.push({ ...material, grams });
  }
  if (extra) materials.push(extra);
  return { ...plate, grams: estimate.grams, seconds: estimate.seconds, layers: estimate.layers ?? null, materials };
}

// The view can be passed back to the editor, re-read after Undo, or archived.
// Keep the untouched model available without serializing a second source of truth.
const originals = new WeakMap<SelectedProject, SelectedProject>();
export function withoutPrinterEstimates(project: SelectedProject) {
  return originals.get(project) ?? project;
}

export function unslicedStudioModel(project: SelectedProject) {
  const model = project.modelDigest ?? project.digest;
  if (project.historyRun || project.enriched || project.slicedDigest || !hash(model) || !isStudioCopy({ ...project, digest: model }) ||
      project.plates.some(p => p.grams != null || p.seconds != null || !positive(p.index) ||
        !Array.isArray(p.materials) || p.materials.some(m => !m || m.grams != null))) return;
  if (new Set(project.plates.map(p => p.index)).size === project.plates.length) return model;
}

function estimatedView(project: SelectedProject, printer: string, updated: Map<number, Plate>) {
  const view = { ...project, printer, plates: project.plates.map(p => updated.get(p.index) ?? p),
    ...(project.printer && project.printer !== printer && { modelPrinter: project.modelPrinter ?? project.printer }) };
  originals.set(view, withoutPrinterEstimates(project));
  return view;
}

// A later execution can be re-sliced. Validate against the untouched model
// while retaining other plates and any explicit G-code attachment.
export function withLivePrinterEstimate(project: SelectedProject, estimate: PrinterEstimate): SelectedProject {
  const original = withoutPrinterEstimates(project);
  const model = unslicedStudioModel(original);
  if (!model || (original !== project && project.printer !== estimate.profile)) return project;
  const plate = original.plates.find(p => p.index === estimate.index);
  const next = plate && estimatedPlate(plate, model, estimate);
  return next ? estimatedView(project, estimate.profile, new Map([[next.index, next]])) : project;
}

export function withPrinterEstimates(key: string, project: SelectedProject, storage?: LocalPreferenceStorage) {
  const model = unslicedStudioModel(project);
  if (!model) return project;
  const indices = project.plates.map(p => p.index);
  const round = checkedCurrentRound(key, storage);
  if (round === null) return project;
  const journal = readJournal(journalKey(key, round), indices, storage);
  const updated = new Map<number, Plate>();
  let printer: string | undefined;
  for (const plate of project.plates) {
    for (const { run } of printCount(journal[plate.index]).prints) {
      if (run?.automatic !== true || !run.printerEstimate || !run.id.trim() || !run.printer.trim() ||
          typeof run.printerId !== "string" || !run.printerId.trim()) continue;
      const next = estimatedPlate(plate, model, run.printerEstimate);
      if (!next) continue;
      // The project has one displayed profile. Never mix incompatible slices.
      if (printer && printer !== run.printerEstimate.profile) return project;
      printer = run.printerEstimate.profile;
      updated.set(plate.index, next);
    }
  }
  if (!printer) return project;
  return estimatedView(project, printer, updated);
}
