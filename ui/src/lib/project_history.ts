import { projectPrinters } from "./project_preferences";
import { printerKey } from "./project_printers";
import type { productionTargets } from "./inventory_plate_targets";
import type { ProjectRun } from "./tauri_printer_client";

export function projectHistory(plan: ReturnType<typeof productionTargets>, attempts?: Map<number, ProjectRun[]>, scope?: string | null) {
  const printers = projectPrinters(scope);
  let required = 0;
  let measured = 0;
  let grams = 0;
  const prints = [];
  for (const [index, row] of plan.rows) {
    required += row.target;
    for (const event of [...row.attempts, ...row.failures.values()]) {
      const saved = event.run && printers ? printers.run(event.run, index) : event.run;
      // Enrich links made before the journal stored timing and spool costs.
      const source = saved && attempts?.get(index)?.find(r => r.id === saved.id && r.finished === saved.finished && r.success === !saved.failed);
      const enriched = source && saved ? { ...saved, colors: saved.colors?.length ? saved.colors : source.colors, filaments: saved.filaments ?? source.filaments,
        ...((saved.estimated == null || (!saved.grams && Number(source.grams) > 0)) && source.estimated != null && {
          grams: source.grams, seconds: source.seconds, estimated: source.estimated, cost: saved.cost ?? source.cost,
        }),
      } : saved;
      // A successful print with no estimate used to be logged as zero.
      // Keep its journal intact, but do not count that placeholder as a measurement.
      const run = enriched?.grams === 0 && !enriched.failed && enriched.estimated !== false
        ? { ...enriched, grams: null } : enriched;
      if (run?.grams != null) {
        measured++;
        grams += run.grams;
      }
      prints.push({ index, run, position: event.position, defect: event.defect, at: run ? Date.parse(run.finished) : event.at });
    }
  }
  prints.sort((a, b) => b.at - a.at || a.index - b.index);
  return { prints, surplus: plan.jobs - (required - plan.outstanding), grams: measured ? grams : null, measured, required, covered: required - plan.outstanding };
}

type Print = ReturnType<typeof projectHistory>["prints"][number];
type Plate = { index: number; seconds: number | null; grams: number | null };

// Compare the sliced requirement for the successful copies with all attempts,
// including failed jobs. Only a fully priced history can yield a cost per set.
export function productionReport(history: ReturnType<typeof projectHistory>, plates: Plate[], sets: number) {
  const groups = new Map<number, Print[]>();
  for (const print of history.prints) {
    const group = groups.get(print.index) ?? [];
    group.push(print);
    groups.set(print.index, group);
  }
  const byIndex = new Map(plates.map(p => [p.index, p]));
  function summarize(prints: Print[]) {
    const successes = prints.filter(p => !p.run?.failed && !p.defect);
    const planned = (field: "grams" | "seconds") => successes.reduce<number | null>((sum, p) => {
      const amount = byIndex.get(p.index)?.[field];
      return sum == null || amount == null ? null : sum + amount;
    }, 0);
    return { ...projectUsage(prints), completed: successes.length, failed: prints.filter(p => p.run?.failed).length, rejected: prints.filter(p => p.defect).length,
      plannedGrams: planned("grams"), plannedSeconds: planned("seconds"),
    };
  }
  const total = summarize(history.prints);
  const failures = summarize(history.prints.filter(p => p.run?.failed));
  const misprints = summarize(history.prints.filter(p => p.defect));
  const perSet = sets > 0 && total.priced === total.count && total.count > 0
    ? new Map([...total.costs].map(([currency, amount]) => [currency, amount / sets])) : null;
  return { total, failures, misprints, perSet, rows: plates.flatMap(({ index }) => {
    const group = groups.get(index);
    return group ? [{ index, ...summarize(group) }] : [];
  }) };
}

export function projectUsage(prints: Print[]) {
  const costs = new Map<string, number>();
  let priced = 0;
  let estimated = false;
  let grams = 0;
  let weighed = 0;
  let seconds = 0;
  let timed = 0;
  for (const { run } of prints) {
    if (run?.seconds != null) { timed++; seconds += run.seconds; }
    if (run?.grams == null) continue;
    estimated ||= run.estimated !== false;
    weighed++;
    grams += run.grams;
    if (!run.cost || !Object.keys(run.cost).length) continue;
    priced++;
    for (const [currency, amount] of Object.entries(run.cost)) {
      costs.set(currency, (costs.get(currency) ?? 0) + amount);
    }
  }
  return { count: prints.length, weighed, grams, timed, seconds, estimated, priced, costs };
}

export type WasteSource = { label: string; prints: Print[] };

export function wasteReport(sources: WasteSource[], group: "cause" | "printer" | "project" | "plate") {
  const seen = new Set<string>();
  const waste: Print[] = [];
  const groups = new Map<string | undefined, Print[]>();
  for (const { label, prints } of sources) {
    for (const print of prints) {
      const { run, defect, index } = print;
      if (!run?.failed && !defect) continue;
      // One physical session can be linked to more than one saved 3MF.
      if (run) {
        if (seen.has(run.id)) continue;
        seen.add(run.id);
      }
      const key = group === "cause" ? (run?.failed ? "failed" : defect ?? undefined)
        : group === "printer" ? run && printerKey(run.printerId, run.printer) : group === "plate" ? String(index) : label;
      const entries = groups.get(key) ?? [];
      entries.push(print);
      groups.set(key, entries);
      waste.push(print);
    }
  }
  const rows = [...groups].map(([key, prints]) => {
    const run = group === "printer" && prints[0].run;
    return { key: run ? run.printer : key, printerId: run ? run.printerId : undefined, ...projectUsage(prints) };
  })
    .sort((a, b) => b.count - a.count || b.grams - a.grams);
  return { total: projectUsage(waste), rows };
}
