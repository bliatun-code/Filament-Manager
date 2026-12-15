import { useId, useRef, useState } from "react";
import { FeedbackBanner, type FeedbackTone } from "../components/feedback_banner";
import { SettingsLibraryDeviceNameField } from "../components/settings_library_device_name_field";
import { SettingsMetricTile } from "../components/settings_ui";
import { SettingsDeviceVersionPanel } from "../components/settings_device_version_panel";
import { inlineStatusSignalClass } from "../lib/chip_styles";
import {
  settingsActionButtonClass,
  settingsCompactInfoPanelClass,
  settingsGroupLabelClass,
  settingsSurfacePanelClass,
  settingsTextInputClass,
  settingsValueBoxClass,
} from "../lib/settings_ui_classes";
import { extractBaseUrlFromPairingInput, formatSettingsDateTime } from "../lib/settings_utils";
import type {
  LibrarySyncHostValidationResult,
  LibrarySyncRemoteSnapshot,
  LibrarySyncSettings,
} from "../lib/tauri_client";
import type { Locale } from "../lib/i18n";
import { isStableLocalCompanionBaseUrl } from "../lib/companion_url";
import {
  visibleLibrarySyncValidationMessage,
  type LibrarySyncVisibilityState,
} from "./settings_library_sync_model";

type TranslateFn = (key: string, fallback: string) => string;

function librarySyncValidationFeedbackTone(
  validation: LibrarySyncHostValidationResult,
): FeedbackTone {
  if (
    validation.ok &&
    validation.matches_library_id &&
    (!validation.pairing_checked || validation.pairing_valid)
  ) {
    return "success";
  }
  return validation.ok || validation.reachable ? "warning" : "danger";
}

type SettingsLibraryClientPanelProps = {
  appVersion?: string | null;
  hideAdvanced?: boolean;
  librarySyncBusy: boolean;
  librarySyncDeviceNameDirty: boolean;
  librarySyncDeviceNameDraft: string;
  librarySyncDeviceNameSaveBusy: boolean;
  librarySyncHostBaseUrlDraft: string;
  librarySyncPairingDraft: string;
  librarySyncSettings: LibrarySyncSettings | null;
  librarySyncSnapshot: LibrarySyncRemoteSnapshot | null;
  librarySyncSnapshotBusy: boolean;
  librarySyncValidation: LibrarySyncHostValidationResult | null;
  librarySyncValidationBusy: boolean;
  libraryVisibility: LibrarySyncVisibilityState;
  locale: Locale;
  settingsClientHostBaseUrl: string | null;
  settingsClientHostNeedsRepair: boolean;
  settingsClientHostPairingValid: boolean;
  settingsClientHostWritePaired: boolean;
  showLibraryClientAdvanced: boolean;
  tauri: boolean;
  t: TranslateFn;
  onClearClientAuth: () => void;
  onDeviceNameChange: (value: string) => void;
  onFetchSnapshot: () => void;
  onPairHost: () => void;
  onPairingDraftChange: (value: string) => void;
  onRenewClientAuth: () => void;
  onSaveDeviceName: () => void;
  onToggleAdvanced: () => void;
};

