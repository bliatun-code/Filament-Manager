import { getProjectCapture, setProjectCapture } from "./tauri_project_client";
import { calibrationTask, historyDesign } from "./project_history_identity";
import { getPrinterMedia, type PrinterMedia } from "./tauri_printer_media_client";
import { getLibrarySyncPageStatus } from "./tauri_library_sync_client";
import { planKey, projectAttempts, saveChanges, type Change } from "./inventory_plate_plan";
import { stem } from "./inventory_project_match";
import { paletteStorageKey } from "./inventory_palette_library";
import { readProductionLive } from "./inventory_production_live";
import { loadLibrarySyncPageState, type LibrarySyncPageState } from "./library_sync_state";
import { readVersionedLocalPreference, writeVersionedLocalPreference } from "./local_preference_storage";
import { loadPrinterOverviewData } from "./printer_data_source";
import { ignoredPrint, listModels, saveModel, type SavedModel } from "./project_library";
import { closedRounds, previousRunIds } from "./project_rounds";
import type { ProjectRun } from "./tauri_printer_client";
import type { SelectedProject } from "./tauri_project_client";

function normalize(value: unknown) {
  return value && typeof value === "object" && "enabled" in value && typeof value.enabled === "boolean" ? { enabled: value.enabled } : null;
}

export function captureEnabled(scope: string) {
  return readVersionedLocalPreference({ key: scope + ":auto-history", version: 1, normalize, fallback: { enabled: false } }).enabled;
}

// The local checkbox controls this view. Only the authority can enable durable
// collection. Existing opt-ins are applied on startup, including after upgrades.
let configured = "";
let changes = 0;
async function configureArchive(scope: string, value?: boolean) {
  const version = changes;
  const status = await getLibrarySyncPageStatus();
  const target = { mode: status.mode, library_id: status.library_id, target_generation: status.target_generation,
    host_base_url: status.host_base_url ?? null };
  if (target.target_generation == null || paletteStorageKey(target.library_id, target.mode === "CLIENT",
      target.host_base_url, target.target_generation) !== scope) throw new Error("Library target changed");
  if (target.mode === "CLIENT") return;
  if (value === undefined) {
    if (configured === JSON.stringify([target, captureEnabled(scope)])) return;
    const stored = await getProjectCapture({ ...target, target_generation: target.target_generation });
    if (version !== changes) return;
    if (typeof stored === "boolean") {
      writeVersionedLocalPreference({ key: scope + ":auto-history", version: 1, normalize, value: { enabled: stored } });
      configured = JSON.stringify([target, stored]);
      return;
    }
    if (!captureEnabled(scope)) return;
    value = true;
  }
  if (captureEnabled(scope) !== value) return;
  const key = JSON.stringify([target, value]);
  if (configured === key) return;
  await setProjectCapture({ ...target, target_generation: target.target_generation }, value);
  configured = key;
}

export async function readCapture(scope: string) {
  await configureArchive(scope);
  return captureEnabled(scope);
}

export async function enableCapture(scope: string, value: boolean) {
  changes++;
  const previous = captureEnabled(scope);
  const write = (enabled: boolean) => writeVersionedLocalPreference({ key: scope + ":auto-history", version: 1, normalize, value: { enabled } });
  if (!write(value)) return false;
  try {
    await configureArchive(scope, value);
    return true;
  } catch {
    write(previous);
    return false;
  }
}

export function passiveOnly(row: SavedModel) {
  return !!row.project.historyRun && !closedRounds(planKey(row.scope, row.project.digest)).length;
}

// The log identifies an execution, not a reusable 3MF. Never map a roll to
// a palette position or distribute the total weight across the colors.
export async function historyModel(run: ProjectRun, printer: string, media?: PrinterMedia) {
  if (calibrationTask(run.file) || calibrationTask(run.name)) return null;
  const matched = media?.status === "ready" && media.label === run.id ? media : undefined;
  const plate = matched?.plate && matched.plate.plate_index === run.plate ? matched.plate : undefined;
  const at = Date.parse(run.finished);
  const filename = (run.file || plate?.file_name || run.name || "").trim().replace(/_plate_\d+(?=(?:\.gcode)?(?:\.3mf)?$)/i, "");
  if (typeof run.id !== "string" || !run.id || run.success !== true || !Number.isFinite(at) || !filename) return null;
  const suffix = stem(run.file || run.name || "").match(/_plate_(\d+)$/);
  const index = run.plate ?? (suffix ? Number(suffix[1]) : 1);
  if (!Number.isSafeInteger(index) || index < 1) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("history:" + run.id));
  const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  const { id, finished, grams, seconds, colors, filaments, cost, estimated } = run;
  const event: Change = { stage: "completed", at, run: { id, finished, grams, seconds, colors, filaments, cost, estimated, printer } };
  const project: SelectedProject = { digest, historyRun: id, historyName: run.name?.trim(), filename, printer, plates: [{
    index, name: null, image: null, grams: run.planned_grams ?? null, seconds: null,
    materials: (colors ?? []).map((color, i) => ({ id: i + 1, color, material: null, grams: null })),
  }] };
  const preview = project.plates[0];
  if (matched?.data_url?.startsWith("data:image/png;base64,") && (!matched.plate || plate))
    preview.image = matched.data_url.split(",")[1];
  if (plate) {
    if (!historyDesign(project)) {
      const hints = [plate.file_name, ...plate.objects.map(part => part.name)];
      project.historyName = hints.find(name => name && historyDesign({ ...project, historyName: name })) ?? project.historyName;
    }
    preview.seconds = plate.prediction_seconds;
    preview.grams ??= plate.weight_g;
    if (plate.filaments.length) preview.materials = plate.filaments.map(item => ({
      id: item.filament_id, color: item.color?.slice(0, 7) ?? null, material: item.material, grams: item.used_g,
    }));
  }
  return { project, event, index };
}

