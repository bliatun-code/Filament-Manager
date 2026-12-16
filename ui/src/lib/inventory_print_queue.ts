import type { Project } from "./inventory_ams_projects";
import type { StockShade } from "./inventory_color_map";
import { paletteSize } from "./inventory_palette_library";
import { projectDemand } from "./inventory_project_demand";
import { integratedAmsForModel, isExternalSlotId, isIntegratedAmsUnit, parseMultiMaterialUnitIndex, resolvePrinterModelProfile } from "./printer_profiles";
import type { InventoryPrinterSlotOption } from "./use_inventory_printer_slots";

export function queueUnits(slots: InventoryPrinterSlotOption[]) {
  const units = new Map<string, InventoryPrinterSlotOption[]>();
  for (const slot of slots) {
    if (isExternalSlotId(slot.amsId) || resolvePrinterModelProfile(slot.printerModel).systemKind !== "AMS") continue;
    const key = JSON.stringify([slot.printerId, slot.amsId]);
    const group = units.get(key) ?? [];
    group.push(slot);
    units.set(key, group);
  }
  return Array.from(units, ([key, group]) => {
    group.sort((a, b) => a.slotIndex - b.slotIndex);
    const { printerName, printerModel, amsId } = group[0];
    const rack = integratedAmsForModel(printerModel);
    const name = rack?.name ?? `AMS ${parseMultiMaterialUnitIndex(amsId) ?? 1}`;
    return { key, group, rack, label: `${printerName} · ${name}` };
  }).filter(({ group, rack }) => group.length === (rack?.slots ?? paletteSize)
    && (!rack || isIntegratedAmsUnit(rack, group[0].amsId))
    && group.every((slot, i) => slot.slotIndex === i + 1));
}

type Issue = { key: string; reason: "select" | "missing" | "amount" | "weight" | "short"; shortage?: number };
type Job = { project: Project; loads: number[]; issues: Issue[]; rackSlots?: Setup };

type Setup = (string | null)[];

function afterJob(current: Setup, { project, rackSlots }: Job) {
  const next = (rackSlots ?? project.plan.slots).map(key => key ? project.plan.rolls[key] : null);
  // A roll moved to a new slot cannot remain in its previous slot.
  return next.map((id, i) => id ?? (next.includes(current[i]) ? null : current[i]));
}

// A saved illustration has up to four colours. For a larger rack, pin matching
// spool IDs to their actual positions and prefer empty slots for new loads.
// This is a suggestion for the queue only, never a change to the saved plan.
function rackPlacement(current: Setup, project: Project): Setup {
  const placed = current.map((): string | null => null);
  const missing: number[] = [];
  project.plan.slots.forEach((key, index) => {
    if (!key) return;
    const resident = current.indexOf(project.plan.rolls[key]);
    if (resident >= 0 && !placed[resident]) placed[resident] = key;
    else missing.push(index);
  });
  for (const index of missing) {
    const empty = current.findIndex((id, i) => !id && !placed[i]);
    const target = !placed[index] && !current[index] ? index
      : empty >= 0 ? empty : !placed[index] ? index : placed.indexOf(null);
    placed[target] = project.plan.slots[index];
  }
  return placed;
}

function prepareJob(current: Setup, project: Project, issues: Issue[]): Job {
  const rackSlots = current.length > paletteSize ? rackPlacement(current, project) : undefined;
  const loads = (rackSlots ?? project.plan.slots).flatMap((key, i) =>
    key && project.plan.rolls[key] !== current[i] ? [i] : []);
  return { project, issues, loads, ...(rackSlots && { rackSlots }) };
}

