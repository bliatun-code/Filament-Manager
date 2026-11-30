import type { LibrarySyncSettings } from "../lib/tauri_client";
import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { toErrorMessage } from "../lib/error_text";
import { parsePositiveInt, waitForMs } from "../lib/settings_utils";
import {
  getTrustedLanCompanionStatus,
  listTrustedLanPairedBrowsers,
  updateTrustedLanCompanionConfig,
  type TrustedLanCompanionStatus,
  type TrustedLanInterfaceOption,
  type TrustedLanPairedBrowser,
} from "../lib/tauri_client";
import { loadTrustedLanSettingsData } from "../lib/trusted_lan_data_source";
import {
  buildTrustedLanConfigMessage,
  buildTrustedLanLoadMessage,
  buildTrustedLanNoPrivateInterfaceMessage,
  findNewTrustedLanActiveBrowserIds,
  type TrustedLanConfigMessageLabels,
  type TrustedLanLoadMessageLabels,
  type TrustedLanValidationMessageLabels,
} from "./settings_companion_model";

type RefreshTrustedLanPairedBrowsersOptions = {
  announceNewPairing?: boolean;
  suppressErrors?: boolean;
};

type UseTrustedLanStatusActionsInput = {
  refreshInFlightRef: MutableRefObject<boolean>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
  setShowTrustedLanNetworkEditor: Dispatch<SetStateAction<boolean>>;
  setTrustedLanActionBusy: Dispatch<SetStateAction<boolean>>;
  setTrustedLanInterfaces: Dispatch<SetStateAction<TrustedLanInterfaceOption[]>>;
  setTrustedLanLoading: Dispatch<SetStateAction<boolean>>;
  setTrustedLanPairedBrowsers: Dispatch<SetStateAction<TrustedLanPairedBrowser[]>>;
  setTrustedLanPairingExpiresAtMs: Dispatch<SetStateAction<number | null>>;
  setTrustedLanPairingLabel: Dispatch<SetStateAction<string | null>>;
  setTrustedLanPairingLink: Dispatch<SetStateAction<string | null>>;
  setTrustedLanStatus: Dispatch<SetStateAction<TrustedLanCompanionStatus | null>>;
  syncTrustedLanDraftFromStatus: (
    status: TrustedLanCompanionStatus | null,
    interfaces?: TrustedLanInterfaceOption[],
  ) => void;
  tauri: boolean;
  trustedLanConfigMessageLabels: () => TrustedLanConfigMessageLabels;
  trustedLanInterfaces: TrustedLanInterfaceOption[];
  trustedLanLoadMessageLabels: () => TrustedLanLoadMessageLabels;
  trustedLanPairedBrowsersRef: MutableRefObject<TrustedLanPairedBrowser[]>;
  trustedLanPortDraft: string;
  trustedLanSelectedInterfaceOption: TrustedLanInterfaceOption | null;
  trustedLanValidationMessageLabels: () => TrustedLanValidationMessageLabels;
};

