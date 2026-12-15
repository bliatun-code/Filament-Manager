import { readProjects, saveProjects } from "./inventory_ams_projects";
import { planKey } from "./inventory_plate_plan";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import { normalizeTags, readModelTags, saveModelTags, tagKey, uniqueTags } from "./project_tags";
import type { ProjectRepository } from "./project_repository";

// Shared revision metadata is stored by existing Hosts. Plate revisions use JSON array suffixes.
const colorsKey = (scope: string) => scope + ":revision:tag-colors";
function colors(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (!entries.every(([, hex]) => typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex))) return null;
  return Object.fromEntries(entries);
}
export function tagColors(scope: string, storage?: LocalPreferenceStorage) {
  return new Map(Object.entries(readVersionedLocalPreference({
    key: colorsKey(scope), version: 1, normalize: colors, fallback: {}, storage,
  })));
}

export type TagChange = { from: string; to: string; color?: string; merge: boolean };
export function changeTags(tags: string[], { from, to }: TagChange) {
  const key = tagKey(from);
  if (!tags.some(tag => tagKey(tag) === key)) return tags;
  return uniqueTags(tags.map(tag => tagKey(tag) === key ? to.trim() : tag));
}

export async function manageTag(db: ProjectRepository, scope: string, change: TagChange, expectedCount?: number) {
  const { from, to, color, merge } = change;
  const before = tagKey(from), after = tagKey(to);
  if (!before || (to && !normalizeTags([to]))) throw new Error("Invalid tag");
  await db.updatePreferences(scope, storage => {
    const ams = readProjects(scope, storage);
    const rows = [...db.models.keys()].map(id => {
      const key = planKey(scope, id)!;
      return { key, tags: readModelTags(key, storage) };
    });
    const projects = [...rows, ...ams];
    if (expectedCount !== undefined && projects.filter(p => p.tags?.some(tag => tagKey(tag) === before)).length !== expectedCount)
      throw new Error("Tag count changed");
    const used = new Set(projects.flatMap(row => row.tags ?? []).map(tagKey));
    if (!used.has(before) || merge !== (before !== after && used.has(after))) throw new Error("Tag changed");
    const palette = tagColors(scope, storage);
    palette.delete(before);
    if (after && !merge) {
      if (color) palette.set(after, color);
      else palette.delete(after);
    }
    if (!writeVersionedLocalPreference({ key: colorsKey(scope), version: 1, storage,
      normalize: colors, value: Object.fromEntries(palette) })) throw new Error("Invalid palette");
    if (from === to) return;
    for (const { key, tags } of rows) {
      const next = changeTags(tags, change);
      if (next !== tags && !saveModelTags(key, next, storage)) throw new Error("Invalid tags");
    }
    const updated = ams.map(item => {
      if (!item.tags) return item;
      const tags = changeTags(item.tags, change);
      return tags === item.tags ? item : { ...item, tags };
    });
    if (updated.some((item, i) => item !== ams[i]) && !saveProjects(scope, updated, storage))
      throw new Error("Invalid AMS projects");
  });
}
