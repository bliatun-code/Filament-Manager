import { normalizeSwatchValue, parseSwatchSpec } from "./color_utils";
import { formatFilamentDisplayTitle } from "./display_format";
import { isSpoolStatusOnHand } from "./inventory_domain";
import { canonicalizeFilamentVendor } from "./settings_filament_defaults_model";
import type { SpoolWithMasterRow } from "./tauri_inventory_client";

export type InventoryPalette = {
  brand: string;
  colors: { name: string; hex: string }[];
};

type PaletteVariant = { name: string; colors: Set<string> };
type BrandVariants = { brand: string; variants: Map<string, PaletteVariant> };

function paletteText(value?: string | null): string {
  return (value ?? "").normalize("NFC").replace(/[\p{Cc}\s]+/gu, " ").trim();
}

function buildPalette({ brand, variants }: BrandVariants): InventoryPalette {
  const colors: InventoryPalette["colors"] = [];
  const usedNames = new Set(variants.keys());
  const ordered = [...variants.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const variant of ordered) {
    for (const hex of [...variant.colors].sort()) {
      let name = variant.name;
      if (variant.colors.size > 1) {
        const baseName = `${name} (${hex})`;
        name = baseName;
        // A user-defined name can also contain the suffix we add to a composite swatch.
        for (let n = 2; usedNames.has(name.toLowerCase()); n++) {
          name = `${baseName} (${n})`;
        }
        usedNames.add(name.toLowerCase());
      }
      colors.push({ name, hex });
    }
  }
  return { brand, colors };
}

export function buildInventoryPalettes(rows: readonly SpoolWithMasterRow[]): InventoryPalette[] {
  const brands = new Map<string, BrandVariants>();
  for (const { spool, master } of rows) {
    if (!isSpoolStatusOnHand(spool.status)) continue;
    // A missing or malformed swatch uses a neutral placeholder in the UI only.
    const swatch = normalizeSwatchValue(master.hex_color);
    if (!swatch) continue;

    const name = paletteText(formatFilamentDisplayTitle(master.material, master.filament_name, master.color_name));
    if (!name || name === "—") continue;
    const vendor = canonicalizeFilamentVendor(paletteText(master.vendor));
    const group = brands.get(vendor.key) ?? { brand: vendor.label, variants: new Map<string, PaletteVariant>() };
    if (vendor.label < group.brand) group.brand = vendor.label;
    brands.set(vendor.key, group);

    const key = name.toLowerCase();
    const variant = group.variants.get(key) ?? { name, colors: new Set<string>() };
    if (name < variant.name) variant.name = name;
    group.variants.set(key, variant);
    for (const color of parseSwatchSpec(swatch).colors) {
      // Expand shorthand to the six-digit RGB value expected by the picker.
      const hex = color.length === 4 ? color.replace(/[\da-f]/gi, (digit) => digit + digit) : color;
      variant.colors.add(hex);
    }
  }
  return [...brands.values()]
    .sort((a, b) => a.brand.localeCompare(b.brand, "en"))
    .map(buildPalette);
}