export function useTrustedLanStatusActions({
  refreshInFlightRef,
  setError,
  setInfo,
  setShowTrustedLanNetworkEditor,
  setTrustedLanActionBusy,
  setTrustedLanInterfaces,
  setTrustedLanLoading,
  setTrustedLanPairedBrowsers,
  setTrustedLanPairingExpiresAtMs,
  setTrustedLanPairingLabel,
  setTrustedLanPairingLink,
  setTrustedLanStatus,
  syncTrustedLanDraftFromStatus,
  tauri,
  trustedLanConfigMessageLabels,
  trustedLanInterfaces,
  trustedLanLoadMessageLabels,
  trustedLanPairedBrowsersRef,
  trustedLanPortDraft,
  trustedLanSelectedInterfaceOption,
  trustedLanValidationMessageLabels,
}: UseTrustedLanStatusActionsInput) {
  const latestLoad = useRef(0);
  const latestConfig = useRef(0);
  const loadTrustedLanCompanionStatus = useCallback(async (isCurrent: () => boolean = () => true): Promise<TrustedLanCompanionStatus | null> => {
    if (!tauri) {
      return null;
    }
    const request = ++latestLoad.current;
    setTrustedLanLoading(true);
    try {
      const trustedLanData = await loadTrustedLanSettingsData();
      if (!isCurrent() || request !== latestLoad.current) return null;

      setTrustedLanStatus(trustedLanData.status);
      setTrustedLanInterfaces(trustedLanData.interfaces);
      setTrustedLanPairedBrowsers(trustedLanData.pairedBrowsers);
      syncTrustedLanDraftFromStatus(trustedLanData.status, trustedLanData.interfaces);

      if (trustedLanData.statusError) {
        console.error(trustedLanData.statusError);
        setError(
          toErrorMessage(
            trustedLanData.statusError,
            buildTrustedLanLoadMessage("loadCompanionFailed", trustedLanLoadMessageLabels()),
          ),
        );
      }

      if (trustedLanData.interfacesError) {
        console.error(trustedLanData.interfacesError);
      }

      if (trustedLanData.pairedBrowsersError) {
        console.error(trustedLanData.pairedBrowsersError);
      }

      return trustedLanData.status;
    } catch (loadError) {
      if (!isCurrent() || request !== latestLoad.current) return null;
      console.error(loadError);
      setTrustedLanStatus(null);
      setTrustedLanInterfaces([]);
      setTrustedLanPairedBrowsers([]);
      setError(
        toErrorMessage(
          loadError,
          buildTrustedLanLoadMessage("loadCompanionFailed", trustedLanLoadMessageLabels()),
        ),
      );
      return null;
    } finally {
      if (request === latestLoad.current) setTrustedLanLoading(false);
    }
  }, [
    setError,
    setTrustedLanInterfaces,
    setTrustedLanLoading,
    setTrustedLanPairedBrowsers,
    setTrustedLanStatus,
    syncTrustedLanDraftFromStatus,
    tauri,
    trustedLanLoadMessageLabels,
  ]);

  const refreshTrustedLanPairedBrowsers = useCallback(
    async (options?: RefreshTrustedLanPairedBrowsersOptions): Promise<boolean> => {
      if (!tauri || refreshInFlightRef.current) {
        return true;
      }
      refreshInFlightRef.current = true;
      try {
        const [statusResult, browsersResult] = await Promise.allSettled([
          getTrustedLanCompanionStatus(),
          listTrustedLanPairedBrowsers(),
        ]);
        // Runtime readiness can recover after a delayed local-name retry. Refresh
        // the displayed status without replacing the user's network drafts.
        if (statusResult.status === "fulfilled") {
          setTrustedLanStatus(statusResult.value);
        } else {
          console.error(statusResult.reason);
        }
        if (browsersResult.status === "rejected") {
          throw browsersResult.reason;
        }
        const nextBrowsers = browsersResult.value;
        const newActiveIds = findNewTrustedLanActiveBrowserIds(
          trustedLanPairedBrowsersRef.current,
          nextBrowsers,
        );
        setTrustedLanPairedBrowsers(nextBrowsers);
        if (options?.announceNewPairing && newActiveIds.length > 0) {
          setInfo(buildTrustedLanLoadMessage("newBrowserPaired", trustedLanLoadMessageLabels()));
        }
        return statusResult.status === "fulfilled";
      } catch (refreshError) {
        console.error(refreshError);
        if (!options?.suppressErrors) {
          setError(
            toErrorMessage(
              refreshError,
              buildTrustedLanLoadMessage("refreshBrowsersFailed", trustedLanLoadMessageLabels()),
            ),
          );
        }
        return false;
      } finally {
        refreshInFlightRef.current = false;
      }
    },
    [
      refreshInFlightRef,
      setError,
      setInfo,
      setTrustedLanPairedBrowsers,
      setTrustedLanStatus,
      tauri,
      trustedLanLoadMessageLabels,
      trustedLanPairedBrowsersRef,
    ],
  );

  const refreshTrustedLanStatusUntilSettled = useCallback(
    async (expectedEnabled: boolean, isCurrent: () => boolean): Promise<TrustedLanCompanionStatus | null> => {
      let latest = await loadTrustedLanCompanionStatus(isCurrent);
      if (!expectedEnabled) {
        return latest;
      }

      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (latest?.enabled && latest.running && latest.shell_reachable) {
          return latest;
        }
        await waitForMs(300);
        if (!isCurrent()) return null;
        latest = await loadTrustedLanCompanionStatus(isCurrent);
      }

      return latest;
    },
    [loadTrustedLanCompanionStatus],
  );

  const persistTrustedLanConfig = useCallback(
    async (
      nextEnabled: boolean,
      successMessage: string,
      selectedInterfaceOverride?: TrustedLanInterfaceOption | null,
      reviewed?: LibrarySyncSettings,
      ownsView: () => boolean = () => true,
    ): Promise<boolean> => {
      if (!tauri) {
        return false;
      }

      const selectedInterface =
        selectedInterfaceOverride ?? trustedLanSelectedInterfaceOption;
      if (nextEnabled && !selectedInterface) {
        setError(buildTrustedLanNoPrivateInterfaceMessage(trustedLanValidationMessageLabels()));
        return false;
      }

      const request = ++latestConfig.current;
      const isCurrent = () => request === latestConfig.current && ownsView();
      setTrustedLanActionBusy(true);
      setError(null);
      try {
        const nextStatus = await updateTrustedLanCompanionConfig({
          enabled: nextEnabled,
          selected_interface_name: selectedInterface?.name ?? null,
          selected_interface_address: selectedInterface?.address ?? null,
          listen_port: parsePositiveInt(trustedLanPortDraft, 4278),
        }, reviewed);
        if (!isCurrent()) return false;
        setTrustedLanStatus(nextStatus);
        syncTrustedLanDraftFromStatus(nextStatus, trustedLanInterfaces);
        setShowTrustedLanNetworkEditor(false);
        setTrustedLanPairingLabel(null);
        setTrustedLanPairingExpiresAtMs(null);
        setTrustedLanPairingLink(null);
        setInfo(
          nextEnabled && !nextStatus.shell_reachable
            ? buildTrustedLanConfigMessage("starting", trustedLanConfigMessageLabels())
            : successMessage,
        );

        void refreshTrustedLanStatusUntilSettled(nextEnabled, isCurrent).then((refreshedStatus) => {
          if (!isCurrent() || !nextEnabled) {
            return;
          }
          if (
            refreshedStatus?.enabled &&
            refreshedStatus.running &&
            refreshedStatus.shell_reachable
          ) {
            setInfo(successMessage);
            return;
          }
          setInfo(
            buildTrustedLanConfigMessage("enabledPending", trustedLanConfigMessageLabels()),
          );
        });
        return true;
      } catch (saveError) {
        if (!isCurrent()) return false;
        console.error(saveError);
        setError(
          toErrorMessage(
            saveError,
            buildTrustedLanConfigMessage("saveFailed", trustedLanConfigMessageLabels()),
          ),
        );
        return false;
      } finally {
        if (request === latestConfig.current) setTrustedLanActionBusy(false);
      }
    },
    [
      refreshTrustedLanStatusUntilSettled,
      setError,
      setInfo,
      setShowTrustedLanNetworkEditor,
      setTrustedLanActionBusy,
      setTrustedLanPairingExpiresAtMs,
      setTrustedLanPairingLabel,
      setTrustedLanPairingLink,
      setTrustedLanStatus,
      syncTrustedLanDraftFromStatus,
      tauri,
      trustedLanConfigMessageLabels,
      trustedLanInterfaces,
      trustedLanPortDraft,
      trustedLanSelectedInterfaceOption,
      trustedLanValidationMessageLabels,
    ],
  );

  return {
    loadTrustedLanCompanionStatus,
    persistTrustedLanConfig,
    refreshTrustedLanPairedBrowsers,
  };
}
