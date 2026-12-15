import type { InventorySpool } from "./inventory_list_model";
import type { productionTargets } from "./inventory_plate_targets";
import { isOlderThanMinutes } from "./printer_live_display";
import type { ProjectPreview } from "./tauri_project_client";
import type { InventoryPrinterSlotOption } from "./use_inventory_printer_slots";

type Plate = ProjectPreview["plates"][number];
type Slot = Pick<InventoryPrinterSlotOption, "printerId" | "slotId" | "liveLoaded" | "liveMqttConnected" |
  "spoolFilamentName" | "spoolColorName" | "livePrinterLastSeenAt" | "liveExactMatch" | "liveMatchedInventorySpoolId" | "liveFilamentType" | "liveColorHex">;
export type MaterialStock = {
  colors: ReadonlyMap<string, { rolls: Pick<InventorySpool, "id" | "material" | "remainingGrams">[] }>;
  assigned: ReadonlyMap<string, Slot>;
  reservations: ReadonlyMap<string, number>;
  printerId?: string;
};
export type Readiness = "ready" | "load" | "review" | "missing";
type Need = { key: string; color: string; material: string; amount: number | null };
const units = (grams: number) => Math.round(grams * 100);

// Keep each plate independent for choosing the next job. The project total
// groups the same material across copies and plates before comparing stock.
function addNeed(map: Map<string, Need>, need: Need, copies: number) {
  const prior = map.get(need.key);
  const amount = need.amount == null || prior?.amount === null ? null : (prior?.amount ?? 0) + need.amount * copies;
  map.set(need.key, { ...need, amount });
}

function requirements(plate: Plate) {
  const needs = new Map<string, Need>();
  for (const m of plate.materials) {
    const color = m.color?.slice(0, 7).toUpperCase() ?? "";
    const material = m.material?.trim().toUpperCase() ?? "";
    const grams = plate.materials.length === 1 ? plate.grams ?? m.grams : m.grams;
    const amount = grams != null && Number.isFinite(grams) && units(grams) > 0 ? units(grams) : null;
    addNeed(needs, { color, material, key: JSON.stringify([color, material]), amount }, 1);
  }
  return [...needs.values()];
}

function assess(need: Need, stock: MaterialStock, inUse: boolean) {
  const { color, material, amount } = need;
  const valid = /^#[0-9A-F]{6}$/.test(color) && !!material;
  const rolls = valid ? stock.colors.get(color)?.rolls ?? [] : [];
  let available = 0;
  let unknown = !valid;
  const candidates: { id: string; slot?: Slot; state: Readiness; free: number }[] = [];
  let lastExact: typeof candidates[number] | undefined;
  for (const roll of rolls) {
    if (roll.material.trim().toUpperCase() !== material) continue;
    if (roll.remainingGrams == null || !Number.isFinite(roll.remainingGrams)) {
      unknown = true;
      continue;
    }
    const free = Math.max(0, units(roll.remainingGrams) - units(stock.reservations.get(roll.id) ?? 0));
    available += free;
    if (!free || (amount != null && free < amount)) continue;
    const slot = stock.assigned.get(roll.id);
    const here = !!stock.printerId && slot?.printerId === stock.printerId;
    const exact = here && slot?.liveLoaded && slot.liveExactMatch && slot.liveMatchedInventorySpoolId === roll.id
      && (!slot.liveFilamentType || slot.liveFilamentType.toUpperCase() === material)
      && (!slot.liveColorHex || slot.liveColorHex.replace(/^#/, "").slice(0, 6).toUpperCase() === color.slice(1));
    const loaded = exact && slot.liveMqttConnected && !isOlderThanMinutes(slot.livePrinterLastSeenAt, 2);
    const state: Readiness = loaded ? "ready" : here || !stock.printerId ? "review" : "load";
    const candidate = { id: roll.id, slot, state, free } as const;
    candidates.push(candidate);
    if (exact) lastExact ??= candidate;
  }
  // A stale RFID match can identify a roll to check, never prove readiness.
  // With no estimate, do not pick an arbitrary roll among same-color variants.
  const choice = candidates.find(c => c.state === "ready") ?? lastExact ??
    (amount == null && candidates.length > 1 ? undefined : candidates.find(c => c.state === "load") ?? candidates[0]);
  const shortage = !unknown && amount != null ? Math.max(0, amount - available) : null;
  const state: Readiness = (shortage != null && shortage > 0) || (!unknown && !available) ? "missing"
    : amount == null || inUse ? "review" : choice?.state ?? "review";
  return { ...need, available: unknown ? null : available, shortage, choice, candidates, state };
}

export type PlateSupply = { state: Readiness; lines: ReturnType<typeof assess>[] };

export function projectMaterials(plates: Plate[], plan: ReturnType<typeof productionTargets>, stock: MaterialStock) {
  const totals = new Map<string, Need>();
  const byPlate = new Map<number, PlateSupply>();
  const inputs = plates.map(plate => ({ index: plate.index, needs: requirements(plate), row: plan.rows.get(plate.index)! }));
  const inUse = new Set(inputs.filter(p => p.row.missing > p.row.pending).flatMap(p => p.needs.map(n => n.key)));
  for (const { index, needs, row } of inputs) {
    if (!row.pending) continue;
    for (const need of needs) addNeed(totals, need, row.pending);
    const lines = needs.map(need => assess(need, stock, inUse.has(need.key)));
    const states = new Set(lines.map(line => line.state));
    const state = states.has("missing") ? "missing" : !lines.length || states.has("review") ? "review"
      : states.has("load") ? "load" : "ready";
    byPlate.set(index, { state, lines });
  }
  return { byPlate, totals: [...totals.values()].map(need => assess(need, stock, inUse.has(need.key))) };
}
