import { FileJson, TriangleAlert } from "lucide-react";
import type { Locale } from "../lib/i18n";
import { formatDiagnosticBytes } from "../pages/settings_application_diagnostics_model";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AppModal } from "./app_modal";
import { ModalActionButton } from "./modal_action_button";
import { ModalBody, ModalFooter, ModalHeader, ModalNotice } from "./modal_chrome";

export function SettingsBackupImportConfirmation({
  fileName,
  fileSize,
  locale,
  onConfirm,
  onCancel,
  returnFocusElement,
  t,
}: {
  fileName: string | null;
  fileSize: number | null;
  locale?: Locale;
  onConfirm: () => void;
  onCancel: () => void;
  returnFocusElement?: HTMLElement | null;
  t: (key: string, fallback?: string) => string;
}) {
  const portalRoot = useRef<HTMLDivElement>(null);
  const open = fileName !== null;

  useLayoutEffect(() => {
    if (!open || typeof document === "undefined") return;
    const previousOverflow = document.body.style.overflow;
    const previousInert = new Map<HTMLElement, boolean>();
    for (const sibling of document.body.children) {
      if (!(sibling instanceof HTMLElement) || sibling === portalRoot.current) continue;
      previousInert.set(sibling, sibling.inert);
      sibling.inert = true;
    }
    document.body.style.overflow = "hidden";
    return () => {
      // Restore interaction before AppModal's passive return-focus cleanup.
      for (const [sibling, inert] of previousInert) sibling.inert = inert;
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;

  const title = t("settings.importDataFile", "Import backup/data file");
  const modal = (
    <div ref={portalRoot}>
      <AppModal
        ariaLabel={title}
        closeOnBackdrop
        onBackdropClose={onCancel}
        returnFocusElement={returnFocusElement}
        zIndex={90}
        panelClassName="app-modal-panel flex max-h-[calc(100dvh-3rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border backdrop-blur-xl"
      >
        <ModalHeader
          title={title}
          closeLabel={t("common.close", "Close")}
          onClose={onCancel}
        />
        <ModalBody className="space-y-4 px-5 py-4" overscrollContain>
          <div className="surface-subtle flex items-center gap-3 p-3 text-sm">
            <FileJson aria-hidden="true" size={21} className="shrink-0" />
            <bdi className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{fileName}</bdi>
            {fileSize != null ? <span className="text-xs tabular-nums">{formatDiagnosticBytes(fileSize, locale)}</span> : null}
          </div>
          <ModalNotice tone="warning" className="flex items-start gap-3 whitespace-pre-line">
            <TriangleAlert size={18} className="shrink-0" aria-hidden="true" />
            {t("settings.confirmImportBackup", "Import full backup now?\n\nThis will replace current inventory, history, configured printers and maintenance data.")}
          </ModalNotice>
          <p>{t("settings.projectBackupScope", "A full restore also replaces projects, photos and saved 3MF files.")}</p>
        </ModalBody>
        <ModalFooter className="grid grid-cols-1 gap-3 px-5 py-4 min-[480px]:grid-cols-2 [overflow-wrap:anywhere]">
          <ModalActionButton autoFocus fullWidth size="roomy" onClick={onCancel}>
            {t("common.cancel", "Cancel")}
          </ModalActionButton>
          <ModalActionButton fullWidth size="roomy" variant="danger" onClick={onConfirm}>
            {title}
          </ModalActionButton>
        </ModalFooter>
      </AppModal>
    </div>
  );

  return typeof document === "undefined" ? modal : createPortal(modal, document.body);
}
