import { captureHistory, readCapture } from "./project_capture";
import { hasActivePrint, syncPrintHistory, type Activity } from "./project_active_history";
import { autoLinkSetting, linkConfirmedPrints } from "./project_auto_link";
import { failedPrinterProof, printerProof, runningSlice, type RunningSlice } from "./project_printer_proof";
import { withLivePrinterEstimate, type PrinterEstimate } from "./project_printer_estimates";
import { getPrinterSettings, type BambuLiveObservedState } from "./tauri_printer_client";
import { completionSignal, completionTracker, type RunReview } from "./project_completion";
import { readProductionLive } from "./inventory_production_live";
import { closedRounds, journalKey } from "./project_rounds";
import { buildDashboardPrinterPresentation } from "./dashboard_printer_overview";
import { formatSpoolReference } from "./display_format";
import { readProjects } from "./inventory_ams_projects";
import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, readJournal } from "./inventory_plate_plan";
import { productionTargets, readTargets } from "./inventory_plate_targets";
import { withEstimates } from "./inventory_plate_revision";
import { projectDemand } from "./inventory_project_demand";
import { isProjectPhase, possiblePlate } from "./inventory_project_match";
import { loadLibrarySyncPageState } from "./library_sync_state";
import { resolveClientHostCacheTarget } from "./host_write_target";
import { fetchLibrarySyncPrinterSettings } from "./tauri_library_sync_client";
import { loadPrinterOverviewData, mapBambuLiveIntegrations } from "./printer_data_source";
import { isAbortedGcodeState, type PrinterLiveTelemetry } from "./printer_live_telemetry";
import { repository } from "./project_repository";
import { listModels, passiveOnly, type SavedModel } from "./project_library";
import { projectMaterials, type MaterialStock } from "./project_materials";
import { plateOrder, readOrder } from "./project_order";
import { plateReminders } from "./plate_reminders";
import { projectSchedule, readTiming, reminderDue } from "./project_schedule";
import { loadStock } from "./project_stock";
import { publishProjectStatus, type ProjectUpdate } from "./tauri_project_client";
import { inventorySlotOptions } from "./use_inventory_printer_slots";

type Job = Pick<PrinterLiveTelemetry, "state" | "jobName" | "jobDetails" | "colorConflict">;
export function matchProject(models: SavedModel[], job: Job) {
  return matchLiveProject(models, job)?.model ?? null;
}

// Only the local monitor has the printer archive and the physical tray map.
// Apply them before planning, including when a repeat was sliced differently.
export function matchLiveProject(models: SavedModel[], job: Job, printerModel?: string, observed?: BambuLiveObservedState | null,
  running?: RunningSlice) {
  const plate = job.jobDetails?.plate_index;
  if (!plate) return null;
  const now = Date.now();
  const fresh = (at?: string | null) => Math.abs(now - Date.parse(at ?? "")) < 90000;
  const live = job.state === "printing" && observed?.online && observed.mqtt_connected &&
    fresh(observed.last_seen_at) && fresh(observed.job_activity_at);
  const matches = models.flatMap(model => {
    if (model.archived) return [];
    const saved = withEstimates(model.scope, model.project);
    const proof = live && printerModel && !job.colorConflict ? printerProof(saved, plate, printerModel, observed) : undefined;
    const failure = live && printerModel && running ? failedPrinterProof(saved, plate, printerModel, observed, running) : undefined;
    const estimate = proof?.estimate ?? failure?.slice.estimate;
    const project = estimate ? withLivePrinterEstimate(saved, estimate) : saved;
    return possiblePlate(project, job) === plate ? [{ model, project, proof: project !== saved ? proof : undefined,
      failure: project !== saved ? failure : undefined }] : [];
  });
  return matches.length === 1 ? matches[0] : null;
}

