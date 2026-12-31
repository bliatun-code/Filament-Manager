import { journalEntries, linkedRun, planKey, recordPrint, saveChanges, validRunDetails } from "./inventory_plate_plan";
import { comparePlate, stem } from "./inventory_project_match";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import { autoMatchPlate } from "./project_auto_match";
import type { WatchedReview } from "./project_completion";
import { projectSummary } from "./project_library";
import { capturedRow, captureKey, modelProof, readProof, saveProof } from "./project_model_identity";
import { notifyJournal } from "./project_preferences";
import { preferredPrinter } from "./project_printer_choice";
import { unslicedStudioModel, withLivePrinterEstimate, withoutPrinterEstimates } from "./project_printer_estimates";
import { ignoredEstimates, reviewContext } from "./project_recovery";
import type { ProjectRepository } from "./project_repository";
import { checkedCurrentRound, journalKey } from "./project_rounds";
import type { SelectedProject } from "./tauri_project_client";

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

// The printer's G-code and the saved 3MF have different digests. Bind the
// live reading to the exact finished execution before using its slice data.
function confirmedMatch(db: ProjectRepository, item: WatchedReview, original: SelectedProject,
  project: SelectedProject, key: string, journal: string, storage: LocalPreferenceStorage) {
  const { digest, plate, printerId, run, seen, failure } = item;
  original = withoutPrinterEstimates(original);
  const raw = original.plates.find(p => p.index === plate);
  const sliced = raw?.grams != null || project.enriched || !!project.slicedDigest;
  const failed = run.success === false;
  if (failed) {
    if (!failure || sliced || run.history_only !== undefined || run.plate_digest !== undefined ||
        run.archived_plate !== true || !run.id?.trim() || run.id !== failure.id || run.started !== failure.started ||
        !validRunDetails(run) || run.plate !== plate || !run.grams || !run.planned_grams || run.grams > run.planned_grams ||
        run.colors?.length !== 1 || run.colors[0].toUpperCase() !== failure.color ||
        item.autoSince !== failure.observedAt || failure.revision !== db.versions.get(digest)) return null;
  } else if (run.success !== true || run.failed_plate_digest !== undefined || failure) return null;
  const proof = failed ? failure?.slice : item.proof;
  if (sliced && run.history_only === undefined) {
    return autoMatchPlate(project, run) === plate ? {} : null;
  }
  const expected = preferredPrinter(journal, storage);
  const started = Date.parse(run.started ?? "");
  if (checkedCurrentRound(key, storage) !== item.round ||
      (storage.getItem(journal + ":printer") != null && expected !== printerId) ||
      !Number.isFinite(started) || started > seen || run.estimated !== true || !run.colors?.length || !run.name) return null;
  if (run.history_only !== undefined) {
    // Only an automatically verified repair carries a local archive digest.
    // A manually supplied file can also match every label and weight.
    if (run.history_only !== true || typeof run.plate_digest !== "string" || !/^[a-f0-9]{64}$/.test(run.plate_digest) ||
        !run.grams || run.grams !== run.planned_grams) return null;
    if (sliced) {
      const archive = project.slicedDigest ?? (!project.enriched && /\.gcode\.3mf$/i.test(project.filename)
        ? project.modelDigest ?? project.digest : undefined);
      return archive === run.plate_digest && autoMatchPlate(project, run) === plate ? {} : null;
    }
  }
  const model = unslicedStudioModel(original);
  if (!proof || (!failed && item.proof?.revision !== db.versions.get(digest)) || !db.hasCurrentOriginal(digest) ||
      !model || !raw?.exportKey || storage.getItem(key + ":estimates") != null ||
      stem(run.name) !== stem(proof.file) || (run.file && stem(run.file) !== stem(proof.file))) return null;
  const { estimate } = proof;
  if (estimate.model !== model || estimate.exportKey !== raw.exportKey || estimate.index !== plate ||
      estimate.digest !== (failed ? run.failed_plate_digest : run.plate_digest) || estimate.grams !== run.planned_grams) return null;
  const live = withLivePrinterEstimate(project, estimate);
  if (failed) return live !== project && comparePlate(live)(run)?.kind === "match" ? {} : null;
  return live !== project && autoMatchPlate(live, run) === plate ? { printerEstimate: estimate } : null;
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
      // The repository is ready and the edit has begun. Consume before
      // staging a failure, even if the write later loses its receipt.
      if (!run.success && item.consumeFailure && !item.consumeFailure()) continue;
      const at = Date.parse(run.finished);
      const model = db.models.get(digest);
      const key = planKey(scope, digest);
      if (!model || !key || model.scope !== scope || item.scope !== scope || item.generation !== generation ||
          !printerId || !printer || autoSince == null || !Number.isFinite(autoSince) || autoSince < option.since ||
          !Number.isFinite(seen) || !Number.isFinite(at) || now - seen > 300000 || at < seen || at <= autoSince || at > now ||
          db.ignored.has(run.id) || ignoredEstimates(key, storage).includes(run.id)) continue;
      // Two printers may finish between polls. Never decide which job to
      // count toward the same plate or assign one execution twice.
      if (reviews.some(other => other !== item && (other.run.id === run.id ||
          (other.digest === digest && other.plate === plate)))) continue;
      const { project, rounds, plan } = projectSummary(model, storage);
      const row = plan.rows.get(plate);
      if (!run.success) {
        const start = Date.parse(run.started ?? "");
        if (!Number.isFinite(start) || start > autoSince || start < Math.max(option.since, model.saved, rounds.at(-1)?.closed ?? 0)) continue;
      }
      if (rounds.length !== round || autoSince < Math.max(model.saved, rounds.at(-1)?.closed ?? 0) ||
          !row?.missing || row.manual || plan.stage(plate) !== "planned" ||
          !reviewContext(model, db.models.values(), storage)?.available(run)) continue;
      const journal = journalKey(key, round)!;
      const evidence = capturedRow(model) ? modelProof(run, printerId) : null;
      if (evidence) {
        const original = readProof(key, model.project.historyRun!, storage);
        if (storage.getItem(captureKey(key, run.id)) != null ||
            (original?.model && evidence.model && original.model !== evidence.model)) continue;
      }
      const match = confirmedMatch(db, item, model.project, project, key, journal, storage);
      if (!match) continue;
      const entries = journalEntries(storage.getItem(journal + ":" + plate));
      if (!entries || (entries.at(-1)?.at ?? 0) >= at) continue;
      const receipt = linkedRun(run, printer, printerId);
      const next = recordPrint(entries, { stage: "completed", at: now,
        run: run.success ? { ...receipt, automatic: true, ...match } : receipt }, true);
      if (next !== entries && saveChanges(journal, plate, next, storage)) {
        if (evidence && !saveProof(key, evidence, storage)) throw new Error("Could not save reprint receipt");
        linked.add(run.id);
      }
    }
  });
  if (linked.size) notifyJournal(scope);
  return linked;
}
