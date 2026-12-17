// Project editors use synchronous reads while the desktop repository serializes
// commits. Other preferences (including capture opt-in and recents) stay local.
import type { LocalPreferenceStorage } from "./local_preference_storage";
import type { ProjectPrinters } from "./project_printers";

type ProjectStorage = LocalPreferenceStorage & { printers?: ProjectPrinters };
const stores = new Map<string, ProjectStorage>();

export function projectPrinters(scope?: string | null) {
  return scope ? stores.get(scope)?.printers : undefined;
}

export function bindProjectPreferences(scope: string, storage: ProjectStorage) {
  stores.set(scope, storage);
}

export function preferenceOwner(key: string) {
  if (key === "projects" || key === "amsTrash" || key.startsWith("revision:")) return "shared";
  return /^plates:([a-f0-9]{64}):/.exec(key)?.[1];
}

export function projectPreferences(key: string) {
  if (!key.startsWith("filament-manager:palettes:")) return;
  for (const [scope, store] of stores) {
    if (key.startsWith(scope + ":") && preferenceOwner(key.slice(scope.length + 1))) return store;
  }
}
