import { useCallback, type Dispatch, type SetStateAction } from "react";
import { clearDashboardPageSnapshot } from "../lib/dashboard_page_snapshot_cache";
import { toErrorMessage } from "../lib/error_text";
import {
  validateLibrarySyncHost,
  type LibrarySyncHostValidationResult,
  type LibrarySyncRemoteSnapshot,
  type LibrarySyncSettings,
  type TrustedLanInterfaceOption,
  type TrustedLanCompanionStatus,
} from "../lib/tauri_client";
import { refreshLibrarySyncSnapshot, settingsAfterHostCheck } from "../lib/settings_data_source";
import { extractBaseUrlFromPairingInput } from "../lib/settings_utils";
import { useLibrarySyncOperation } from "./use_library_sync_operation";
import {
  buildLibrarySyncActionMessage,
  buildLibrarySyncErrorMessage,
  buildLibrarySyncPairingMessage,
  buildLibrarySyncPairingSettingsInput,
  buildLibrarySyncSaveSettingsInput,
  type LibrarySyncActionMessageLabels,
  type LibrarySyncErrorMessageLabels,
  type LibrarySyncMode,
  type LibrarySyncPairingMessageLabels,
} from "./settings_library_sync_model";
import {
  buildTrustedLanConfigMessage,
  buildTrustedLanNoPrivateInterfaceMessage,
  type TrustedLanConfigMessageLabels,
  type TrustedLanValidationMessageLabels,
} from "./settings_companion_model";

type LibrarySyncActionLabels = {
  librarySyncActionMessageLabels: () => LibrarySyncActionMessageLabels;
  librarySyncErrorMessageLabels: () => LibrarySyncErrorMessageLabels;
  librarySyncPairingMessageLabels: () => LibrarySyncPairingMessageLabels;
  trustedLanConfigMessageLabels: () => TrustedLanConfigMessageLabels;
  trustedLanValidationMessageLabels: () => TrustedLanValidationMessageLabels;
};

type UseSettingsLibrarySyncActionsInput = LibrarySyncActionLabels & {
  librarySyncBusy: boolean;
  librarySyncDeviceNameDraft: string;
  librarySyncHostBaseUrlDraft: string;
  librarySyncModeDraft: LibrarySyncMode;
  librarySyncPairingDraft: string;
  librarySyncSettings: LibrarySyncSettings | null;
  persistTrustedLanConfig: (
    nextEnabled: boolean,
    successMessage: string,
    selectedInterfaceOverride?: TrustedLanInterfaceOption | null,
    reviewed?: LibrarySyncSettings,
    isCurrent?: () => boolean,
  ) => Promise<boolean>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
  setLibrarySyncBusy: Dispatch<SetStateAction<boolean>>;
  setLibrarySyncDeviceNameDraft: Dispatch<SetStateAction<string>>;
  setLibrarySyncDeviceNameSaveBusy: Dispatch<SetStateAction<boolean>>;
  setLibrarySyncHostBaseUrlDraft: Dispatch<SetStateAction<string>>;
  setLibrarySyncModeDraft: Dispatch<SetStateAction<LibrarySyncMode>>;
  setLibrarySyncPairingDraft: Dispatch<SetStateAction<string>>;
  setLibrarySyncSettings: Dispatch<SetStateAction<LibrarySyncSettings | null>>;
  setLibrarySyncSnapshot: Dispatch<SetStateAction<LibrarySyncRemoteSnapshot | null>>;
  setLibrarySyncSnapshotBusy: Dispatch<SetStateAction<boolean>>;
  setLibrarySyncValidation: Dispatch<SetStateAction<LibrarySyncHostValidationResult | null>>;
  setLibrarySyncValidationBusy: Dispatch<SetStateAction<boolean>>;
  setTrustedLanEnabledDraft: Dispatch<SetStateAction<boolean>>;
  setTrustedLanInterfaceAddressDraft: Dispatch<SetStateAction<string>>;
  settingsClientHostBaseUrl: string | null;
  showTransientInfo: (message: string) => void;
  tauri: boolean;
  trustedLanInterfaces: TrustedLanInterfaceOption[];
  trustedLanSelectedInterfaceOption: TrustedLanInterfaceOption | null;
  trustedLanStatus: TrustedLanCompanionStatus | null;
};

