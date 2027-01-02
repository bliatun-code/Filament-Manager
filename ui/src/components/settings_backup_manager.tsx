import { Archive, CheckCircle2, DatabaseBackup, Download, FolderOpen, RefreshCw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { backupProblem, rememberBackup, type BackupSummary } from "../lib/automatic_backup_health";
import { datedFileName, downloadTextFile } from "../lib/download_file";
import { useI18n } from "../lib/i18n";
import { settingsActionButtonClass, settingsCompactFormControlClass } from "../lib/settings_ui_classes";
import {
  inspectAutomaticBackup, manageAutomaticBackup,
  type BackupCopy, type BackupManagement, type BackupOperation, type BackupReport,
} from "../lib/tauri_automatic_backup_client";
import type { LibraryReadTarget } from "../lib/tauri_library_sync_client";
import { useSettingsMutationScope } from "../lib/use_settings_mutation_scope";
import { formatDiagnosticBytes } from "../pages/settings_application_diagnostics_model";
import { SettingsNotice } from "./settings_ui";

const actionSize = " min-h-9 max-w-full gap-1.5 [&>svg]:shrink-0";
const button = settingsActionButtonClass("neutral", "compact") + actionSize;
const primary = settingsActionButtonClass("primary", "compact") + actionSize;
const danger = settingsActionButtonClass("dangerQuiet", "compact") + actionSize;
type Message = { error: boolean; text: string };
type Confirmation = { question: string; change: BackupOperation; label?: string };
type Props = {
  target: LibraryReadTarget;
  mode: string;
  supported: boolean;
  busy: boolean;
  backup: BackupSummary | null;
};

export function BackupStatusLine({ backup, cached = false, size }: { backup: BackupSummary | null; cached?: boolean; size?: number }) {
  const { t, locale } = useI18n();
  const problem = backupProblem(backup, Date.now());
  return <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
    <span className="inline-flex items-center gap-1.5 font-semibold"><DatabaseBackup size={15} aria-hidden="true" />
      {t("settings.dailyBackup", "Automatic backup")}</span>
    <strong className={problem ? "text-amber-800 dark:text-amber-300" : backup?.enabled ? "text-emerald-800 dark:text-emerald-300" : undefined}>
      {!backup ? t("common.unknown", "Unknown") : backup.failed ? t("printers.failed", "Failed")
        : backup.enabled ? t("common.on", "On") : t("common.off", "Off")}
    </strong>
    {cached && <span>{t("settings.hostVersionCached", "From the last host snapshot")}</span>}
    {backup?.last && <span>{t("settings.lastDailyCopy", "Last automatic copy")} · {new Date(backup.last * 1000).toLocaleString(locale)}
      {size != null && <> · {formatDiagnosticBytes(size, locale)}</>}</span>}
    {problem && !cached && <p className="basis-full" role="status">{problem === "failed"
      ? t("settings.backupFailed", "Automatic backup failed. Check the destination and free space.")
      : t("settings.backupOverdue", "No automatic backup in the last 48 hours.")}</p>}
  </div>;
}

export function SettingsBackupManager({ target, mode, supported, busy, backup }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<BackupReport>();
  const [summary, setSummary] = useState(backup);
  const [message, setMessage] = useState<Message>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [verified, setVerified] = useState("");
  const scope = useSettingsMutationScope(JSON.stringify(target));
  const disabled = busy || scope.busy;
  const policy = report?.management;
  const client = mode === "CLIENT";

  async function load(change?: BackupOperation) {
    if (busy || (change && !policy)) return;
    const task = scope.begin();
    if (!task) return;
    setMessage(undefined);
    setConfirmation(undefined);
    setVerified("");
    try {
      const result = await manageAutomaticBackup(target, change
        ? { ...change, revision: policy!.revision } : { action: "status" });
      if (!task.isCurrent()) return;
      setReport(result);
      const view = result.management;
      if (view) {
        const latest = view.folders.find(item => item.id === view.active)?.copies[0];
        const next = { enabled: view.enabled, failed: view.failed, last: latest?.at ?? null };
        rememberBackup(target, next);
        setSummary(next);
        if (change && !view.failed) setMessage({ error: false, text: change.action === "change" && change.command.op !== "disable"
          ? t("settings.backupCreated", "Backup created and verified.")
          : t("settings.librarySyncDeviceNameSavedStatus", "Saved") });
      }
    } catch (error) {
      if (!task.isCurrent()) return;
      setReport(undefined);
      setMessage({ error: true, text: String(error).includes("BACKUP_UNCONFIRMED")
        ? t("settings.backupUnconfirmed", "The host did not confirm the change. Refresh and check before trying again.")
        : change ? t("settings.backupRejected", "Could not apply the change. Refresh and check access and the destination.")
          : t("errors.requestFailed", "The request could not be completed.") });
    } finally { task.finish(); }
  }

  async function inspect(copy: BackupCopy, download: boolean) {
    if (busy || !policy) return;
    const task = scope.begin();
    if (!task) return;
    setVerified("");
    setMessage(undefined);
    try {
      const content = await inspectAutomaticBackup(target, copy.id, download);
      if (!task.isCurrent()) return;
      if (content) downloadTextFile(content, datedFileName("filament-manager-backup", "json", new Date(copy.at * 1000)), "application/json;charset=utf-8");
      setVerified(copy.id);
      setMessage({ error: false, text: t("settings.backupValidationDone", "Backup validation completed.") });
    } catch {
      if (task.isCurrent()) {
        setReport(undefined);
        setMessage({ error: true, text: t("settings.backupUnavailable", "Could not verify the copy. Check the file and your access.") });
      }
    } finally { task.finish(); }
  }

  return <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <BackupStatusLine backup={summary} cached={client && !report && !!message?.error}
        size={policy?.folders.find(folder => folder.id === policy.active)?.copies[0]?.size} />
      {supported && <button type="button" className={button} disabled={disabled} aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setReport(undefined);
          if (!open) void load();
        }}>{open ? t("common.close", "Close") : t("settings.manageBackup", "Manage backups")}</button>}
    </div>
    {!supported && <p className="text-xs">{t("settings.backupUpgrade", "Update the host to manage backups from this client.")}</p>}
    {open && <section className="surface-subtle min-w-0 space-y-3 p-3 text-sm [&_summary]:py-1" aria-busy={scope.busy}
      aria-label={t("settings.manageBackup", "Manage backups")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 basis-60 text-xs">
          {scope.busy ? t("common.loading", "Loading...") : policy
            ? t("settings.backupSchedule", "The app saves an unencrypted copy daily while running. It keeps 7 daily and up to 4 weekly copies.")
            : report?.device_code ? t("settings.backupApproval", "On the host, open Library status → Manage backups and approve this client code.") : null}
          {!policy && report?.device_code && <bdi className="ml-2 font-mono font-bold">{report.device_code}</bdi>}
        </span>
        <button type="button" onClick={() => void load()} disabled={disabled} className={button}>
          <RefreshCw size={14} aria-hidden="true" />{t("settings.companionRefreshStatus", "Refresh status")}
        </button>
      </div>
      {message && <div role={message.error ? "alert" : "status"}>
        <SettingsNotice tone={message.error ? "danger" : "success"}>{message.text}</SettingsNotice>
      </div>}
      {policy && <div hidden={!!confirmation}>
        <BackupControls key={policy.revision} policy={policy} mode={mode}
          disabled={disabled || !!confirmation} apply={load} confirm={setConfirmation}
          inspect={inspect} verified={verified} />
      </div>}
      {confirmation && <SettingsNotice tone="warning">
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <span className="min-w-0 flex-1 basis-56">{confirmation.question}</span>
          <button type="button" className={button} disabled={disabled} onClick={() => setConfirmation(undefined)}>{t("common.cancel", "Cancel")}</button>
          <button type="button" className={primary} disabled={disabled} onClick={() => void load(confirmation.change)}>{confirmation.label ?? t("common.continue", "Continue")}</button>
        </div>
      </SettingsNotice>}
    </section>}
  </div>;
}

