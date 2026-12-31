import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, saveChanges, validRunDetails } from "./inventory_plate_plan";
import { stem } from "./inventory_project_match";
import type { LibrarySyncPageState } from "./library_sync_state";
import { isRecentPrinterJobActivity } from "./printer_live_display";
import { captureEnabled, historyDigest, historyExclusions, historyMedia, historyModel } from "./project_capture";
import { refreshHistory, type SavedModel } from "./project_library";
import { modelData, type ProjectRepository } from "./project_repository";
import { getPrinterSettings, type ActiveProjectRun, type BambuLiveObservedState,
  type PrinterSettingsSnapshot, type ProjectRun } from "./tauri_printer_client";
import type { ProjectUpdate, SelectedProject } from "./tauri_project_client";

type Printer = { id: string; name: string };
type Progress = { phase: ProjectUpdate["status"]["phase"]; progress: number | null };
export type Activity = Progress & { printerId: string; printer: string; digest?: string; plate: number };

function progress(observed?: BambuLiveObservedState | null): Progress | undefined {
  if (!observed?.online || !observed.mqtt_connected || !isRecentPrinterJobActivity(observed.job_activity_at) ||
      !isRecentPrinterJobActivity(observed.last_seen_at)) return;
  const state = observed.gcode_state?.trim().toUpperCase();
  const phase = state === "RUNNING" ? "printing"
    : state === "PAUSE" || state === "PAUSED" ? "paused"
    : state === "SLICING" || state === "PREPARE" || state === "PREPARING" ? "preparing" : null;
  if (!phase) return;
  const value = observed.progress_percent;
  return { phase, progress: phase !== "preparing" && value != null && value >= 0 && value <= 100 ? value : null };
}

export function hasActivePrint(observed?: BambuLiveObservedState | null) {
  return !!progress(observed);
}

function publish(row: SavedModel) {
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("fm-history-added", { detail: [structuredClone(row)] }));
}

// A session, not its name, owns the history card. The same name may be
// printed on two printers or reused immediately after a cancellation.
async function begin(db: ProjectRepository, scope: string, printer: Printer, run: ActiveProjectRun,
  observed: BambuLiveObservedState): Promise<Activity | undefined> {
  const live = progress(observed);
  const started = Date.parse(run.started);
  if (!live || !run.id?.trim() || !isRecentPrinterJobActivity(run.seen) ||
      !Number.isFinite(started) || started > Date.parse(run.seen)) return;
  const digest = await historyDigest(run.id);
  const details = observed.job_details;
  let row = db.models.get(digest);
  if (!row) {
    if (!captureEnabled(scope) || db.saveState !== "saved" || db.versions.has(digest) || db.ignored.has(run.id)) return;
    const task = observed.subtask_name?.trim();
    const file = details?.gcode_file?.trim();
    const title = run.file || run.name;
    // Wait for a real identity. An internal member such as plate_1.gcode
    // could represent any of the user's plans.
    if (!title || /^plate_\d+\.gcode$/i.test(title) ||
        (run.name && task && stem(run.name) !== stem(task)) ||
        (run.plate != null && details?.plate_index != null && run.plate !== details.plate_index)) return;
    const { used, reserved } = historyExclusions(db.models.values());
    if (used.has(run.id) || [run.name, run.file, task, file].some(reserved)) return;
    const suffix = stem(title).match(/_plate_(\d+)$/);
    const index = run.plate ?? details?.plate_index ?? (suffix ? Number(suffix[1]) : 1);
    if (!Number.isSafeInteger(index) || index < 1) return;
    const project: SelectedProject = {
      digest, historyRun: run.id, historyPrinterId: printer.id, historyName: run.name?.trim(),
      historyActive: true, printer: printer.name,
      filename: title.replace(/_plate_\d+(?=(?:\.gcode)?(?:\.3mf)?$)/i, ""),
      plates: [{ index, name: null, image: null, grams: null, seconds: null, materials: [] }],
    };
    row = { scope, saved: started, project, archived: false };
    await db.save([{ id: digest, model: modelData(row), preferences: {} }], false, 0);
    publish(row);
  }
  const p = row.project;
  if (row.archived || row.scope !== scope || !p.historyActive || p.historyRun !== run.id ||
      p.historyPrinterId !== printer.id || p.plates.length !== 1) return;
  return { ...live, digest, plate: p.plates[0].index, printerId: printer.id, printer: printer.name };
}

