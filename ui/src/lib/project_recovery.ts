import { planKey, projectAttempts, type EstimateDifference } from "./inventory_plate_plan";
import { withEstimates } from "./inventory_plate_revision";
import { comparePlate } from "./inventory_project_match";
import { closedRounds, previousRunIds } from "./project_rounds";
import { MAX_LOCAL_PREFERENCE_LENGTH, readVersionedLocalPreference, writeVersionedLocalPreference,
  type LocalPreferenceStorage } from "./local_preference_storage";
import { passiveOnly, type SavedModel } from "./project_library";
import type { ProjectRun } from "./tauri_printer_client";
import type { RunReview } from "./project_completion";

type History = { printerId: string; printer: string; runs: ProjectRun[] };

// An automatic snapshot owns its execution, not every reprint of that file.
// Other actual plans can still be ambiguous, including archived revisions.
export function reviewContext(model: SavedModel, models: Iterable<SavedModel>, storage?: LocalPreferenceStorage) {
  const { scope, project } = model;
  const key = planKey(scope, project.digest);
  if (!key || model.archived || passiveOnly(model, storage)) return null;
  const rounds = closedRounds(key, storage);
  const used = previousRunIds(key, project.plates.map(p => p.index), rounds.length + 1, storage);
  const peers: ((run: ProjectRun) => boolean)[] = [];
  for (const other of models) {
    if (other.scope !== scope || other.project.digest === project.digest) continue;
    if (other.project.historyRun) used.add(other.project.historyRun);
    if (passiveOnly(other, storage)) continue;
    const compare = comparePlate(withEstimates(scope, other.project, storage));
    let linked: Set<string> | undefined;
    peers.push(run => {
      const result = compare(run);
      if (result?.kind === "match") return true;
      // A manually linked failure may predate a reimport or be recorded
      // under a different filename. The session still belongs to that log.
      if (!result && run.success) return false;
      // A user can also accept an estimate difference on another revision.
      const peerKey = planKey(scope, other.project.digest);
      linked ??= previousRunIds(peerKey, other.project.plates.map(p => p.index),
        closedRounds(peerKey, storage).length + 1, storage);
      return linked.has(run.id);
    });
  }
  const available = (run: ProjectRun) => !used.has(run.id) && !peers.some(claims => claims(run));
  return { since: rounds.at(-1)?.closed ?? 0, used, available };
}

export function estimateReviews(model: SavedModel, models: Iterable<SavedModel>, differences: EstimateDifference[],
  now: number, storage?: LocalPreferenceStorage) {
  if (!differences.length) return [];
  const context = reviewContext(model, models, storage);
  if (!context) return [];
  return differences.filter(({ run }) => {
    const at = Date.parse(run.finished);
    return run.success && at >= context.since && at <= now + 60000 && context.available(run);
  }).sort((a, b) => Date.parse(b.run.finished) - Date.parse(a.run.finished));
}

// Dismissing a discrepancy is local to this project. It must never suppress
// printer history or prevent a normal match after a corrected G-code import.
function ignoredIds(value: unknown): string[] | null {
  return Array.isArray(value) && value.length <= 150 && value.every(id => typeof id === "string" && id) ? value : null;
}

export function ignoredEstimates(key: string, storage?: LocalPreferenceStorage): string[] {
  return readVersionedLocalPreference({ key: key + ":ignoredEstimates", version: 1, storage,
    normalize: ignoredIds, fallback: [] });
}

export function ignoreEstimate(key: string, id: string, ignore: boolean, storage?: LocalPreferenceStorage) {
  const ids = ignoredEstimates(key, storage).filter(item => item !== id);
  if (ignore) ids.push(id);
  const value = ids.slice(-150);
  return JSON.stringify({ value, version: 1 }).length <= MAX_LOCAL_PREFERENCE_LENGTH &&
    writeVersionedLocalPreference({ key: key + ":ignoredEstimates", value, version: 1, storage, normalize: ignoredIds });
}

// Use the same day of history as the review card. This also covers a printer
// that finished just before the archive action reached local storage.
export function restoredReviews(model: SavedModel, models: SavedModel[], generation: number,
  histories: History[], now: number, storage?: LocalPreferenceStorage): RunReview[] {
  const { scope, project: { digest } } = model;
  const context = reviewContext(model, models, storage);
  if (!context || !digest) return [];
  const project = withEstimates(scope, model.project, storage);
  const since = Math.max(now - 86400000, context.since);
  const result: RunReview[] = [];
  for (const { printerId, printer, runs } of histories) {
    for (const [plate, attempts] of projectAttempts(project, runs)) {
      for (const run of attempts) {
        const at = Date.parse(run.finished);
        if (!run.success || at < since || at > now + 60000 || !context.available(run)) continue;
        context.used.add(run.id);
        result.push({ scope, generation, digest, printerId, printer, plate, run });
      }
    }
  }
  return result.sort((a, b) => Date.parse(b.run.finished) - Date.parse(a.run.finished));
}
