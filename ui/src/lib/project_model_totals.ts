import type { productionTargets } from "./inventory_plate_targets";
import type { GalleryRun } from "./project_gallery";
import { projectUsage } from "./project_history";
import { projectTitle } from "./project_name";
import { projectPrints } from "./project_prints";
import { projectSwatches } from "./project_rounds";

type Round = GalleryRun & { plan: Pick<ReturnType<typeof productionTargets>, "rows"> & { savedColors?: string[] } };
type Print = GalleryRun["history"]["prints"][number];
type StandardCost = (row: Round["row"], run: NonNullable<Print["run"]>) => Record<string, number> | undefined;

function printColors(row: Round, { run }: Print) {
  if (run?.colors?.length) return run.colors;
  // The captured plate describes exactly the first session. A later copy
  // may use another roll even if the printer reused the entire G-code file.
  if (!run || row.round !== 0 || run.id !== row.project.historyRun) return [];
  if (row.plan.savedColors?.length) return row.plan.savedColors;
  const original = row.row.project;
  return original.modelDigest || original.slicedDigest || original.enriched ? [] : projectSwatches(original);
}

export function projectCardColors(row: Round) {
  if (!row.project.historyRun || (row.status !== "completed" && row.status !== "archived")) {
    return row.plan.savedColors ?? projectSwatches(row.project);
  }
  const copies = row.history.prints.filter(p => !p.run?.failed && !p.defect);
  return [...new Set(copies.flatMap(p => printColors(row, p)).map(color => color.toUpperCase()))].slice(0, 8);
}

function totals<T extends Round>(key: string, rows: T[], owned: Map<GalleryRun, Print[]>, standardCost: StandardCost) {
  let first: { row: T; at: number; id: string } | undefined;
  let covered = 0;
  let required = 0;
  let failed = 0;
  let rejected = 0;
  const prints: Print[] = [];
  const colors = new Set<string>();
  const standard = new Map<string, number>();
  let estimated = 0;
  for (const row of rows) {
    const accepted = new Map<number, number>();
    const events = owned.get(row) ?? [];
    for (const print of events) {
      prints.push(print);
      const run = print.run;
      // The library sorts by last edit. Name the group from its earliest
      // verified capture, even when that production round is now in history.
      if (row.round === 0 && run && !run.failed && run.id === row.project.historyRun &&
          (!first || print.at < first.at || (print.at === first.at && run.id < first.id))) {
        first = { row, at: print.at, id: run.id };
      }
      if (run && !run.failed && row.project.historyRun && run.cost == null && run.grams != null && run.grams > 0) {
        const prices = Object.entries(standardCost(row.row, run) ?? {});
        if (prices.length && prices.every(([code, amount]) => /^[A-Z]{3}$/.test(code) && Number.isFinite(amount) && amount >= 0)) {
          estimated++;
          for (const [code, amount] of prices) standard.set(code, (standard.get(code) ?? 0) + amount);
        }
      }
      if (print.run?.failed) failed++;
      else if (print.defect) rejected++;
      else {
        for (const color of printColors(row, print)) colors.add(color.toUpperCase());
        accepted.set(print.index, (accepted.get(print.index) ?? 0) + 1);
      }
    }
    // A passive capture can describe a job already counted in an authored
    // project. Its implicit first copy is not a second production target.
    const capture = row.round === 0 && row.project.historyRun;
    const duplicate = capture && !events.some(p => p.run?.id === capture) &&
      row.history.prints.find(p => p.run?.id === capture);
    for (const [index, plate] of row.plan.rows) {
      const target = plate.target - Number(!!duplicate && duplicate.index === index);
      required += target;
      // Surplus on an old plate cannot complete a new production run.
      covered += Math.min(target, accepted.get(index) ?? 0);
    }
  }
  const usage = projectUsage(prints);
  // Keep the standard separate from recorded costs. Only a complete estimate
  // can be shown as a total, with the standard-price share labelled below it.
  const combined = estimated && usage.priced + estimated === usage.count ? new Map(usage.costs) : undefined;
  if (combined) for (const [code, amount] of standard) combined.set(code, (combined.get(code) ?? 0) + amount);
  const original = first?.row ?? rows[0];
  const title = projectTitle(original.project.filename, original.displayName);
  return { key, title, rows, required, covered, failed, rejected, colors: [...colors], usage, standard, estimated, combined };
}

export type ModelGroup<T extends Round = Round> = ReturnType<typeof totals<T>>;

// Assign sessions before filtering the library. Each underlying card retains
// its own journal and its original digest + round navigation target.
export function projectModelTotals<T extends Round>(items: T[], verified: Map<string, T[]>, standardCost: StandardCost) {
  const groups = new Map<T, ModelGroup<T>>();
  if (!verified.size) return groups;
  const unique = new Map(items.map(item => [item.project.digest + ":" + item.round, item]));
  const owned = new Map<GalleryRun, Print[]>();
  for (const { item, print } of projectPrints([...unique.values()])) {
    const events = owned.get(item) ?? [];
    events.push(print);
    owned.set(item, events);
  }
  for (const [key, matches] of verified) {
    const rows = [...new Set(matches.map(item => unique.get(item.project.digest + ":" + item.round)!))];
    if (rows.length < 2) continue;
    const group = totals(key, rows, owned, standardCost);
    for (const item of matches) groups.set(item, group);
  }
  return groups;
}

export function modelCount<T>(rows: T[], groups: Map<T, unknown>) {
  return new Set(rows.map(row => groups.get(row) ?? row)).size;
}
