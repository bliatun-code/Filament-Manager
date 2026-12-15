import { Check, ChevronLeft, ChevronRight, Download, FileText } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  INVENTORY_LABEL_SHEET_PAPER_PROFILES,
  inventoryLabelSheetLayout,
  type InventoryLabelSheetItem,
  type InventoryLabelSheetPaperId,
} from "../lib/inventory_label_sheet_layout";
import { useI18n } from "../lib/i18n";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import { AppModal } from "./app_modal";
import { ModalHeader, ModalNotice } from "./modal_chrome";

export type InventoryLabelSheetModalProps = {
  error?: string | null;
  items: InventoryLabelSheetItem[];
  loading: boolean;
  onClose: () => void;
  onRetryPreview?: () => void;
  onOpenSavedFile?: () => Promise<void> | void;
  openingSavedFile?: boolean;
  savedMessage?: string | null;
  onPaperChange?: (paperId: InventoryLabelSheetPaperId) => void;
  onSave: (paperId: InventoryLabelSheetPaperId) => Promise<void> | void;
  open: boolean;
  saving: boolean;
};

export function InventoryLabelSheetModal({
  error = null,
  items,
  loading,
  onClose,
  onRetryPreview,
  onOpenSavedFile,
  openingSavedFile = false,
  savedMessage = null,
  onSave,
  onPaperChange,
  open,
  saving,
}: InventoryLabelSheetModalProps) {
  const { t } = useI18n();
  const [paperId, setPaperId] = useState<InventoryLabelSheetPaperId>("a4");
  const [pageIndex, setPageIndex] = useState(0);
  const layout = useMemo(() => inventoryLabelSheetLayout(paperId), [paperId]);
  const pageCount = Math.max(1, Math.ceil(items.length / layout.itemsPerPage));
  const visibleItems = items.slice(
    pageIndex * layout.itemsPerPage,
    (pageIndex + 1) * layout.itemsPerPage,
  );

  useEffect(() => {
    setPageIndex((current) => Math.min(current, pageCount - 1));
  }, [pageCount]);

  useEffect(() => {
    if (open) {
      setPageIndex(0);
    }
  }, [open]);

  if (!open) {
    return null;
  }

  const labelCountText = t(
    "settings.inventoryOverviewLabelCount",
    "{count} labels · {perPage} per page",
    { count: items.length, perPage: layout.itemsPerPage },
  );
  const pageCountText = t(
    "settings.inventoryOverviewPageCount",
    "Page {page} of {pages}",
    { page: pageIndex + 1, pages: pageCount },
  );

  return (
    <AppModal
      zIndex={80}
      onBackdropClose={onClose}
      panelClassName="label-dialog app-modal-panel flex max-h-[calc(100dvh-3rem)] w-[min(94vw,72rem)] flex-col overflow-hidden rounded-2xl border"
    >
      <ModalHeader
        eyebrow={t("settings.inventoryOverviewPrint", "Inventory label sheets")}
        title={t("settings.inventoryOverviewBuilderTitle", "Create inventory label sheet")}
        subtitle={t(
          "settings.inventoryOverviewBuilderSubtitle",
          "Choose the paper format, review the pages, and save a print-ready PDF.",
        )}
        closeLabel={t("common.close", "Close")}
        onClose={onClose}
      />

      {error ? <ModalNotice className="mx-5 my-4 shrink-0" tone="danger" role="alert">
        {error}
        {!loading && !saving && items.length === 0 && onRetryPreview ? (
          <button type="button" className={`mt-3 block ${settingsActionButtonClass()}`} onClick={onRetryPreview}>
            {t("settings.inventoryOverviewRetryPreview", "Try preview again")}
          </button>
        ) : null}
      </ModalNotice> : null}
      {!(error && !loading && items.length === 0) ? <div
        id="inventory-label-sheet-builder"
        className="label-workspace grid min-h-0 gap-4 overflow-y-auto p-4"
      >
        <section className="label-pages" aria-label={t("settings.inventoryOverviewPreview", "Sheet preview")}>
          <div className="label-canvas app-modal-inset rounded-xl border p-4">
            <div
              className="relative mx-auto w-full overflow-hidden bg-[#fff] shadow-xl ring-1 ring-slate-300"
              style={{
                aspectRatio: `${layout.paper.widthMm} / ${layout.paper.heightMm}`,
                maxWidth: `min(31rem, max(12rem, calc((100dvh - 19rem) * ${layout.paper.widthMm / layout.paper.heightMm})))`,
              }}
            >
              {visibleItems.map((item, index) => {
                const column = index % layout.columns;
                const row = Math.floor(index / layout.columns);
                const leftMm =
                  layout.offsetXmm +
                  column * (layout.labelWidthMm + layout.horizontalGapMm);
                const topMm =
                  layout.offsetYmm + row * (layout.labelHeightMm + layout.verticalGapMm);
                return (
                  <img
                    key={item.reference}
                    src={item.pngDataUrl}
                    alt={`${t("inventory.labelPreview", "Label preview")} ${item.reference}`}
                    className="absolute bg-white object-fill outline outline-1 outline-slate-300"
                    style={{
                      left: `${(leftMm / layout.paper.widthMm) * 100}%`,
                      top: `${(topMm / layout.paper.heightMm) * 100}%`,
                      width: `${(layout.labelWidthMm / layout.paper.widthMm) * 100}%`,
                      height: `${(layout.labelHeightMm / layout.paper.heightMm) * 100}%`,
                      imageRendering: "auto",
                    }}
                  />
                );
              })}

              {loading ? (
                <div className="absolute inset-0 flex items-center justify-center bg-[#ffffffee] px-6 text-center text-sm font-medium text-[#475569]">
                  {t("settings.inventoryOverviewRendering", "Preparing label sheets...")}
                </div>
              ) : items.length === 0 ? (
                <div className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-[#475569]">
                  {t(
                    "settings.inventoryOverviewEmpty",
                    "No on-hand filament rolls to include.",
                  )}
                </div>
              ) : null}
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between gap-3">
            <button
              type="button"
              className={settingsActionButtonClass()}
              aria-label={t("settings.inventoryOverviewPreviousPage", "Previous page")}
              onClick={() => setPageIndex((current) => Math.max(0, current - 1))}
              disabled={loading || pageIndex === 0}
            >
              <ChevronLeft size={17} aria-hidden="true" />
            </button>
            <div className="text-center" aria-live="polite">
              <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                {pageCountText}
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {labelCountText}
              </div>
            </div>
            <button
              type="button"
              className={settingsActionButtonClass()}
              aria-label={t("settings.inventoryOverviewNextPage", "Next page")}
              onClick={() => setPageIndex((current) => Math.min(pageCount - 1, current + 1))}
              disabled={loading || pageIndex >= pageCount - 1}
            >
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          </div>
        </section>

        <section className="flex flex-col">
          <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">
            {t("settings.inventoryOverviewPaperFormat", "Paper format")}
          </div>
          <div className="label-options mt-2 grid gap-2">
            {INVENTORY_LABEL_SHEET_PAPER_PROFILES.map((paper) => {
              const selected = paper.id === paperId;
              const title =
                paper.id === "a4"
                  ? t("settings.inventoryOverviewPaperA4", "A4")
                  : t("settings.inventoryOverviewPaperLetter", "US Letter");
              const hint =
                paper.id === "a4"
                  ? t("settings.inventoryOverviewPaperA4Hint", "210 × 297 mm")
                  : t(
                      "settings.inventoryOverviewPaperLetterHint",
                      "8.5 × 11 in · 216 × 279 mm",
                    );
              return (
                <button
                  key={paper.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={loading || saving || openingSavedFile}
                  className={`app-control-focus rounded-lg border px-3 py-3 text-left text-sm outline-none transition ${
                    selected
                      ? "app-selected-control"
                      : "app-soft-control"
                  }`}
                  onClick={() => {
                    if (paper.id !== paperId) onPaperChange?.(paper.id);
                    setPaperId(paper.id);
                    setPageIndex(0);
                  }}
                >
                  {selected && <Check aria-hidden="true" size={16} />}
                  <FileText className="float-left mr-3 mt-1" size={26} aria-hidden="true" />
                  <span className="block font-semibold">{title}</span>
                  <span className={`mt-0.5 block text-xs ${selected ? "opacity-85" : "text-slate-500 dark:text-slate-400"}`}>
                    {hint}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-xs leading-5 text-slate-600 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-300">
            60 × 24 mm · {layout.columns} × {layout.rows} · {layout.itemsPerPage}{" "}
            {t("settings.inventoryOverviewPerPage", "labels per page")}
          </div>

          <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs leading-5 text-slate-600 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-300">
            {t(
              "settings.inventoryOverviewSingleLabelHint",
              "Need just one label? Open the roll in Inventory and choose Create QR label.",
            )}
          </div>

          <p className="mt-3 text-xs leading-5 text-slate-600 dark:text-slate-300">
            {t("inventory.labelPrintActualSize", "Print at 100% or Actual size, with page fitting turned off. Match the selected label or paper size in your print settings.")}
          </p>
          <button
            type="button"
            className={`mt-4 w-full ${settingsActionButtonClass("primary")}`}
            onClick={() => void onSave(paperId)}
            disabled={loading || saving || openingSavedFile || items.length === 0}
          >
            <Download size={16} aria-hidden="true" />
            {saving
              ? t("settings.inventoryOverviewPrintSaving", "Saving PDF...")
              : t("settings.inventoryOverviewPrintSave", "Save PDF to Downloads")}
          </button>
          {savedMessage ? <ModalNotice className="mt-3" tone="success" role="status">{savedMessage}</ModalNotice> : null}
          {onOpenSavedFile ? (
            <button type="button" className={`mt-3 w-full ${settingsActionButtonClass()}`} disabled={saving || openingSavedFile || loading} onClick={() => void onOpenSavedFile()}>
              {openingSavedFile ? t("inventory.labelOpeningSavedFile", "Opening file...") : t("inventory.labelOpenSavedFile", "Open saved file")}
            </button>
          ) : null}
        </section>
      </div> : null}
    </AppModal>
  );
}

export type SettingsInventoryLabelSheetModalProps = InventoryLabelSheetModalProps;
export const SettingsInventoryLabelSheetModal = InventoryLabelSheetModal;