function BackupControls({ policy, mode, disabled, apply, confirm, inspect, verified }: {
  policy: BackupManagement;
  mode: string;
  disabled: boolean;
  apply: (change: BackupOperation) => void;
  confirm: (value: Confirmation) => void;
  inspect: (copy: BackupCopy, download: boolean) => void;
  verified: string;
}) {
  const { t, locale } = useI18n();
  const [destination, setDestination] = useState(policy.active ?? policy.folders[0]?.id);
  const [path, setPath] = useState("");
  const selected = policy.folders.find(item => item.id === destination);
  const current = selected && selected.id === policy.active;
  const title = t("settings.backupFolder", "Backup folder");
  return <fieldset disabled={disabled} className="min-w-0 space-y-3">
    {selected ? <>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 basis-56 gap-1 text-xs">
          <span className="flex flex-wrap items-center justify-between gap-1">
            <strong>{title}</strong>
            <span>{t("settings.backupFree", "Free space")} · {formatDiagnosticBytes(selected.free, locale)}</span>
          </span>
          <select className={settingsCompactFormControlClass + " min-w-0 w-full"} title={selected.path} value={selected.id} onChange={event => setDestination(event.currentTarget.value)}>
            {policy.folders.map(folder => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
          </select>
        </label>
        {!current || !policy.enabled ? <button type="button" className={primary} onClick={() => confirm({
          question: t("settings.backupStartConfirm", "Create a copy now and save future automatic backups in {folder}?", { folder: selected.path }),
          change: { action: "change", command: { op: "enable", destination: selected.id } },
        })}>{t("settings.backupStart", "Use this folder")}</button> : null}
        {current && <button type="button" className={policy.enabled ? primary : button} onClick={() => apply({ action: "change", command: { op: "copy_now" } })}>
          <Archive size={15} aria-hidden="true" />{t("settings.backupNow", "Back up now")}
        </button>}
        {current && policy.enabled && <button type="button" className={danger} onClick={() => confirm({
          question: t("settings.backupStopConfirm", "Stop automatic backups for this library? Existing copies will be kept."),
          change: { action: "change", command: { op: "disable" } },
        })}>{t("settings.backupStop", "Turn off")}</button>}
        {(!current || !policy.enabled) && mode !== "CLIENT" && <button type="button" className={danger} onClick={() => confirm({
          question: t("settings.backupForget", "Remove this folder from the list? Files will stay on disk."),
          change: { action: "edit", edit: { op: "forget", destination: selected.id } },
        })}>{t("common.remove", "Remove")}</button>}
      </div>
      {policy.enabled && policy.active && !current && <p className="text-xs">{t("common.active", "Active")} · <bdi>{policy.folders.find(f => f.id === policy.active)?.path}</bdi></p>}
      {selected.copies.length > 0 && <details className="min-w-0">
        <summary className="app-control-focus cursor-pointer rounded-lg font-semibold">
          {t("settings.backupHistory", "Saved backups")} · {selected.copies.length.toLocaleString(locale)}
        </summary>
        <ul className="mt-2 max-h-72 overflow-y-auto">
          {selected.copies.map(copy => <li key={copy.id} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-[var(--app-theme-subtle-border)] py-2">
            <span className="min-w-0 flex-1 basis-48 text-xs tabular-nums">{new Date(copy.at * 1000).toLocaleString(locale)} · {formatDiagnosticBytes(copy.size, locale)}</span>
            {!copy.available ? <strong className="text-xs">{t("settings.backupMissing", "File missing or changed")}</strong> : <>
              {verified === copy.id && <CheckCircle2 size={16} aria-label={t("settings.backupValidationDone", "Backup validation completed.")} className="text-emerald-700 dark:text-emerald-300" />}
              <button type="button" className={button} onClick={() => inspect(copy, false)}>{t("settings.validateBackup", "Validate backup file")}</button>
              <button type="button" className={button} onClick={() => inspect(copy, true)}>
                <Download size={14} aria-hidden="true" />{t("settings.backupDownload", "Download copy")}
              </button>
            </>}
          </li>)}
        </ul>
      </details>}
    </> : mode === "CLIENT" && <p>{t("settings.backupNoFolder", "Ask the host to add a private backup folder.")}</p>}
    {mode !== "CLIENT" && <details open={!selected}>
      <summary className="app-control-focus cursor-pointer rounded-lg font-semibold">{t("settings.backupAdd", "Add a backup folder")}</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 basis-56 gap-1 text-xs">{t("settings.backupPrivate", "Enter the full path to an existing private folder. Approved clients can use it.")}
          <input value={path} spellCheck={false} className={settingsCompactFormControlClass + " min-w-0"} onChange={event => setPath(event.currentTarget.value)} />
        </label>
        <button type="button" className={button} disabled={!path.trim()}
          onClick={() => apply({ action: "edit", edit: { op: "add", path: path.trim() } })}>
          <FolderOpen size={14} aria-hidden="true" />{t("common.add", "Add")}
        </button>
      </div>
    </details>}
    {mode === "HOST" && <details>
      <summary className="app-control-focus cursor-pointer rounded-lg font-semibold">{t("settings.backupAccess", "Client access to backups")}</summary>
      <p className="mt-2 text-xs">{t("settings.backupPermissions", "Match the code on the paired client. Access lets it change the schedule and download backups.")}</p>
      {policy.devices.length === 0 && <p className="mt-2 text-xs">{t("settings.backupNoDevices", "Open a paired desktop client and refresh this list.")}</p>}
      {policy.devices.map(device => <div key={device.id} className="mt-2 flex flex-wrap items-center gap-2">
        <ShieldCheck size={16} aria-hidden="true" />
        <span className="min-w-0 flex-1 basis-40"><bdi>{device.name || t("settings.librarySyncClient", "Client")}</bdi> · <bdi className="font-mono">{device.code}</bdi></span>
        <button type="button" className={device.allowed ? danger : button} onClick={() => confirm({
          question: t("settings.backupPermissionConfirm", "Change backup access for {code}?", { code: device.code }),
          label: device.allowed ? t("settings.trustedLanRevoke", "Revoke") : t("access.approve", "Allow access"),
          change: { action: "edit", edit: { op: "permission", device: device.id, allow: !device.allowed } },
        })}>{device.allowed ? t("settings.trustedLanRevoke", "Revoke") : t("access.approve", "Allow access")}</button>
      </div>)}
    </details>}
  </fieldset>;
}
