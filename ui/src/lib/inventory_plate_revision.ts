import { closedRounds, journalKey } from "./project_rounds";
import { planKey, readJournal, type Change } from "./inventory_plate_plan";
import { stem } from "./inventory_project_match";
import { projectMaterialType } from "./project_filament";
import { MAX_LOCAL_PREFERENCE_LENGTH, readVersionedLocalPreference, writeVersionedLocalPreference,
  type LocalPreferenceStorage } from "./local_preference_storage";
import type { SelectedProject } from "./tauri_project_client";

type Plate = SelectedProject["plates"][number];
type Reference = { revision: string; digest: string };
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function reference(value: unknown): Reference | null {
  const ref = value as Reference | null;
  return ref && hash(ref.revision) && hash(ref.digest) ? ref : null;
}

function referenceKey(scope: string, project: SelectedProject, index: number) {
  return scope + ":revision:" + JSON.stringify([stem(project.filename), index]);
}

// Only an explicit edit establishes a baseline. Previewing another revision
// must not discard the last reference before the user can review it.
export function rememberPlate(scope: string | null, project: SelectedProject, plate: Plate, storage?: LocalPreferenceStorage) {
  if (!scope || !hash(project.digest) || !hash(plate.revision)) return;
  writeVersionedLocalPreference({ key: referenceKey(scope, project, plate.index), storage, version: 1,
    normalize: reference, value: { digest: project.digest, revision: plate.revision } });
}

export function previousPlates(scope: string | null, project: SelectedProject, storage?: LocalPreferenceStorage) {
  const previous = new Map<number, Change[] | "changed">();
  if (!scope || !hash(project.digest)) return previous;
  for (const plate of project.plates) {
    const ref = readVersionedLocalPreference({ key: referenceKey(scope, project, plate.index), version: 1, storage,
      normalize: reference, fallback: null });
    if (!ref || ref.digest === project.digest) continue;
    const key = planKey(scope, ref.digest);
    const events = readJournal(journalKey(key, closedRounds(key, storage).length), [plate.index], storage)[plate.index];
    if (events?.length) previous.set(plate.index, plate.revision === ref.revision ? events : "changed");
  }
  return previous;
}

// Earlier attachments only stored plate totals. Preserve them until the
// matching export is selected again to supply the individual weights.
type Estimate = Pick<Plate, "index" | "exportKey" | "grams" | "seconds"> & Partial<Pick<Plate, "materials" | "layers">> & { sliceDigest?: string; profile?: string | null };

function validMaterials(rows: unknown): rows is Plate["materials"] {
  return Array.isArray(rows) && rows.length <= 256 && rows.every(m =>
    m && Number.isSafeInteger(m.id) && m.id > 0 && m.id <= 256 &&
    (m.color === null || (typeof m.color === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(m.color))) &&
    (m.material === null || (typeof m.material === "string" && m.material.trim() && m.material.length <= 512)) &&
    (m.profileId == null || (typeof m.profileId === "string" && /^GFU\d{2}$/.test(m.profileId))) &&
    (m.diameterMm == null || (Number.isFinite(m.diameterMm) && m.diameterMm > 0)) &&
    Number.isFinite(m.grams) && m.grams >= 0) && new Set(rows.map(m => m.id)).size === rows.length;
}

function validEstimates(data: unknown): Estimate[] | null {
  return Array.isArray(data) && data.length > 0 && data.every(p => p && hash(p.exportKey) && Number.isSafeInteger(p.index)
    && (p.layers == null || (Number.isSafeInteger(p.layers) && p.layers > 0))
    && (p.sliceDigest == null || hash(p.sliceDigest)) && (p.profile == null || typeof p.profile === "string")
    && (p.materials === undefined || validMaterials(p.materials)) && Number.isFinite(p.grams) && p.grams > 0 && Number.isSafeInteger(p.seconds) && p.seconds > 0) ? data : null;
}

