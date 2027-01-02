import { filterBySearchTerms } from "../../../src-tauri/companion_browser/search_terms.js";
import { normalizeSwatchValue, parseSwatchSpec } from "./color_utils";
import type { I18nContextValue } from "./i18n_types";
import { isSpoolStatusOnHand } from "./inventory_domain";
import type { InventorySpool } from "./inventory_list_model";

const finishOrder = ["standard", "matte", "silk", "metallic", "silk-metal"] as const;
export type PrintFinish = typeof finishOrder[number];

export function printFinishLabels(t: I18nContextValue["t"]) {
  const silk = t("inventory.finishSilk", "Silk");
  const metallic = t("inventory.finishMetallic", "Metallic");
  return {
    standard: t("inventory.finishStandard", "Standard"),
    matte: t("inventory.finishMatte", "Matte"),
    silk, metallic, "silk-metal": `${silk} + ${metallic}`,
  } satisfies Record<PrintFinish, string>;
}

// A colour called Silver or Gold says nothing about the filament surface.
// Match product terms, including forms such as PLA-Silk+, PLA_Matte and SilkPLA.
export function printFinish({ filamentName, material }: Pick<InventorySpool, "filamentName" | "material">): PrintFinish {
  const tokens = `${filamentName} ${material}`.normalize("NFKC").toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).map(token => token.replace(/^(?:pla|petg)|(?:pla|petg)$/g, ""));
  const silk = tokens.some(token => /^(?:silk|silke|esilk)$/.test(token));
  const metal = tokens.some(token => /^(?:metal|metallic|metall|metallisk)$/.test(token));
  if (silk && metal) return "silk-metal";
  if (tokens.includes("matte") || tokens.includes("matt")) return "matte";
  if (silk) return "silk";
  return metal ? "metallic" : "standard";
}

// Convert sRGB to OKLab. Distance in this space approximates perceived
// differences better than distance between encoded RGB channels.
export function colorCoordinates(hex: string) {
  const [r, g, b] = [1, 3, 5].map(start => {
    const v = parseInt(hex.slice(start, start + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708*r + 0.5363325363*g + 0.0514459929*b);
  const m = Math.cbrt(0.2119034982*r + 0.6806995451*g + 0.1073969566*b);
  const s = Math.cbrt(0.0883024619*r + 0.2817188376*g + 0.6299787005*b);
  const light = 0.2104542553*l + 0.793617785*m - 0.0040720468*s;
  const a = 1.9779984951*l - 2.428592205*m + 0.4505937099*s;
  const bAxis = 0.0259040371*l + 0.7827717662*m - 0.808675766*s;
  const hue = Math.hypot(a, bAxis) < 0.025 ? 360 : (Math.atan2(bAxis, a) * 180 / Math.PI + 360) % 360;
  return { light, a, b: bAxis, hue };
}

export type StockShade = {
  key: string;
  rolls: InventorySpool[];
  finishes: PrintFinish[];
  grams: number | null;
  point: ReturnType<typeof colorCoordinates> | null;
};

export function emptyShade(key: string): StockShade {
  return { key, rolls: [], finishes: [], grams: 0, point: key && parseSwatchSpec(key).kind === "solid" ? colorCoordinates(key) : null };
}

function shadeKey(roll: InventorySpool) {
  return normalizeSwatchValue(roll.hexColor, { uppercase: true })
    ?.replace(/#([A-F0-9])([A-F0-9])([A-F0-9])\b/g, "#$1$1$2$2$3$3") ?? "";
}

export function stockShades(spools: readonly InventorySpool[], search = "", material = "") {
  const groups = new Map<string, StockShade>();
  const onHand = spools.filter(roll => isSpoolStatusOnHand(roll.status) && (!material || roll.material === material));
  for (const roll of filterBySearchTerms(onHand, search, roll => [
    roll.material, roll.vendor, roll.filamentName, roll.colorName, roll.id, roll.hexColor, shadeKey(roll),
  ])) {
    const key = shadeKey(roll);
    let group = groups.get(key);
    if (!group) {
      group = emptyShade(key);
      groups.set(key, group);
    }
    group.rolls.push(roll);
    if (key) {
      const finish = printFinish(roll);
      if (!group.finishes.includes(finish)) {
        group.finishes.push(finish);
        group.finishes.sort((a, b) => finishOrder.indexOf(a) - finishOrder.indexOf(b));
      }
    }
    const weight = roll.remainingGrams;
    group.grams = group.grams !== null && weight != null && Number.isFinite(weight) && weight >= 0
      ? group.grams + weight : null;
  }
  return [...groups.values()].sort((x, y) =>
    (x.point?.hue ?? (x.key ? 361 : 362)) - (y.point?.hue ?? (y.key ? 361 : 362)) ||
    (y.point?.light ?? 0) - (x.point?.light ?? 0) || x.key.localeCompare(y.key));
}

export function nearestShades(shades: StockShade[], selected: StockShade) {
  const origin = selected.point;
  if (!origin) return [];
  return shades.flatMap(shade => {
    const p = shade.point;
    if (!p || shade.key === selected.key) return [];
    return [{ shade, distance: Math.hypot(p.light - origin.light, p.a - origin.a, p.b - origin.b) }];
  }).sort((x, y) => x.distance - y.distance).slice(0, 4).map(entry => entry.shade);
}

// Match on hue, allowing lighter and darker versions of the opposite color.
// Neutrals (hue 360) and composite swatches have no single opposing hue.
export function complementaryShades(shades: StockShade[], palette: readonly StockShade[]) {
  const base = palette[0]?.point;
  if (!base || base.hue === 360) return [];
  const opposite = (base.hue + 180) % 360;
  return shades.flatMap(shade => {
    const p = shade.point;
    if (!p || p.hue === 360 || palette.some(item => item.key === shade.key)) return [];
    const delta = Math.abs(p.hue - opposite);
    const distance = Math.min(delta, 360 - delta);
    return distance <= 40 ? [{ shade, distance }] : [];
  }).sort((x, y) => x.distance - y.distance).slice(0, 4).map(entry => entry.shade);
}