export function useSettingsLibrarySyncActions({
  librarySyncActionMessageLabels,
  librarySyncBusy,
  librarySyncDeviceNameDraft,
  librarySyncErrorMessageLabels,
  librarySyncHostBaseUrlDraft,
  librarySyncModeDraft,
  librarySyncPairingDraft,
  librarySyncPairingMessageLabels,
  librarySyncSettings,
  persistTrustedLanConfig,
  setError,
  setInfo,
  setLibrarySyncBusy,
  setLibrarySyncDeviceNameDraft,
  setLibrarySyncDeviceNameSaveBusy,
  setLibrarySyncHostBaseUrlDraft,
  setLibrarySyncModeDraft,
  setLibrarySyncPairingDraft,
  setLibrarySyncSettings,
  setLibrarySyncSnapshot,
  setLibrarySyncSnapshotBusy,
  setLibrarySyncValidation,
  setLibrarySyncValidationBusy,
  setTrustedLanEnabledDraft,
  setTrustedLanInterfaceAddressDraft,
  settingsClientHostBaseUrl,
  showTransientInfo,
  tauri,
  trustedLanConfigMessageLabels,
  trustedLanInterfaces,
  trustedLanSelectedInterfaceOption,
  trustedLanStatus,
  trustedLanValidationMessageLabels,
}: UseSettingsLibrarySyncActionsInput) {
  const begin = useLibrarySyncOperation(librarySyncSettings, setLibrarySyncBusy);
  const handleSaveLibrarySyncSettings = useCallback(async (nextMode = librarySyncModeDraft) => {
    if (!tauri || librarySyncBusy || !librarySyncSettings) {
      return false;
    }
    const operation = begin();
    if (!operation) return false;
    setError(null);
    setInfo(null);
    try {
      if (nextMode === "HOST") {
        const fallbackInterface = trustedLanSelectedInterfaceOption ?? trustedLanInterfaces[0] ?? null;
        if (!fallbackInterface) {
          setError(buildTrustedLanNoPrivateInterfaceMessage(trustedLanValidationMessageLabels()));
          return false;
        }
        if (!trustedLanSelectedInterfaceOption) {
          setTrustedLanInterfaceAddressDraft(fallbackInterface.address);
        }
      } else if (nextMode === "CLIENT") {
        setTrustedLanEnabledDraft(false);
        const disabled = await persistTrustedLanConfig(
          false,
          buildTrustedLanConfigMessage("disabled", trustedLanConfigMessageLabels()),
          undefined, librarySyncSettings, () => operation.ownsView(librarySyncSettings),
        );
        if (!operation.current()) return false;
        if (!disabled) {
          setTrustedLanEnabledDraft(Boolean(trustedLanStatus?.enabled));
          return false;
        }
      }

      const { saveLibrarySyncSettings } = await import("../lib/tauri_library_settings_client");
      if (!operation.current()) return false;
      const saved = await saveLibrarySyncSettings(
        buildLibrarySyncSaveSettingsInput({
          current: librarySyncSettings,
          targetMode: nextMode,
          deviceName: librarySyncDeviceNameDraft,
          hostBaseUrlDraft: librarySyncHostBaseUrlDraft,
        }), librarySyncSettings,
      );

      if (!operation.current()) return false;
      operation.adopt(saved);
      clearDashboardPageSnapshot();
      setLibrarySyncSettings(saved);
      setLibrarySyncModeDraft((saved.mode as LibrarySyncMode) ?? "STANDALONE");
      setLibrarySyncDeviceNameDraft(saved.device_name ?? "");
      setLibrarySyncHostBaseUrlDraft(saved.host_base_url ?? "");
      if (saved.mode !== "CLIENT") {
        setLibrarySyncValidation(null);
        setLibrarySyncSnapshot(null);
      }
      if (nextMode === "HOST") {
        const selectedInterface =
          trustedLanSelectedInterfaceOption ?? trustedLanInterfaces[0] ?? null;
        setTrustedLanEnabledDraft(true);
        const hostEnabled = await persistTrustedLanConfig(
          true,
          buildTrustedLanConfigMessage("enabled", trustedLanConfigMessageLabels()),
          selectedInterface, saved, () => operation.ownsView(saved),
        );
        if (!operation.current()) return false;
        if (!hostEnabled) {
          // The authoritative role change has already succeeded. Keep that
          // durable result and surface the web-app startup failure separately
          // instead of retrying or pretending the device is still a Client.
          setTrustedLanEnabledDraft(Boolean(trustedLanStatus?.enabled));
          return true;
        }
      }
      setInfo(buildLibrarySyncActionMessage("settingsSaved", librarySyncActionMessageLabels()));
      return true;
    } catch (saveError) {
      if (!operation.current()) return false;
      console.error(saveError);
      setError(
        toErrorMessage(
          saveError,
          buildLibrarySyncErrorMessage("settingsSaveFailed", librarySyncErrorMessageLabels()),
        ),
      );
      return false;
    } finally {
      operation.finish();
    }
  }, [
    librarySyncActionMessageLabels,
    librarySyncDeviceNameDraft,
    librarySyncErrorMessageLabels,
    librarySyncHostBaseUrlDraft,
    librarySyncModeDraft,
    librarySyncBusy,
    librarySyncSettings,
    persistTrustedLanConfig,
    setError,
    setInfo,
    begin,
    setLibrarySyncDeviceNameDraft,
    setLibrarySyncHostBaseUrlDraft,
    setLibrarySyncModeDraft,
    setLibrarySyncSettings,
    setLibrarySyncSnapshot,
    setLibrarySyncValidation,
    setTrustedLanEnabledDraft,
    setTrustedLanInterfaceAddressDraft,
    tauri,
    trustedLanConfigMessageLabels,
    trustedLanInterfaces,
    trustedLanSelectedInterfaceOption,
    trustedLanStatus?.enabled,
    trustedLanValidationMessageLabels,
  ]);

  const handleSaveLibrarySyncDeviceName = useCallback(async () => {
    if (!tauri || librarySyncBusy || !librarySyncSettings) {
      return false;
    }
    const operation = begin(setLibrarySyncDeviceNameSaveBusy);
    if (!operation) return false;
    setError(null);
    setInfo(null);
    try {
      const { saveLibraryDeviceName } = await import("../lib/tauri_library_settings_client");
      if (!operation.current()) return false;
      const name = await saveLibraryDeviceName(librarySyncSettings, librarySyncDeviceNameDraft);
      if (!operation.current()) return false;
      setLibrarySyncSettings(current =>
        current?.library_id === librarySyncSettings.library_id &&
        current.target_generation === librarySyncSettings.target_generation
          ? { ...current, device_name: name }
          : current);
      setLibrarySyncDeviceNameDraft(draft => draft === librarySyncDeviceNameDraft ? name : draft);
      setInfo(
        buildLibrarySyncActionMessage("deviceNameSaved", librarySyncActionMessageLabels()),
      );
      return true;
    } catch (saveError) {
      if (!operation.current()) return false;
      console.error(saveError);
      setError(
        toErrorMessage(
          saveError,
          buildLibrarySyncErrorMessage(
            "deviceNameSaveFailed",
            librarySyncErrorMessageLabels(),
          ),
        ),
      );
      return false;
    } finally {
      operation.finish();
    }
  }, [
    librarySyncActionMessageLabels,
    librarySyncBusy,
    librarySyncDeviceNameDraft,
    librarySyncErrorMessageLabels,
    librarySyncSettings,
    setError,
    setInfo,
    begin,
    setLibrarySyncDeviceNameSaveBusy,
    setLibrarySyncDeviceNameDraft,
    setLibrarySyncSettings,
    tauri,
  ]);

  const handleValidateLibrarySyncHost = useCallback(async () => {
    const baseUrl = librarySyncHostBaseUrlDraft.trim() || settingsClientHostBaseUrl || "";
    const expectedLibraryId = librarySyncSettings?.library_id ?? null;
    if (!tauri || librarySyncBusy || !baseUrl || !librarySyncSettings) {
      return;
    }
    const operation = begin(setLibrarySyncValidationBusy);
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const result = await validateLibrarySyncHost(baseUrl, expectedLibraryId, librarySyncSettings);
      if (!operation.current()) return;
      const refreshed = await settingsAfterHostCheck(librarySyncSettings,
        result.ok && result.matches_library_id && (!result.pairing_checked || result.pairing_valid));
      if (!operation.current()) return;
      setLibrarySyncValidation(result);
      setLibrarySyncSettings(refreshed);
      setLibrarySyncSnapshot(refreshed.cached_snapshot ?? null);
      if (result.ok && result.matches_library_id && !librarySyncSettings.client_auth_paired) {
        if (result.pairing_checked && !result.pairing_valid) {
          return;
        }
        showTransientInfo(
          buildLibrarySyncActionMessage("hostCheckPassed", librarySyncActionMessageLabels()),
        );
      }
    } catch (validationError) {
      if (!operation.current()) return;
      setLibrarySyncValidation(null);
      console.error(validationError);
      setError(
        toErrorMessage(
          validationError,
          buildLibrarySyncErrorMessage("hostCheckFailed", librarySyncErrorMessageLabels()),
        ),
      );
    } finally {
      operation.finish();
    }
  }, [
    librarySyncActionMessageLabels,
    librarySyncErrorMessageLabels,
    librarySyncHostBaseUrlDraft,
    librarySyncBusy,
    librarySyncSettings,
    setError,
    setInfo,
    setLibrarySyncSettings,
    setLibrarySyncSnapshot,
    setLibrarySyncValidation,
    begin,
    setLibrarySyncValidationBusy,
    settingsClientHostBaseUrl,
    showTransientInfo,
    tauri,
  ]);

  const handlePairLibrarySyncHost = useCallback(async () => {
    const pairingInput = librarySyncPairingDraft.trim();
    const derivedBaseUrl = extractBaseUrlFromPairingInput(pairingInput);
    if (!tauri || librarySyncBusy || !librarySyncSettings || !pairingInput || !derivedBaseUrl) {
      if (tauri && pairingInput && !derivedBaseUrl) {
        setError(
          buildLibrarySyncPairingMessage(
            "pairingLinkRequired",
            librarySyncPairingMessageLabels(),
          ),
        );
      }
      return;
    }
    const operation = begin();
    if (!operation) return;
    setError(null);
    setInfo(null);
    let validation: LibrarySyncHostValidationResult | null = null;
    try {
      validation = await validateLibrarySyncHost(derivedBaseUrl, null, librarySyncSettings);
      if (!operation.current()) return;
      setLibrarySyncValidation(validation);
      if (!validation.ok || !validation.library_id) {
        throw new Error(validation.message);
      }
      const disabled = await persistTrustedLanConfig(
        false,
        buildTrustedLanConfigMessage("disabled", trustedLanConfigMessageLabels()),
        undefined, librarySyncSettings, () => operation.ownsView(librarySyncSettings),
      );
      if (!operation.current() || !disabled) {
        return;
      }
      const { saveLibrarySyncSettings, pairLibrarySyncHost } = await import("../lib/tauri_library_settings_client");
      if (!operation.current()) return;
      const targetSettings = await saveLibrarySyncSettings(
        buildLibrarySyncPairingSettingsInput({
          deviceName: librarySyncDeviceNameDraft,
          libraryId: validation.library_id,
          hostBaseUrl: validation.base_url,
          hostDeviceName: validation.device_name,
        }), librarySyncSettings,
      );
      if (!operation.current()) return;
      operation.adopt(targetSettings);
      clearDashboardPageSnapshot();
      // The target is already persisted even if exchanging the one-use token
      // fails. Show that actual, unpaired target instead of stale Host data.
      setLibrarySyncSettings(targetSettings);
      setLibrarySyncSnapshot(targetSettings.cached_snapshot ?? null);
      setLibrarySyncModeDraft("CLIENT");
      setLibrarySyncHostBaseUrlDraft(targetSettings.host_base_url ?? validation.base_url);
      setInfo(null);
      const saved = await pairLibrarySyncHost(validation.base_url, pairingInput, targetSettings);
      if (!operation.current()) return;
      setLibrarySyncSettings(saved);
      setLibrarySyncModeDraft("CLIENT");
      setLibrarySyncDeviceNameDraft(saved.device_name ?? librarySyncDeviceNameDraft);
      setLibrarySyncHostBaseUrlDraft(saved.host_base_url ?? validation.base_url);
      setLibrarySyncPairingDraft("");
      setInfo(buildLibrarySyncActionMessage("clientPaired", librarySyncActionMessageLabels()));
    } catch (pairError) {
      if (!operation.current()) return;
      console.error(pairError);
      setInfo(null);
      if (validation) {
        setLibrarySyncValidation({
          ...validation,
          ok: false,
          matches_library_id: false,
          // A failed host check is actionable network feedback (for example, a local-name
          // resolver delay). Do not replace it with "invalid pairing link"; only the pairing
          // request itself should receive that generic, token-safe message.
          message: validation.ok
            ? buildLibrarySyncPairingMessage(
                "pairingInvalid",
                librarySyncPairingMessageLabels(),
              )
            : validation.message,
        });
        setError(null);
      } else {
        setError(
          toErrorMessage(
            pairError,
            buildLibrarySyncPairingMessage(
              "pairHostFailed",
              librarySyncPairingMessageLabels(),
            ),
          ),
        );
      }
    } finally {
      operation.finish();
    }
  }, [
    librarySyncActionMessageLabels,
    librarySyncDeviceNameDraft,
    librarySyncBusy,
    librarySyncPairingDraft,
    librarySyncSettings,
    librarySyncPairingMessageLabels,
    persistTrustedLanConfig,
    setError,
    setInfo,
    begin,
    setLibrarySyncDeviceNameDraft,
    setLibrarySyncHostBaseUrlDraft,
    setLibrarySyncModeDraft,
    setLibrarySyncPairingDraft,
    setLibrarySyncSettings,
    setLibrarySyncSnapshot,
    setLibrarySyncValidation,
    tauri,
    trustedLanConfigMessageLabels,
  ]);

  const clearPairing = useCallback(async (renew: boolean) => {
    if (!tauri || librarySyncBusy || !librarySyncSettings) {
      return;
    }
    const operation = begin();
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const { clearLibrarySyncClientAuth } = await import("../lib/tauri_library_settings_client");
      if (!operation.current()) return;
      const cleared = await clearLibrarySyncClientAuth(librarySyncSettings);
      if (!operation.current()) return;
      clearDashboardPageSnapshot();
      setLibrarySyncSettings(cleared);
      if (renew) setLibrarySyncValidation(null);
      setLibrarySyncPairingDraft("");
      setInfo(buildLibrarySyncActionMessage(renew ? "renewPairing" : "clientAuthCleared", librarySyncActionMessageLabels()));
    } catch (clearError) {
      if (!operation.current()) return;
      console.error(clearError);
      setError(
        toErrorMessage(
          clearError,
          buildLibrarySyncErrorMessage("clearClientAuthFailed", librarySyncErrorMessageLabels()),
        ),
      );
    } finally {
      operation.finish();
    }
  }, [
    librarySyncActionMessageLabels,
    librarySyncBusy,
    librarySyncSettings,
    librarySyncErrorMessageLabels,
    setError,
    setInfo,
    begin,
    setLibrarySyncValidation,
    setLibrarySyncPairingDraft,
    setLibrarySyncSettings,
    tauri,
  ]);

  const handleClearLibrarySyncClientAuth = useCallback(() => clearPairing(false), [clearPairing]);
  const handleRenewLibrarySyncClientAuth = useCallback(() => clearPairing(true), [clearPairing]);

  const handleFetchLibrarySyncSnapshot = useCallback(async () => {
    if (!tauri || !librarySyncSettings || librarySyncBusy) {
      return;
    }
    const operation = begin(setLibrarySyncSnapshotBusy);
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const validation = await validateLibrarySyncHost(
        librarySyncHostBaseUrlDraft,
        librarySyncSettings.library_id,
        librarySyncSettings,
      );
      if (!operation.current()) return;
      if (!validation.ok || !validation.matches_library_id ||
          (validation.pairing_checked && !validation.pairing_valid)) {
        const refreshed = await settingsAfterHostCheck(librarySyncSettings, false);
        if (!operation.current()) return;
        setLibrarySyncValidation(validation);
        setLibrarySyncSettings(refreshed);
        setLibrarySyncSnapshot(refreshed.cached_snapshot ?? null);
        return;
      }
      const refreshed = await refreshLibrarySyncSnapshot(
        librarySyncHostBaseUrlDraft,
        librarySyncSettings.library_id,
        librarySyncSettings.target_generation,
      );
      if (!operation.current()) return;
      setLibrarySyncValidation(validation);
      setLibrarySyncSettings(refreshed.syncSettings);
      setLibrarySyncSnapshot(refreshed.snapshot);
      if (!refreshed.ok) throw refreshed.error;
      setInfo(buildLibrarySyncActionMessage("snapshotRefreshed", librarySyncActionMessageLabels()));
    } catch (snapshotError) {
      if (!operation.current()) return;
      setLibrarySyncValidation(null);
      console.error(snapshotError);
      setError(
        toErrorMessage(
          snapshotError,
          buildLibrarySyncErrorMessage("snapshotFailed", librarySyncErrorMessageLabels()),
        ),
      );
    } finally {
      operation.finish();
    }
  }, [
    librarySyncActionMessageLabels,
    librarySyncErrorMessageLabels,
    librarySyncHostBaseUrlDraft,
    librarySyncBusy,
    librarySyncSettings,
    setError,
    setInfo,
    setLibrarySyncSettings,
    setLibrarySyncSnapshot,
    begin,
    setLibrarySyncSnapshotBusy,
    setLibrarySyncValidation,
    tauri,
  ]);

  return {
    handleClearLibrarySyncClientAuth,
    handleFetchLibrarySyncSnapshot,
    handlePairLibrarySyncHost,
    handleRenewLibrarySyncClientAuth,
    handleSaveLibrarySyncDeviceName,
    handleSaveLibrarySyncSettings,
    handleValidateLibrarySyncHost,
  };
}