// An older G-code attachment can have the right weights and just "TPU".
// Only the same export and palette entry may supply the missing details.
function estimateMaterials(plate: Plate, estimate: Estimate) {
  if (!estimate.materials?.length) return plate.materials;
  const rows: Plate["materials"] = [];
  for (const row of estimate.materials) {
    const base = plate.materials.find(m => m.id === row.id);
    if (!row.material || !base?.material || (!base.profileId && base.diameterMm == null)) {
      rows.push(row);
      continue;
    }
    if (base.color?.slice(0, 7).toUpperCase() !== row.color?.slice(0, 7).toUpperCase() ||
        (base.profileId && row.profileId && base.profileId !== row.profileId) ||
        (base.diameterMm != null && row.diameterMm != null && base.diameterMm !== row.diameterMm)) return null;
    const merged = { ...base, ...row, profileId: row.profileId ?? base.profileId, diameterMm: row.diameterMm ?? base.diameterMm };
    if (!projectMaterialType(merged) || projectMaterialType(merged) !== projectMaterialType(base)) return null;
    rows.push(merged);
  }
  return rows;
}

function merge(project: SelectedProject, values: Estimate[]) {
  if (values.length !== project.plates.length) return null;
  const estimates = new Map(values.map(e => [e.index, e]));
  const plates: Plate[] = [];
  for (const plate of project.plates) {
    const estimate = estimates.get(plate.index);
    if (!estimate || !plate.exportKey || plate.exportKey !== estimate.exportKey) return null;
    const materials = estimateMaterials(plate, estimate);
    if (!materials) return null;
    plates.push({ ...plate, seconds: estimate.seconds, grams: estimate.grams, materials,
      ...((plate.layers != null || estimate.layers != null) && { layers: estimate.layers ?? null }) });
  }
  return { ...project, plates, enriched: true, ...(values[0]?.sliceDigest && {
    slicedDigest: values[0].sliceDigest, printer: values[0].profile ?? project.printer,
    ...(project.printer && values[0].profile && values[0].profile !== project.printer && { modelPrinter: project.modelPrinter ?? project.printer }),
  }) };
}

// A profile switch must still identify every part and material. Sliced
// exports can omit meshes, so also check them whenever both files have them.
// Legacy projects need the exact old key reconstructed from the incoming file.
function sameLayout(project: SelectedProject, source: SelectedProject, base: Plate, next: Plate) {
  const original = project.modelPrinter ?? project.printer;
  if (!original || !source.printer || original === source.printer || !hash(base.exportKey) || !hash(next.exportKey) ||
      !base.parts || base.parts !== next.parts || !base.materials.length || base.materials.length !== next.materials.length) return false;
  if (!/\.gcode\.3mf$/i.test(source.filename) && base.revision && !next.revision) return false;
  if (base.layoutKey) {
    if (!hash(base.layoutKey) || base.layoutKey !== next.layoutKey ||
        (base.shapeKey && next.shapeKey && base.shapeKey !== next.shapeKey)) return false;
  } else if (base.exportKey !== next.previousExportKey ||
      (base.revision && next.revision && base.revision !== next.previousRevision)) return false;
  return base.materials.every(m => m.color && m.material && projectMaterialType(m) && next.materials.some(other =>
    other.id === m.id && other.color?.slice(0, 7).toUpperCase() === m.color?.slice(0, 7).toUpperCase() &&
    projectMaterialType(other) === projectMaterialType(m)));
}