export function unplannedRuns(rows: SavedModel[], runs: ProjectRun[]) {
  const used = new Set<string>();
  const planned = new Set<string>();
  for (const row of rows) {
    const { project } = row;
    const key = planKey(row.scope, project.digest);
    const rounds = closedRounds(key).length;
    if (project.historyRun) used.add(project.historyRun);
    for (const id of previousRunIds(key, project.plates.map(p => p.index), rounds + 1)) used.add(id);
    if (row.archived || (project.historyRun && !rounds)) continue;
    planned.add(stem(project.filename));
    for (const matches of projectAttempts(project, runs).values()) for (const job of matches) used.add(job.id);
  }
  return runs.filter(run => {
    if (!run.success || calibrationTask(run.file) || calibrationTask(run.name) || used.has(run.id) || [run.file, run.name].some(name =>
      name && planned.has(stem(name).replace(/_plate_\d+$/, "")))) return false;
    used.add(run.id);
    return true;
  });
}

function library(source: LibrarySyncPageState) {
  return paletteStorageKey(source.clientLibraryId, source.clientReadOnly, source.clientHostBaseUrl, source.clientTargetGeneration);
}

async function historyMedia(source: LibrarySyncPageState, printer: string, runId?: string) {
  const status = await getLibrarySyncPageStatus();
  if (!status.library_id || status.target_generation == null || status.library_id !== source.clientLibraryId || status.target_generation !== source.clientTargetGeneration ||
      (status.mode === "CLIENT") !== source.clientReadOnly ||
      (status.host_base_url ?? null) !== source.clientHostBaseUrl) return;
  return getPrinterMedia(printer, "history", source.clientReadOnly ? "client-live" : "local",
    { mode: status.mode, library_id: status.library_id, target_generation: status.target_generation, host_base_url: source.clientHostBaseUrl }, runId);
}

let busy = false;
export async function captureHistory() {
  if (busy) return;
  busy = true;
  try {
    const source = await loadLibrarySyncPageState();
    const scope = library(source);
    if (!scope || source.clientReadOnly || !await readCapture(scope)) return;
    const overview = await loadPrinterOverviewData(source);
    if (overview.source !== "LIVE") return;
    for (const { printer } of overview.printers) {
      const config = await readProductionLive({ ...source, client: source.clientReadOnly, printerSourceLive: true }, printer.id, undefined, true);
      if (config?.tls_trust_state !== "TRUSTED" || !config.runs?.length) continue;
      const rows = await listModels(scope);
      const jobs = unplannedRuns(rows, config.runs);
      if (!jobs.length) continue;
      const picture = config.media_available && jobs.some(job => !job.archived_plate) ? await historyMedia(source, printer.id).catch(() => undefined) : undefined;
      const current = await loadLibrarySyncPageState();
      if (library(current) !== scope || current.clientTargetGeneration !== source.clientTargetGeneration) return;
      const added: SavedModel[] = [];
      try {
        for (const job of jobs) {
          if (await ignoredPrint(scope, job.id)) continue;
          let media = picture;
          if (job.archived_plate) {
            if (!config.media_available) continue;
            media = await historyMedia(source, printer.id, job.id).catch(() => undefined);
            // Leave transient failures pending for the next collection pass.
            if (!media?.plate || media.status !== "ready" || media.label !== job.id || media.plate.plate_index !== job.plate) continue;
          }
          const entry = await historyModel(job, printer.name, media);
          if (!captureEnabled(scope)) return;
          if (!entry) continue;
          const { project, event, index } = entry;
          const key = planKey(scope, project.digest);
          const preferences: Record<string, string> = {};
          if (!saveChanges(key, index, [event], { getItem: () => null,
            setItem: (k, v) => { preferences[k.slice(scope.length + 1)] = v; } })) throw new Error("History storage unavailable");
          added.push(await saveModel(scope, project, false, undefined, event.at, preferences));
        }
      } finally {
        if (added.length) window.dispatchEvent(new CustomEvent("fm-history-added", { detail: added }));
      }
    }
  } finally { busy = false; }
}
