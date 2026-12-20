import { useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Server, Tags, Trash2 } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { autoCopy, setAutoCopy } from "../lib/project_library";
import { autoLinkSetting, setAutoLink } from "../lib/project_auto_link";
import { AppModal } from "./app_modal";
import { ModalBody, ModalHeader } from "./modal_chrome";
import ProjectCapture from "./project_capture";

export default function ProjectSettings({ scope, client, trashCount, tags, manage, trash, close }: {
  scope: string; client: boolean; trashCount?: number; tags: number;
  manage: () => void; trash: () => void; close: () => void;
}) {
  const { t } = useI18n();
  const [keep, setKeep] = useState(() => autoCopy(scope));
  const [link, setLink] = useState(() => autoLinkSetting(scope).enabled);
  const [error, setError] = useState(false);
  const row = "app-control-focus app-soft-control flex min-h-12 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm font-semibold";
  return createPortal(<AppModal closeOnBackdrop onBackdropClose={close}
    panelClassName="app-modal-panel flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border [overflow-wrap:anywhere]">
    <ModalHeader title={t("inventory.projectSettings", "Project settings")} closeLabel={t("common.close", "Close")} onClose={close} />
    <ModalBody className="min-w-0 space-y-4 p-4 text-sm" overscrollContain>
      <div className="surface-subtle space-y-3 p-4">
        <label className="flex min-h-10 cursor-pointer items-start gap-3">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={keep} onChange={e => {
            const checked = e.target.checked;
            const saved = setAutoCopy(scope, checked);
            if (saved) setKeep(checked);
            setError(!saved);
          }} />
          <span>
            <strong className="block">{t("inventory.autoCopyModel", "Automatically save a 3MF copy on import")}</strong>
            <span className="mt-1 block text-xs leading-relaxed">{t("inventory.copySettingScope", "Applies to future imports on this device for this library.")}</span>
          </span>
        </label>
        {!client && <label className="flex cursor-pointer items-start gap-3 border-t border-[var(--app-theme-subtle-border)] pt-3">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={link} onChange={e => {
            const checked = e.target.checked;
            const saved = setAutoLink(scope, checked);
            if (saved) setLink(checked);
            setError(!saved);
          }} />
          <span>
            <strong className="block">{t("inventory.autoLinkPrints", "Automatically link confirmed print matches")}</strong>
            <span className="mt-1 block text-xs leading-relaxed">{t("inventory.autoLinkHint", "Link new successful prints when the project, plate and G-code estimate agree. You can undo the link or mark a misprint in the project.")}</span>
          </span>
        </label>}
        {error && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
        <div className="border-t border-[var(--app-theme-subtle-border)] pt-3">
          {client ? <p className="flex items-start gap-3"><Server size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            {t("inventory.captureOnHost", "Automatic print history is managed on the host.")}</p> :
            <ProjectCapture scope={scope} />}
        </div>
      </div>
      <div className="space-y-2">
        {tags > 0 && <button type="button" className={row} aria-haspopup="dialog" onClick={manage}>
          <Tags size={17} aria-hidden="true" />{t("inventory.manageTags", "Manage tags")}
          <ChevronRight className="ml-auto shrink-0" size={17} aria-hidden="true" />
        </button>}
        {trashCount !== undefined ? <button type="button" className={row} aria-haspopup="dialog" onClick={trash}>
          <Trash2 size={17} aria-hidden="true" />{t("inventory.projectTrash", "Trash")} · {trashCount}
          <ChevronRight className="ml-auto shrink-0" size={17} aria-hidden="true" />
        </button> : <p className="text-xs">{t("inventory.trashUpgrade", "Update the host to use Trash.")}</p>}
      </div>
    </ModalBody>
  </AppModal>, document.body);
}
