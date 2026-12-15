import { planKey, projectAttempts } from "./inventory_plate_plan";
import { withEstimates } from "./inventory_plate_revision";
import { closedRounds, previousRunIds } from "./project_rounds";
import type { LocalPreferenceStorage } from "./local_preference_storage";
import type { SavedModel } from "./project_library";
import type { ProjectRun } from "./tauri_printer_client";
import type { RunReview } from "./project_completion";

type History = { printerId: string; printer: string; runs: ProjectRun[] };

// Use the same day of history as the review card. This also covers a printer
// that finished just before the archive action reached local storage.
export function restoredReviews(model: SavedModel, models: SavedModel[], generation: number,
  histories: History[], now: number, storage?: LocalPreferenceStorage): RunReview[] {
  const { scope, project: { digest } } = model;
  const key = planKey(scope, digest);
  if (!key || !digest || model.archived) return [];
  const project = withEstimates(scope, model.project, storage);
  const rounds = closedRounds(key, storage);
  const since = Math.max(now - 86400000, rounds.at(-1)?.closed ?? 0);
  const used = previousRunIds(key, project.plates.map(p => p.index), rounds.length + 1, storage);
  const peers = models.filter(m => m.scope === scope && m.project.digest !== digest)
    .map(m => withEstimates(scope, m.project, storage));
  const result: RunReview[] = [];
  for (const { printerId, printer, runs } of histories) {
    for (const [plate, attempts] of projectAttempts(project, runs)) {
      for (const run of attempts) {
        const at = Date.parse(run.finished);
        if (!run.success || at < since || at > now + 60000 || used.has(run.id)) continue;
        // Two revisions may have the same filename, plate and sliced weight.
        if (peers.some(other => projectAttempts(other, [run]).size)) continue;
        used.add(run.id);
        result.push({ scope, generation, digest, printerId, printer, plate, run });
      }
    }
  }
  return result.sort((a, b) => Date.parse(b.run.finished) - Date.parse(a.run.finished));
}
