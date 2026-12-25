import { plateProgress, printCount, type Journal } from "./inventory_plate_plan";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import type { ProjectPreview } from "./tauri_project_client";

export type PlateTargets = { sets: number; perSet: Record<number, number> };
export const singleSet: PlateTargets = { sets: 1, perSet: {} };

function quantity(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 9999;
}

export function targets(value: unknown): PlateTargets | null {
  const data = value as PlateTargets | null;
  if (!data || !quantity(data.sets) || !data.perSet || typeof data.perSet !== "object" || Array.isArray(data.perSet)) return null;
  const perSet: Record<number, number> = {};
  for (const [id, n] of Object.entries(data.perSet)) {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || !quantity(n)) return null;
    if (n !== 1) perSet[Number(id)] = n;
  }
  return Object.keys(perSet).length <= 256 ? { sets: data.sets, perSet } : null;
}

export function readTargets(key: string | null, storage?: LocalPreferenceStorage): PlateTargets {
  return key ? readVersionedLocalPreference({ key: key + ":targets", version: 1, normalize: targets, fallback: singleSet, storage }) : singleSet;
}

export function saveTargets(key: string | null, value: PlateTargets, storage?: LocalPreferenceStorage) {
  return !!key && writeVersionedLocalPreference({ key: key + ":targets", version: 1, normalize: targets, value, storage });
}

// Only successful copies count toward a set. Keep actual counts when a goal
// is reduced, and never count one plate's surplus against another's deficit.
export function productionTargets(plates: ProjectPreview["plates"], journal: Journal, active: number | null, goal: PlateTargets) {
  let readySets = Infinity;
  let jobs = 0;
  let outstanding = 0;
  let future = 0;
  // The production total includes the active copy. The upcoming needs
  // below reserve material only for copies that have yet to start.
  let targetGrams: number | null = 0;
  let grams: number | null = 0;
  let seconds: number | null = 0;
  const rows = new Map(plates.map(plate => {
    const i = plate.index;
    const perSet = goal.perSet[i] ?? 1;
    const target = goal.sets * perSet;
    const prints = printCount(journal[i] ?? []);
    const missing = Math.max(0, target - prints.count);
    const pending = Math.max(0, missing - Number(i === active));
    readySets = Math.min(readySets, Math.floor(prints.count / perSet));
    jobs += prints.count;
    outstanding += missing;
    future += pending;
    targetGrams = targetGrams == null || plate.grams == null ? null : targetGrams + target * plate.grams;
    if (pending) {
      grams = grams == null || plate.grams == null ? null : grams + pending * plate.grams;
      seconds = seconds == null || plate.seconds == null ? null : seconds + pending * plate.seconds;
    }
    return [i, { ...prints, target, missing, pending }] as const;
  }));
  const indices = [...rows.keys()].sort((a, b) => a - b);
  const progress = plateProgress(indices, journal, active, index => !!rows.get(index)?.missing);
  const repeat = active != null && rows.get(active)?.pending && progress.stage(active) === "planned" ? active : undefined;
  return { ...progress, next: progress.next ?? repeat, rows, readySets: plates.length ? readySets : 0,
    jobs, outstanding, future, targetGrams, grams, seconds };
}
