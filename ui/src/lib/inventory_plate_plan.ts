import { MAX_LOCAL_PREFERENCE_LENGTH, readVersionedLocalPreference, writeVersionedLocalPreference,
  type LocalPreferenceStorage } from "./local_preference_storage";
import type { ProjectRun } from "./tauri_printer_client";
import type { PrinterEstimate } from "./project_printer_estimates";
import type { SelectedProject } from "./tauri_project_client";
import { comparePlate } from "./inventory_project_match";

export const stages = ["planned", "waiting", "partial", "completed"] as const;
export type Stage = typeof stages[number];
export type Defect = "color" | "other";
export type Change = {
  stage: Stage; at: number; copy?: boolean; reconcile?: boolean;
  defect?: Defect | null; reviewOf?: number;
  run?: Pick<ProjectRun, "id" | "finished" | "grams" | "seconds" | "estimated" | "colors" | "filaments" | "cost"> &
    { printer: string; printerId?: string; failed?: boolean; automatic?: true; printerEstimate?: PrinterEstimate };
};
export type Journal = Record<number, Change[]>;

export function linkedRun(run: ProjectRun, printer: string, printerId?: string): NonNullable<Change["run"]> {
  return { id: run.id, finished: run.finished, grams: run.grams, printer, printerId,
    seconds: run.seconds, colors: run.colors, filaments: run.filaments, cost: run.cost,
    estimated: run.estimated, failed: !run.success || undefined };
}

export function planKey(scope: string | null, digest?: string) {
  return scope && digest && /^[a-f0-9]{64}$/.test(digest) ? scope + ":plates:" + digest : null;
}

export function validRunDetails(run: Pick<ProjectRun, "seconds" | "estimated" | "colors" | "filaments" | "cost" | "grams">) {
  return (run.colors == null || (Array.isArray(run.colors) && run.colors.length <= 16 &&
    run.colors.every(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)))) &&
    (run.filaments == null || (Array.isArray(run.filaments) && run.filaments.length <= 64 &&
      run.filaments.every(name => typeof name === "string" && name.trim() && name.length <= 512))) &&
    (run.seconds == null || (Number.isSafeInteger(run.seconds) && run.seconds > 0)) &&
    (run.estimated == null || typeof run.estimated === "boolean") &&
    (run.grams === null || (Number.isFinite(run.grams) && run.grams >= 0)) &&
    (run.cost == null || (run.grams != null && typeof run.cost === "object" && !Array.isArray(run.cost) &&
      Object.entries(run.cost).every(([key, amount]) => /^[A-Z]{3}$/.test(key) && Number.isFinite(amount) && amount >= 0)));
}

function changes(value: unknown): Change[] | null {
  if (!Array.isArray(value)) return null;
  for (const [position, change] of value.entries()) {
    if (!change || !stages.includes(change.stage) || !Number.isSafeInteger(change.at) ||
      !Number.isFinite(new Date(change.at).getTime()) ||
      (change.copy !== undefined && typeof change.copy !== "boolean") ||
      (change.reconcile !== undefined && typeof change.reconcile !== "boolean")) return null;
    if (change.defect != null && change.defect !== "color" && change.defect !== "other") return null;
    if (change.reviewOf !== undefined) {
      const i = change.reviewOf;
      if (!Number.isSafeInteger(i) || i < 0 || i >= position || change.run || change.defect === undefined ||
        value[i].reviewOf !== undefined || value[i].stage !== "completed" || value[i].run?.failed) return null;
    } else if (change.defect && (change.stage !== "completed" || change.run?.failed)) return null;
    const { run } = change;
    if (run === undefined) continue;
    if (!run || (change.stage !== "completed" && run.failed !== true) ||
      (run.failed !== undefined && typeof run.failed !== "boolean") ||
      (run.automatic !== undefined && (run.automatic !== true || run.failed || change.reconcile || !run.id || !run.printerId)) ||
      typeof run.id !== "string" || typeof run.printer !== "string" ||
      typeof run.finished !== "string" || !Number.isFinite(Date.parse(run.finished)) ||
      !validRunDetails(run)) return null;
  }
  return value;
}

// Automatic edits must distinguish a missing journal from an unreadable one.
export function journalEntries(raw: string | null): Change[] | null {
  if (raw === null) return [];
  if (raw.length > MAX_LOCAL_PREFERENCE_LENGTH) return null;
  try {
    const data = JSON.parse(raw);
    return data?.version === 1 ? changes(data.value) : null;
  } catch { return null; }
}

export function readJournal(key: string | null, indices: number[], storage?: LocalPreferenceStorage): Journal {
  if (!key) return {};
  return Object.fromEntries(indices.map(index => [index, readVersionedLocalPreference({
    key: key + ":" + index, version: 1, fallback: [], normalize: changes, storage,
  })]));
}

export function saveChanges(key: string | null, index: number, value: Change[], storage?: LocalPreferenceStorage) {
  if (!key || JSON.stringify({ version: 1, value }).length > MAX_LOCAL_PREFERENCE_LENGTH) return false;
  return writeVersionedLocalPreference({ key: key + ":" + index, value, version: 1, normalize: changes, storage });
}

