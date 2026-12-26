import { bambuSupportMaterial } from "../../../src-tauri/companion_browser/bambu_support_material.js";
import { formatDisplayNumber } from "./number_display";

// Bambu Studio uses TPU-AMS for the 1.75 mm product, but plain TPU for
// both conventional spools and the 2.85 mm series. Inventory stores the
// product in filamentName. Never infer a variant from color or slot number.
type Filament = {
  material: string | null;
  vendor?: string | null;
  filamentName?: string | null;
  profileId?: string | null;
  diameterMm?: number | null;
};

const amsProduct = /^TPU(?: FOR AMS|[- ]AMS)(?:[ (]+1[.,]75\s*(?:MM)?\)?)?$/;
const wideDiameter = /(?:^|[ (/-])2[.,]85\s*(?:MM)?(?:$|[ )/])/;
const narrowDiameter = /(?:^|[ (/-])1[.,]75\s*(?:MM)?(?:$|[ )/])/;
const standardGrade = /^TPU[ -](?:85|90|95)A(?: HF)?$/;
const brandPrefix = /^(?:BAMBU(?: LAB)?|GENERIC) (?=TPU\b)/;
export const WIDE_TPU = "TPU (2.85 mm)";

function label(value?: string | null) {
  return typeof value === "string" ? value.trim().toUpperCase().replace(/\s+/g, " ") : "";
}

export function isProjectPreset(value: unknown): value is string {
  return typeof value === "string" && /^(?:GFU\d{2}|GFS0[25])$/.test(value);
}

export function projectMaterialType({ material, vendor, filamentName, profileId, diameterMm }: Filament) {
  const raw = label(material);
  const profile = label(profileId);
  // Studio can list both the white model filament and its support as PLA.
  // Only a support alias or an explicit preset can distinguish them.
  const family = bambuSupportMaterial(raw);
  const productSupport = bambuSupportMaterial(filamentName);
  const support = family ?? productSupport ??
    (profile === "GFS02" ? "supportforpla" : profile === "GFS05" ? "supportforplapetg" : null);
  if (support) {
    const pla = support === "supportforpla";
    if ((!family && raw !== "PLA" && raw !== "SUPPORT") || (productSupport && productSupport !== support) ||
        (profile && profile !== (pla ? "GFS02" : "GFS05"))) return "";
    return pla ? "PLA-S" : "SUPPORT FOR PLA/PETG";
  }
  const type = raw.replace(brandPrefix, "");
  if (!/^TPU(?:$|[ (/-])/.test(type)) return raw;
  const product = label(filamentName);
  const name = product.replace(brandPrefix, "");
  const bambu = /^BAMBU(?: LAB)?$/.test(label(vendor)) || product.startsWith("BAMBU ") || raw.startsWith("BAMBU ");
  const forAms = amsProduct.test(type) || amsProduct.test(name) || profile === "GFU02" || profile === "GFU98";
  const large = diameterMm === 2.85 || wideDiameter.test(type) || wideDiameter.test(name) ||
    profile === "GFU06" || profile === "GFU97" || (bambu && [type, name].some(s => /^TPU[ -]75A$/.test(s)));
  const standard = /^GFU(?:00|01|03|04|99)$/.test(profile) || standardGrade.test(type) || standardGrade.test(name);

  // Conflicting metadata needs review. A bare TPU name or 1.75 mm
  // diameter alone is never evidence for TPU for AMS.
  if (diameterMm != null && diameterMm !== (large ? 2.85 : 1.75)) return "";
  if (large && (forAms || narrowDiameter.test(type) || narrowDiameter.test(name))) return "";
  if (standard && (large || forAms)) return "";
  if ([type, name].some(s => /^TPU(?: FOR AMS|[- ]AMS)\b/.test(s) && !amsProduct.test(s))) return "";
  if (large || forAms) return large ? WIDE_TPU : "TPU-AMS";
  return standardGrade.test(type) ? "TPU" : type;
}

export function wideDiameterLabel(locale: string) {
  return formatDisplayNumber(2.85, locale, { style: "unit", unit: "millimeter", unitDisplay: "short" });
}

export function materialLabel(type: string, locale: string, original?: string | null) {
  if (type === WIDE_TPU) return "TPU (" + wideDiameterLabel(locale) + ")";
  return original && original.trim().toUpperCase() === type ? original : type;
}
