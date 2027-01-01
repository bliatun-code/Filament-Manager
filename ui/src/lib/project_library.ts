import { repository, modelData, encodeSource } from "./project_repository";
import { calibrationTask, historyTitle } from "./project_history_identity";
import { projectPrinters } from "./project_preferences";
import { readProjectName } from "./project_name";
import { checkedCurrentRound, closedRounds, journalKey, preserveRoundPlans } from "./project_rounds";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import { planKey, readJournal } from "./inventory_plate_plan";
import { productionTargets, readTargets } from "./inventory_plate_targets";
import { withEstimates } from "./inventory_plate_revision";
import { withLivePrinterEstimate, withoutPrinterEstimates, type PrinterEstimate } from "./project_printer_estimates";
import type { SelectedProject } from "./tauri_project_client";

export type SavedModel = { scope: string; project: SelectedProject; saved: number; archived: boolean; originalDigest?: string };
export type ProjectStatus = "planned" | "active" | "waiting" | "completed" | "failed" | "archived";

function sameCapture(previous: SavedModel, next: SavedModel) {
  const before = previous.project;
  const after = next.project;
  return !previous.archived && !next.archived && previous.scope === next.scope &&
    !before.modelDigest && !after.modelDigest && !!before.digest && before.digest === after.digest &&
    !!before.historyRun && before.historyRun === after.historyRun &&
    !!before.historyPrinterId && before.historyPrinterId === after.historyPrinterId;
}

export function completesHistory(previous: SavedModel, next: SavedModel) {
  return previous.project.historyActive === true && !next.project.historyActive && sameCapture(previous, next);
}

// Only the final receipt can replace a capture. Artwork can arrive separately,
// before or after that receipt, without changing the saved date or the journal.
export function refreshHistory(previous: SavedModel, next: SavedModel, storage?: LocalPreferenceStorage): SavedModel {
  if (completesHistory(previous, next)) return next;
  const before = previous.project;
  const after = next.project;
  if (!sameCapture(previous, next) || previous.saved !== next.saved || !!before.historyActive !== !!after.historyActive ||
      before.enriched || before.slicedDigest || before.plates.length !== 1 || after.plates.length !== 1) return previous;
  const plate = before.plates[0];
  const incoming = after.plates[0];
  // A new job can initially report no plate number. Only its provisional
  // first plate may be corrected, before it has an image or a receipt.
  if (plate.index !== incoming.index && (!before.historyActive || plate.index !== 1 || plate.image ||
      !Number.isSafeInteger(incoming.index) || incoming.index < 1)) return previous;
  const cover = !before.cover && after.cover;
  const image = !plate.image && incoming.image;
  const key = planKey(previous.scope, before.digest);
  if ((!cover && !image) || !key || checkedCurrentRound(key, storage) !== 0) return previous;
  return { ...previous, project: { ...before, ...(cover && { cover }),
    plates: [{ ...plate, index: incoming.index, ...(image && { image }) }] } };
}

// An automatic history entry becomes a plan only when a new round starts.
export function passiveOnly(row: SavedModel, storage?: LocalPreferenceStorage) {
  return !!row.project.historyRun && !closedRounds(planKey(row.scope, row.project.digest), storage).length;
}

