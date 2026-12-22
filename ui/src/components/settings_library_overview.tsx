import { Archive, BookOpen, Boxes, Camera, CircleCheck, Database, Info, Monitor, RefreshCw, Server } from "lucide-react";
import { useEffect, useState } from "react";
import type { Locale } from "../lib/i18n";
import { buildDeviceVersionStatus } from "../lib/device_version_status";
import { formatSettingsDateTime } from "../lib/settings_utils";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import { formatDisplayInteger } from "../lib/number_display";
import { useDesktopBuild } from "../lib/use_desktop_build";
import { DesktopBuildBadge } from "./desktop_build_badge";
import { BackupStatusLine, SettingsBackupManager } from "./settings_backup_manager";
import { cachedBackup, rememberBackup } from "../lib/automatic_backup_health";
import { getLibraryOverview, type LibraryOverview, type LibrarySyncHostValidationResult, type LibrarySyncSettings } from "../lib/tauri_library_sync_client";

type Props = {
  appVersion: string | null;
  settings: LibrarySyncSettings;
  validation: LibrarySyncHostValidationResult | null;
  busy: boolean;
  onRefreshHost: () => void;
  locale: Locale;
  t: (key: string, fallback: string) => string;
};

export function SettingsLibraryOverview(props: Props) {
  const { settings, validation, appVersion, locale, t, busy, onRefreshHost } = props;
  const build = useDesktopBuild(true);
  const { host, local, buildsMatch } = buildDeviceVersionStatus({ appVersion, buildNumber: build?.build_number,
    buildKind: build?.build_kind, settings, validation, updateState: null });
  const client = settings.mode === "CLIENT";
  const canRead = (client ? host.overviewSupported : ["HOST", "STANDALONE"].includes(settings.mode))
    && settings.library_id && Number.isSafeInteger(settings.target_generation);
  const [refresh, setRefresh] = useState(0);
  const label = client || settings.mode === "HOST"
    ? t("settings.librarySyncHost", "Host") : t("settings.librarySyncStandalone", "Standalone");
  const name = client ? host.name : settings.device_name;
  const buildLabel = t("settings.buildNumber", "Build");
  const version = (info: typeof local) => info.version ? <>
    <span className="tabular-nums">{`v${info.version}`} · {buildLabel} {info.build ?? "—"}</span>
    {info.build && <DesktopBuildBadge kind={info.kind} t={t} />}
  </> : <span>—</span>;
  const key = JSON.stringify([settings.mode, settings.host_base_url, settings.library_id, settings.target_generation,
    settings.last_checked_at, validation?.build_number, refresh]);
  return <section className="library-overview" aria-labelledby="library-overview-heading">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="library-overview-heading" className="flex items-center gap-2 font-semibold">
        <Database size={17} aria-hidden="true" />{t("settings.libraryStatus", "Library status")}
      </h3>
      <button type="button" className={settingsActionButtonClass("neutral", "compact")}
        disabled={busy || (client && !settings.client_auth_paired)}
        onClick={() => { if (client) onRefreshHost(); else setRefresh(n => n + 1); }}>
        <RefreshCw size={15} aria-hidden="true" />{t("common.refresh", "Refresh")}
      </button>
    </header>
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs [overflow-wrap:anywhere]">
      {!client && <>
        <strong className="text-sm">{name || label}</strong>
        {name && <span>{label}</span>}
        {version(local)}
      </>}
      <span>{t("settings.librarySyncLibraryId", "Library ID")} <bdi className="font-mono">{settings.library_id.slice(-8)}</bdi></span>
      {client && settings.last_checked_at && <span>{t("settings.librarySyncLastChecked", "Last checked")} {formatSettingsDateTime(settings.last_checked_at, locale)}</span>}
    </div>
    {client && <div className="mt-3 space-y-2 text-xs [overflow-wrap:anywhere]">
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Server size={16} aria-hidden="true" />
          <strong>{label}{name && " · " + name}</strong>
          {version(host)}
          {host.source === "cached" && <span>{t("settings.hostVersionCached", "From the last host snapshot")}</span>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Monitor size={16} aria-hidden="true" />
          <strong>{t("settings.librarySyncClient", "Client")}{settings.device_name && " · " + settings.device_name}</strong>
          {version(local)}
        </div>
      </div>
      {buildsMatch != null && <p className="flex items-center gap-1.5" role="status">
        {buildsMatch ? <><CircleCheck className="shrink-0 text-emerald-700 dark:text-emerald-300" size={15} aria-hidden="true" />
          {t("settings.buildsMatch", "Host and client use the same build.")}</> :
          <><Info className="shrink-0 text-amber-800 dark:text-amber-300" size={15} aria-hidden="true" />
          {t("settings.buildsDiffer", "Host and client run different builds. Available features may differ.")}</>}
      </p>}
    </div>}
    {canRead ? <LibraryTotals key={key} {...props} /> : client && <p className="mt-3 text-sm" role="status">
      {!settings.client_auth_paired ? t("settings.librarySyncClientAuthUnpaired", "Not paired")
        : host.checked ? t("settings.overviewUpgrade", "Update the host to see library counts and backup status.")
        : busy ? t("common.loading", "Loading...")
        : t("settings.hostVersionUnverified", "The host app version is unavailable until the configured host is verified.")}
    </p>}
    {client && !canRead && !busy && <PreviousBackup settings={settings} />}
  </section>;
}

function PreviousBackup({ settings }: Pick<Props, "settings">) {
  const { mode, library_id, host_base_url, target_generation } = settings;
  if (mode !== "CLIENT" || !settings.client_auth_paired || !host_base_url || target_generation == null) return null;
  const backup = cachedBackup({ base_url: host_base_url, expected_library_id: library_id, target_generation });
  return backup && <div className="mt-3"><BackupStatusLine backup={backup} cached /></div>;
}

function LibraryTotals({ settings, validation, locale, t, busy }: Props) {
  const [result, setResult] = useState<{ validation: Props["validation"]; data: LibraryOverview | null }>();
  // A new verification may share its timestamp and build with the previous one.
  const summary = result?.validation === validation ? result?.data : undefined;
  const { library_id, target_generation, mode, host_base_url } = settings;
  useEffect(() => {
    let active = true;
    const client = mode === "CLIENT";
    if (target_generation == null || (client && !host_base_url)) return;
    const target = { base_url: client ? host_base_url! : null, expected_library_id: library_id, target_generation };
    void getLibraryOverview(target).then(data => {
      if (!active) return;
      const valid = data?.library_id === library_id && data.mode === (client ? "HOST" : mode);
      rememberBackup(target, valid ? data.backup : null);
      setResult({ validation, data: valid ? data : null });
    }).catch(() => { if (active) setResult({ validation, data: null }); });
    return () => { active = false; };
  }, [library_id, target_generation, mode, host_base_url, validation]);

  if (!summary || target_generation == null) return <>
    <p className="mt-3 text-sm" role="status">{summary === null
      ? t("errors.requestFailed", "The request could not be completed.") : t("common.loading", "Loading...")}</p>
    {summary === null && <PreviousBackup settings={settings} />}
  </>;
  const { counts, backup } = summary;
  const entries = [
    [BookOpen, t("nav.projects", "Projects"), counts.projects],
    [Camera, t("inventory.projectPhotos", "Project photos"), counts.photos],
    [Boxes, t("settings.storedModelCopies", "Saved 3MF copies"), counts.originals],
    [Archive, t("settings.archivedPlates", "Archived plates"), counts.plates],
    [Server, t("nav.printers", "Printers"), counts.printers],
  ] as const;
  return <>
    <dl className="library-overview-counts">
      {entries.map(([Icon, label, count]) => <div key={label}>
        <dt><Icon aria-hidden="true" size={16} />{label}</dt>
        <dd>{formatDisplayInteger(count, locale)}</dd>
      </div>)}
    </dl>
    <SettingsBackupManager
      target={{ base_url: mode === "CLIENT" ? host_base_url! : null, expected_library_id: library_id, target_generation }}
      mode={mode} supported={mode !== "CLIENT" || !!validation?.capabilities?.includes("backup-management-v1")}
      backup={backup} busy={busy} />
  </>;
}