export function SettingsLibraryClientPanel({
  appVersion = null,
  hideAdvanced = false,
  librarySyncBusy,
  librarySyncDeviceNameDirty,
  librarySyncDeviceNameDraft,
  librarySyncDeviceNameSaveBusy,
  librarySyncHostBaseUrlDraft,
  librarySyncPairingDraft,
  librarySyncSettings,
  librarySyncSnapshot,
  librarySyncSnapshotBusy,
  librarySyncValidation,
  librarySyncValidationBusy,
  libraryVisibility,
  locale,
  settingsClientHostBaseUrl,
  settingsClientHostNeedsRepair,
  settingsClientHostPairingValid,
  settingsClientHostWritePaired,
  showLibraryClientAdvanced,
  tauri,
  t,
  onClearClientAuth,
  onDeviceNameChange,
  onFetchSnapshot,
  onPairHost,
  onPairingDraftChange,
  onRenewClientAuth,
  onSaveDeviceName,
  onToggleAdvanced,
}: SettingsLibraryClientPanelProps) {
  const clientHostUsesStableAddress = isStableLocalCompanionBaseUrl(
    settingsClientHostBaseUrl,
  );
  const connected = settingsClientHostWritePaired && settingsClientHostPairingValid && !settingsClientHostNeedsRepair &&
    librarySyncValidation?.reachable && librarySyncValidationFeedbackTone(librarySyncValidation) === "success";
  const [invalidPairingLink, setInvalidPairingLink] = useState(false);
  const pairingInputRef = useRef<HTMLInputElement>(null);
  const pairingErrorId = useId();
  function submitPairing() {
    if (!extractBaseUrlFromPairingInput(librarySyncPairingDraft.trim())) {
      setInvalidPairingLink(true);
      requestAnimationFrame(() => {
        pairingInputRef.current?.focus({ preventScroll: true });
        pairingInputRef.current?.scrollIntoView({ block: "center" });
      });
      return;
    }
    setInvalidPairingLink(false);
    onPairHost();
  }
  return (
    <div className="settings-library-client">
      <details className={`settings-library-connection ${settingsSurfacePanelClass}`} open={!connected}>
        <summary className="app-control-focus cursor-pointer rounded-lg py-1 font-semibold text-slate-900 dark:text-slate-100">
          {t("settings.librarySyncClientAuthTitle", "Desktop client pairing")}
          {connected && <span className="ml-3 text-xs font-normal">{t("settings.librarySyncClientAuthPaired", "Paired")}</span>}
        </summary>
        {!settingsClientHostWritePaired ? (
        <div className="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-300">
          {t(
            "settings.librarySyncClientPairingFlowHint",
            "Start with a short-lived pairing link from the host. The client uses that link to detect, verify and connect to the correct host automatically.",
          )}
        </div>
        ) : null}
        <div className="mt-3">
          <SettingsLibraryDeviceNameField
            disabled={librarySyncBusy}
            dirty={librarySyncDeviceNameDirty}
            saving={librarySyncDeviceNameSaveBusy}
            tauri={tauri}
            t={t}
            value={librarySyncDeviceNameDraft}
            onChange={onDeviceNameChange}
            onSave={onSaveDeviceName}
          />
        </div>
        {!settingsClientHostWritePaired ? (
          <>
            <label className="mt-3 block space-y-2">
              <div className={settingsGroupLabelClass}>
                {t("settings.librarySyncClientAuthInput", "Pairing link")}
              </div>
              <input
                type="text"
                ref={pairingInputRef}
                aria-invalid={invalidPairingLink || undefined}
                aria-describedby={invalidPairingLink ? pairingErrorId : undefined}
                value={librarySyncPairingDraft}
                onChange={(event) => { onPairingDraftChange(event.target.value); setInvalidPairingLink(false); }}
                className={settingsTextInputClass}
                placeholder="http://fm-7k3m9pwx.local:4278/companion?pairing=..."
                disabled={!tauri || librarySyncBusy}
              />
            </label>
            {invalidPairingLink ? (
              <p id={pairingErrorId} role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">
                {t("settings.error.librarySyncPairingLinkRequired", "Paste the full pairing link from the host so the client can detect the host automatically.")}
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={submitPairing}
                className={settingsActionButtonClass("accent")}
                disabled={!tauri || librarySyncBusy || !librarySyncPairingDraft.trim()}
              >
                {t("settings.librarySyncPairHost", "Pair desktop client")}
              </button>
              <span className={inlineStatusSignalClass("neutral", "text-xs")}>
                {t("settings.librarySyncClientAuthUnpaired", "Not paired")}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className={`mt-3 ${settingsCompactInfoPanelClass}`}>
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                {t("settings.librarySyncCurrentHost", "Current host")}
              </div>
              <div className="mt-1">
                {librarySyncSettings?.host_device_name ||
                  librarySyncValidation?.device_name ||
                  librarySyncSnapshot?.device_name ||
                  t("common.unknown", "Unknown")}
              </div>
              <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {librarySyncHostBaseUrlDraft.trim() ||
                  settingsClientHostBaseUrl ||
                  t("common.unknown", "Unknown")}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {settingsClientHostNeedsRepair && clientHostUsesStableAddress ? (
                <button
                  type="button"
                  onClick={onRenewClientAuth}
                  className={settingsActionButtonClass("accent")}
                  disabled={!tauri || librarySyncBusy}
                >
                  {t("settings.librarySyncRenewPairing", "Renew pairing")}
                </button>
              ) : null}
              <button
                type="button"
                onClick={onClearClientAuth}
                className={settingsActionButtonClass("neutral")}
                disabled={!tauri || librarySyncBusy || !librarySyncSettings?.client_auth_paired}
              >
                {t("settings.librarySyncClearClientAuth", "Remove pairing")}
              </button>
              <span
                className={inlineStatusSignalClass(
                  settingsClientHostPairingValid
                    ? librarySyncValidation?.reachable ? "success" : "neutral"
                    : "warning",
                  "text-xs",
                )}
              >
                {settingsClientHostPairingValid
                  ? t("settings.librarySyncClientAuthPaired", "Paired")
                  : t("settings.librarySyncClientAuthNeedsRepair", "Re-pair required")}
              </span>
            </div>
            <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              {settingsClientHostNeedsRepair
                ? t(
                    "settings.librarySyncClientAuthRepairHint",
                    "If this desktop client still uses a numeric IP address, remove the old pairing and pair it again using a new link from the host.",
                  )
                : t(
                    "settings.librarySyncClientAuthPersistentHint",
                    "This client stays paired until you remove the pairing here or on the host.",
                  )}
            </div>
          </>
        )}

        {librarySyncValidation && !connected ? (
          <FeedbackBanner
            tone={librarySyncValidationFeedbackTone(librarySyncValidation)}
            className={`settings-library-validation mt-3 ${librarySyncValidationFeedbackTone(librarySyncValidation) === "success" ? "settings-library-validation-success" : ""}`}
          >
            <div className="font-semibold">
              {!librarySyncValidation.reachable
                ? t("errors.hostUnavailable", "Host is unavailable. Changes cannot be saved until it reconnects. Check the host and network, then refresh.")
                : librarySyncValidation.pairing_checked && !librarySyncValidation.pairing_valid
                ? t(
                    "settings.librarySyncHostCheckPairingInvalid",
                    "Host is reachable, but desktop client pairing must be refreshed.",
                  )
                : librarySyncValidation.message}
            </div>
            {!librarySyncValidation.reachable ? (
              <button type="button" className={`${settingsActionButtonClass("neutral")} mt-3`}
                onClick={onFetchSnapshot}
                disabled={!tauri || librarySyncBusy || librarySyncValidationBusy || librarySyncSnapshotBusy}>
                {librarySyncSnapshotBusy ? t("common.loading", "Loading...") : t("common.refresh", "Refresh")}
              </button>
            ) : null}
          </FeedbackBanner>
        ) : null}
      </details>

      <div className="settings-library-versions">
      <SettingsDeviceVersionPanel
        appVersion={appVersion}
        busy={librarySyncBusy || librarySyncSnapshotBusy || librarySyncValidationBusy}
        onRefreshHost={onFetchSnapshot}
        settings={librarySyncSettings}
        t={t}
        tauri={tauri}
        validation={librarySyncValidation}
      />
      </div>
      {!hideAdvanced ? <SettingsLibraryClientAdvanced
        librarySyncBusy={librarySyncBusy} librarySyncHostBaseUrlDraft={librarySyncHostBaseUrlDraft}
        librarySyncSettings={librarySyncSettings} librarySyncSnapshot={librarySyncSnapshot}
        librarySyncSnapshotBusy={librarySyncSnapshotBusy} librarySyncValidation={librarySyncValidation}
        librarySyncValidationBusy={librarySyncValidationBusy} libraryVisibility={libraryVisibility}
        locale={locale} showLibraryClientAdvanced={showLibraryClientAdvanced} tauri={tauri} t={t}
        onFetchSnapshot={onFetchSnapshot} onToggleAdvanced={onToggleAdvanced}
      /> : null}
    </div>
  );
}

export function SettingsLibraryClientAdvanced({
  librarySyncBusy, librarySyncHostBaseUrlDraft, librarySyncSettings, librarySyncSnapshot,
  librarySyncSnapshotBusy, librarySyncValidation, librarySyncValidationBusy, libraryVisibility,
  locale, showLibraryClientAdvanced, tauri, t, onFetchSnapshot, onToggleAdvanced,
}: Pick<SettingsLibraryClientPanelProps,
  "librarySyncBusy" | "librarySyncHostBaseUrlDraft" | "librarySyncSettings" | "librarySyncSnapshot" |
  "librarySyncSnapshotBusy" | "librarySyncValidation" | "librarySyncValidationBusy" | "libraryVisibility" |
  "locale" | "showLibraryClientAdvanced" | "tauri" | "t" | "onFetchSnapshot" | "onToggleAdvanced"
>) {
  const advancedId = useId();
  const lastValidationMessage = visibleLibrarySyncValidationMessage(librarySyncSettings?.last_validation_message);
  return (
      <div className={settingsSurfacePanelClass}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              {t("settings.librarySyncAdvancedTitle", "Advanced host details")}
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleAdvanced}
            aria-expanded={showLibraryClientAdvanced}
            aria-controls={advancedId}
            className={settingsActionButtonClass(showLibraryClientAdvanced ? "accent" : "neutral")}
            disabled={!tauri || librarySyncBusy}
          >
            {showLibraryClientAdvanced
              ? t("settings.librarySyncHideAdvanced", "Hide details")
              : t("settings.librarySyncShowAdvanced", "Show details")}
          </button>
        </div>

        {showLibraryClientAdvanced ? (
          <div id={advancedId} className="mt-4 space-y-4">
            <div className={settingsSurfacePanelClass}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className={settingsGroupLabelClass}>
                    {t("settings.librarySyncLibraryId", "Library ID")}
                  </div>
                  <div className={`mt-2 break-all ${settingsValueBoxClass}`}>
                    {librarySyncSettings?.library_id || t("common.loading", "Loading...")}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onFetchSnapshot}
                  className={settingsActionButtonClass("neutral")}
                  disabled={
                    !tauri ||
                    librarySyncBusy ||
                    librarySyncValidationBusy ||
                    librarySyncSnapshotBusy ||
                    !librarySyncHostBaseUrlDraft.trim()
                  }
                >
                  {librarySyncSnapshotBusy
                    ? t("settings.librarySyncRefreshingSnapshot", "Refreshing snapshot...")
                    : t("settings.librarySyncFetchSnapshot", "Fetch snapshot")}
                </button>
              </div>

              {libraryVisibility.clientHasStatusDetails ? (
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  <SettingsMetricTile
                    label={t("settings.librarySyncLastChecked", "Last checked")}
                    value={
                      librarySyncSettings?.last_checked_at
                        ? formatSettingsDateTime(librarySyncSettings.last_checked_at, locale)
                        : t("common.unknown", "Unknown")
                    }
                  />
                  <SettingsMetricTile
                    label={t("settings.librarySyncLastReachable", "Last reachable")}
                    value={
                      librarySyncSettings?.last_reachable_at
                        ? formatSettingsDateTime(librarySyncSettings.last_reachable_at, locale)
                        : t("common.unknown", "Unknown")
                    }
                  />
                </div>
              ) : null}

              {lastValidationMessage ? (
                <div className="surface-subtle mt-3 px-3 py-2 text-sm text-slate-600 dark:text-slate-300">
                  {lastValidationMessage}
                </div>
              ) : null}
            </div>

            {libraryVisibility.clientHasSnapshot && librarySyncSnapshot ? (
              <div className="surface-subtle px-4 py-3 text-sm leading-6 text-slate-700 dark:text-slate-200">
                <div className="flex items-center justify-between gap-3">
                  <div className="font-semibold">
                    {t("settings.librarySyncCachedSnapshot", "Cached host snapshot")}
                  </div>
                  <div className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500 dark:text-slate-400">
                    {librarySyncValidation?.ok && librarySyncValidation.matches_library_id
                      ? t("settings.librarySyncStatusLive", "Live")
                      : t("settings.librarySyncStatusCached", "Cached")}
                  </div>
                </div>
                <div className="mt-2 text-slate-600 dark:text-slate-300">
                  {t("settings.librarySyncSnapshotCapturedAt", "Captured")}:{" "}
                  <span className="font-semibold">
                    {formatSettingsDateTime(librarySyncSnapshot.captured_at, locale)}
                  </span>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  <SettingsMetricTile
                    label={t("settings.librarySyncSnapshotTotalSpools", "Total spools")}
                    value={librarySyncSnapshot.total_spools}
                  />
                  <SettingsMetricTile
                    label={t("settings.librarySyncSnapshotAssigned", "Assigned")}
                    value={librarySyncSnapshot.in_use}
                  />
                  <SettingsMetricTile
                    label={t("settings.librarySyncSnapshotLowStock", "Low stock")}
                    value={librarySyncSnapshot.low_stock}
                  />
                  <SettingsMetricTile
                    label={t("settings.librarySyncSnapshotLoans", "Active loans")}
                    value={librarySyncSnapshot.active_loans}
                  />
                  <SettingsMetricTile
                    label={t("settings.librarySyncSnapshotPrinters", "Printers")}
                    value={librarySyncSnapshot.printers}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
  );
}
