import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";

export const TAG_LENGTH = 40;
export const TAG_LIMIT = 12;
export const tagKey = (label: string) => label.trim().normalize("NFC").toLowerCase();

export function uniqueTags(labels: string[]) {
  const tags = new Map<string, string>();
  for (const label of labels) {
    const key = tagKey(label);
    if (key && !tags.has(key)) tags.set(key, label.trim());
  }
  return [...tags.values()];
}

export function normalizeTags(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > TAG_LIMIT ||
      value.some(label => typeof label !== "string" || !label.trim() || label.length > TAG_LENGTH || /[\r\n]/.test(label))) return null;
  return uniqueTags(value);
}

export function readModelTags(key: string | null, storage?: LocalPreferenceStorage) {
  return key ? readVersionedLocalPreference<string[]>({
    key: key + ":tags", version: 1, normalize: normalizeTags, storage, fallback: [],
  }) : [];
}

export function saveModelTags(key: string | null, tags: string[], storage?: LocalPreferenceStorage) {
  return !!key && writeVersionedLocalPreference({
    key: key + ":tags", version: 1, normalize: normalizeTags, storage, value: tags,
  });
}
