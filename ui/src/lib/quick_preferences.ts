import { readVersionedLocalPreference, writeVersionedLocalPreference } from "./local_preference_storage";
import { APP_PAGE_ORDER } from "./app_navigation_model";

export const commandIds = [...APP_PAGE_ORDER, "add", "low", "locations", "wishlist", "ordered"] as const;
export type CommandId = typeof commandIds[number];
export type QuickPreferences = { favorites: CommandId[]; recent: CommandId[] };

const key = "filament-manager:quick-actions";
const version = 1;

function commands(value: unknown): CommandId[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is CommandId => commandIds.includes(id)))];
}

export function normalizeQuickPreferences(value: unknown): QuickPreferences {
  const source = value as Partial<QuickPreferences> | null;
  return { favorites: commands(source?.favorites), recent: commands(source?.recent).slice(0, 3) };
}

export function readQuickPreferences(): QuickPreferences {
  return readVersionedLocalPreference<QuickPreferences>({
    key, version, normalize: normalizeQuickPreferences, fallback: { favorites: [], recent: [] },
  });
}

export function saveQuickPreferences(value: QuickPreferences) {
  writeVersionedLocalPreference({ key, version, normalize: normalizeQuickPreferences, value });
}
