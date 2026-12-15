import type { SettingsBackupValidation } from "./settings_backup_model";
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { SettingsTabKey } from "./settings_page_model";
import type { Locale } from "../lib/i18n";
import type {
  CatalogResetStats,
  LibrarySyncHostValidationResult,
  LibrarySyncRemoteSnapshot,
} from "../lib/tauri_client";
import type {
  SettingsBackupErrorMessageLabels,
  SettingsBackupValidationMessageLabels,
  SettingsImportMessageLabels,
  SettingsInventoryExportMessageLabels,
} from "./settings_backup_model";
import type {
  SettingsCatalogResetMessageLabels,
  SettingsMaintenanceResetMessageLabels,
} from "./settings_maintenance_model";
import { buildSettingsMaintenanceRouteProps } from "./settings_maintenance_route_props";
import type { LibrarySyncMode } from "./settings_library_sync_model";
import { useSettingsBackupExportActions } from "./use_settings_backup_export_actions";
import { useSettingsBackupFileActions } from "./use_settings_backup_file_actions";
import { useSettingsBackupFileControls } from "./use_settings_backup_file_controls";
import { useSettingsMaintenanceActions } from "./use_settings_maintenance_actions";
import { useSettingsApplicationDiagnostics } from "./use_settings_application_diagnostics";
import { useSettingsFullBackupActivity } from "./use_settings_full_backup_activity";

type TranslateFn = (key: string, fallback?: string) => string;

type UseSettingsMaintenanceSectionInput = {
  applicationDiagnosticsEnabled: boolean;
  backupValidationHasExtraTables: boolean;
  backupValidationHasMissingTables: boolean;
  backupValidationHasWarnings: boolean;
  busy: boolean;
  catalogCount: number | string;
  clearBackupValidation: () => void;
  lastBackupValidation: SettingsBackupValidation | null;
  lastCatalogReset: CatalogResetStats | null;
  librarySyncModeDraft: LibrarySyncMode;
  locale: Locale;
  missingSwatchCount: number | string;
  printerCount: number;
  recordBackupValidation: (summary: SettingsBackupValidation, validatedAt: string) => void;
  recordExportedBackupValidation: (
    validationSummary: SettingsBackupValidation,
    exportedAt: string,
  ) => void;
  recordImportedFullBackup: (importedAt: string) => void;
  reloadSettings: () => Promise<void>;
  setActiveTab: Dispatch<SetStateAction<SettingsTabKey>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
  setLastCatalogReset: Dispatch<SetStateAction<CatalogResetStats | null>>;
  setLibrarySyncHostBaseUrlDraft: Dispatch<SetStateAction<string>>;
  setLibrarySyncModeDraft: Dispatch<SetStateAction<LibrarySyncMode>>;
  setLibrarySyncSnapshot: Dispatch<SetStateAction<LibrarySyncRemoteSnapshot | null>>;
  setLibrarySyncValidation: Dispatch<SetStateAction<LibrarySyncHostValidationResult | null>>;
  settingsBackupErrorMessageLabels: () => SettingsBackupErrorMessageLabels;
  settingsBackupValidationMessageLabels: () => SettingsBackupValidationMessageLabels;
  settingsCatalogResetMessageLabels: () => SettingsCatalogResetMessageLabels;
  settingsClientHostBaseUrl: string | null;
  settingsClientHostWritePaired: boolean;
  settingsClientLibraryId: string | null;
  settingsClientReadOnly: boolean;
  settingsClientTargetGeneration: number | null;
  settingsImportMessageLabels: () => SettingsImportMessageLabels;
  settingsInventoryExportMessageLabels: () => SettingsInventoryExportMessageLabels;
  settingsMaintenanceResetMessageLabels: () => SettingsMaintenanceResetMessageLabels;
  tauri: boolean;
  t: TranslateFn;
};

