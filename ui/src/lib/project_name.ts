import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";

export const PROJECT_NAME_LIMIT = 80;

function normalize(value: unknown) {
  if (!value || typeof value !== "object" || !("name" in value) || typeof value.name !== "string") return null;
  const name = value.name.trim();
  return name.length <= PROJECT_NAME_LIMIT && !/[\r\n]/.test(name) ? { name } : null;
}

// One name for all rounds. The original filename still identifies printer jobs and revisions.
export function readProjectName(planId: string | null, storage?: LocalPreferenceStorage) {
  if (!planId) return "";
  return readVersionedLocalPreference({
    key: planId + ":name", version: 1, normalize, storage, fallback: { name: "" },
  }).name;
}

export function saveProjectName(planId: string | null, name: string, storage?: LocalPreferenceStorage) {
  return !!planId && writeVersionedLocalPreference({
    key: planId + ":name", version: 1, normalize, storage, value: { name },
  });
}

export function projectTitle(filename: string, displayName?: string) {
  return displayName || filename.replace(/(?:\.gcode)?\.3mf$/i, "").replaceAll("_", " ");
}

const searchText = (text: string) => text.toLowerCase().replaceAll("_", " ");

export function matchesProjectName(query: string, filename: string, displayName?: string, groupTitle?: string) {
  const term = searchText(query.trim());
  return searchText(filename).includes(term) || searchText(displayName ?? "").includes(term) ||
    searchText(groupTitle ?? "").includes(term);
}
