import { planKey, projectAttempts } from "./inventory_plate_plan";
import { closedRounds, previousRunIds } from "./project_rounds";
import type { SavedModel } from "./project_library";
import { withEstimates } from "./inventory_plate_revision";
import { isAbortedGcodeState } from "./printer_live_telemetry";
import type { FailedPrinterProof, PrinterProof, RunningSlice } from "./project_printer_proof";
import { withLivePrinterEstimate } from "./project_printer_estimates";
import type { BambuLiveObservedState, ProjectRun } from "./tauri_printer_client";

export type RunReview = {
  scope: string; generation: number; digest: string; printerId: string; printer: string;
  plate: number; run: ProjectRun;
};
export type WatchedReview = RunReview & {
  seen: number; round: number; autoSince?: number;
  proof?: PrinterProof & { revision: number };
  failure?: FailedPrinterProof & { revision: number; observedAt: number };
  consumeFailure?: () => boolean;
};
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
export function completedRun(model: SavedModel, plate: number, seen: number, rows: ProjectRun[], now: number,
  proof?: PrinterProof) {
  if (model.archived || !Number.isFinite(seen) || now - seen > 300000 || !Array.isArray(rows)) return;
  const project = withEstimates(model.scope, model.project);
  const recent = rows.slice(0, 150).filter(row =>
    row?.success === true && Date.parse(row.finished) >= seen && Date.parse(row.finished) <= now + 60000);
  // A previous copy can have different support, weight and time. Only the
  // observed archive can replace that estimate for this completion check.
  const estimate = proof?.estimate;
  const view = estimate?.index === plate && recent.length === 1 && recent[0].plate_digest === estimate.digest
    ? withLivePrinterEstimate(project, estimate) : project;
  const matches = projectAttempts(view, recent).get(plate);
  return matches?.length === 1 ? matches[0] : undefined;
}

export function completionTracker() {
  const watches = new Map<string, Watch>();
  return {
    manualOnly(printerId: string, aborted = false) {
      const watch = watches.get(printerId);
      if (watch) {
        watch.autoSince = undefined;
        if (!aborted) watch.failure = undefined;
      }
    },
    pause(printerId: string, slice: RunningSlice | undefined, profile: string) {
      const watch = watches.get(printerId);
      if (!watch) return false;
      watch.autoSince = undefined;
      const failure = watch.failure;
      // No active feed is expected while paused. Keep only the original
      // waste observation and its expiry, never authority to count a copy.
      if (failure && slice && slice.id === failure.id && slice.started === failure.started &&
          slice.plate.plate_index === watch.plate && slice.plate.file_name === failure.slice.file &&
          slice.plate.content_sha256 === failure.slice.estimate.digest && slice.plate.weight_g === failure.slice.estimate.grams &&
          profile === failure.slice.estimate.profile) return true;
      watch.failure = undefined;
      return false;
    },
    observe(model: SavedModel, generation: number, printerId: string, printer: string, plate: number, seen: number,
      autoSince?: number, proof?: WatchedReview["proof"], failure?: WatchedReview["failure"]) {
      const { scope, project: { digest } } = model;
      if (!digest || !Number.isFinite(seen)) return;
      const round = closedRounds(planKey(scope, digest)).length;
      // Replace rather than carry forward evidence from a previous job or a
      // mapping that no longer agrees with the rolls in the printer.
      watches.set(printerId, { scope, generation, digest, printerId, printer, plate, seen, round, autoSince, proof, failure });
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
          // A failed job cannot enter the successful review queue. The
          // monitor may discard this poll before attempting any write.
          if (watch.failure) {
            const recent = rows.filter(r => r && Date.parse(r.finished) >= watch.seen);
            if (recent.length === 1 && recent[0].success === false && recent[0].id === watch.failure.id &&
                recent[0].started === watch.failure.started) {
              if (!recent[0].failed_plate_digest) continue;
              const failure = watch.failure;
              if (recent[0].failed_plate_digest !== failure.slice.estimate.digest ||
                  previousRunIds(key, [watch.plate], watch.round + 1).has(failure.id)) watches.delete(id);
              else results.push({ ...watch, proof: undefined, run: recent[0], autoSince: failure.observedAt,
                consumeFailure: () => watches.get(id) === watch && watch.failure === failure && watches.delete(id) });
              continue;
            }
            if (recent.length) watch.failure = undefined;
          }
          watch.run = completedRun(model, watch.plate, watch.seen, rows, Date.now(), watch.proof);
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