export function projectUpdate(model: SavedModel, printerId: string, job: Job, finish: number | null,
  stock: MaterialStock | null, project = withEstimates(model.scope, model.project)): ProjectUpdate | null {
  const active = possiblePlate(project, job);
  if (active == null || model.archived || !isProjectPhase(job.state)) return null;
  const key = planKey(model.scope, project.digest);
  const journal = readJournal(journalKey(key, closedRounds(key).length), project.plates.map(p => p.index));
  const plan = productionTargets(project.plates, journal, active, readTargets(key));
  const required = [...plan.rows.values()].reduce((sum, row) => sum + row.target, 0);
  const order = stock && plateOrder(plan, projectMaterials(project.plates, plan, stock), readOrder(key));
  const next = order?.jobs.find(row => row.count > 0);
  // An empty queue alone cannot tell the UI why a plate is on hold.
  const hold = !plan.future ? null
    : !order || order.held.some(row => row.reason !== "inUse") ? "review"
    : !next && order.held.length ? "current_print" : null;
  const timing = readTiming(key);
  const change = order && next && job.state === "printing" && finish && finish > Date.now()
    ? projectSchedule(order, project.plates, finish, Number(timing.gap), true, timing.avoid ? timing : null, 1)?.entries[0]?.change
    : null;
  return {
    printer_id: printerId, plate: active, name: job.jobName, file: job.jobDetails?.gcode_file ?? null,
    status: { phase: job.state, hold, required, covered: required - plan.outstanding, next: next?.index ?? null, change_at: change ?? null,
      rolls: next?.rolls.filter(r => !r.offset).map(r => ({
        reference: formatSpoolReference(r.id), color: r.color, load: !r.loaded,
      })) ?? [] },
  };
}

