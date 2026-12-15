import { useState } from "react";
import { createPortal } from "react-dom";
import { FileBox } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { SavedModel } from "../lib/project_library";
import { AppModal } from "./app_modal";
import { ModalBody, ModalHeader } from "./modal_chrome";
import ProjectFiles from "./project_files";
import ProjectArchive from "./project_archive";

export default function ProjectManagement({ title, row, close, archive, removed, client, printing, archiving, failed,
  trashSupported, control, primary }: {
  title: string; row: SavedModel; close: () => void; archive: () => void; removed: () => void;
  client: boolean; printing: boolean; archiving: boolean; failed: boolean; trashSupported: boolean;
  control: string; primary: string;
}) {
  const { t } = useI18n();
  const [writing, setWriting] = useState(false);
  const busy = writing || archiving;
  const cancel = () => { if (!busy) close(); };
  return createPortal(<AppModal closeOnBackdrop={!busy} onBackdropClose={cancel}
    panelClassName="app-modal-panel flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border [overflow-wrap:anywhere]">
    <ModalHeader title={t("inventory.manageProject", "Manage project")} subtitle={title}
      closeLabel={t("common.close", "Close")} onClose={cancel} />
    <ModalBody className="min-w-0 space-y-4 p-4 text-sm" overscrollContain>
      <ProjectFiles client={client} row={row} control={control} disabled={archiving || printing} onBusy={setWriting}
        trashSupported={trashSupported} removed={removed}
        title={<h3 className="flex w-full items-center gap-2 font-semibold">
          <FileBox size={18} aria-hidden="true" />{t("inventory.projectFiles", "Project files")}
        </h3>}
        archive={<ProjectArchive archived={row.archived} busy={busy} printing={printing}
          control={control} primary={primary} onChange={archive} />} />
      {failed && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
    </ModalBody>
  </AppModal>, document.body);
}
