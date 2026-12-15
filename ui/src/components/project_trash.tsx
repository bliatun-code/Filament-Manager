import { useState } from "react";
import { createPortal } from "react-dom";
import { Camera, FileBox, RotateCcw, Trash2, X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { ProjectRepository } from "../lib/project_repository";
import { resolveTrash, readTrash, trashTitle, type TrashedProject } from "../lib/project_trash";
import { AppModal } from "./app_modal";
import { ModalHeader, ModalBody } from "./modal_chrome";

// When an action removes its own button, keep keyboard focus in this modal.
// Otherwise Escape and Tab would be sent to the page behind the dialog.
function focusFeedback(element: HTMLElement | null) {
  element?.focus();
}

export function ProjectTrash({ db, scope, control, undoId, dismiss, changed, open, close }: {
  db: ProjectRepository; scope: string; control: string; undoId?: string;
  dismiss: () => void; changed: (id: string) => void; open: boolean; close: () => void;
}) {
  const { t, locale } = useI18n();
  const [confirm, setConfirm] = useState<TrashedProject>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const label = t("inventory.projectTrash", "Trash");
  const purge = t("inventory.purgeProject", "Delete permanently");
  const restore = t("common.restore", "Restore");
  const undo = t("inventory.undoProjectArchive", "Undo");
  const { items, invalidAms } = readTrash(db);
  const recent = items.find(item => item.id === undoId);
  async function apply(item: TrashedProject, recover: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      await resolveTrash(db, scope, item, recover);
      setConfirm(undefined);
      setDone(trashTitle(item) + " · " + (recover ? t("inventory.projectRecovered", "Project restored") : t("inventory.statusDeleted", "Deleted")));
      changed(item.id);
    } catch (reason) {
      setError(reason instanceof Error && reason.message === "AMS_NAME_CONFLICT"
        ? t("inventory.amsRestoreConflict", "Rename the active AMS project with this name before restoring.")
        : t("inventory.paletteSaveError", "Could not save changes."));
    } finally { setBusy(false); }
  }
  const exit = () => { if (!busy) { setConfirm(undefined); setError(""); setDone(""); close(); } };
  if (!open) return recent ? <div className="surface-subtle flex flex-wrap items-center gap-2 p-3">
    <span role="status" className="mr-auto min-w-0 [overflow-wrap:anywhere]"><strong>{trashTitle(recent)}</strong> · {label}</span>
    <button type="button" className={control} disabled={busy} onClick={() => void apply(recent, true)}>
      <RotateCcw size={15} aria-hidden="true" />{undo}
    </button>
    <button type="button" aria-label={t("common.close", "Close")} disabled={busy} className="app-control-focus rounded-lg p-2" onClick={dismiss}><X size={18} /></button>
    {error && <p role="alert" className="basis-full">{error}</p>}
  </div> : null;
  return createPortal(<AppModal closeOnBackdrop={!busy} onBackdropClose={exit}
    panelClassName="app-modal-panel flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border [overflow-wrap:anywhere]">
    <ModalHeader title={label + " · " + items.length} closeLabel={t("common.close", "Close")} onClose={exit} />
    <ModalBody className="min-w-0 space-y-3 p-4" overscrollContain>
      <p className="text-sm">{t("inventory.trashHelp", "Projects stay here until restored or permanently deleted. Changes apply to everyone using this library.")}</p>
      {done && <p ref={focusFeedback} tabIndex={-1} className="text-sm font-medium" role="status">{done}</p>}
      {invalidAms && <p role="alert">{t("inventory.amsStudio", "AMS Studio")} · {t("inventory.projectReadError", "Could not open the project library.")}</p>}
      {!invalidAms && !items.length && <p className="py-6 text-center text-sm">{t("inventory.trashEmpty", "Trash is empty.")}</p>}
      {items.map(item => <article key={item.id} className="surface-subtle grid min-w-0 gap-3 p-3">
        <div className="min-w-0">
          <strong>{trashTitle(item)}</strong>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <time dateTime={new Date(item.at).toISOString()}>{new Date(item.at).toLocaleString(locale)}</time>
            {"project" in item ? t("inventory.amsStudio", "AMS Studio") : <>
              {item.title !== item.filename && <span>{item.filename}</span>}
              {item.photos > 0 && <span className="inline-flex items-center gap-1"><Camera size={14} aria-hidden="true" />{t("inventory.projectPhotos", "Project photos")} · {item.photos}</span>}
              {item.original && <span className="inline-flex items-center gap-1"><FileBox size={14} aria-hidden="true" />{t("inventory.modelSaved", "3MF saved in library")}</span>}
            </>}
          </div>
        </div>
        {confirm?.id === item.id ? <div className="flex flex-wrap gap-2">
          <p role="alert" ref={focusFeedback} tabIndex={-1} className="basis-full text-sm">{t("inventory.purgeProjectHint", "Permanently delete this project and its saved files from the library? This cannot be undone.")}</p>
          <button type="button" className={control} disabled={busy} onClick={() => setConfirm(undefined)}>{t("common.cancel", "Cancel")}</button>
          <button type="button" className={control + " !bg-rose-700 !text-white"} disabled={busy} onClick={() => void apply(confirm, false)}>{purge}</button>
        </div> : <div className="flex flex-wrap gap-2">
          <button type="button" className={control} disabled={busy} onClick={() => void apply(item, true)}><RotateCcw size={15} />{restore}</button>
          <button type="button" className={control} disabled={busy} onClick={() => { setConfirm(item); setDone(""); setError(""); }}><Trash2 size={15} />{purge}</button>
        </div>}
      </article>)}
      {error && <p role="alert" ref={focusFeedback} tabIndex={-1} className="text-sm">{error}</p>}
    </ModalBody>
  </AppModal>, document.body);
}