type Reminder = { printer: string; token: number; status: ProjectUpdate["status"] };
type LiveActivity = Activity & { slice?: { estimate: PrinterEstimate; revision: number; round: number } };
type Snapshot = { scope: string; generation: number; rows: ProjectUpdate[]; reminders: Reminder[]; activity: LiveActivity[]; reviews: RunReview[] };
let current: Snapshot | null = null;
const listeners = new Set<() => void>();
export const projectSnapshot = () => current;
export function subscribeProjects(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function report(value: Snapshot | null) {
  current = value;
  for (const notify of listeners) notify();
}

// Read through the same library boundary as Projects. Keep images out of
// the background model cache and never publish a Client's local plans.
export function startProjectMonitor() {
  let models: SavedModel[] | undefined;
  const runs = plateReminders();
  const tracker = completionTracker();
  let slices = new Map<string, RunningSlice>();
  let cachedScope = "";
  let changed = 0;
  let busy = false;
  let printChanged = false;
  let expiry: number | undefined;
  async function refresh() {
    if (busy) return;
    busy = true;
    const version = changed;
    try {
      const source = await loadLibrarySyncPageState();
      const { clientLibraryId: id, clientTargetGeneration: generation, clientReadOnly: client, clientHostBaseUrl: host } = source;
      const scope = paletteStorageKey(id, client, host, generation);
      const target = client ? resolveClientHostCacheTarget(source) : null;
      if (!id || !scope || generation == null || (client && !target)) return report(null);
      if (current && (current.scope !== scope || current.generation !== generation)) report(null);
      const db = await repository(scope);
      if (scope !== cachedScope || !models || await db.refresh()) {
        const entries = await listModels(scope);
        if (version !== changed) return;
        models = entries.filter(m => !m.archived && !passiveOnly(m));
        for (const model of models) {
          model.project.cover = null;
          for (const plate of model.project.plates) plate.image = null;
        }
        cachedScope = scope;
      }
      const capture = !client && await readCapture(scope).catch(() => false);
      const following = new Set([...db.models.values()].flatMap(({ project }) =>
        !client && project.historyActive && project.historyPrinterId ? [project.historyPrinterId] : []));
      if (!models.length && !current && !capture && !following.size) return;
      // The job can finish while loading stock and checking the library
      // target. Use the time of the live read as the lower bound.
      const observedAt = Date.now();
      const overview = await loadPrinterOverviewData(source);
      if (overview.source !== "LIVE") return report(null);
      const integrations = target
        ? mapBambuLiveIntegrations((await fetchLibrarySyncPrinterSettings(target.baseUrl, target.libraryId, target.targetGeneration)).bambu_live_integrations)
        : overview.bambuLiveIntegrations;
      const activity: LiveActivity[] = [];
      const nextSlices = new Map<string, RunningSlice>();
      for (const { printer } of overview.printers) {
        const config = integrations[printer.id];
        if (config?.tls_trust_state !== "TRUSTED" || (!following.has(printer.id) &&
            !(capture && config.enabled && hasActivePrint(config.observed_state)))) continue;
        const entry = await syncPrintHistory(db, scope, source, printer, async printerId => {
          const snapshot = await getPrinterSettings(printerId);
          const local = snapshot.bambu_live_integrations.find(item => item.printer_id === printer.id)?.config;
          if (capture && local?.enabled && local.tls_trust_state === "TRUSTED" && local.observed_state) {
            const key = JSON.stringify([scope, generation, printer.id]);
            const observed = local.observed_state;
            const slice = runningSlice(snapshot.active_project_run, observed, slices.get(key));
            if (slice) nextSlices.set(key, slice);
            // Use one snapshot for the execution and its fresh physical mapping.
            integrations[printer.id] = slice && !observed.job_details?.print_plate
              ? { ...local, observed_state: { ...observed, job_details: { ...observed.job_details, print_plate: slice.plate } } }
              : local;
          }
          return snapshot;
        }).catch(() => undefined);
        if (entry) activity.push(entry);
      }
      slices = nextSlices;
      const checkHistory: string[] = [];
      const heldPauses = new Set<string>();
      const matches = overview.printers.flatMap(printer => {
        const printerId = printer.printer.id;
        const liveConfig = integrations[printerId];
        if (!liveConfig?.enabled || liveConfig.tls_trust_state !== "TRUSTED") {
          tracker.manualOnly(printerId);
          return [];
        }
        const { telemetry, progressPercent } = buildDashboardPrinterPresentation({ printer, liveConfig, syncSource: client ? "client-live" : "local", t: (_, fallback) => fallback ?? "" });
        const observed = liveConfig.observed_state;
        const signal = completionSignal(observed);
        const running = slices.get(JSON.stringify([scope, generation, printerId]));
        if (isAbortedGcodeState(observed?.gcode_state)) tracker.manualOnly(printerId, true);
        else if (/^PAUSED?$/i.test(observed?.gcode_state?.trim() ?? "")) {
          if (tracker.pause(printerId, running, printer.printer.model)) heldPauses.add(printerId);
        } else if (telemetry?.colorConflict) tracker.manualOnly(printerId);
        if (signal) checkHistory.push(printerId);
        if (signal === "terminal") runs.end(printerId);
        const match = telemetry && matchLiveProject(models ?? [], telemetry, printer.printer.model, client ? null : observed, running);
        if (!telemetry || !match) return [];
        const minutes = observed?.remaining_minutes;
        const finish = minutes && minutes > 0 && minutes < 60000
          ? Math.ceil(Date.parse(observed?.last_seen_at ?? "") / 60000 + minutes) * 60000 : null;
        return [{ ...match, printerId, telemetry, finish, observed, progressPercent, printerName: printer.printer.name, printerModel: printer.printer.model }];
      });
      const completed = await tracker.reviews(models, generation, checkHistory, async printerId => {
        const config = await readProductionLive({ ...source, client, printerSourceLive: true }, printerId, undefined, true);
        return config?.enabled && config.tls_trust_state === "TRUSTED" ? config.runs ?? [] : [];
      });
      for (const review of completed) runs.end(review.printerId);
      if (!matches.length && !current && !completed.length && !activity.length) return;
      const stock = matches.length ? await loadStock(source).catch(() => null) : null;
      const assigned = new Map(inventorySlotOptions(overview.printers).flatMap(slot => slot.spoolId ? [[slot.spoolId, slot] as const] : []));
      const reservations = stock && projectDemand(readProjects(scope), stock.colors).reservations;
      const candidates = matches.flatMap(({ model, project, proof, failure, printerId, printerModel, telemetry, finish, observed, progressPercent, printerName }) => {
        const update = projectUpdate(model, printerId, telemetry, finish, stock && reservations ?
          { colors: stock.colors, assigned, reservations, printerId, printerModel } : null, project);
        return update ? [{ update, model, proof, failure, observed, progressPercent, printerName, conflict: telemetry.colorConflict }] : [];
      });
      if (version !== changed) return;
      const check = await loadLibrarySyncPageState();
      if (check.clientReadOnly !== client || check.clientHostBaseUrl !== host || check.clientLibraryId !== id || check.clientTargetGeneration !== generation || version !== changed) return report(null);
      const reminders: Reminder[] = [];
      let attention = false;
      const now = Date.now();
      const linked = await linkConfirmedPrints(db, scope, generation, completed, now);
      if (version !== changed) return;
      const reviews = completed.filter(item => item.run.success && !linked.has(item.run.id));
      const automatic = !client && autoLinkSetting(scope).enabled;
      const rows = candidates.map(({ update, model, proof, failure, observed, progressPercent, printerName, conflict }) => {
        const { status, printer_id, plate } = update;
        const seen = Date.parse(observed?.job_activity_at ?? "");
        const age = now - seen;
        const live = automatic && !conflict && status.phase === "printing" && observed?.online && observed.mqtt_connected && Math.abs(age) < 90000;
        const revision = model.project.digest && db.versions.get(model.project.digest);
        if (!heldPauses.has(printer_id)) {
          tracker.observe(model, generation, printer_id, printerName, plate, seen, live ? observedAt : undefined,
            live && proof && revision ? { ...proof, revision } : undefined,
            automatic && failure && revision ? { ...failure, revision, observedAt } : undefined);
        }
        const key = planKey(scope, model.project.digest);
        const slice = proof && revision ? { estimate: proof.estimate, revision, round: closedRounds(key).length } : undefined;
        activity.push({ printerId: printer_id, digest: model.project.digest, plate, printer: printerName, progress: progressPercent, phase: status.phase, slice });
        const timing = readTiming(key);
        status.reminder = status.next != null && Math.abs(age) < 90000 && reminderDue(timing, status.change_at, now);
        const identity = JSON.stringify([scope, generation, model.project.digest, plate, observed?.subtask_id ?? null]);
        const { token, signal } = runs.observe(printer_id, identity, status.reminder);
        if (signal) attention = true;
        if (status.reminder) reminders.push({ printer: printerName, token, status });
        return update;
      });
      const publish = rows.length || current?.rows.length;
      report(rows.length || reviews.length || activity.length ? { scope, generation, rows, reminders, activity, reviews } : null);
      window.clearTimeout(expiry);
      expiry = window.setTimeout(() => report(null), 60000);
      if (!client && publish) await publishProjectStatus(id, generation, rows, attention).catch(() => {});
    } catch {
      report(null);
    } finally {
      busy = false;
      if (version !== changed || printChanged) {
        printChanged = false;
        void refresh();
      }
    }
  }
  window.addEventListener("fm-models-changed", () => { models = undefined; changed++; void refresh(); });
  let pending: number | undefined;
  window.addEventListener("fm-project-changed", () => {
    window.clearTimeout(pending);
    pending = window.setTimeout(() => { changed++; void refresh(); }, 200);
  });
  // Lifecycle notifications wake this monitor immediately. The periodic
  // refresh also covers app startup, reconnects and unavailable event APIs.
  const collect = () => { void captureHistory().catch(() => {}); };
  let collectTimer: number | undefined;
  const onPrintChange = () => {
    if (busy) printChanged = true;
    else void refresh();
    // Allow settlement and the live watcher to close their journals first.
    window.clearTimeout(collectTimer);
    collectTimer = window.setTimeout(collect, 3000);
  };
  window.addEventListener("fm-capture-changed", onPrintChange);
  if (window.__TAURI_INTERNALS__) {
    void import("@tauri-apps/api/event").then(events => events.listen("fm-print-changed", onPrintChange))
      .catch(() => {});
  }
  window.setInterval(collect, 120000);
  collect();
  window.setInterval(refresh, 25000);
  void refresh();
}
