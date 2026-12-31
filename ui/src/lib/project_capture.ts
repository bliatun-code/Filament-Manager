import { getProjectCapture, setProjectCapture } from "./tauri_project_client";
import { calibrationTask, historyDesign } from "./project_history_identity";
import { getPrinterMedia, type PrinterMedia } from "./tauri_printer_media_client";
import { getLibrarySyncPageStatus } from "./tauri_library_sync_client";
import { planKey, projectAttempts, saveChanges, type Change } from "./inventory_plate_plan";
import { namedPlateStem, stem } from "./inventory_project_match";
import { paletteStorageKey } from "./inventory_palette_library";
import { readProductionLive } from "./inventory_production_live";
import { loadLibrarySyncPageState, type LibrarySyncPageState } from "./library_sync_state";
import { readVersionedLocalPreference, writeVersionedLocalPreference } from "./local_preference_storage";
import { loadPrinterOverviewData } from "./printer_data_source";
import { ignoredPrint, listModels, saveModel, type SavedModel } from "./project_library";
import { repository } from "./project_repository";
import { modelProof, saveProof } from "./project_model_identity";
import { reconcileReprints } from "./project_reprints";
import { closedRounds, previousRunIds } from "./project_rounds";
import { isProjectPreset } from "./project_filament";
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

export async function historyDigest(id: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("history:" + id));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

// The log identifies an execution, not a reusable 3MF. Never map a roll to
// a palette position or distribute the total weight across the colors.
export async function historyModel(run: ProjectRun, printer: string, media?: PrinterMedia, printerId?: string,
  active?: SelectedProject) {
  if (active && (!active.historyActive || active.historyRun !== run.id || active.historyPrinterId !== printerId)) return null;
  if (calibrationTask(run.file) || calibrationTask(run.name)) return null;
  const matched = media?.status === "ready" && media.label === run.id ? media : undefined;
  const plate = matched?.plate && matched.plate.plate_index === run.plate ? matched.plate : undefined;
  const at = Date.parse(run.finished);
  const filename = (run.file || plate?.file_name || run.name || active?.filename || "").trim().replace(/_plate_\d+(?=(?:\.gcode)?(?:\.3mf)?$)/i, "");
  if (typeof run.id !== "string" || !run.id || !(run.success === true || (active && run.success === false)) ||
      !Number.isFinite(at) || !filename) return null;
  const suffix = stem(run.file || run.name || "").match(/_plate_(\d+)$/);
  const index = run.plate ?? (suffix ? Number(suffix[1]) : active?.plates[0]?.index ?? 1);
  if (!Number.isSafeInteger(index) || index < 1) return null;
  const digest = await historyDigest(run.id);
  if (active && active.digest !== digest) return null;
  const { id, finished, grams, seconds, colors, filaments, cost, estimated } = run;
  const event: Change = { stage: run.success ? "completed" : "planned", at,
    run: { id, finished, grams, seconds, colors, filaments, cost, estimated, printer, printerId, ...(!run.success && { failed: true }) } };
  const project: SelectedProject = { digest, historyRun: id, historyPrinterId: printerId, historyName: run.name?.trim(), filename, printer, plates: [{
    index, name: null, image: null, grams: run.planned_grams ?? null, seconds: null,
    materials: (colors ?? []).map((color, i) => ({ id: i + 1, color, material: null, grams: null })),
  }] };
  const preview = project.plates[0];
  if (plate && matched?.cover) project.cover = matched.cover;
  if (matched?.data_url?.startsWith("data:image/png;base64,") && (!matched.plate || plate))
    preview.image = matched.data_url.split(",")[1];
  if (plate) {
    if (!historyDesign(project)) {
      const hints = [plate.file_name, ...plate.objects.map(part => part.name)];
      project.historyName = hints.find(name => name && historyDesign({ ...project, historyName: name })) ?? project.historyName;
    }
    preview.seconds = plate.prediction_seconds;
    preview.grams ??= plate.weight_g;
    if (plate.filaments.length) preview.materials = plate.filaments.map(item => {
      const profileId = item.profile_id?.toUpperCase();
      return { id: item.filament_id, color: item.color?.slice(0, 7) ?? null, material: item.material, grams: item.used_g,
        ...(isProjectPreset(profileId) && { profileId }) };
    });
  }
  if (active) {
    project.filename = active.filename;
    project.historyName = active.historyName;
    project.printer = active.printer;
    if (active.plates[0]?.index === index) {
      if (active.cover) project.cover = active.cover;
      if (active.plates[0].image) preview.image = active.plates[0].image;
    }
  }
  return { project, event, index };
}

