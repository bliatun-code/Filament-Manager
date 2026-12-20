import { journalEntries, linkedRun, planKey, recordPrint, saveChanges } from "./inventory_plate_plan";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import { autoMatchPlate } from "./project_auto_match";
import type { WatchedReview } from "./project_completion";
import { projectSummary } from "./project_library";
import { notifyJournal } from "./project_preferences";
import { ignoredEstimates, reviewContext } from "./project_recovery";
import type { ProjectRepository } from "./project_repository";
import { journalKey } from "./project_rounds";

function setting(value: unknown) {
  const option = value as { enabled: boolean; since: number } | null;
  return typeof option?.enabled === "boolean" && Number.isSafeInteger(option.since) && option.since >= 0 ? option : null;
}

export function autoLinkSetting(scope: string, storage?: LocalPreferenceStorage) {
  return readVersionedLocalPreference({ key: scope + ":auto-link-prints", version: 1,
    storage, normalize: setting, fallback: { enabled: true, since: 0 } });
}

export function setAutoLink(scope: string, enabled: boolean, storage?: LocalPreferenceStorage) {
  return writeVersionedLocalPreference({ key: scope + ":auto-link-prints", version: 1,
    storage, normalize: setting, value: { enabled, since: Date.now() } });
}

// Only the desktop observing its own printers may write. Use the same Host
// transaction as explicit project edits, without an optimistic local link.
export async function linkConfirmedPrints(db: ProjectRepository, scope: string, generation: number,
  reviews: WatchedReview[], now: number, settingStorage?: LocalPreferenceStorage) {
  const linked = new Set<string>();
  if (db.target.base_url !== null || db.target.target_generation !== generation || db.saveState !== "saved" ||
      !reviews.some(item => item.autoSince != null)) return linked;
  const option = autoLinkSetting(scope, settingStorage);
  if (!option.enabled) return linked;
  await db.updatePreferences(scope, storage => {
    for (const item of reviews) {
      const { digest, printer, printerId, plate, run, round, seen, autoSince } = item;
      const at = Date.parse(run.finished);
      const model = db.models.get(digest);
      const key = planKey(scope, digest);
      if (!model || !key || model.scope !== scope || item.scope !== scope || item.generation !== generation ||
          !printerId || !printer || autoSince == null || !Number.isFinite(autoSince) || autoSince < option.since ||
          !Number.isFinite(seen) || now - seen > 300000 || at < seen || at <= autoSince || at > now ||
          db.ignored.has(run.id) || ignoredEstimates(key, storage).includes(run.id)) continue;
      // Two printers may finish between polls. Never decide which job to
      // count toward the same plate or assign one execution twice.
      if (reviews.some(other => other !== item && (other.run.id === run.id ||
          (other.digest === digest && other.plate === plate)))) continue;
      const { project, rounds, plan } = projectSummary(model, storage);
      const row = plan.rows.get(plate);
      if (rounds.length !== round || autoSince < Math.max(model.saved, rounds.at(-1)?.closed ?? 0) ||
          !row?.missing || row.manual || plan.stage(plate) !== "planned" ||
          autoMatchPlate(project, run) !== plate ||
          !reviewContext(model, db.models.values(), storage)?.available(run)) continue;
      const journal = journalKey(key, round);
      const entries = journalEntries(storage.getItem(journal + ":" + plate));
      if (!entries || (entries.at(-1)?.at ?? 0) >= at) continue;
      const next = recordPrint(entries, { stage: "completed", at: now,
        run: { ...linkedRun(run, printer, printerId), automatic: true } }, true);
      if (next !== entries && saveChanges(journal, plate, next, storage)) linked.add(run.id);
    }
  });
  if (linked.size) notifyJournal(scope);
  return linked;
}
