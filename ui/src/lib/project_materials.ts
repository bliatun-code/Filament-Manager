import type { InventorySpool } from "./inventory_list_model";
import type { productionTargets } from "./inventory_plate_targets";
import { isOlderThanMinutes } from "./printer_live_display";
import { normalizeCapturedHexColor, normalizeCapturedRfidTag } from "./inventory_rfid_payload";
import { projectMaterialType, WIDE_TPU } from "./project_filament";
import { integratedAmsForModel, isExternalSlotId } from "./printer_profiles";
import type { ProjectPreview } from "./tauri_project_client";
import type { InventoryPrinterSlotOption } from "./use_inventory_printer_slots";

type Plate = ProjectPreview["plates"][number];
type Slot = Pick<InventoryPrinterSlotOption, "printerId" | "slotId"> & Partial<InventoryPrinterSlotOption>;
type Roll = Pick<InventorySpool, "id" | "material" | "remainingGrams"> & Partial<Pick<InventorySpool, "filamentName" | "vendor" | "rfidTag">>;
export type MaterialStock = {
  colors: ReadonlyMap<string, { rolls: Roll[] }>;
  assigned: ReadonlyMap<string, Slot>;
  reservations: ReadonlyMap<string, number>;
  printerId?: string;
  printerModel?: string;
};
export type Readiness = "ready" | "load" | "inUse" | "review" | "missing";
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
    const material = projectMaterialType(m);
    const grams = plate.materials.length === 1 ? plate.grams ?? m.grams : m.grams;
    const amount = grams != null && Number.isFinite(grams) && units(grams) > 0 ? units(grams) : null;
    addNeed(needs, { color, material, key: JSON.stringify([color, material]), amount }, 1);
  }
  return [...needs.values()];
}

// The integrated AMS on P3C/H3C reads the spool in its usual slot even
// when the filament takes the bypass. It needs no extra confirmation.
function feedCheck(material: string, model?: string, slot?: Slot) {
  if (material !== "TPU" && material !== WIDE_TPU) return null;
  const printer = model ?? slot?.printerModel;
  if (printer && integratedAmsForModel(printer)) return null;
  if (material === WIDE_TPU) return "diameter";
  if (slot?.amsId && !isExternalSlotId(slot.amsId)) return "external";
  return null;
}

function slotMatch(slot: Slot, roll: Roll, need: Need) {
  if (!slot.liveLoaded || slot.liveMatchedInventorySpoolId !== roll.id) return null;
  // Keep the tray evidence independent of the inventory description.
  // A broad TPU report can identify TPU for AMS via its preset or name.
  const type = projectMaterialType({ material: slot.liveFilamentType || need.material,
    profileId: slot.liveTrayInfoIdx, filamentName: slot.liveFilamentName });
  if (type !== need.material) return null;
  const color = normalizeCapturedHexColor(slot.liveColorHex);
  if (slot.liveExactMatch) return !slot.liveColorHex || color === need.color ? "rfid" : null;

  // A generic TPU preset describes the contents of an already assigned
  // slot. It never selects a spool by itself or substitutes for a missing tag.
  if (type !== "TPU" && type !== WIDE_TPU && type !== "TPU-AMS") return null;
  return slot.liveUntaggedMatch && slot.spoolId === roll.id && !normalizeCapturedRfidTag(roll.rfidTag)
    && slot.amsId && slot.liveFilamentType?.trim() && color === need.color
    && !isOlderThanMinutes(slot.liveLastMetadataSeenAt, 10) ? "profile" : null;
}