export function plateProgress(indices: number[], journal: Journal, active: number | null, needsMore?: (index: number) => boolean) {
  const stage = (index: number): Stage => {
    const saved = journal[index]?.at(-1)?.stage ?? "planned";
    return saved === "completed" && needsMore?.(index) ? "planned" : saved;
  };
  const remaining = indices.filter(index => stage(index) !== "completed");
  const ready = remaining.filter(index => index !== active && stage(index) === "planned");
  const next = active == null ? ready[0] : ready.find(index => index > active) ?? ready[0];
  return { stage, remaining, next };
}

export type EstimateDifference = { index: number; name: string | null; planned: number; reported: number; run: ProjectRun };

// Keep differing estimates out of ordinary matches, completion and usage.
// Only the explicit review UI may offer to link these jobs.
export function compareProjectRuns(project: SelectedProject, runs: ProjectRun[] = []) {
  const attempts = new Map<number, ProjectRun[]>();
  const differences: EstimateDifference[] = [];
  if (!Array.isArray(runs)) return { attempts, differences };
  const compare = comparePlate(project);
  const seen = new Set<string>();
  for (const run of runs.slice(0, 150)) {
    if (!run || !validRunDetails(run) || typeof run.success !== "boolean" || typeof run.id !== "string" ||
      !run.id || seen.has(run.id) || !Number.isFinite(Date.parse(run.finished))) continue;
    const result = compare(run);
    if (!result) continue;
    seen.add(run.id);
    if (result.kind === "different") {
      if (run.success) differences.push({ ...result, run });
      continue;
    }
    const list = attempts.get(result.index) ?? [];
    list.push(run);
    attempts.set(result.index, list);
  }
  return { attempts, differences };
}

export function projectAttempts(project: SelectedProject, runs?: ProjectRun[]) {
  return compareProjectRuns(project, runs).attempts;
}

// Older journals stored status changes and run links together. Several marks
// of "completed" alone are not evidence of separate physical prints.
export function printCount(entries: Change[]) {
  const linked = new Set<string>();
  type Copy = Change & { position: number };
  const failures = new Map<string, Copy>();
  const copies = new Map<number, Copy>();
  for (const [position, entry] of entries.entries()) {
    if (entry.reviewOf !== undefined) {
      const original = copies.get(entry.reviewOf);
      if (original) original.defect = entry.defect;
      continue;
    }
    if (entry.run?.failed) {
      if (!linked.has(entry.run.id)) failures.set(entry.run.id, { ...entry, position });
      continue;
    }
    if (entry.stage !== "completed") continue;
    if (entry.run) {
      if (linked.has(entry.run.id)) continue;
      if (entry.reconcile) {
        const manual = [...copies.values()].reverse().find(copy => !copy.run && !copy.defect);
        if (manual) copies.delete(manual.position);
      }
      failures.delete(entry.run.id);
      linked.add(entry.run.id);
    } else if (!entry.copy && (entry.copy !== undefined || copies.size)) continue;
    copies.set(position, { ...entry, position });
  }
  const attempts = [...copies.values()];
  const prints = attempts.filter(copy => !copy.defect);
  const manual = prints.filter(copy => !copy.run).length;
  const used = prints.reduce<number | null>((sum, copy) =>
    sum == null || copy.run?.grams == null ? null : sum + copy.run.grams, 0);
  return { failures, linked, manual, count: prints.length, used: prints.length ? used : null, prints, attempts };
}

// Reviews refer to a position in this plate's append-only journal. Undo
// removes the last event, leaving the printer's original result untouched.
export function reviewPrint(entries: Change[], position: number, defect: Defect | null, at = Date.now()) {
  const copy = printCount(entries).attempts.find(item => item.position === position);
  if (!copy || (copy.defect ?? null) === defect) return entries;
  return [...entries, { at, stage: entries.at(-1)!.stage, reviewOf: position, defect }];
}

// Reviews point at the original journal position. Removing a specific print
// must not move another print's defect to the wrong copy.
export function undoAutomaticPrint(entries: Change[], position: number): Change[] {
  if (!entries[position]?.run?.automatic) return entries;
  const positions = new Map<number, number>();
  const kept: Change[] = [];
  for (const [index, event] of entries.entries()) {
    if (index === position || event.reviewOf === position) continue;
    positions.set(index, kept.length);
    kept.push(event.reviewOf == null ? event : { ...event, reviewOf: positions.get(event.reviewOf) });
  }
  return kept;
}

export function recordPrint(entries: Change[], event: Change, extra = false): Change[] {
  const { linked, manual, count, failures } = printCount(entries);
  if (event.run) {
    if (linked.has(event.run.id) || failures.has(event.run.id)) return entries;
    if (event.run.failed) return [...entries, { ...event, stage: entries.at(-1)?.stage ?? "planned" }];
    // Reconcile a manual copy without changing its history, so Undo works.
    return [...entries, { ...event, reconcile: !event.defect && !extra && manual > 0 }];
  }
  return [...entries, { ...event, copy: event.stage === "completed" && (extra || count === 0) }];
}
