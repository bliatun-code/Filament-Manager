import { stockShades, type StockShade } from "./inventory_color_map";
import { initialPlan, type AmsPlan } from "./inventory_ams_plan";
import { paletteIdeas } from "./inventory_palette_ideas";
import type { InventorySpool } from "./inventory_list_model";
import { projectMaterialType } from "./project_filament";
import type { SelectedProject } from "./tauri_project_client";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";

export type StudioPlate = SelectedProject["plates"][number];
type Material = StudioPlate["materials"][number];
export type Colors = Record<number, string>;
export type Variant = { name: string; colors: Colors };
const solid = /^#[0-9A-F]{6}$/;
const units = (grams: number) => Math.round(grams * 100);

// One palette entry can drive multiple parts, including parts on other plates.
// Keep IDs independent even if the file uses identical RGB values.
export function originalColors(project: SelectedProject) {
  const colors: Colors = {};
  for (const plate of project.plates) {
    for (const row of plate.materials) {
      const value = row.color?.slice(0, 7).toUpperCase();
      if (value && solid.test(value)) colors[row.id] = value;
    }
  }
  return colors;
}

export function changedColors(base: Colors, colors: Colors): Colors {
  return Object.fromEntries(Object.entries(colors).filter(([id, color]) =>
    Number(id) > 0 && Object.hasOwn(base, id) && solid.test(color) && base[Number(id)] !== color));
}

// Keep the same file stem in Downloads, the project library and Bambu Studio's
// job name. Only generated variants get a suffix, never the imported original.
export function variantFilename(filename: string, digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("Missing variant digest");
  const name = filename.replace(/( - CS-[a-f0-9]{12})?\.3mf$/i, "").normalize("NFC")
    .replace(/[^\p{L}\p{N} _-]/gu, " ").replace(/ +/g, " ").trim();
  const stem = Array.from(name).slice(0, 56).join("").trim() || "Color Studio";
  return stem + " - CS-" + digest.slice(0, 12) + ".3mf";
}

export function studioStock(rolls: InventorySpool[], reservations?: ReadonlyMap<string, number>) {
  const groups = new Map<string, InventorySpool[]>();
  for (const roll of rolls) {
    const type = projectMaterialType(roll);
    if (!type) continue;
    const list = groups.get(type) ?? [];
    list.push(roll);
    groups.set(type, list);
  }
  const byType = new Map<string, StockShade[]>();
  for (const [type, list] of groups) {
    byType.set(type, stockShades(list).filter(shade => shade.point));
  }
  function free(roll: InventorySpool) {
    if (!reservations || roll.remainingGrams == null || !Number.isFinite(roll.remainingGrams)) return null;
    return Math.max(0, units(roll.remainingGrams) - units(reservations.get(roll.id) ?? 0));
  }
  function supply(shade?: StockShade) {
    if (!reservations) return { available: null };
    let roll: InventorySpool | undefined;
    let max = 0;
    let unknown = false;
    for (const candidate of shade?.rolls ?? []) {
      const grams = free(candidate);
      if (grams == null) unknown = true;
      else if (grams > max) { max = grams; roll = candidate; }
    }
    return { roll, available: !max && unknown ? null : max / 100 };
  }
  const shades = (m: Material) => byType.get(projectMaterialType(m)) ?? [];
  return { shades, supply };
}

type StudioStock = ReturnType<typeof studioStock>;
function need(plate: StudioPlate, material: Material) {
  const grams = plate.materials.length === 1 ? plate.grams ?? material.grams : material.grams;
  return grams != null && Number.isFinite(grams) && grams > 0 ? units(grams) : null;
}

export function studioLines(plate: StudioPlate, colors: Colors, stock: StudioStock) {
  const totals = new Map<string, number | null>();
  const group = (m: Material) => JSON.stringify([projectMaterialType(m), colors[m.id]]);
  for (const m of plate.materials) {
    const prior = totals.get(group(m));
    const grams = need(plate, m);
    totals.set(group(m), prior === null || grams == null ? null : (prior ?? 0) + grams);
  }
  return plate.materials.map(m => {
    const key = colors[m.id];
    const shade = stock.shades(m).find(s => s.key === key);
    const { roll, available } = stock.supply(shade);
    const amount = totals.get(group(m)) ?? null;
    const grams = need(plate, m);
    const free = projectMaterialType(m) && key ? available : null;
    return { m, key, shade, roll, available: free, grams: grams == null ? null : grams / 100,
      combined: amount == null ? null : amount / 100,
      enough: amount == null || free == null ? null : units(free) >= amount };
  });
}

