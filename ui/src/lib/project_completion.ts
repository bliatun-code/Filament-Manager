import { planKey, projectAttempts } from "./inventory_plate_plan";
import { closedRounds, previousRunIds } from "./project_rounds";
import type { SavedModel } from "./project_library";
import { withEstimates } from "./inventory_plate_revision";
import { isAbortedGcodeState } from "./printer_live_telemetry";
import type { BambuLiveObservedState, ProjectRun } from "./tauri_printer_client";

export type RunReview = {
  scope: string; generation: number; digest: string; printerId: string; printer: string;
  plate: number; run: ProjectRun;
};
export type WatchedReview = RunReview & { seen: number; round: number; autoSince?: number };
type Watch = Omit<WatchedReview, "run"> & { run?: ProjectRun };

// FINISH can disappear between polls. Cleared counters are a reason to
// consult history for a watched printer, never proof that a job succeeded.
export function completionSignal(observed?: Pick<BambuLiveObservedState,
  "online" | "mqtt_connected" | "gcode_state" | "progress_percent" | "remaining_minutes"> | null) {
  if (!observed?.online || !observed.mqtt_connected) return null;
  const state = observed.gcode_state?.trim();
  if (state) return /^(FINISH|FINISHED|IDLE)$/i.test(state) || isAbortedGcodeState(state) ? "terminal" : null;
  return observed.progress_percent == null && observed.remaining_minutes == null ? "cleared" : null;
}

// Two consecutive prints can have identical filenames, plate numbers and
// weights. Require one successful session ending after the observed print.
export function completedRun(model: SavedModel, plate: number, seen: number, rows: ProjectRun[], now: number) {
  if (model.archived || !Number.isFinite(seen) || now - seen > 300000) return;
  const matches = projectAttempts(withEstimates(model.scope, model.project), rows).get(plate)?.filter(row =>
    row.success && Date.parse(row.finished) >= seen && Date.parse(row.finished) <= now + 60000);
  return matches?.length === 1 ? matches[0] : undefined;
}

export function completionTracker() {
  const watches = new Map<string, Watch>();
  return {
    manualOnly(printerId: string) {
      const watch = watches.get(printerId);
      if (watch) watch.autoSince = undefined;
    },
    observe(model: SavedModel, generation: number, printerId: string, printer: string, plate: number, seen: number, autoSince?: number) {
      const { scope, project: { digest } } = model;
      if (!digest || !Number.isFinite(seen)) return;
      const round = closedRounds(planKey(scope, digest)).length;
      watches.set(printerId, { scope, generation, digest, printerId, printer, plate, seen, round, autoSince });
    },
    async reviews(models: SavedModel[], generation: number, checkHistory: string[], load: (id: string) => Promise<ProjectRun[]>) {
      const results: WatchedReview[] = [];
      for (const [id, watch] of watches) {
        const model = models.find(m => m.scope === watch.scope && m.project.digest === watch.digest && !m.archived);
        const key = planKey(watch.scope, watch.digest);
        if (!model || generation !== watch.generation || Date.now() - watch.seen > 300000 ||
          closedRounds(key).length !== watch.round) {
          watches.delete(id);
          continue;
        }
        if (!checkHistory.includes(id)) continue;
        if (!watch.run) {
          const rows = await load(id).catch(() => []);
          watch.run = completedRun(model, watch.plate, watch.seen, rows, Date.now());
          // An intervening execution (including a failure) breaks the link
          // between the last live sample and the candidate in the log.
          if (rows.some(row => row && row.id !== watch.run?.id && Date.parse(row.finished) >= watch.seen)) {
            watch.autoSince = undefined;
          }
        }
        if (!watch.run) continue;
        if (previousRunIds(key, [watch.plate], watch.round + 1).has(watch.run.id)) {
          watches.delete(id);
          continue;
        }
        results.push({ ...watch, run: watch.run });
        // Keep offering manual review on subsequent polls, never replay a
        // write after Undo, a lost receipt or an intervening project edit.
        watch.autoSince = undefined;
      }
      return results;
    },
  };
}
