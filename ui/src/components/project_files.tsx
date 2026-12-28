import { CircleCheck, CircleAlert, FilePlus2, Download, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import { attachOriginal, checkedOriginal, deleteModel, hasOriginal, originalModel, type SavedModel } from "../lib/project_library";
import { downloadProjectModel } from "../lib/tauri_project_client";

export default function ProjectFiles({ client, row, control, disabled, removed, trashSupported, onBusy, archive, title }: {
  onBusy: (busy: boolean) => void; archive: ReactNode; title: ReactNode;
  client: boolean; trashSupported: boolean; row: SavedModel; control: string; disabled: boolean; removed: () => void;
}) {
  const { t } = useI18n();
  const [available, setAvailable] = useState<boolean>();
  const picker = useRef<HTMLInputElement>(null);
  const [mismatch, setMismatch] = useState(false);
  const canAttach = !!row.project.modelDigest || (!row.project.historyRun && !/\.gcode\.3mf$/i.test(row.project.filename));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState(false);
  const digest = row.project.digest!;
  const label = t("inventory.moveToTrash", "Move to Trash");
  useEffect(() => {
    let active = true;
    hasOriginal(row.scope, digest).then(n => { if (active) setAvailable(n); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [row, digest]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    onBusy(true);
    setError(false);
    try { await action(); } catch { setError(true); } finally { setBusy(false); onBusy(false); }
  }
  return <>
    <section className="surface-subtle flex flex-wrap items-center gap-3 p-4">
    {title}
    <div className="w-full text-xs">{row.project.filename}</div>
    {available !== undefined && <span role="status" className={available
      ? "inline-flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300"
      : "inline-flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-300"}>
      {available ? <CircleCheck size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
      {available ? client ? t("inventory.modelOnHost", "3MF saved on Host") : t("inventory.modelSaved", "3MF saved in library")
        : t("inventory.modelMissing", "No saved copy of this 3MF")}
    </span>}
    {available === false && canAttach && <>
      <input hidden type="file" accept=".3mf" ref={picker} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        setMismatch(false);
        void run(async () => {
          let original: string;
          try { original = await checkedOriginal(file, row.project.modelDigest ?? digest); }
          catch { setMismatch(true); return; }
          await attachOriginal(row, original);
          setAvailable(true);
        });
      }} />
      <button type="button" className={control} disabled={disabled || busy} onClick={() => picker.current?.click()}>
        <FilePlus2 size={16} />{t("inventory.attachModel", "Save 3MF copy")}
      </button>
      {mismatch && <p role="alert" className="basis-full text-xs">{t("inventory.exactModel", "Choose the exact 3MF file imported for this project.")}</p>}
    </>}
    {available && <button className={control} disabled={busy} type="button" onClick={() => run(async () => {
      const copy = await originalModel(row.scope, digest).catch(async (failure: unknown) => {
        setAvailable(await hasOriginal(row.scope, digest));
        throw failure;
      });
      if (!copy) throw new Error("Missing file");
      setPath(await downloadProjectModel(copy.name, copy.bytes));
    })}><Download size={16} />{t("inventory.downloadModel", "Download saved 3MF")}</button>}
    {path && <p className="basis-full text-xs" role="status">{path}</p>}
    </section>
    <div className="flex flex-wrap gap-2">
    {!confirm && archive}
    {!trashSupported ? <p className="text-xs">{t("inventory.trashUpgrade", "Update the host to use Trash.")}</p> : !confirm ? <button className={control + " text-rose-800 dark:text-rose-200"} type="button" disabled={disabled || busy} onClick={() => setConfirm(true)}>
      <Trash2 size={16} />{label}</button> :
      <div className="flex basis-full flex-wrap items-center gap-3 rounded-xl border border-rose-500/50 bg-rose-500/10 p-3"
        onKeyDown={e => { if (e.key === "Escape" && !busy) { e.stopPropagation(); setConfirm(false); } }}>
        <p role="alert" className="min-w-0 flex-1 basis-72"><strong>{row.project.filename}</strong><br />
          {t("inventory.trashHelp", "Projects stay here until restored or permanently deleted. Changes apply to everyone using this library.")}</p>
        <button type="button" className={control} disabled={busy} onClick={() => setConfirm(false)}>{t("common.cancel", "Cancel")}</button>
        <button type="button" className={control + " !bg-rose-700 !text-white"} disabled={disabled || busy}
          onClick={() => run(async () => { await deleteModel(row); removed(); })}>{label}</button>
      </div>}
    </div>
    {error && <p role="alert">{t("errors.requestFailed", "The request could not be completed.")}</p>}
  </>;
}
