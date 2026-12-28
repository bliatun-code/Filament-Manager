import { ContentState } from "./feedback_content";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import { recoverProject, type LocalLibraryReview } from "../lib/tauri_maintenance_client";

export function SettingsRecoverProject({ review, busy }: { review: LocalLibraryReview; busy: boolean }) {
  const { t } = useI18n();
  const [source, setSource] = useState<{ content: string; choices: Record<string, string> }>();
  const [selected, setSelected] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "failed" | "done">("idle");
  async function load(file: File) {
    setSource(undefined);
    setSelected("");
    setState("busy");
    try {
      const content = await file.text();
      const choices = await recoverProject(review, content, null);
      setSource({ content, choices });
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  async function restore() {
    if (!selected || !source) return;
    setState("busy");
    try {
      await recoverProject(review, source.content, selected);
      const choices = { ...source.choices };
      delete choices[selected];
      setSource({ ...source, choices });
      setSelected("");
      setState("done");
      window.dispatchEvent(new Event("fm-models-changed"));
    } catch {
      setState("failed");
    }
  }
  const options = Object.entries(source?.choices ?? {}).sort((a, b) => a[1].localeCompare(b[1]));
  const title = t("settings.recoverProject", "Restore a missing project from a backup of this library");
  return <details className="surface-subtle min-w-0 p-3 text-sm" onToggle={e => {
    if (!e.currentTarget.open && state !== "busy") {
      setSource(undefined);
      setSelected("");
      setState("idle");
    }
  }}>
    <summary className="cursor-pointer font-semibold">{title}</summary>
    <fieldset disabled={busy || state === "busy"} className="mt-3 grid min-w-0 gap-3">
      <input className="min-w-0 max-w-full" type="file" accept=".json" aria-label={title} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void load(file);
      }} />
      {source && <div className="grid min-w-0 gap-2">
        <select className="min-w-0 max-w-full" aria-label={t("nav.projects", "Projects")} value={selected}
          onChange={e => { setSelected(e.target.value); setState("idle"); }}>
          <option value="">{t("nav.projects", "Projects")} · {options.length}</option>
          {options.map(([id, name]) => <option key={id} value={id}>{name} · {id.slice(0, 8)}</option>)}
        </select>
        <button type="button" disabled={!selected} className={settingsActionButtonClass()} onClick={() => void restore()}>
          {t("common.restore", "Restore")}
        </button>
      </div>}
      {state === "busy" && <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}
      {state === "failed" && <p role="alert">{t("errors.requestFailed", "The request could not be completed.")}</p>}
      {state === "done" && <p role="status">{t("printers.success", "Success")}</p>}
    </fieldset>
  </details>;
}
