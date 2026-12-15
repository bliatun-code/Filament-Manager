import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import { automaticBackup, type AutomaticBackupStatus, type LocalLibraryReview } from "../lib/tauri_maintenance_client";
import { formatDiagnosticBytes } from "../pages/settings_application_diagnostics_model";

export function SettingsAutomaticBackup({ review, busy }: { review: LocalLibraryReview; busy: boolean }) {
  const { t, locale } = useI18n();
  const [status, setStatus] = useState<AutomaticBackupStatus>();
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { library_id, target_generation } = review;
  useEffect(() => {
    let active = true;
    automaticBackup({ library_id, target_generation }, null).then(value => {
      if (active && value) {
        setStatus(value);
        setFolder(value.folder);
      }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [library_id, target_generation]);

  async function save(path: string) {
    setSaving(true);
    try {
      const next = await automaticBackup(review, path);
      setStatus(next);
      setFolder(next.folder);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return <details className="surface-subtle min-w-0 p-3 text-sm">
    <summary className="cursor-pointer font-semibold">
      {t("settings.dailyBackup", "Automatic backup")}
      {status && <> · {status.enabled ? t("common.on", "On") : t("common.off", "Off")}</>}
      {status?.last && <> · {new Date(status.last * 1000).toLocaleString(locale)} · {formatDiagnosticBytes(status.bytes, locale)}</>}
      {(failed || status?.failed) && <span role="alert" className="block text-amber-900 dark:text-amber-300">
        {t("errors.requestFailed", "The request could not be completed.")}
      </span>}
    </summary>
    <fieldset disabled={busy || saving || !status} className="mt-3 grid min-w-0 gap-3">
      <label className="grid min-w-0 gap-2">
        {t("settings.dailyBackupHelp", "Enter an existing folder path. Save creates an unencrypted copy now and daily while the app runs. Keeps 7 daily and 4 weekly copies.")}
        <input type="text" className="w-full min-w-0 rounded-lg border bg-transparent p-2" value={folder}
          spellCheck={false} onChange={e => setFolder(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={settingsActionButtonClass()} disabled={!folder.trim()}
          onClick={() => void save(folder.trim())}>{t("common.save", "Save")}</button>
        {status?.enabled && <button type="button" className={settingsActionButtonClass()}
          onClick={() => void save("")}>{t("common.off", "Off")}</button>}
      </div>
    </fieldset>
  </details>;
}
