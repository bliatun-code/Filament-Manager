import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";

// A null round follows the current run. Only an explicitly opened archive pins a run.
type Recent = { kind: "model"; id: string; round: number | null } | { kind: "ams"; id: string };
const limit = 3;

function normalize(value: unknown): Recent[] | null {
  if (!Array.isArray(value) || value.length > limit) return null;
  const result: Recent[] = [];
  for (const row of value) {
    if (typeof row?.id !== "string" || result.some(r => r.kind === row.kind && r.id === row.id)) return null;
    if (row.kind === "ams" && row.id.trim() && row.id.length <= 60) {
      result.push({ kind: "ams", id: row.id });
    } else if (row.kind === "model" && /^[a-f0-9]{64}$/.test(row.id) &&
        (row.round === null || (Number.isSafeInteger(row.round) && row.round >= 0))) {
      result.push({ kind: "model", id: row.id, round: row.round });
    } else return null;
  }
  return result;
}

export function recentProjects(scope: string | null, storage?: LocalPreferenceStorage): Recent[] {
  return scope ? readVersionedLocalPreference({
    key: scope + ":recent-projects", version: 1, normalize, storage, fallback: [],
  }) : [];
}

export function rememberProject(scope: string | null, item: Recent, storage?: LocalPreferenceStorage) {
  if (!scope) return false;
  const rest = recentProjects(scope, storage).filter(r => r.kind !== item.kind || r.id !== item.id);
  return writeVersionedLocalPreference({
    key: scope + ":recent-projects", version: 1, normalize, storage, value: [item, ...rest].slice(0, limit),
  });
}

export function forgetAmsProject(scope: string | null, name: string, storage?: LocalPreferenceStorage) {
  if (!scope) return;
  const value = recentProjects(scope, storage).filter(r => r.kind !== "ams" || r.id !== name);
  writeVersionedLocalPreference({ key: scope + ":recent-projects", version: 1, normalize, storage, value });
}

export function forgetModel(scope: string, digest: string, storage?: LocalPreferenceStorage) {
  const value = recentProjects(scope, storage).filter(r => r.kind !== "model" || r.id !== digest);
  return writeVersionedLocalPreference({ key: scope + ":recent-projects", version: 1, normalize, storage, value });
}