function assess(need: Need, stock: MaterialStock, shared?: Need) {
  const { color, material, amount } = need;
  const valid = /^#[0-9A-F]{6}$/.test(color) && !!material;
  const rolls = valid ? stock.colors.get(color)?.rolls ?? [] : [];
  let available = 0;
  let unknown = !valid;
  type Candidate = { id: string; slot?: Slot; state: Readiness; free: number; feedCheck: ReturnType<typeof feedCheck> };
  const candidates: Candidate[] = [];
  let lastExact: typeof candidates[number] | undefined;
  for (const roll of rolls) {
    if (projectMaterialType(roll) !== material) continue;
    if (roll.remainingGrams == null || !Number.isFinite(roll.remainingGrams)) {
      unknown = true;
      continue;
    }
    const free = Math.max(0, units(roll.remainingGrams) - units(stock.reservations.get(roll.id) ?? 0));
    available += free;
    if (!free || (amount != null && free < amount)) continue;
    const slot = stock.assigned.get(roll.id);
    const here = !!stock.printerId && slot?.printerId === stock.printerId;
    const match = here && slot && slotMatch(slot, roll, need);
    const loaded = match && slot.liveMqttConnected && !isOlderThanMinutes(slot.livePrinterLastSeenAt, 2);
    const check = feedCheck(material, stock.printerModel, here ? slot : undefined);
    const state: Readiness = check ? "review"
      : loaded ? "ready" : here || !stock.printerId ? "review" : "load";
    const candidate: Candidate = { id: roll.id, slot, state, free, feedCheck: check };
    candidates.push(candidate);
    if (match === "rfid") lastExact ??= candidate;
  }
  // Keep both the summary and the copy allocator in RFID-first order.
  const readyTag = (c: Candidate) => Number(c.state === "ready" && !!c.slot?.liveExactMatch);
  if (lastExact) candidates.sort((a, b) => readyTag(b) - readyTag(a));
  // A stale RFID match can identify a roll to check, never prove readiness.
  // With no estimate, do not pick an arbitrary roll among same-color variants.
  const choice = candidates.find(c => c.state === "ready") ?? lastExact ??
    (amount == null && candidates.length > 1 ? undefined : candidates.find(c => c.state === "load") ?? candidates[0]);
  const shortage = !unknown && amount != null ? Math.max(0, amount - available) : null;
  // Only call this a wait when the loaded roll can cover the current
  // print and the remaining copies. A swap or an uncertain match needs attention.
  let state: Readiness = choice?.state ?? "review";
  if ((shortage != null && shortage > 0) || (!unknown && !available)) state = "missing";
  else if (amount == null) state = "review";
  else if (shared) {
    state = choice?.state === "ready" && shared.amount != null && choice.free >= shared.amount ? "inUse" : "review";
  }
  return { ...need, available: unknown ? null : available, shortage, choice, candidates, state };
}

export type PlateSupply = { state: Readiness; lines: ReturnType<typeof assess>[] };

function plateReadiness(lines: PlateSupply["lines"], covered: Set<string>): Readiness {
  const states = new Set(lines.map(line => line.state));
  if (states.has("missing")) return "missing";
  if (!lines.length || states.has("review")) return "review";
  // A second color may cover one copy but run out before all waiting plates finish.
  if (states.has("inUse")) return lines.every(line => covered.has(line.key)) ? "inUse" : "review";
  return states.has("load") ? "load" : "ready";
}

export function projectMaterials(plates: Plate[], plan: ReturnType<typeof productionTargets>, stock: MaterialStock) {
  const totals = new Map<string, Need>();
  const byPlate = new Map<number, PlateSupply>();
  const inputs = plates.map(plate => ({ index: plate.index, needs: requirements(plate), row: plan.rows.get(plate.index)! }));
  const shared = new Map<string, Need>();
  for (const { needs, row } of inputs) {
    for (const need of needs) {
      if (row.pending) addNeed(totals, need, row.pending);
      if (row.missing > row.pending) addNeed(shared, need, row.missing - row.pending);
    }
  }
  // Upcoming totals exclude the active copy, even for a repeat of the same plate.
  for (const need of totals.values()) if (shared.has(need.key)) addNeed(shared, need, 1);
  const check = (need: Need) => assess(need, stock, shared.get(need.key));
  const totalLines = [...totals.values()].map(check);
  const covered = new Set(totalLines.filter(line => line.state === "ready" || line.state === "inUse").map(line => line.key));
  for (const { index, needs, row } of inputs) {
    if (!row.pending) continue;
    const lines = needs.map(check);
    byPlate.set(index, { state: plateReadiness(lines, covered), lines });
  }
  return { byPlate, totals: totalLines };
}
