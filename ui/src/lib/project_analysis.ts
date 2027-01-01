import { projectTitle } from "./project_name";
import { readModelTags, tagKey } from "./project_tags";
import type { PlateTargets } from "./inventory_plate_targets";
import { planKey } from "./inventory_plate_plan";
import { projectHistory, projectUsage, type WasteSource } from "./project_history";
import { projectSummary, visibleModel, type SavedModel } from "./project_library";
import { repository } from "./project_repository";
import { roundPlan } from "./project_rounds";
import type { StatisticsPeriod } from "./tauri_client";

// A batch is shared only by attempts in the same model and production run.
type Batch = { model?: { digest: string; name: string }; tags: string[]; perSet: Map<number, number> };
type Print = WasteSource["prints"][number] & { batch?: Batch };

export async function projectPrints(scope: string) {
  return scope ? (await projectPrintSource(scope)).read() : [];
}

// A new price can arrive with no new project revision. Read the scoped
// repository again without polling or keeping a copy of the project artwork.
export async function projectPrintSource(scope: string) {
  const db = await repository(scope);
  await db.refresh();
  return { read: () => collectPrints(scope, db.models.values()), subscribe: db.printers.subscribe };
}

function collectPrints(scope: string, models: Iterable<SavedModel>) {
  return [...models].filter(model => visibleModel(scope, model)).flatMap(model => {
    const { project, displayName, rounds, plan, goal } = projectSummary(model);
    const key = planKey(scope, project.digest)!;
    const tags = readModelTags(key);
    const identity = { digest: project.digest!, name: projectTitle(project.filename, displayName) };
    const prints: Print[] = [];
    function append(run: typeof plan, targets: PlateTargets) {
      const batch = { model: identity, tags, perSet: new Map(project.plates.map(p => [p.index, targets.perSet[p.index] ?? 1])) };
      for (const print of projectHistory(run, undefined, scope).prints) prints.push({ ...print, batch });
    }
    append(plan, goal);
    for (const [index, round] of rounds.entries()) {
      append(roundPlan(project, key, index, round.goal), round.goal);
    }
    return prints;
  });
}

function rejected(print: Print) {
  return !!(print.defect || print.run?.failed);
}

function summary(prints: Print[]) {
  const total = projectUsage(prints);
  const waste = projectUsage(prints.filter(rejected));
  // A missing weight for an entire outcome must not appear as 0% or 100%.
  const covered = (!waste.count || waste.weighed > 0) &&
    (total.count === waste.count || total.weighed > waste.weighed);
  return { total, waste, share: covered && total.grams > 0 ? waste.grams / total.grams : null };
}

function uniqueAttempts(prints: Print[], start: number, end: number) {
  const runs = new Map<string, Print>();
  const selected: Print[] = [];
  for (const print of prints) {
    if (!(print.at >= start && print.at < end)) continue;
    if (!print.run) selected.push(print);
    else {
      // A reused session is one physical attempt, even across saved projects.
      // Match the waste overview if any project rejected the attempt.
      const previous = runs.get(print.run.id);
      if (!previous || (!rejected(previous) && rejected(print))) runs.set(print.run.id, print);
    }
  }
  for (const print of runs.values()) selected.push(print);
  return selected;
}

// Difference between the two boundaries credits a set to its last plate,
// including sets started earlier. Surplus plates never cross a run boundary.
function completedSets(attempts: Print[], start: number) {
  const batches = new Map<Batch, Map<number, { before: number; through: number }>>();
  for (const print of attempts) {
    if (!print.batch || rejected(print)) continue;
    let plates = batches.get(print.batch);
    if (!plates) {
      plates = new Map();
      batches.set(print.batch, plates);
    }
    const copies = plates.get(print.index) ?? { before: 0, through: 0 };
    if (print.at < start) copies.before++;
    copies.through++;
    plates.set(print.index, copies);
  }
  let count = 0;
  for (const [batch, plates] of batches) {
    if (!batch.perSet.size) continue;
    let before = Infinity;
    let through = Infinity;
    for (const [index, needed] of batch.perSet) {
      const copies = plates.get(index);
      before = Math.min(before, Math.floor((copies?.before ?? 0) / needed));
      through = Math.min(through, Math.floor((copies?.through ?? 0) / needed));
    }
    count += through - before;
  }
  return count;
}

export function tagAnalysis(prints: Print[], period: StatisticsPeriod) {
  const start = Date.parse(period.start_at_utc);
  const end = Date.parse(period.end_at_utc);
  const groups = new Map<string, { label: string; prints: Print[] }>();
  for (const print of prints) {
    if (print.at >= end) continue;
    for (const label of print.batch?.tags ?? []) {
      const key = tagKey(label);
      const group = groups.get(key) ?? { label, prints: [] };
      group.prints.push(print);
      groups.set(key, group);
    }
  }
  return [...groups].flatMap(([key, group]) => {
    const attempts = uniqueAttempts(group.prints, -Infinity, end);
    const selected = attempts.filter(p => p.at >= start);
    if (!selected.length) return [];
    return [{ key, label: group.label, sets: completedSets(attempts, start), ...analyze(selected) }];
  }).sort((a, b) => b.sets - a.sets || b.total.count - a.total.count || a.label.localeCompare(b.label));
}

export function productionAnalysis(prints: Print[], period: StatisticsPeriod) {
  return analyze(uniqueAttempts(prints, Date.parse(period.start_at_utc), Date.parse(period.end_at_utc)));
}

function monthDetails(entries: Print[]) {
  const days = new Set<number>();
  const projects = new Map<string, { digest: string; name: string; count: number }>();
  for (const entry of entries) {
    days.add(new Date(entry.at).getDate());
    const model = entry.batch?.model;
    if (!model) continue;
    const row = projects.get(model.digest) ?? { ...model, count: 0 };
    row.count++;
    projects.set(model.digest, row);
  }
  return {
    days: days.size,
    projects: [...projects.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

function analyze(selected: Print[]) {
  const months = new Map<number, Print[]>();
  const frequency = new Map<string, number>();
  let unknown = 0;
  for (const print of selected) {
    const date = new Date(print.at);
    const month = new Date(date.getFullYear(), date.getMonth(), 1).getTime();
    const group = months.get(month) ?? [];
    group.push(print);
    months.set(month, group);
    if (!rejected(print)) continue;
    const names = new Set(print.run?.filaments);
    if (!names.size) unknown++;
    for (const name of names) frequency.set(name, (frequency.get(name) ?? 0) + 1);
  }
  return {
    ...summary(selected), unknown,
    months: [...months].sort(([a], [b]) => b - a).map(([month, entries]) => ({ month, ...summary(entries), ...monthDetails(entries) })),
    filaments: [...frequency].sort(([a, n], [b, m]) => m - n || a.localeCompare(b)),
  };
}
