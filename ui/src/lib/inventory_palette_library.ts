import { normalizeSwatchValue } from "./color_utils";
import { MAX_LOCAL_PREFERENCE_LENGTH, readVersionedLocalPreference, writeVersionedLocalPreference,
  type LocalPreferenceStorage } from "./local_preference_storage";

export const paletteSize = 4;
export const motifs = ["mountains", "lighthouse", "orbit"] as const;
export type Motif = typeof motifs[number];
export type SavedPalette = { name: string; motif: Motif; colors: string[] };

export function paletteStorageKey(library: string | null, client: boolean, host: string | null, generation: number | null) {
  if (!library?.trim() || (client && (!host?.trim() || generation == null))) return null;
  return "filament-manager:palettes:" + JSON.stringify(client ? [library, host, generation] : [library]);
}

export function normalizePalettes(value: unknown): SavedPalette[] | null {
  if (!Array.isArray(value)) return null;
  const names = new Set<string>();
  const result: SavedPalette[] = [];
  for (const row of value) {
    if (!row || typeof row.name !== "string" || !row.name.trim() || row.name.length > 60 ||
        names.has(row.name.trim().toLowerCase()) || !motifs.includes(row.motif) ||
        !Array.isArray(row.colors) || !row.colors.length || row.colors.length > paletteSize ||
        new Set(row.colors).size !== row.colors.length ||
        !row.colors.every((key: unknown) => typeof key === "string" && normalizeSwatchValue(key, { uppercase: true }) === key)) return null;
    names.add(row.name.trim().toLowerCase());
    result.push({ name: row.name.trim(), colors: row.colors, motif: row.motif });
  }
  return result;
}

export function readPalettes(key: string | null, storage?: LocalPreferenceStorage) {
  if (!key) return [];
  return readVersionedLocalPreference<SavedPalette[]>({ key, storage, fallback: [], normalize: normalizePalettes, version: 1 });
}

export function savePalettes(key: string | null, value: SavedPalette[], storage?: LocalPreferenceStorage) {
  if (!key || JSON.stringify({ value, version: 1 }).length > MAX_LOCAL_PREFERENCE_LENGTH) return false;
  return writeVersionedLocalPreference({ key, storage, value, normalize: normalizePalettes, version: 1 });
}