// Each candidate uses the same feasible jobs and priority groups. Recompute
// physical load indices after every move, including the first job.
export function visitQueueOrders(jobs: Job[], initial: Setup, accept: (order: Job[], loads: number) => void,
  prune: (loads: number) => boolean = () => false) {
  if (jobs.length > 7) {
    // Bound long queues to single adjacent swaps within each priority group.
    for (let i = 1; i < jobs.length; i++) {
      if ((jobs[i].project.stage === "ready") !== (jobs[i - 1].project.stage === "ready")) continue;
      const order = jobs.slice();
      [order[i - 1], order[i]] = [order[i], order[i - 1]];
      let current = initial;
      let count = 0;
      const candidate = order.map(job => {
        const next = prepareJob(current, job.project, job.issues);
        count += next.loads.length;
        current = afterJob(current, next);
        return next;
      });
      accept(candidate, count);
    }
    return;
  }
  function visit(path: Job[], pending: Job[], current: Setup, count: number) {
    if (prune(count)) return;
    if (!pending.length) {
      accept(path, count);
      return;
    }
    for (const job of pending) {
      if ((job.project.stage === "ready") !== (pending[0].project.stage === "ready")) break;
      const next = prepareJob(current, job.project, job.issues);
      visit([...path, next], pending.filter(item => item !== job),
        afterJob(current, next), count + next.loads.length);
    }
  }
  visit([], jobs, initial, 0);
}

function minimizeLoads(jobs: Job[], initial: Setup) {
  if (jobs.length < 2 || jobs.length > 7) return jobs;
  let best = jobs;
  let limit = jobs.reduce((sum, job) => sum + job.loads.length, 0);
  visitQueueOrders(jobs, initial, (path, count) => {
    best = path;
    limit = count;
  }, count => count >= limit);
  return best;
}

export function printQueue(projects: Project[], stock: ReadonlyMap<string, StockShade>, initial: Setup) {
  const queue: Job[] = [];
  const review: Job[] = [];
  const active = projects.filter(project => project.stage === "active");
  let current = initial.slice();
  // Ready jobs compete for stock after active reservations. Planned jobs must
  // respect every reservation, even those of ready jobs awaiting another roll.
  for (const ready of [true, false]) {
    const held = projectDemand(ready ? active : projects, stock).reservations;
    const used = new Map(Array.from(held, ([id, grams]) => [id, Math.round(grams * 100)]));
    const pending = projects.filter(project => (project.stage ?? "planned") === (ready ? "ready" : "planned"));
    while (pending.length) {
      let best: Job | undefined;
      for (const project of pending.slice()) {
        const issues: Issue[] = [];
        project.plan.slots.forEach(key => {
          if (!key) return;
          const id = project.plan.rolls[key];
          const roll = stock.get(key)?.rolls.find(item => item.id === id);
          const amount = Math.round(Number(project.plan.grams[key]?.replace(",", ".")) * 100);
          const weight = roll?.remainingGrams;
          if (!id) issues.push({ key, reason: "select" });
          else if (!roll) issues.push({ key, reason: "missing" });
          else if (!(amount > 0)) issues.push({ key, reason: "amount" });
          else if (weight == null || !Number.isFinite(weight)) issues.push({ key, reason: "weight" });
          else {
            const shortage = amount + (used.get(id) ?? 0) - Math.round(weight * 100);
            if (shortage > 0) issues.push({ key, reason: "short", shortage: shortage / 100 });
          }
        });
        if (issues.length) {
          review.push({ project, loads: [], issues });
          pending.splice(pending.indexOf(project), 1);
        } else {
          const candidate = prepareJob(current, project, issues);
          if (!best || candidate.loads.length < best.loads.length) best = candidate;
        }
      }
      if (!best) break;
      const { project } = best;
      queue.push(best);
      pending.splice(pending.indexOf(project), 1);
      current = afterJob(current, best);
      for (const key of project.colors) {
        const id = project.plan.rolls[key];
        used.set(id, (used.get(id) ?? 0) + Math.round(Number(project.plan.grams[key].replace(",", ".")) * 100));
      }
    }
  }
  return { queue: minimizeLoads(queue, initial), review };
}