export function projectSummary(model: SavedModel, storage?: LocalPreferenceStorage, active: number | null = null, estimate?: PrinterEstimate) {
  const { scope } = model;
  const project = withEstimates(scope, model.project, storage);
  const key = planKey(scope, project.digest);
  const goal = readTargets(key, storage);
  const rounds = closedRounds(key, storage);
  const journal = readJournal(journalKey(key, rounds.length), project.plates.map(p => p.index), storage);
  const view = estimate?.index === active && !model.archived ? withLivePrinterEstimate(project, estimate) : project;
  const plan = productionTargets(view.plates, journal, model.archived ? null : active, goal);
  const captured = !rounds.length && project.historyRun;
  const status: ProjectStatus = model.archived ? "archived"
    : captured && project.historyActive ? "active"
    : !plan.remaining.length ? "completed"
    : captured && [...plan.rows.values()].some(row => row.failures.has(captured)) ? "failed"
    : plan.remaining.some(i => plan.stage(i) === "waiting") ? "waiting"
    : plan.jobs || [...plan.rows.values()].some(row => row.attempts.length || row.failures.size) || plan.remaining.some(i => plan.stage(i) === "partial") ? "active" : "planned";
  const updated = Math.max(model.saved, rounds.at(-1)?.closed ?? 0, ...Object.values(journal).map(entries => entries.at(-1)?.at ?? 0));
  let displayName = readProjectName(key, storage);
  let historyPrinter;
  if (project.historyRun) {
    const original = rounds.length ? readJournal(key, project.plates.map(p => p.index), storage) : journal;
    const run = Object.values(original).flat().find(event => event.run?.id === project.historyRun)?.run;
    historyPrinter = projectPrinters(scope)?.history(project, run);
    if (!displayName) displayName = historyTitle(project, run, model.saved, historyPrinter?.name);
  }
  return { project, displayName, historyPrinter, goal, plan, status, updated, rounds };
}

export async function saveModel(scope: string, project: SelectedProject, archived = false, original?: File, saved = Date.now(), preferences?: Record<string, string>): Promise<SavedModel> {
  project = withoutPrinterEstimates(project);
  const key = planKey(scope, project.digest);
  if (!key) throw new Error("Invalid project identity");
  const sliced = original && /\.gcode\.3mf$/i.test(original.name) ? original : undefined;
  const source = original && !sliced ? await checkedOriginal(original, project.modelDigest ?? project.digest!) : undefined;
  const db = await repository(scope);
  const id = project.digest!;
  if (db.trash.has(id)) throw new Error("PROJECT_IN_TRASH");
  const previous = db.models.get(id);
  const originalDigest = source ? project.modelDigest ?? id : previous && db.files.has(id)
    ? previous.originalDigest ?? previous.project.modelDigest ?? id : undefined;
  const model = { scope, project, saved, archived, originalDigest };
  if (preferences && db.versions.has(id)) throw new Error("History entry already exists");
  const patch = { id, model: modelData(model), original: source };
  if (previous && previous.project.modelDigest !== project.modelDigest && closedRounds(key).length) {
    await db.updatePreferences(scope, storage => {
      const before = withEstimates(scope, previous.project, storage);
      if (!preserveRoundPlans(key, before, storage)) throw new Error("Could not preserve run history");
    }, sliced, patch);
  } else await db.save([{ ...patch, preferences }], false, undefined, sliced);
  // Passive records never participate in live matching before a new round.
  if (!project.historyRun || closedRounds(key).length)
    window.dispatchEvent(new Event("fm-models-changed"));
  return model;
}

export async function listModels(scope: string): Promise<SavedModel[]> {
  if (!scope) return [];
  const db = await repository(scope);
  await db.refresh();
  return structuredClone([...db.models.values()].filter(row => visibleModel(scope, row)));
}

export function visibleModel(scope: string, row: SavedModel) {
  const key = planKey(scope, row.project?.digest);
  if (row.scope !== scope || !key || !Array.isArray(row.project.plates)) return false;
  // Hide old calibration entries without deleting them. Keep named or promoted models.
  const automatic = row.project.historyRun && !row.project.modelDigest && !row.archived;
  return !automatic || !calibrationTask(row.project.filename) || !!readProjectName(key) || closedRounds(key).length > 0;
}

// A print can start or finish between the initial list read and subscription.
// Only copy new or updated captures from this library's in-memory repository.
export function missedHistory(scope: string, initial: SavedModel[], current: Iterable<SavedModel>) {
  const known = new Map(initial.map(row => [row.project.digest, row]));
  return structuredClone([...current].filter(row => {
    if (!row.project?.historyRun || !visibleModel(scope, row)) return false;
    const previous = known.get(row.project.digest);
    return !previous || refreshHistory(previous, row) !== previous;
  }));
}