export function historyExclusions(rows: Iterable<SavedModel>, runs: ProjectRun[] = []) {
  const used = new Set<string>();
  const planned = new Set<string>();
  for (const row of rows) {
    const { project } = row;
    const key = planKey(row.scope, project.digest);
    const rounds = closedRounds(key).length;
    if (project.historyRun) used.add(project.historyRun);
    for (const id of previousRunIds(key, project.plates.map(p => p.index), rounds + 1)) used.add(id);
    if (row.archived || (project.historyRun && !rounds)) continue;
    const base = stem(project.filename);
    planned.add(base);
    // Conflicting evidence must not create a second, passive copy of a plan.
    for (const plate of project.plates) {
      const named = namedPlateStem(base, plate.name);
      if (named) planned.add(named);
    }
    for (const matches of projectAttempts(project, runs).values()) for (const job of matches) used.add(job.id);
  }
  const reserved = (name?: string | null) => {
    if (!name) return false;
    const value = stem(name);
    return calibrationTask(name) || planned.has(value) || planned.has(value.replace(/_plate_\d+$/, ""));
  };
  return { used, reserved };
}

export function unplannedRuns(rows: SavedModel[], runs: ProjectRun[]) {
  const { used, reserved } = historyExclusions(rows, runs);
  return runs.filter(run => {
    if (!run.success || reserved(run.file) || reserved(run.name) || used.has(run.id)) return false;
    used.add(run.id);
    return true;
  });
}

function library(source: LibrarySyncPageState) {
  return paletteStorageKey(source.clientLibraryId, source.clientReadOnly, source.clientHostBaseUrl, source.clientTargetGeneration);
}

export async function historyMedia(source: LibrarySyncPageState, printer: string, runId?: string, kind: "history" | "usage" = "history") {
  const status = await getLibrarySyncPageStatus();
  if (!status.library_id || status.target_generation == null || status.library_id !== source.clientLibraryId || status.target_generation !== source.clientTargetGeneration ||
      (status.mode === "CLIENT") !== source.clientReadOnly ||
      (status.host_base_url ?? null) !== source.clientHostBaseUrl) return;
  return getPrinterMedia(printer, kind, source.clientReadOnly ? "client-live" : "local",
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
      const db = await repository(scope);
      if (!captureEnabled(scope) || source.clientTargetGeneration == null ||
          db.target.expected_library_id !== source.clientLibraryId ||
          db.target.target_generation !== source.clientTargetGeneration || db.target.base_url !== null) return;
      const extra = config.enabled ? await reconcileReprints(db, scope, source.clientTargetGeneration,
        printer, config.runs, Date.now()) : new Set<string>();
      const jobs = unplannedRuns(rows, config.runs);
      for (const run of config.runs) if (extra.has(run.id) && !jobs.includes(run)) jobs.push(run);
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
          const entry = await historyModel(job, printer.name, media, printer.id);
          if (!captureEnabled(scope)) return;
          if (!entry) continue;
          const { project, event, index } = entry;
          const key = planKey(scope, project.digest);
          const preferences: Record<string, string> = {};
          const storage = { getItem: () => null,
            setItem: (k: string, v: string) => { preferences[k.slice(scope.length + 1)] = v; } };
          const proof = modelProof(job, printer.id);
          if (!key || !saveChanges(key, index, [event], storage) ||
              (proof && !saveProof(key, proof, storage))) throw new Error("History storage unavailable");
          added.push(await saveModel(scope, project, false, undefined, event.at, preferences));
        }
      } finally {
        if (added.length) window.dispatchEvent(new CustomEvent("fm-history-added", { detail: added }));
      }
    }
  } finally { busy = false; }
}
