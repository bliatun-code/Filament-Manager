import type { productionTargets } from "./inventory_plate_targets";
import type { PlateSupply, projectMaterials } from "./project_materials";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";

function normalize(value: unknown): number[] | null {
  return Array.isArray(value) && value.length <= 256 && new Set(value).size === value.length &&
    value.every(id => Number.isSafeInteger(id) && id > 0) ? value : null;
}

export function readOrder(key: string | null, storage?: LocalPreferenceStorage): number[] {
  return key ? readVersionedLocalPreference({ key: key + ":order", version: 1, normalize, fallback: [], storage }) : [];
}

export function saveOrder(key: string | null, value: number[], storage?: LocalPreferenceStorage) {
  return !!key && writeVersionedLocalPreference({ key: key + ":order", version: 1, normalize, value, storage });
}

type Plan = ReturnType<typeof productionTargets>;
type Supply = ReturnType<typeof projectMaterials>;
type Job = { index: number; pending: number; lines: PlateSupply["lines"] };
type Hold = { index: number; count: number; reason: "waiting" | "partial" | "missing" | "review" | "inUse" };

// A 3MF material ID isn't a slot number. Favor consecutive jobs sharing
// rolls without inventing a tray layout or predicting exact slot changes.
function suggested(jobs: Job[]) {
  const pending = jobs.slice().sort((a,b) => a.index - b.index);
  const order: Job[] = [];
  let prior = new Set<string>();
  while (pending.length) {
    let best = 0;
    let leastNew = Infinity;
    let mostShared = -1;
    for (const [i, job] of pending.entries()) {
      let loads = 0;
      let shared = 0;
      for (const line of job.lines) {
        if (prior.has(line.choice!.id)) shared++;
        else if (line.state === "load") loads++;
      }
      if (loads < leastNew || (loads === leastNew && shared > mostShared)) {
        best = i;
        leastNew = loads;
        mostShared = shared;
      }
    }
    const [job] = pending.splice(best, 1);
    order.push(job);
    prior = new Set(job.lines.map(line => line.choice!.id));
  }
  return order;
}

export function plateOrder(plan: Plan, supply: Supply, preference: number[]) {
  const eligible: Job[] = [];
  const held: Hold[] = [];
  for (const [index, { state, lines }] of supply.byPlate) {
    const pending = plan.rows.get(index)!.pending;
    const stage = plan.stage(index);
    const reason = stage === "waiting" || stage === "partial" ? stage :
      state === "ready" || state === "load" ? null : state;
    if (reason) held.push({ index, count: pending, reason });
    else eligible.push({ index, pending, lines });
  }
  const ordered = suggested(eligible);
  const rank = new Map(preference.map((index, i) => [index, i]));
  if (rank.size) ordered.sort((a,b) => (rank.get(a.index) ?? Infinity) - (rank.get(b.index) ?? Infinity));

  // Reserve only whole, feasible copies across ALL colors. Work in
  // hundredths of a gram and never expand a large target into individual jobs.
  const used = new Map<string, number>();
  const jobs = ordered.map(({ index, pending, lines }) => {
    const materials = lines.map(line => {
      const amount = line.amount!;
      const rolls = line.candidates.filter(c => c.state !== "review").map(c => ({
        id: c.id, loaded: c.state === "ready", capacity: Math.floor((c.free - (used.get(c.id) ?? 0)) / amount),
      })).sort((a,b) => Number(b.loaded) - Number(a.loaded));
      return { amount, rolls, color: line.color, capacity: rolls.reduce((sum, r) => sum + r.capacity, 0) };
    });
    const count = Math.min(pending, ...materials.map(m => m.capacity));
    const rolls = [];
    for (const material of materials) {
      let left = count;
      for (const roll of material.rolls) {
        const copies = Math.min(left, roll.capacity);
        if (!copies) continue;
        used.set(roll.id, (used.get(roll.id) ?? 0) + copies * material.amount);
        rolls.push({ id: roll.id, color: material.color, copies, offset: count - left, loaded: roll.loaded });
        left -= copies;
        if (!left) break;
      }
    }
    if (count < pending) held.push({ index, count: pending - count, reason: "review" });
    return { index, count, rolls };
  });
  return { jobs, held, next: jobs.find(job => job.count > 0)?.index };
}
