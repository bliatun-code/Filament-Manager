import { invoke, isTauri } from "./tauri_invoke";
import type { DesktopBuildInfo } from "./desktop_build";
import type { LibraryReadTarget } from "./tauri_library_sync_client";
import type { NativeWindowTheme } from "./theme_mode";

export type BackupValidationStats = {
  project_counts?: { projects: number; trashed?: number; photos: number; originals: number; plates: number } | null;
  format: string;
  expected_tables: number;
  present_tables: number;
  total_rows: number;
  missing_tables: string[];
  extra_tables: string[];
};

export type ImportDataStats = {
  detected_format: string;
  imported_count: number;
  created_count: number;
  updated_count: number;
};

export type DiagnosticCheckStatus = "ok" | "issues_found" | "unavailable";

export type DatabaseDiagnostics = {
  available: boolean;
  schema_version: number | null;
  supported_schema_version: number;
  quick_check: DiagnosticCheckStatus;
  foreign_key_check: DiagnosticCheckStatus;
  journal_mode: string | null;
  size_bytes: number | null;
  local_db_path: string;
};

export type ApplicationDiagnostics = {
  generated_at_ms: number;
  app_version: string;
  build_number?: string;
  database: DatabaseDiagnostics;
};

export type AppUpdateStatus =
  | "UPDATE_AVAILABLE"
  | "OFFICIAL_BUILD_AVAILABLE"
  | "UP_TO_DATE"
  | "DEVELOPMENT_BUILD"
  | "RELEASE_INFO_UNAVAILABLE"
  | "UPDATE_CHANNEL_DISABLED";

export type AppUpdateChannel = "DISABLED" | "PUBLIC_METADATA";

export type AppUpdateInstaller = {
  platform: "macos" | "windows_x64";
  url: string;
};

export type DesktopLifecycleSettings = {
  continue_in_background: boolean;
  launch_at_login: boolean;
  launch_at_login_available: boolean;
  tray_available: boolean;
};

export type AppUpdateCheckResult = {
  current_version: string;
  latest_version: string | null;
  latest_tag: string | null;
  /** Only present for canonical stable releases. Older titles omit the run ID. */
  official_release?: { build_number: string | null } | null;
  release_url: string;
  installer: AppUpdateInstaller | null;
  status: AppUpdateStatus;
  update_channel: AppUpdateChannel;
};

export async function getAppVersion() {
  return invoke<string>("get_app_version");
}

export async function getDesktopLifecycleSettings() {
  return invoke<DesktopLifecycleSettings>("get_desktop_lifecycle_settings");
}

export async function setContinueInBackground(enabled: boolean) {
  return invoke<DesktopLifecycleSettings>("set_continue_in_background", { enabled });
}

export async function setLaunchAtLogin(enabled: boolean) {
  return invoke<DesktopLifecycleSettings>("set_launch_at_login", { enabled });
}

export async function setDesktopTrayMenuLabels(openLabel: string, quitLabel: string) {
  return invoke<void>("set_desktop_tray_menu_labels", { openLabel, quitLabel });
}

export async function getApplicationDiagnostics() {
  return invoke<ApplicationDiagnostics>("get_application_diagnostics");
}

export async function getSanitizedSupportBundleJson() {
  return invoke<string>("get_sanitized_support_bundle_json");
}

export async function checkForAppUpdate() {
  return invoke<AppUpdateCheckResult>("check_for_app_update");
}

export async function resetAppData(review: LocalLibraryReview) {
  return invoke<void>("reset_app_data", { review });
}

export function exportValidatedBackup(target: LibraryReadTarget) {
  return invoke<{ content: string; validation: BackupValidationStats }>("export_validated_backup", { target });
}

export async function fetchLibrarySyncFullBackupJson(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
) {
  return invoke<{ content: string }>("fetch_library_sync_full_backup_json", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
    },
  });
}

export type LocalLibraryReview = { library_id: string; target_generation: number };
export type ImportIntent = "MERGE" | "RESTORE";

export function previewDataImport(content: string) {
  return invoke<ImportIntent>("preview_data_import", { content });
}

export async function importFullBackupJson(content: string, review: LocalLibraryReview) {
  return invoke<void>("import_full_backup_json", { content, review });
}

export async function validateFullBackupJson(content: string) {
  return invoke<BackupValidationStats>("validate_full_backup_json", { content });
}

export async function setDockIconTheme(theme: "light" | "dark") {
  return invoke<void>("set_dock_icon_theme", { theme });
}

export async function setNativeWindowTheme(input: NativeWindowTheme) {
  return invoke<void>("set_native_window_theme", { input });
}

function openInBrowser(url: string) {
  if (typeof window === "undefined" || typeof window.open !== "function") {
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer");
}

export async function openExternalUrl(url: string) {
  if (!isTauri()) {
    openInBrowser(url);
    return;
  }

  try {
    await invoke<void>("open_external_url", { url });
  } catch {
    openInBrowser(url);
  }
}

export async function setWindowTitle(title: string) {
  if (typeof document !== "undefined") {
    document.title = title;
  }

  if (!isTauri()) {
    return;
  }

  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().setTitle(title);
}

export type AutomaticBackupStatus = {
  folder: string;
  enabled: boolean;
  failed: boolean;
  last: number | null;
  bytes: number;
};

export function automaticBackup(review: LocalLibraryReview, folder: string | null) {
  return invoke<AutomaticBackupStatus>("automatic_backup", { review, folder });
}

type RecoverableProjects = Record<string, string>;

export function recoverProject(review: LocalLibraryReview, content: string, selected: string | null) {
  return invoke<RecoverableProjects>("recover_project", { review, content, selected });
}

export function getAppBuildInfo() {
  return invoke<DesktopBuildInfo>("get_app_build_info");
}
