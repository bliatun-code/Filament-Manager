import { MAX_LOCAL_PREFERENCE_LENGTH, readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import { initialPoster, posterLimit, posterThemes, type PosterOptions } from "./year_poster";
import type { YearTile } from "./print_year";

export type PosterTemplate = Pick<PosterOptions, "light" | "theme" | "headline" | "subset"> & {
  name: string; digests: string[];
};

export function posterTemplate(name: string, options: PosterOptions): PosterTemplate {
  const { theme, light, headline, subset, selected } = options;
  return { name: name.trim(), theme, light, headline, subset, digests: selected.map(tile => tile.digest) };
}

// Resolve references in the current year only. Never restore photos, personal
// captions or a prior year's metrics from a stored template.
export function applyTemplate(template: PosterTemplate, tiles: YearTile[]): PosterOptions {
  const { theme, light, headline, subset, digests } = template;
  const byId = new Map(tiles.map(tile => [tile.digest, tile]));
  const selected = digests.flatMap(id => byId.get(id) ?? []);
  return { ...initialPoster([]), theme, light, headline, subset, selected };
}

function normalize(value: unknown): PosterTemplate[] | null {
  if (!Array.isArray(value)) return null;
  const result: PosterTemplate[] = [];
  for (const row of value) {
    if (!row || typeof row.name !== "string" || !row.name.trim() || row.name.length > 48 ||
        typeof row.headline !== "string" || row.headline.length > 56 || typeof row.light !== "boolean" ||
        typeof row.subset !== "boolean" || !Number.isInteger(row.theme) || !posterThemes[row.theme] ||
        !Array.isArray(row.digests) || row.digests.length > posterLimit ||
        row.digests.some((id: unknown) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) ||
        new Set(row.digests).size !== row.digests.length) return null;
    const { name, headline, theme, light, subset, digests } = row;
    result.push({ name, headline, theme, light, subset, digests });
  }
  return result;
}

export function readTemplates(scope: string, storage?: LocalPreferenceStorage) {
  return readVersionedLocalPreference({ key: scope + ":poster-templates", version: 1, normalize, fallback: [], storage });
}

export function writeTemplates(scope: string, value: PosterTemplate[], storage?: LocalPreferenceStorage) {
  if (JSON.stringify({ version: 1, value }).length > MAX_LOCAL_PREFERENCE_LENGTH) return false;
  return writeVersionedLocalPreference({ key: scope + ":poster-templates", version: 1, normalize, value, storage });
}
