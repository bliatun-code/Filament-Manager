import { normalizeTags } from "./project_tags";
import { planRows, type AmsPlan } from "./inventory_ams_plan";
import type { StockShade } from "./inventory_color_map";
import { normalizePalettes, paletteSize, type SavedPalette } from "./inventory_palette_library";
import { MAX_LOCAL_PREFERENCE_LENGTH, readVersionedLocalPreference, writeVersionedLocalPreference,
  type LocalPreferenceStorage } from "./local_preference_storage";

export type ProjectDraft = { name: string; hours: string; minutes: string; original?: string };
export const blankProject: ProjectDraft = { name: "", hours: "", minutes: "" };

export const projectStages = ["planned", "ready", "active", "completed"] as const;
export type ProjectStage = typeof projectStages[number];

export type Project = SavedPalette & {
  stage?: ProjectStage;
  favorite?: boolean;
  tags?: string[];
  plan: AmsPlan;
  minutes: number;
  costs: { currency: string; amount: number }[];
  valued: number;
};

export function projectEstimate(plan: AmsPlan, palette: StockShade[], material: string) {
  const totals = new Map<string, number>();
  const rolls: Record<string, string> = {};
  for (const key of plan.slots) {
    if (key) rolls[key] = plan.rolls[key] ?? "";
  }
  let valued = 0;
  for (const row of planRows(plan, palette, material)) {
    if (!row) continue;
    const { roll, shade, input } = row;
    // Pin even implicit choices. A later inventory change must never silently
    // fill an unresolved slot or replace a roll that is no longer on hand.
    if (roll) rolls[shade.key] = roll.id;
    const grams = Number(input.replace(",", "."));
    const price = roll?.purchasePrice;
    const currency = roll?.purchaseCurrency?.trim().toUpperCase();
    if (!roll || roll.initialWeightEstimated || !(roll.initialWeightGrams > 0) ||
        !Number.isFinite(roll.initialWeightGrams) || !currency || !/^[A-Z]{3}$/.test(currency) ||
        price == null || price < 0 || !Number.isFinite(price) || !(grams > 0)) continue;
    const amount = (totals.get(currency) ?? 0) + price * (grams / roll.initialWeightGrams);
    if (!Number.isFinite(amount)) continue;
    totals.set(currency, amount);
    valued++;
  }
  return { plan: { ...plan, rolls }, valued, costs: Array.from(totals, ([currency, amount]) => ({ currency, amount })) };
}

export function normalizeAmsProjects(value: unknown): Project[] | null {
  const palettes = normalizePalettes(value);
  if (!palettes || !Array.isArray(value)) return null;
  const projects: Project[] = [];
  for (const [i, palette] of palettes.entries()) {
    const row = value[i] as Project;
    const { plan, minutes, costs, valued } = row;
    const keys = palette.colors;
    if ((row.stage !== undefined && !projectStages.includes(row.stage)) ||
        !Number.isInteger(minutes) || minutes < 0 || minutes >= 60000 ||
        !Number.isInteger(valued) || valued < 0 || valued > keys.length ||
        !Array.isArray(costs) || costs.length > valued ||
        costs.some(cost => !cost || typeof cost.currency !== "string" || !/^[A-Z]{3}$/.test(cost.currency) ||
          !Number.isFinite(cost.amount) || cost.amount < 0) ||
        !Array.isArray(plan?.slots) || plan.slots.length !== paletteSize ||
        plan.slots.some(key => key !== null && !keys.includes(key)) ||
        keys.some(key => plan.slots.filter(slot => slot === key).length !== 1) ||
        !plan.grams || !plan.rolls || typeof plan.grams !== "object" || typeof plan.rolls !== "object" ||
        keys.some(key => typeof plan.rolls[key] !== "string" ||
          (plan.grams[key] !== undefined && (typeof plan.grams[key] !== "string" ||
            plan.grams[key].length > 10 || !/^\d*([.,]\d{0,2})?$/.test(plan.grams[key]))))) return null;
    const tags = normalizeTags(row.tags);
    projects.push({ ...palette, ...(tags?.length && { tags }), ...(row.favorite === true && { favorite: true }), ...(row.stage && { stage: row.stage }), minutes, costs, valued, plan });
  }
  return projects;
}

export function readProjects(scope: string | null, storage?: LocalPreferenceStorage) {
  if (!scope) return [];
  return readVersionedLocalPreference<Project[]>({ key: scope + ":projects", storage, fallback: [], normalize: normalizeAmsProjects, version: 1 });
}

export function saveProjects(scope: string | null, value: Project[], storage?: LocalPreferenceStorage) {
  if (!scope || JSON.stringify({ value, version: 1 }).length > MAX_LOCAL_PREFERENCE_LENGTH) return false;
  return writeVersionedLocalPreference({ key: scope + ":projects", storage, value, normalize: normalizeAmsProjects, version: 1 });
}
