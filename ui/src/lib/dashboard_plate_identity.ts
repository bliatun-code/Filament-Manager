import type { BambuLiveIntegrationSettings } from "./tauri_printer_client";

type Phase = "active" | "preparing" | "finished" | "idle" | "aborted";
type Facts = { started: string | null; task: string | null; archive: string | null; name: string | null; file: string | null; plate: number | null };
type ModelState = { facts: Facts; phase: Phase | null; planned: boolean; pendingHistory: boolean; lastJob: string | null; jobKey: number; refreshKey: number };

function phaseOf(value?: string | null): Phase | null {
  switch (value?.trim().toUpperCase()) {
    case "PREPARE": case "PREPARING": case "SLICING": return "preparing";
    case "RUNNING": case "PAUSE": case "PAUSED": return "active";
    case "FINISH": case "FINISHED": return "finished";
    case "IDLE": return "idle";
    case "FAILED": case "STOP": case "STOPPED": case "CANCEL": case "CANCELED": case "CANCELLED":
    case "ABORT": case "ABORTED": return "aborted";
    default: return null;
  }
}

/** Partial MQTT reports refine the current picture. Missing facts cannot revoke it. */
export function dashboardPlateIdentity(previous: ModelState | null, config: BambuLiveIntegrationSettings, lastJob: string | null): ModelState {
  const state = config.observed_state;
  const details = state?.job_details;
  const identity = config.media_identity;
  const phase = phaseOf(state?.gcode_state);
  const facts: Facts = {
    started: identity?.started || null, task: identity?.task || null, archive: identity?.archive || null,
    name: state?.subtask_name?.trim() || null, file: details?.gcode_file?.trim() || null,
    plate: details?.plate_index ?? null,
  };
  const planned = details?.planned_weight_g != null || details?.print_plate?.weight_g != null;
  if (!previous) return { facts, phase, planned, lastJob, pendingHistory: false, jobKey: 0, refreshKey: 0 };
  const keys = Object.keys(facts) as (keyof Facts)[];
  const changedIdentity = keys.some(key => facts[key] != null && previous.facts[key] != null && facts[key] !== previous.facts[key]);
  const wasClosed = previous.phase === "finished" || previous.phase === "idle" || previous.phase === "aborted";
  const wasActive = previous.phase === "active" || previous.phase === "preparing";
  const closure = phase === "finished" || phase === "idle" || phase === "aborted";
  const newRun = ((wasClosed || (!previous.phase && !keys.some(key => previous.facts[key] != null))) && (phase === "preparing" || phase === "active")) ||
    (previous.phase === "active" && phase === "preparing");
  const stopped = phase === "aborted" && previous.phase !== "aborted";
  const historyChanged = lastJob != null && (!previous.lastJob || Date.parse(lastJob) > Date.parse(previous.lastJob));
  const history = historyChanged ? lastJob : previous.lastJob;
  const pendingHistory = !historyChanged && (previous.pendingHistory || (wasActive && closure));
  const missedJob = historyChanged && !!previous.lastJob && !wasActive && !previous.pendingHistory &&
    !(previous.phase === "finished" && phase === "idle") && (phase == null || closure);
  if (changedIdentity || newRun || stopped || missedJob) {
    return { facts, phase, planned, lastJob: history, pendingHistory: stopped && pendingHistory, jobKey: previous.jobKey + 1, refreshKey: previous.refreshKey + 1 };
  }
  const learned = keys.some(key => facts[key] != null && previous.facts[key] == null);
  const refresh = learned || (planned && !previous.planned) || historyChanged || (phase === "finished" && previous.phase !== "finished");
  if (!refresh && (!phase || phase === previous.phase) && planned === previous.planned) return previous;
  return {
    facts: {
      started: facts.started ?? previous.facts.started, task: facts.task ?? previous.facts.task,
      archive: facts.archive ?? previous.facts.archive, name: facts.name ?? previous.facts.name,
      file: facts.file ?? previous.facts.file, plate: facts.plate ?? previous.facts.plate,
    },
    phase: phase ?? previous.phase, planned, lastJob: history, pendingHistory,
    jobKey: previous.jobKey, refreshKey: previous.refreshKey + Number(refresh),
  };
}
