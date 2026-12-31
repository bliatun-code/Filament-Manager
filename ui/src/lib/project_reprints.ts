import { journalEntries, linkedRun, planKey, recordPrint, saveChanges } from "./inventory_plate_plan";
import { comparePlate } from "./inventory_project_match";
import type { LocalPreferenceStorage } from "./local_preference_storage";
import { autoLinkSetting } from "./project_auto_link";
import { calibrationTask, historyDesign } from "./project_history_identity";
import { passiveOnly, projectSummary, type SavedModel } from "./project_library";
import { captureKey, capturedRow, modelProof, saveProof, type ModelProof } from "./project_model_identity";
import { notifyJournal } from "./project_preferences";
import { preferredPrinter } from "./project_printer_choice";
import { ignoredEstimates } from "./project_recovery";
import type { ProjectRepository } from "./project_repository";
import { checkedCurrentRound, journalKey } from "./project_rounds";
import type { ProjectRun } from "./tauri_printer_client";

type Verified = { proof: ModelProof; run: ProjectRun };
type Printer = { id: string; name: string };

// Display evidence can outlive the recent ledger, but an automatic journal
// entry requires both original executions from the trusted local archive.
function verifiedRuns(runs: ProjectRun[], printer: Printer) {
  const verified = new Map<string, Verified>();
  const seen = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.id)) { verified.delete(run.id); continue; }
    seen.add(run.id);
    const proof = modelProof(run, printer.id);
    if (proof) verified.set(run.id, { proof, run });
  }
  return verified;
}

function unambiguousModel(a: ModelProof, b: ModelProof, jobs: Iterable<Verified>) {
  if (a.plate !== b.plate) return false;
  if (a.model && b.model) return a.model === b.model;
  if (!a.preview || a.preview !== b.preview) return false;
  const owners = new Set<string>();
  for (const { proof } of jobs) if (proof.preview === a.preview && proof.model) owners.add(proof.model);
  return owners.size <= 1;
}

function journalRuns(row: SavedModel, storage: LocalPreferenceStorage) {
  const key = planKey(row.scope, row.project.digest);
  if (!key) return;
  const rounds = checkedCurrentRound(key, storage);
  if (rounds == null) return;
  const events = [];
  for (let i = 0; i <= rounds; i++) {
    const journal = journalKey(key, i)!;
    for (const { index } of row.project.plates) {
      const entries = journalEntries(storage.getItem(journal + ":" + index));
      if (!entries) return;
      for (const { run } of entries) if (run) events.push({ run, index, round: i });
    }
  }
  return { key, rounds, events };
}

// Reconcile captured, single-plate repeat rounds only. A user-authored 3MF
// continues to require the normal live confirmation and exact slice checks.
export async function reconcileReprints(db: ProjectRepository, scope: string, generation: number,
  printer: Printer, runs: ProjectRun[], now: number, settings?: LocalPreferenceStorage) {
  const extra = new Set<string>();
  if (db.target.base_url !== null || db.target.target_generation !== generation ||
      db.saveState !== "saved" || !printer.id || !printer.name) return extra;
  const jobs = verifiedRuns(runs, printer);
  if (!jobs.size) return extra;
  const options = autoLinkSetting(scope, settings);
  let changed = false;
  await db.updatePreferences(scope, storage => {
    const used = new Set<string>(db.ignored);
    const plans: SavedModel[] = [];
    const candidates = [];
    for (const row of db.models.values()) {
      if (row.scope !== scope) return;
      const project = row.project;
      const journal = journalRuns(row, storage);
      if (!journal) return; // Missing history could hide a previous link.
      const { key, rounds, events } = journal;
      if (!passiveOnly(row, storage)) plans.push(row);
      if (project.historyRun) used.add(project.historyRun);
      for (const { run } of events) used.add(run.id);
      if (!capturedRow(row) || db.files.has(project.digest!) || project.historyPrinterId !== printer.id) continue;
      let original: ModelProof | undefined;
      for (const { run, round, index } of events) {
        const proof = jobs.get(run.id)?.proof;
        if (!proof || run.failed || run.printerId !== printer.id || run.finished !== proof.finished ||
            run.grams !== proof.grams || proof.plate !== index ||
            (round === 0 ? run.id !== project.historyRun : !run.automatic)) continue;
        if (!round) original = proof;
        if (storage.getItem(captureKey(key, proof.id)) == null) {
          if (!saveProof(key, proof, storage)) throw new Error("Could not save model identity");
          changed = true;
        }
      }
      if (!original || !rounds || !options.enabled || !historyDesign(project)) continue;
      const current = journalKey(key, rounds)!;
      const expected = preferredPrinter(current, storage);
      if ((storage.getItem(current + ":printer") != null && expected !== printer.id) ||
          storage.getItem(key + ":estimates") != null) continue;
      const { rounds: closed } = projectSummary(row, storage);
      const since = Math.max(options.since, row.saved, closed.at(-1)!.closed);
      candidates.push({ row, key, current, since, original });
    }
    if (!candidates.length) return;
    const ordered = [...jobs.values()].sort((a,b) => Date.parse(a.run.finished) - Date.parse(b.run.finished));
    for (const { run, proof } of ordered) {
      const start = Date.parse(run.started ?? "");
      const end = Date.parse(run.finished);
      if (used.has(run.id) || run.history_only || !Number.isFinite(start) || end <= start || end > now ||
          !run.name || !run.file || calibrationTask(run.name) || calibrationTask(run.file)) continue;
      const matches = plans.filter(row => comparePlate(row.project)(run));
      if (matches.length !== 1) continue;
      const choice = candidates.find(item => item.row === matches[0]);
      if (!choice || start < choice.since || !unambiguousModel(choice.original, proof, jobs.values())) continue;
      const { row, current, key } = choice;
      // A receipt survives Undo. Never restore an intentionally removed link
      // on the next timer tick or after an application restart.
      if (storage.getItem(captureKey(key, run.id)) != null || ignoredEstimates(key, storage).includes(run.id)) continue;
      const { plan } = projectSummary(row, storage);
      const index = proof.plate;
      const line = plan.rows.get(index);
      const entries = journalEntries(storage.getItem(current + ":" + index));
      if (!entries || !line || line.manual || (entries.at(-1)?.at ?? 0) >= start) continue;
      if (!line.missing && plan.stage(index) === "completed") {
        // Further copies belong to model history, not to an already met goal.
        extra.add(run.id);
        continue;
      }
      if (!line.missing || plan.stage(index) !== "planned") continue;
      const next = recordPrint(entries, { stage: "completed", at: end,
        run: { ...linkedRun(run, printer.name, printer.id), automatic: true } }, true);
      if (next === entries || !saveChanges(current, index, next, storage)) continue;
      if (!saveProof(key, proof, storage)) throw new Error("Could not save reprint receipt");
      used.add(run.id);
      changed = true;
    }
  });
  if (changed) notifyJournal(scope);
  return extra;
}