export function useSettingsMaintenanceSection({
  applicationDiagnosticsEnabled,
  backupValidationHasExtraTables,
  backupValidationHasMissingTables,
  backupValidationHasWarnings,
  busy,
  catalogCount,
  clearBackupValidation,
  lastBackupValidation,
  lastCatalogReset,
  librarySyncModeDraft,
  locale,
  missingSwatchCount,
  printerCount,
  recordBackupValidation,
  recordExportedBackupValidation,
  recordImportedFullBackup,
  reloadSettings,
  setActiveTab,
  setBusy,
  setError,
  setInfo,
  setLastCatalogReset,
  setLibrarySyncHostBaseUrlDraft,
  setLibrarySyncModeDraft,
  setLibrarySyncSnapshot,
  setLibrarySyncValidation,
  settingsBackupErrorMessageLabels,
  settingsBackupValidationMessageLabels,
  settingsCatalogResetMessageLabels,
  settingsClientHostBaseUrl,
  settingsClientHostWritePaired,
  settingsClientLibraryId,
  settingsClientReadOnly,
  settingsClientTargetGeneration,
  settingsImportMessageLabels,
  settingsInventoryExportMessageLabels,
  settingsMaintenanceResetMessageLabels,
  tauri,
  t,
}: UseSettingsMaintenanceSectionInput) {
  const [backupActionError, setBackupActionError] = useState<string | null>(null);
  const [backupActionInfo, setBackupActionInfo] = useState<string | null>(null);
  const reportBackupError = useCallback<Dispatch<SetStateAction<string | null>>>((value) => {
    setError(null);
    setBackupActionError(value);
  }, [setError]);
  const reportBackupInfo = useCallback<Dispatch<SetStateAction<string | null>>>((value) => {
    setInfo(null);
    setBackupActionInfo(value);
  }, [setInfo]);
  const {
    diagnostics: applicationDiagnostics,
    downloadSanitizedSupportBundle,
    refreshApplicationDiagnostics,
    refreshError: applicationDiagnosticsError,
    refreshStatus: applicationDiagnosticsStatus,
    supportError: supportBundleError,
    supportStatus: supportBundleStatus,
  } = useSettingsApplicationDiagnostics({
    enabled: applicationDiagnosticsEnabled,
    tauri,
    t,
  });

  const {
    latestFullBackupExportedAt,
    recordFullBackupExport,
  } = useSettingsFullBackupActivity();

  const scopeKey = JSON.stringify([tauri, settingsClientReadOnly, settingsClientHostBaseUrl, settingsClientLibraryId, settingsClientTargetGeneration]);
  const {
    backupImportInputRef,
    backupValidateInputRef,
    clearConfirmResetAction,
    confirmResetAction,
    handleOpenBackupValidate,
    handleOpenDataImport,
    setConfirmResetAction,
  } = useSettingsBackupFileControls({
    scopeKey,
    busy,
    tauri,
  });

  const { handleResetAppData, handleResetCatalogs } = useSettingsMaintenanceActions({
    scopeKey,
    settingsClientLibraryId,
    settingsClientTargetGeneration,
    t,
    busy,
    clearConfirmResetAction,
    confirmResetAction,
    locale,
    reloadSettings,
    setBusy,
    setConfirmResetAction,
    setError,
    setInfo,
    setLastCatalogReset,
    settingsCatalogResetMessageLabels,
    settingsClientReadOnly,
    settingsMaintenanceResetMessageLabels,
    tauri,
  });

  const {
    handleExportFullBackup,
    handleExportInventoryCsv,
    handleExportInventoryJson,
  } = useSettingsBackupExportActions({
    busy,
    settingsClientTargetGeneration,
    recordExportedBackupValidation,
    recordFullBackupExport,
    setBusy,
    setError: reportBackupError,
    setInfo: reportBackupInfo,
    settingsBackupErrorMessageLabels,
    settingsClientHostBaseUrl,
    settingsClientHostWritePaired,
    settingsClientLibraryId,
    settingsClientReadOnly,
    settingsInventoryExportMessageLabels,
    tauri,
    t,
  });

  const { backupImportConfirmation, handleImportDataFile, handleValidateBackupFile } = useSettingsBackupFileActions({
    busy,
    clearBackupValidation,
    clearConfirmResetAction,
    librarySyncModeDraft,
    locale,
    recordBackupValidation,
    recordImportedFullBackup,
    reloadSettings,
    setActiveTab,
    setBusy,
    setError: reportBackupError,
    setInfo: reportBackupInfo,
    setLastCatalogReset,
    setLibrarySyncHostBaseUrlDraft,
    setLibrarySyncModeDraft,
    setLibrarySyncSnapshot,
    setLibrarySyncValidation,
    settingsBackupErrorMessageLabels,
    settingsBackupValidationMessageLabels,
    settingsClientReadOnly,
    settingsClientHostBaseUrl,
    settingsClientLibraryId,
    settingsClientTargetGeneration,
    settingsImportMessageLabels,
    tauri,
    t,
  });

  const settingsMaintenanceRouteProps = buildSettingsMaintenanceRouteProps({
    backupReview: settingsClientLibraryId && settingsClientTargetGeneration != null && !settingsClientReadOnly
      ? { library_id: settingsClientLibraryId, target_generation: settingsClientTargetGeneration } : undefined,
    backupActionError,
    backupActionInfo,
    backupImportInputRef,
    backupValidateInputRef,
    backupValidationHasExtraTables,
    backupValidationHasMissingTables,
    backupValidationHasWarnings,
    applicationDiagnostics,
    applicationDiagnosticsError,
    applicationDiagnosticsStatus,
    busy,
    catalogCount,
    confirmResetAction,
    lastBackupValidation,
    lastCatalogReset,
    latestFullBackupExportedAt,
    locale,
    missingSwatchCount,
    printerCount,
    settingsClientHostWritePaired,
    settingsClientReadOnly,
    supportBundleError,
    supportBundleStatus,
    tauri,
    t,
    onExportFullBackup: handleExportFullBackup,
    onExportInventoryCsv: handleExportInventoryCsv,
    onExportInventoryJson: handleExportInventoryJson,
    onDownloadSanitizedSupportBundle: downloadSanitizedSupportBundle,
    onImportDataFile: handleImportDataFile,
    onCancelReset: clearConfirmResetAction,
    onOpenBackupValidate: handleOpenBackupValidate,
    onOpenDataImport: handleOpenDataImport,
    onResetAppData: handleResetAppData,
    onResetCatalogs: handleResetCatalogs,
    onRefreshApplicationDiagnostics: refreshApplicationDiagnostics,
    onValidateBackupFile: handleValidateBackupFile,
  });

  return {
    applicationDiagnosticsStatus,
    backupImportConfirmation,
    handleExportFullBackup,
    handleOpenBackupValidate,
    handleOpenDataImport,
    settingsMaintenanceRouteProps,
  };
}
