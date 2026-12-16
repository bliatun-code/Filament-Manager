import { Monitor, Server } from "lucide-react";
import { useContext } from "react";
import { useDesktopBuild } from "../lib/use_desktop_build";
import { AppUpdateContext } from "../lib/app_update_context";
import { appUpdateCheckMessage } from "../lib/app_update_check";
import { latestReleaseUrl } from "../lib/app_metadata";
import { buildDeviceVersionStatus, type DeviceVersionRelation } from "../lib/device_version_status";
import type { MessageParams } from "../../../src-tauri/companion_browser/message_format.js";
import { settingsActionButtonClass, settingsCompactInfoPanelClass, settingsSurfacePanelClass } from "../lib/settings_ui_classes";
import { openExternalUrl } from "../lib/tauri_maintenance_client";
import type { LibrarySyncHostValidationResult, LibrarySyncSettings } from "../lib/tauri_client";
import { AppUpdateDownloadLink } from "./app_update_download_link";
import { DesktopBuildBadge } from "./desktop_build_badge";

export function SettingsDeviceVersionPanel({
  appVersion,
  busy,
  onRefreshHost,
  settings,
  t,
  tauri,
  validation,
}: {
  appVersion: string | null;
  busy: boolean;
  onRefreshHost: () => void;
  settings: LibrarySyncSettings | null;
  t: (key: string, fallback: string, params?: MessageParams) => string;
  tauri: boolean;
  validation: LibrarySyncHostValidationResult | null;
}) {
  const updates = useContext(AppUpdateContext);
  const build = useDesktopBuild(tauri);
  const versions = buildDeviceVersionStatus({ appVersion, buildNumber: build?.build_number, buildKind: build?.build_kind,
    settings, validation, updateState: updates?.state ?? null });
  const checking = updates?.state.status === "CHECKING";
  const updateFeedback = updates ? appUpdateCheckMessage(updates.state, t, versions.local.kind) : null;
  const relationLabel = (status: DeviceVersionRelation) => {
    switch (status) {
      case "update": return t("settings.deviceUpdateAvailable", "Update available");
      case "official": return t("settings.officialBuildAvailable", "Official build available");
      case "same": return t("settings.sameVersionNumber", "Version matches, build unverified");
      case "current": return t("settings.deviceVersionCurrent", "Latest published version");
      case "newer": return t("settings.deviceVersionNewer", "Newer than the published release");
      case "unknown": return t("settings.hostVersionUnknown", "Version not reported");
      case "unchecked": return t("settings.deviceUpdatesUnchecked", "Updates not checked");
    }
  };
  const needsVersion = versions.local.relation === "update" || versions.host.relation === "update";
  const needsRelease = needsVersion || versions.local.relation === "official" || versions.host.relation === "official";
  return (
    <details className={settingsSurfacePanelClass} open={needsRelease}>
      <summary className="app-control-focus cursor-pointer rounded-lg py-1 font-semibold text-slate-900 dark:text-slate-100">
        {t("settings.deviceVersionsTitle", "App versions")}
        <span className={`ml-3 text-xs ${needsRelease ? "font-semibold text-amber-800 dark:text-amber-200" : "font-normal"}`}>{needsRelease
          ? relationLabel(needsVersion ? "update" : "official")
          : t("settings.checkForUpdates", "Check for updates")}</span>
      </summary>
      <div className="settings-device-version-list mt-3 grid gap-3 sm:grid-cols-2">
        {[
          { id: "local", icon: Monitor, label: t("settings.thisDevice", "This device"), ...versions.local },
          { id: "host", icon: Server, label: versions.host.name || t("settings.librarySyncCurrentHost", "Current host"), ...versions.host },
        ].map(({ id, label, icon: Icon, version, build, kind, relation }) => {
          const available = relation === "update" || relation === "official";
          return (
            <div key={id} className={`settings-device-version-row ${settingsCompactInfoPanelClass}`} data-device-version={id}>
              <div className="min-w-0">
                <strong className="flex items-center gap-2 text-sm">
                  <Icon size={16} className="shrink-0" aria-hidden="true" />{label}
                </strong>
                {id === "host" && versions.host.source !== "unknown" && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{versions.host.source === "checked"
                    ? t("settings.hostVersionChecked", "From the last host check")
                    : t("settings.hostVersionCached", "From the last host snapshot")}</p>
                )}
              </div>
              <div className="min-w-0 tabular-nums">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <strong className="text-sm">{version ? `v${version}` : "—"}</strong>
                  {build && <DesktopBuildBadge kind={kind} t={t} />}
                </div>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{t("settings.buildNumber", "Build")} {build ?? "—"}</p>
              </div>
              <div className="settings-device-update">
                <p className={`text-sm ${available ? "font-semibold text-amber-800 dark:text-amber-200" : "text-slate-600 dark:text-slate-300"}`}>{relationLabel(relation)}</p>
                {tauri && id === "local" && available && updates?.state.status === "SUCCESS" && (
                  <AppUpdateDownloadLink
                    className={settingsActionButtonClass("accent", "compact")}
                    result={updates.state.result}
                    t={t}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {versions.latest ? <p role="status" className="mt-3 text-xs text-slate-600 dark:text-slate-300">
        {t("settings.deviceLatestRelease", "Latest published: {version}", { version: `v${versions.latest}` })}
        {versions.latestBuild && <> · {t("settings.buildNumber", "Build")} {versions.latestBuild}</>}
      </p> : null}
      {versions.host.source === "unknown" && !versions.host.checked ? <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">{t("settings.hostVersionUnverified", "The host app version is unavailable until the configured host is verified.")}</p> : null}
      {versions.host.source === "cached" ? <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">{t("settings.hostVersionCachedHint", "This saved version may have changed. Refresh the host status to verify it.")}</p> : null}
      <p className="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">{t("settings.hostCatalogRunsHere", "Catalog refresh runs on the host. Update the host as well to receive catalog fixes.")}</p>
      <p className="text-xs text-slate-500 dark:text-slate-400">{t("settings.deviceVersionsIndependent", "Updating this device does not update the host.")}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={settingsActionButtonClass()} disabled={!tauri || busy || !settings?.client_auth_paired} onClick={onRefreshHost}>
          {t("settings.hostVersionRefresh", "Refresh host status")}
        </button>
        {updates ? <button type="button" className={settingsActionButtonClass()} disabled={!tauri || checking} onClick={() => void updates.checkManually()}>
          {checking ? t("common.loading", "Loading...") : t("settings.checkForUpdates", "Check for updates")}
        </button> : null}
        {needsRelease ? <button type="button" className={settingsActionButtonClass("accent")} disabled={!tauri} onClick={() => void openExternalUrl(latestReleaseUrl())}>
          {t("settings.viewRelease", "View release")}
        </button> : null}
      </div>
      {updateFeedback && (updates?.state.status === "ERROR" || !versions.latest) ? <p role="status" className="mt-3 text-xs text-slate-600 dark:text-slate-300">{updateFeedback}</p> : null}
    </details>
  );
}
