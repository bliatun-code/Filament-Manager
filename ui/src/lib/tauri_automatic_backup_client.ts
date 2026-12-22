import { invoke } from "./tauri_invoke";
import type { LibraryReadTarget } from "./tauri_library_sync_client";

export type BackupCopy = { id: string; at: number; size: number; available: boolean };
export type BackupFolder = { id: string; path: string; free: number | null; copies: BackupCopy[] };
export type BackupManagement = {
  revision: string;
  enabled: boolean;
  failed: boolean;
  active: string | null;
  folders: BackupFolder[];
  devices: Array<{ id: string; name: string | null; code: string; allowed: boolean }>;
};
export type BackupReport = {
  library: string;
  device_code: string | null;
  management: BackupManagement | null;
};

export type BackupOperation =
  | { action: "change"; command: { op: "enable"; destination: string } | { op: "disable" | "copy_now" } }
  | { action: "edit"; edit: { op: "add"; path: string } | { op: "forget"; destination: string } | { op: "permission"; device: string; allow: boolean } };

type Request = { action: "status" } | (BackupOperation & { revision: string });

export async function manageAutomaticBackup(target: LibraryReadTarget, request: Request) {
  const report = await invoke<BackupReport>("manage_automatic_backup", { target, request });
  if (!report || report.library !== target.expected_library_id || (request.action !== "status" &&
    (!report.management?.revision || report.management.revision === request.revision))) {
    throw new Error(request.action === "status" ? "BACKUP_INVALID" : "BACKUP_UNCONFIRMED");
  }
  return report;
}

export async function inspectAutomaticBackup(target: LibraryReadTarget, id: string, download: boolean) {
  const file = await invoke<{ library: string; id: string; content: string | null }>("inspect_automatic_backup", {
    target, id, download,
  });
  if (file.library !== target.expected_library_id || file.id !== id || Boolean(file.content) !== download) {
    throw new Error("BACKUP_INVALID");
  }
  return file.content;
}