// Images may arrive several seconds after the "running" message. One
// verified miss is enough for the current card, with a retry at completion.
const checked = new WeakSet<SavedModel>();
async function addArtwork(db: ProjectRepository, scope: string, source: LibrarySyncPageState, activity: Activity,
  run: ActiveProjectRun, media: typeof historyMedia) {
  const digest = activity.digest;
  if (!digest || !run.artwork_digest || !run.plate || !captureEnabled(scope)) return;
  const saved = db.models.get(digest);
  const revision = db.versions.get(digest);
  if (!saved || !revision || !saved.project.historyActive || saved.project.historyRun !== run.id ||
      saved.project.historyPrinterId !== activity.printerId || db.files.has(digest) || db.ignored.has(run.id) ||
      checked.has(saved) || (saved.project.plates[0].image && (!run.has_design || saved.project.cover))) return;
  const picture = await media(source, activity.printerId, run.id);
  if (picture?.status !== "ready" || picture.label !== run.id || !picture.plate ||
      picture.plate.plate_index !== run.plate || picture.plate.content_sha256 !== run.artwork_digest ||
      db.models.get(digest) !== saved || db.saveState !== "saved" || db.ignored.has(run.id) || !captureEnabled(scope)) return;
  const image = picture.data_url?.startsWith("data:image/png;base64,") ? picture.data_url.split(",")[1] : undefined;
  const row = refreshHistory(saved, { ...saved, project: { ...saved.project, cover: picture.cover,
    plates: [{ ...saved.project.plates[0], image: image ?? null, index: run.plate }] } });
  if (row !== saved) {
    // Only replace the saved model. The album, preferences, usage and journal
    // are separate and must survive the asynchronous file lookup unchanged.
    await db.save([{ id: digest, model: modelData(row) }], false, revision);
    activity.plate = row.project.plates[0].index;
    publish(row);
  }
  const current = db.models.get(digest);
  if (current && run.has_design && current.project.plates[0].image) checked.add(current);
}

function terminalRun(snapshot: PrinterSettingsSnapshot, id: string): ProjectRun | undefined {
  const runs = snapshot.project_runs?.filter(run => run.id === id) ?? [];
  const closed = snapshot.closed_project_runs?.filter(run => run.id === id) ?? [];
  if (runs.length + closed.length !== 1 || snapshot.active_project_run?.id === id) return;
  if (runs.length) return validRunDetails(runs[0]) ? runs[0] : undefined;
  // Conflicting G-code is never a source for weights, roll identities or a
  // link to a plan. The ledger can still close the card we made at start.
  const { success, finished } = closed[0];
  return { id, success, finished, grams: null, name: null, file: null, plate: null };
}

async function finish(db: ProjectRepository, saved: SavedModel, printer: Printer, snapshot: PrinterSettingsSnapshot,
  media: (id?: string) => ReturnType<typeof historyMedia>) {
  const { project, scope } = saved;
  const id = project.digest;
  const key = planKey(scope, id);
  if (!id || !key || !project.historyActive || !project.historyRun || project.historyPrinterId !== printer.id ||
      project.plates.length !== 1 || db.ignored.has(project.historyRun) || db.files.has(id)) return;
  const run = terminalRun(snapshot, project.historyRun);
  if (!run || Date.parse(run.finished) < saved.saved) return;
  const picture = run.success && snapshot.project_runs?.includes(run)
    ? await media(run.archived_plate ? run.id : undefined).catch(() => undefined) : undefined;
  const entry = await historyModel(run, printer.name, picture, printer.id, project);
  if (!entry || db.saveState !== "saved" || db.models.get(id) !== saved || db.ignored.has(run.id)) return;
  const { index, event } = entry;
  const row = { ...saved, saved: event.at, project: entry.project };
  // One receipt for the model and its first journal. Preserve names, tags,
  // favourites and albums. Never replace somebody's manual production work.
  await db.updatePreferences(scope, storage => {
    if ([":rounds", ":" + index, ":" + project.plates[0].index].some(suffix => storage.getItem(key + suffix) != null) ||
        !saveChanges(key, index, [event], storage)) throw new Error("Project history changed");
  }, undefined, { id, model: modelData(row) });
  publish(row);
}

export async function syncPrintHistory(db: ProjectRepository, scope: string, source: LibrarySyncPageState,
  printer: Printer, read = getPrinterSettings, media = historyMedia): Promise<Activity | undefined> {
  const authorized = () => !source.clientReadOnly && db.target.base_url === null &&
    source.clientLibraryId === db.target.expected_library_id && source.clientTargetGeneration === db.target.target_generation &&
    scope === paletteStorageKey(source.clientLibraryId, false, null, source.clientTargetGeneration) && db.saveState === "saved";
  if (!authorized()) return;
  const snapshot = await read(printer.id);
  if (!authorized()) return;
  const config = snapshot.bambu_live_integrations.find(entry => entry.printer_id === printer.id)?.config;
  if (config?.tls_trust_state !== "TRUSTED") return;
  const pending = [...db.models.values()].filter(row => row.scope === scope && row.project.historyActive &&
    row.project.historyPrinterId === printer.id);
  const active = snapshot.active_project_run;
  const activity = active && config.enabled && config.observed_state
    ? await begin(db, scope, printer, active, config.observed_state) : undefined;
  if (activity && active && config.media_available && authorized()) {
    await addArtwork(db, scope, source, activity, active, media).catch(() => undefined);
  }
  for (const saved of pending) {
    await finish(db, saved, printer, snapshot, async id =>
      config.media_available ? media(source, printer.id, id) : undefined);
  }
  return activity;
}
