import type { LibraryOverview, LibraryReadTarget } from "./tauri_library_sync_client";

export type BackupSummary = NonNullable<LibraryOverview["backup"]>;

export function backupProblem(backup: BackupSummary | null, now: number) {
  if (!backup?.enabled) return null;
  if (backup.failed) return "failed";
  return !backup.last || now - backup.last * 1000 >= 48 * 60 * 60 * 1000 ? "overdue" : null;
}

// Only keep the last summary in memory. Never retain permissions, folders,
// history or backup content in a Client cache.
let last: { key: string; value: BackupSummary; seen: number } | null = null;

function key(target: LibraryReadTarget) {
  return JSON.stringify([target.base_url, target.expected_library_id, target.target_generation]);
}

export function rememberBackup(target: LibraryReadTarget, backup: BackupSummary | null) {
  last = backup && target.base_url ? {
    key: key(target),
    value: { enabled: backup.enabled, failed: backup.failed, last: backup.last },
    seen: Date.now(),
  } : null;
}

export function cachedBackup(target: LibraryReadTarget) {
  if (!last || !target.base_url || key(target) !== last.key || Date.now() - last.seen > 24 * 60 * 60 * 1000) return null;
  return last.value;
}