export function studioIdeas(plate: StudioPlate, colors: Colors, locked: Set<number>, stock: StudioStock, enough: boolean) {
  const options = plate.materials.filter(m => !locked.has(m.id) && colors[m.id]);
  const choices = new Map<number, StockShade[]>();
  const pool = new Map<string, StockShade>();
  for (const m of options) {
    const amount = need(plate, m);
    const shades = stock.shades(m).filter(shade => {
      const { available } = stock.supply(shade);
      return enough ? available != null && amount != null && units(available) >= amount : available !== 0;
    });
    choices.set(m.id, shades);
    for (const shade of shades) pool.set(shade.key, shade);
  }
  const all = Array.from(pool.values());
  const suggestions = paletteIdeas(all).flat();
  const seen = new Set([JSON.stringify(colors)]);
  return suggestions.flatMap(({ style, colors: order }, round) => {
    const used = new Set(plate.materials.filter(m => locked.has(m.id)).map(m => colors[m.id]));
    const next = { ...colors };
    for (const [i, m] of options.entries()) {
      const shades = choices.get(m.id)!;
      const start = shades.length ? (round + i) % shades.length : 0;
      const keys = new Set(shades.map(s => s.key));
      const wanted = [...order, ...shades.slice(start).map(s => s.key), ...shades.slice(0, start).map(s => s.key)];
      const key = wanted.find(k => !used.has(k) && keys.has(k)) ?? wanted.find(k => keys.has(k));
      if (key) { next[m.id] = key; used.add(key); }
    }
    const code = JSON.stringify(next);
    if (seen.has(code) || (enough && studioLines(plate, next, stock).some(line => !line.enough))) return [];
    seen.add(code);
    return [{ style, colors: next }];
  });
}

export type StudioAms = { keys: string[]; plan: AmsPlan };

export function studioAms(lines: ReturnType<typeof studioLines>, edited: boolean): StudioAms | null {
  const keys = [...new Set(lines.map(line => line.key))];
  const plan = initialPlan(keys);
  if (!keys.length || keys.length > plan.slots.length) return null;
  for (const { m, key, roll, available, combined } of lines) {
    // AMS groups by color alone. Pin the compatible physical roll shown in
    // Color Studio so a different material cannot fill a missing slot.
    if (!roll?.id || available == null || available <= 0 || projectMaterialType(roll) !== projectMaterialType(m) ||
        (plan.rolls[key] && plan.rolls[key] !== roll.id)) return null;
    plan.rolls[key] = roll.id;
    // A recolor can change purge amounts even on an unchanged filament.
    if (!edited && combined != null) plan.grams[key] = String(combined);
  }
  return { keys, plan };
}

export const STUDIO_VARIANT_LIMIT = 24;

export function studioVariants(scope: string | null, digest: string | undefined, base: Colors, storage?: LocalPreferenceStorage) {
  const key = scope && digest && /^[a-f0-9]{64}$/.test(digest) ? scope + ":studio:" + digest : "";
  function normalize(data: unknown): Variant[] | null {
    if (!Array.isArray(data) || data.length > STUDIO_VARIANT_LIMIT) return null;
    for (const row of data) {
      if (!row || typeof row.name !== "string" || !row.name.trim() || row.name.length > 60 ||
          !row.colors || typeof row.colors !== "object" || Array.isArray(row.colors) ||
          Object.keys(row.colors).length !== Object.keys(base).length ||
          !Object.keys(base).every(id => typeof row.colors[id] === "string" && solid.test(row.colors[id]))) return null;
    }
    return data;
  }
  const spec = { key, storage, normalize, version: 1 };
  return {
    read: () => key ? readVersionedLocalPreference({ ...spec, fallback: [] }) : [],
    save: (value: Variant[]) => !!key && writeVersionedLocalPreference({ ...spec, value }),
  };
}
