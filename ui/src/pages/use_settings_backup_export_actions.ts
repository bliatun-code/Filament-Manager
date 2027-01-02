import type { SettingsBackupValidation } from "./settings_backup_model";
import { type Dispatch, type SetStateAction } from "react";
import { datedFileName, downloadTextFile } from "../lib/download_file";
import { toErrorMessage } from "../lib/error_text";
import { exportValidatedBackup } from "../lib/tauri_client";
import { useSettingsMutationScope } from "../lib/use_settings_mutation_scope";
import type { useI18n } from "../lib/i18n";
import {
  buildSettingsBackupErrorMessage,
  buildSettingsBackupExportSuccessMessage,
  buildSettingsInventoryExportSuccessMessage,
  type SettingsBackupErrorMessageLabels,
  type SettingsInventoryExportFormat,
  type SettingsInventoryExportMessageLabels,
} from "./settings_backup_model";

type SettingsTranslator = ReturnType<typeof useI18n>["t"];

type UseSettingsBackupExportActionsInput = {
  busy: boolean;
  settingsClientTargetGeneration: number | null;
  recordExportedBackupValidation: (
    validationSummary: SettingsBackupValidation,
    exportedAt: string,
  ) => void;
  recordFullBackupExport: (exportedAt: string) => void;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
  settingsBackupErrorMessageLabels: () => SettingsBackupErrorMessageLabels;
  settingsClientHostBaseUrl: string | null;
  settingsClientHostWritePaired: boolean;
  settingsClientLibraryId: string | null;
  settingsClientReadOnly: boolean;
  settingsInventoryExportMessageLabels: () => SettingsInventoryExportMessageLabels;
  tauri: boolean;
  t: SettingsTranslator;
};

export function useSettingsBackupExportActions({
  busy,
  settingsClientTargetGeneration,
  recordExportedBackupValidation,
  recordFullBackupExport,
  setBusy,
  setError,
  setInfo,
  settingsBackupErrorMessageLabels,
  settingsClientHostBaseUrl,
  settingsClientHostWritePaired,
  settingsClientLibraryId,
  settingsClientReadOnly,
  settingsInventoryExportMessageLabels,
  tauri,
  t,
}: UseSettingsBackupExportActionsInput) {
  const { begin } = useSettingsMutationScope(JSON.stringify([
    settingsClientReadOnly, settingsClientHostBaseUrl, settingsClientLibraryId,
    settingsClientTargetGeneration, settingsClientHostWritePaired,
  ]), setBusy);

  async function handleExportFullBackup() {
    if (!tauri || busy) {
      return;
    }
    if (
      settingsClientReadOnly &&
      (!settingsClientHostWritePaired || !settingsClientHostBaseUrl || !settingsClientLibraryId)
    ) {
      setError(
        t(
          "settings.clientHostBackupRequiresPairing",
          "Pair this client with the host before exporting a full host backup.",
        ),
      );
      return;
    }
    if (!settingsClientLibraryId || settingsClientTargetGeneration == null) return;
    const operation = begin();
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const payload = await exportValidatedBackup({
        base_url: settingsClientReadOnly ? settingsClientHostBaseUrl : null,
        expected_library_id: settingsClientLibraryId,
        target_generation: settingsClientTargetGeneration,
      });
      if (!operation.isCurrent()) return;
      const fileName = datedFileName("filament-manager-backup", "json");
      downloadTextFile(
        payload.content,
        fileName,
        "application/json;charset=utf-8",
      );
      const exportedAt = new Date().toISOString();
      recordFullBackupExport(exportedAt);
      recordExportedBackupValidation({ ...payload.validation, fileName }, exportedAt);
      setInfo(buildSettingsBackupExportSuccessMessage({
        backupExported: t(
          "settings.backupExported",
          "Full backup exported (inventory, history and printers).",
        ),
        librarySyncBackupAutoValidated: t(
          "settings.backupValidationDone",
          "Backup validation completed.",
        ),
      }));
    } catch (backupError) {
      if (!operation.isCurrent()) return;
      console.error(backupError);
      setError(
        toErrorMessage(
          backupError,
          buildSettingsBackupErrorMessage("exportBackupFailed", settingsBackupErrorMessageLabels()),
          t,
        ),
      );
    } finally {
      operation.finish();
    }
  }

  async function exportInventory(format: SettingsInventoryExportFormat) {
    if (!tauri || busy) return;
    const operation = begin();
    if (!operation) return;
    setError(null);
    setInfo(null);
    const csv = format === "csv";
    try {
      const { settingsInventoryExportContent } = await import("./settings_inventory_rows_loader_model");
      if (!operation.isCurrent()) return;
      const content = await settingsInventoryExportContent(format, {
        clientReadOnly: settingsClientReadOnly,
        clientHostBaseUrl: settingsClientHostBaseUrl,
        clientLibraryId: settingsClientLibraryId,
        clientTargetGeneration: settingsClientTargetGeneration,
      });
      if (!operation.isCurrent()) return;
      downloadTextFile(
        content,
        datedFileName("filament-manager-inventory", format),
        csv ? "text/csv;charset=utf-8" : "application/json;charset=utf-8",
      );
      setInfo(buildSettingsInventoryExportSuccessMessage(format, settingsInventoryExportMessageLabels()));
    } catch (exportError) {
      if (!operation.isCurrent()) return;
      console.error(exportError);
      const key = csv ? "exportInventoryCsvFailed" : "exportInventoryJsonFailed";
      setError(toErrorMessage(exportError, buildSettingsBackupErrorMessage(key, settingsBackupErrorMessageLabels()), t));
    } finally {
      operation.finish();
    }
  }

  return {
    handleExportFullBackup,
    handleExportInventoryCsv: () => exportInventory("csv"),
    handleExportInventoryJson: () => exportInventory("json"),
  };
}
