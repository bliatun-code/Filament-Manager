import { type Dispatch, type SetStateAction } from "react";
import { useSettingsMutationScope } from "../lib/use_settings_mutation_scope";
import { clearDashboardPageSnapshot } from "../lib/dashboard_page_snapshot_cache";
import { toErrorMessage } from "../lib/error_text";
import {
  resetAppData,
  resetCatalogData,
  type CatalogResetStats,
} from "../lib/tauri_client";
import {
  buildSettingsAppResetSuccessMessage,
  buildSettingsCatalogResetMessage,
  buildSettingsMaintenanceErrorMessage,
  shouldArmSettingsResetAction,
  type SettingsCatalogResetMessageLabels,
  type SettingsMaintenanceResetMessageLabels,
} from "./settings_maintenance_model";
import type { SettingsResetConfirmAction } from "./use_settings_reset_confirm";
import type { Locale } from "../lib/i18n";

type UseSettingsMaintenanceActionsInput = {
  scopeKey: string;
  settingsClientLibraryId: string | null;
  settingsClientTargetGeneration: number | null;
  t: (key: string, fallback: string) => string;
  busy: boolean;
  clearConfirmResetAction: () => void;
  confirmResetAction: SettingsResetConfirmAction | null;
  locale: Locale;
  reloadSettings: () => Promise<void>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setConfirmResetAction: (action: SettingsResetConfirmAction) => void;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
  setLastCatalogReset: Dispatch<SetStateAction<CatalogResetStats | null>>;
  settingsCatalogResetMessageLabels: () => SettingsCatalogResetMessageLabels;
  settingsClientReadOnly: boolean;
  settingsMaintenanceResetMessageLabels: () => SettingsMaintenanceResetMessageLabels;
  tauri: boolean;
};

export function useSettingsMaintenanceActions({
  scopeKey, settingsClientLibraryId, settingsClientTargetGeneration, t,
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
}: UseSettingsMaintenanceActionsInput) {
  const { begin, isActive } = useSettingsMutationScope(scopeKey, setBusy);
  const review = settingsClientLibraryId && settingsClientTargetGeneration != null
    ? { library_id: settingsClientLibraryId, target_generation: settingsClientTargetGeneration }
    : null;

  async function handleResetAppData() {
    if (!tauri || busy || settingsClientReadOnly || !review || !isActive()) {
      return;
    }
    if (shouldArmSettingsResetAction(confirmResetAction, "APP")) {
      setConfirmResetAction("APP");
      setError(null);
      setInfo(null);
      return;
    }
    const operation = begin();
    if (!operation) return;
    clearConfirmResetAction();
    setError(null);
    setInfo(null);
    try {
      await resetAppData(review);
      if (!operation.isCurrent()) return;
      clearDashboardPageSnapshot();
      setLastCatalogReset(null);
      setInfo(buildSettingsAppResetSuccessMessage(settingsMaintenanceResetMessageLabels()));
      try {
        await reloadSettings();
      } catch {
        if (operation.isCurrent()) setError(t("settings.error.load", "Failed to load settings."));
      }
    } catch (resetError) {
      if (!operation.isCurrent()) return;
      console.error(resetError);
      setError(
        toErrorMessage(
          resetError,
          buildSettingsMaintenanceErrorMessage("app", settingsMaintenanceResetMessageLabels()),
        ),
      );
    } finally {
      operation.finish();
    }
  }

  async function handleResetCatalogs() {
    if (!tauri || busy || settingsClientReadOnly || !review || !isActive()) {
      return;
    }
    if (shouldArmSettingsResetAction(confirmResetAction, "CATALOG")) {
      setConfirmResetAction("CATALOG");
      setError(null);
      setInfo(null);
      return;
    }
    const operation = begin();
    if (!operation) return;
    clearConfirmResetAction();
    setError(null);
    setInfo(null);
    try {
      const result = await resetCatalogData(review);
      if (!operation.isCurrent()) return;
      setLastCatalogReset(result);
      setInfo(
        buildSettingsCatalogResetMessage(
          result,
          settingsCatalogResetMessageLabels(),
          locale,
        ),
      );
    } catch (resetError) {
      if (!operation.isCurrent()) return;
      console.error(resetError);
      setError(
        toErrorMessage(
          resetError,
          buildSettingsMaintenanceErrorMessage(
            "catalog",
            settingsMaintenanceResetMessageLabels(),
          ),
        ),
      );
    } finally {
      operation.finish();
    }
  }

  return {
    handleResetAppData,
    handleResetCatalogs,
  };
}
