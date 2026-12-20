import { validRunDetails } from "./inventory_plate_plan";
import { comparePlate, stem } from "./inventory_project_match";
import { calibrationTask, historyDesign } from "./project_history_identity";
import type { ProjectRun } from "./tauri_printer_client";
import type { SelectedProject } from "./tauri_project_client";

type Plate = SelectedProject["plates"][number];

// Spool colours are an unordered set, independent of the slicer's filament IDs.
// A partial set may hide a wrong colour, so leave it for review.
function sameColors(plate: Plate, colors: string[]) {
  if (!Array.isArray(plate.materials)) return false;
  const planned = new Set<string>();
  for (const line of plate.materials) {
    if (line?.grams === 0) continue;
    if (typeof line?.color !== "string" || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(line.color)) return false;
    planned.add(line.color.slice(0, 7).toUpperCase());
  }
  const used = new Set(colors.map(color => color.toUpperCase()));
  return planned.size === used.size && [...planned].every(color => used.has(color));
}

// This checks a single pair. The caller checks uniqueness across plans and
// printers, the active round, outstanding copies and earlier decisions.
export function autoMatchPlate(project: SelectedProject, run: ProjectRun): number | undefined {
  if (run?.success !== true || typeof run.id !== "string" || !run.id.trim() ||
      typeof run.finished !== "string" || !Number.isFinite(Date.parse(run.finished)) || !validRunDetails(run) ||
      run.plate == null || !Number.isSafeInteger(run.plate) || run.plate < 1) return;

  // Only compare the two sliced totals. Measured consumption can legitimately differ.
  if (run.planned_grams == null || !Array.isArray(project?.plates) ||
      project.plates.some(p => !Number.isSafeInteger(p?.index) || p.index < 1)) return;
  const plates = project.plates.filter(p => p.index === run.plate);
  if (plates.length !== 1 || plates[0].grams == null) return;
  const names = [run.name, run.file].filter(name => name != null);
  if (!names.length || [project.filename, ...names].some(name =>
    typeof name !== "string" || !name.trim() || calibrationTask(name))) return;
  if (!historyDesign({ ...project, historyName: undefined })) return;

  const base = stem(project.filename);
  const specific = names.some(name => stem(name) !== base);
  // For a plate suffix use the stricter preheat rule: the names alone must
  // resolve to exactly one plate, and its index must agree with the report.
  if (comparePlate(project)(run, specific)?.kind !== "match") return;
  if (run.colors?.length) {
    if (!sameColors(plates[0], run.colors)) return;
  } else if (!specific && names.length < 2) return;
  return run.plate;
}