export type Rate = { price: number; currency: string };
export function rate(value: unknown): Rate | null {
  const item = value as Rate | null;
  return item && Number.isFinite(item.price) && item.price >= 0 && item.price <= 1e9 &&
    typeof item.currency === "string" && /^[A-Z]{3}$/.test(item.currency) ? item : null;
}

export function readRate(id: string) {
  return readVersionedLocalPreference({ key: id + ":rate", normalize: rate, version: 1, fallback: null });
}

// Keep the star independent of reimports, production rounds and the model's saved date.
function activeFlag(value: unknown) {
  return value && typeof value === "object" && "active" in value && typeof value.active === "boolean" ? { active: value.active } : null;
}

export function isModelFavorite(key: string | null, storage?: LocalPreferenceStorage) {
  return !!key && readVersionedLocalPreference({
    key: key + ":favorite", version: 1, storage, fallback: { active: false }, normalize: activeFlag,
  }).active;
}

export function saveModelFavorite(key: string | null, active: boolean, storage?: LocalPreferenceStorage) {
  return !!key && writeVersionedLocalPreference({
    key: key + ":favorite", version: 1, storage, value: { active }, normalize: activeFlag,
  });
}

export async function originalModel(scope: string, digest: string) {
  return (await repository(scope)).source(digest);
}

// Import consent stays on this desktop, scoped to the paired library and target.
export function autoCopy(scope: string, storage?: LocalPreferenceStorage) {
  return readVersionedLocalPreference({ key: scope + ":auto-copy-3mf", version: 1,
    storage, normalize: activeFlag, fallback: { active: true } }).active;
}

export function setAutoCopy(scope: string, active: boolean, storage?: LocalPreferenceStorage) {
  return writeVersionedLocalPreference({ key: scope + ":auto-copy-3mf", version: 1,
    storage, normalize: activeFlag, value: { active } });
}

export async function checkedOriginal(file: File, digest: string) {
  if (!/\.3mf$/i.test(file.name) || /\.gcode\.3mf$/i.test(file.name) ||
      !file.size || file.size > 64 * 1024 * 1024) throw new Error("Invalid model file");
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  if (hex !== digest) throw new Error("Model file changed");
  return encodeSource(file.name, bytes);
}

export async function hasOriginal(scope: string, digest: string) {
  return (await repository(scope)).hasCurrentOriginal(digest);
}

export async function attachOriginal(row: SavedModel, original: string) {
  const db = await repository(row.scope);
  const id = row.project.digest!;
  const current = db.models.get(id);
  const digest = row.project.modelDigest ?? id;
  if (!current || (current.project.modelDigest ?? id) !== digest || db.hasCurrentOriginal(id))
    throw new Error("Project changed");
  // Host validation requires the model digest alongside every new source.
  await db.save([{ id, original, model: modelData({ ...current, originalDigest: digest }) }]);
}

export async function ignoredPrint(scope: string, id: string) {
  return (await repository(scope)).ignored.has(id);
}

export async function deleteModel({ scope, project }: SavedModel) {
  const key = planKey(scope, project.digest);
  if (!key) throw new Error("Missing project");
  const db = await repository(scope);
  const runs = new Set<string>();
  const rounds = closedRounds(key).length;
  if (project.historyRun) runs.add(project.historyRun);
  for (let i = 0; i <= rounds; i++) {
    const journal = readJournal(journalKey(key, i), project.plates.map(p => p.index));
    for (const changes of Object.values(journal)) for (const change of changes) if (change.run) runs.add(change.run.id);
  }
  if (!db.trashSupported || !db.models.has(project.digest!)) throw new Error("Host update required");
  await db.save([{ id: project.digest!, trash: "move", ignore: [...runs] }]);
  window.dispatchEvent(new Event("fm-models-changed"));
  const { forgetModel } = await import("./project_recents");
  forgetModel(scope, project.digest!);
}
