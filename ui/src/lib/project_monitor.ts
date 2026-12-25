import { captureHistory } from "./project_capture";
import { autoLinkSetting, linkConfirmedPrints } from "./project_auto_link";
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

type Job = Pick<PrinterLiveTelemetry, "state" | "jobName" | "jobDetails">;
export function matchProject(models: SavedModel[], job: Job) {
  if (!job.jobDetails?.plate_index) return null;
  // Attachments live in project preferences, independently of the cached 3MF.
  const matches = models.filter(model => !model.archived &&
    possiblePlate(withEstimates(model.scope, model.project), job) != null);
  return matches.length === 1 ? matches[0] : null;
}

export function projectUpdate(model: SavedModel, printerId: string, job: Job, finish: number | null,
  stock: MaterialStock | null): ProjectUpdate | null {
  const project = withEstimates(model.scope, model.project);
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
type Activity = { printerId: string; digest?: string; plate: number; printer: string; progress: number | null; phase: ProjectUpdate["status"]["phase"] };
type Snapshot = { scope: string; generation: number; rows: ProjectUpdate[]; reminders: Reminder[]; activity: Activity[]; reviews: RunReview[] };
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
  let cachedScope = "";
  let changed = 0;
  let busy = false;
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
      if (!models.length && !current) return;
      // The job can finish while loading stock and checking the library
      // target. Use the time of the live read as the lower bound.
      const observedAt = Date.now();
      const overview = await loadPrinterOverviewData(source);
      if (overview.source !== "LIVE") return report(null);
      const integrations = target
        ? mapBambuLiveIntegrations((await fetchLibrarySyncPrinterSettings(target.baseUrl, target.libraryId, target.targetGeneration)).bambu_live_integrations)
        : overview.bambuLiveIntegrations;
      const checkHistory: string[] = [];
      const matches = overview.printers.flatMap(printer => {
        const printerId = printer.printer.id;
        const liveConfig = integrations[printerId];
        if (liveConfig?.tls_trust_state !== "TRUSTED") return [];
        const { telemetry, progressPercent } = buildDashboardPrinterPresentation({ printer, liveConfig, syncSource: client ? "client-live" : "local", t: (_, fallback) => fallback ?? "" });
        const observed = liveConfig.observed_state;
        const signal = completionSignal(observed);
        if (isAbortedGcodeState(observed?.gcode_state)) tracker.manualOnly(printerId);
        if (signal) checkHistory.push(printerId);
        if (signal === "terminal") runs.end(printerId);
        const model = telemetry && matchProject(models ?? [], telemetry);
        if (!telemetry || !model) return [];
        const minutes = observed?.remaining_minutes;
        const finish = minutes && minutes > 0 && minutes < 60000
          ? Math.ceil(Date.parse(observed?.last_seen_at ?? "") / 60000 + minutes) * 60000 : null;
        return [{ model, printerId, telemetry, finish, observed, progressPercent, printerName: printer.printer.name, printerModel: printer.printer.model }];
      });
      const completed = await tracker.reviews(models, generation, checkHistory, async printerId => {
        const config = await readProductionLive({ ...source, client, printerSourceLive: true }, printerId, undefined, true);
        return config?.tls_trust_state === "TRUSTED" ? config.runs ?? [] : [];
      });
      for (const review of completed) runs.end(review.printerId);
      if (!matches.length && !current && !completed.length) return;
      const stock = matches.length ? await loadStock(source).catch(() => null) : null;
      const assigned = new Map(inventorySlotOptions(overview.printers).flatMap(slot => slot.spoolId ? [[slot.spoolId, slot] as const] : []));
      const reservations = stock && projectDemand(readProjects(scope), stock.colors).reservations;
      const candidates = matches.flatMap(({ model, printerId, printerModel, telemetry, finish, observed, progressPercent, printerName }) => {
        const update = projectUpdate(model, printerId, telemetry, finish, stock && reservations ?
          { colors: stock.colors, assigned, reservations, printerId, printerModel } : null);
        return update ? [{ update, model, observed, progressPercent, printerName }] : [];
      });
      if (version !== changed) return;
      const check = await loadLibrarySyncPageState();
      if (check.clientReadOnly !== client || check.clientHostBaseUrl !== host || check.clientLibraryId !== id || check.clientTargetGeneration !== generation || version !== changed) return report(null);
      const reminders: Reminder[] = [];
      const activity: Activity[] = [];
      let attention = false;
      const now = Date.now();
      const linked = await linkConfirmedPrints(db, scope, generation, completed, now);
      if (version !== changed) return;
      const reviews = completed.filter(item => !linked.has(item.run.id));
      const automatic = !client && autoLinkSetting(scope).enabled;
      const rows = candidates.map(({ update, model, observed, progressPercent, printerName }) => {
        const { status, printer_id, plate } = update;
        const seen = Date.parse(observed?.job_activity_at ?? "");
        const age = now - seen;
        const live = automatic && status.phase === "printing" && observed?.online && observed.mqtt_connected && Math.abs(age) < 90000;
        tracker.observe(model, generation, printer_id, printerName, plate, seen, live ? observedAt : undefined);
        activity.push({ printerId: printer_id, digest: model.project.digest, plate, printer: printerName, progress: progressPercent, phase: status.phase });
        const timing = readTiming(planKey(scope, model.project.digest));
        status.reminder = status.next != null && Math.abs(age) < 90000 && reminderDue(timing, status.change_at, now);
        const identity = JSON.stringify([scope, generation, model.project.digest, plate, observed?.subtask_id ?? null]);
        const { token, signal } = runs.observe(printer_id, identity, status.reminder);
        if (signal) attention = true;
        if (status.reminder) reminders.push({ printer: printerName, token, status });
        return update;
      });
      const publish = rows.length || current?.rows.length;
      report(rows.length || reviews.length ? { scope, generation, rows, reminders, activity, reviews } : null);
      window.clearTimeout(expiry);
      expiry = window.setTimeout(() => report(null), 60000);
      if (!client && publish) await publishProjectStatus(id, generation, rows, attention).catch(() => {});
    } catch {
      report(null);
    } finally {
      busy = false;
      if (version !== changed) void refresh();
    }
  }
  window.addEventListener("fm-models-changed", () => { models = undefined; changed++; void refresh(); });
  let pending: number | undefined;
  window.addEventListener("fm-project-changed", () => {
    window.clearTimeout(pending);
    pending = window.setTimeout(() => { changed++; void refresh(); }, 200);
  });
  const collect = () => { void captureHistory().catch(() => {}); };
  window.setInterval(collect, 120000);
  collect();
  window.setInterval(refresh, 25000);
  void refresh();
}