export function attachEstimates(scope: string | null, project: SelectedProject, source: SelectedProject, storage?: LocalPreferenceStorage) {
  const key = planKey(scope, project.digest);
  const restoringOriginal = project.slicedDigest && project.slicedDigest !== source.digest && /\.gcode\.3mf$/i.test(project.filename);
  if (!key || !source.filename.toLowerCase().endsWith(".gcode.3mf") ||
      (project.digest === source.digest && !restoringOriginal)) return null;
  if (source.plates.some(plate => {
    const base = project.plates.find(p => p.index === plate.index);
    return base?.parts && plate.parts && base.parts !== plate.parts;
  })) return null;
  // Bind the new estimates to the original model key so reopening the
  // project and checking saved usage on the Host verify the same revision.
  const estimates = validEstimates(source.plates.map((next, i) => {
    const { index, grams, seconds, materials, layers } = next;
    const base = project.plates.find(p => p.index === index);
    const exportKey = base && base.exportKey !== next.exportKey && hash(source.digest) && sameLayout(project, source, base, next)
      ? base.exportKey : next.exportKey;
    return { index, exportKey, grams, seconds, materials, ...(layers != null && { layers }),
      ...(!i && hash(source.digest) && { sliceDigest: source.digest, profile: source.printer }) };
  }));
  const merged = estimates && merge(project, estimates);
  if (!merged || !estimates) return null;
  if (JSON.stringify(estimates).length + 32 > MAX_LOCAL_PREFERENCE_LENGTH || !writeVersionedLocalPreference({
    key: key + ":estimates", storage, version: 1, normalize: validEstimates, value: estimates,
  })) throw new Error("Storage unavailable");
  return merged;
}

export function withEstimates(scope: string | null, project: SelectedProject, storage?: LocalPreferenceStorage) {
  const key = planKey(scope, project.digest);
  const estimates = key && readVersionedLocalPreference({ key: key + ":estimates", storage, version: 1,
    normalize: validEstimates, fallback: null });
  return estimates ? merge(project, estimates) ?? project : project;
}

// This is a different plan, never an automatic estimate match. Only offer
// it for an unstarted single plate and keep its sliced preview and part count
// together. Past production must still describe the original geometry.
export function alternativePlate(scope: string | null, project: SelectedProject, source: SelectedProject,
  storage?: LocalPreferenceStorage): SelectedProject | null {
  const key = planKey(scope, project.digest);
  const base = project.plates[0];
  const plate = source.plates[0];
  if (!key || !hash(source.digest) || project.digest === source.digest ||
      !source.filename.toLowerCase().endsWith(".gcode.3mf") || !stem(project.filename) ||
      stem(project.filename) !== stem(source.filename) || project.plates.length !== 1 || source.plates.length !== 1 ||
      base.grams != null || plate.index !== base.index || base.exportKey === plate.exportKey ||
      !base.parts || plate.parts !== base.parts || !plate.image || !base.materials.length || !validMaterials(plate.materials) || !validEstimates([plate]) ||
      !base.materials.every(m => m.color && m.material && projectMaterialType(m) && plate.materials.some(other =>
        other.id === m.id && other.color?.slice(0, 7) === m.color?.slice(0, 7) && other.material === m.material &&
        projectMaterialType(other) === projectMaterialType(m))) ||
      closedRounds(key, storage).length || readJournal(key, [base.index], storage)[base.index]?.length) return null;
  return { ...source, filename: project.filename, digest: project.digest, modelDigest: project.modelDigest, historyRun: project.historyRun,
    historyPrinterId: project.historyPrinterId, historyName: project.historyName, slicedDigest: source.digest };
}

// Keep the project key (photos, notes, targets and tags). Do not reinterpret
// recorded prints as a different set of parts when a design changes.
export function replaceModel(scope: string, project: SelectedProject, source: SelectedProject, storage?: LocalPreferenceStorage) {
  const key = planKey(scope, project.digest);
  if (!key || !hash(source.digest) || !source.plates.length || !/\.3mf$/i.test(source.filename) ||
      /\.gcode\.3mf$/i.test(source.filename)) return null;
  const indices = project.plates.map(p => p.index);
  const recorded = closedRounds(key, storage).length || Object.values(readJournal(key, indices, storage)).some(r => r.length);
  if (recorded && (source.plates.length !== indices.length || !project.plates.every(p => {
    const next = source.plates.find(row => row.index === p.index);
    return next && ((project.historyRun && !project.modelDigest) ||
      (p.parts === next.parts && ((p.revision && p.revision === next.revision) || (p.exportKey && p.exportKey === next.exportKey) ||
        sameLayout(project, source, p, next))));
  }))) return null;
  return withEstimates(scope, { ...source, digest: project.digest, modelDigest: source.digest, historyRun: project.historyRun,
    historyPrinterId: project.historyPrinterId, historyName: project.historyName }, storage);
}
