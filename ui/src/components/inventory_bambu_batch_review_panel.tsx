import { CheckCircle2, CircleAlert, ListChecks, ScanLine } from "lucide-react";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { useId, useState } from "react";
import { inventoryFormControlClassName } from "./form_control_class";
import { useI18n } from "../lib/i18n";
import type {
  BambuFilamentCodeBatch,
  BambuFilamentCodeBatchCreateState,
} from "../lib/bambu_filament_code_batch";
import {
  bambuBatchCodeFieldClassName,
  bambuBatchCreateStateMessage,
  bambuBatchPanelClassName,
  bambuBatchRowPreview,
  bambuBatchRowStatusLabel,
  bambuBatchSelectionOptionLabel,
} from "./inventory_bambu_batch_modal_model";
import { ModalActionButton } from "./modal_action_button";
import { ModalBody, ModalFooter } from "./modal_chrome";

type InventoryBambuBatchReviewPanelProps = {
  batch: BambuFilamentCodeBatch;
  createState: BambuFilamentCodeBatchCreateState;
  disabledCreate: boolean;
  input: string;
  onCreateBatch: () => void;
  onInputChange: (value: string) => void;
  onRowSelectionChange: (rowKey: string, masterId: string | null) => void;
  tauriAvailable: boolean;
};

const bambuBatchRowSelectClassName = inventoryFormControlClassName;
const bambuBatchReviewPanelClassName = `flex min-h-0 flex-col ${bambuBatchPanelClassName}`;

export function InventoryBambuBatchReviewPanel({
  batch,
  createState,
  disabledCreate,
  input,
  onCreateBatch,
  onInputChange,
  onRowSelectionChange,
  tauriAvailable,
}: InventoryBambuBatchReviewPanelProps) {
  const { t } = useI18n();
  const batchInputId = useId();
  const [limit, setLimit] = useState(30);
  const [filter, setFilter] = useState<"rows" | "creatableRows" | "blockedRows">("rows");
  const filters = [
    { key: "rows", label: t("common.all", "All") },
    { key: "creatableRows", label: t("inventory.bambuBatchReadyShort", "ready") },
    { key: "blockedRows", label: t("inventory.bambuBatchNeedsReview", "review") },
  ] as const;
  // Resolving the final ambiguous match should bring the full batch back.
  if (filter !== "rows" && !batch[filter].length) setFilter("rows");
  const rows = batch[filter];
  const visibleRows = rows.slice(0, limit);
  const hasMore = visibleRows.length < rows.length;
  const createMessage = bambuBatchCreateStateMessage(createState, t);

  return (
    <aside className={`batch-review ${bambuBatchReviewPanelClassName}`}>
      <div className="shrink-0 border-b border-slate-200/80 p-3 dark:border-slate-800/70">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-50">
              <ListChecks aria-hidden="true" className="mr-2 inline" size={18} />
              {t("inventory.bambuBatchTitle", "Batch Filament Codes")}
            </div>
            <div className="mt-0.5 text-xs leading-5 text-slate-500 dark:text-slate-400">
              {t(
                "inventory.bambuBatchHelp",
                "Paste one or more five digit codes. Ready matches use the stock details from Add filament.",
              )}
            </div>
          </div>
          {batch.rows.length > 0 ? (
            <div className="batch-counts" role="group" aria-label={t("inventory.bambuBatchTitle", "Batch Filament Codes")}>
              {filters.map(({ key, label }) => (
                <button
                  type="button"
                  className="app-control-focus"
                  key={key}
                  data-filter={key}
                  aria-pressed={filter === key}
                  disabled={!batch[key].length}
                  onClick={() => {
                    setFilter(key);
                    setLimit(30);
                  }}
                >
                  {key === "creatableRows" && <CheckCircle2 size={14} aria-hidden="true" />}
                  {key === "blockedRows" && <CircleAlert size={14} aria-hidden="true" />}
                  {key === "rows" ? `${label} · ${batch.rows.length}` : `${batch[key].length} ${label}`}
                </button>
              ))}
              <span className="sr-only" role="status">
                {batch.creatableRows.length} {filters[1].label}, {batch.blockedRows.length} {filters[2].label}
              </span>
            </div>
          ) : null}
        </div>

        {createMessage ? (
          <div className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">
            {createMessage}
          </div>
        ) : null}
      </div>

      <ModalBody overscrollContain className="p-3">
        <label
          htmlFor={batchInputId}
          className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-200"
        >
          {t("inventory.bambuBatchInputLabel", "Codes in this batch")}
        </label>
        <textarea
          id={batchInputId}
          value={input}
          onChange={(event) => onInputChange(event.target.value)}
          placeholder={t("inventory.bambuBatchPlaceholder", "53400\n53600\n65103")}
          rows={3}
          className={`w-full resize-y ${bambuBatchCodeFieldClassName}`}
          disabled={!tauriAvailable}
        />

        {batch.rows.length > 0 ? (
          <div className="mt-3 space-y-1.5">
            {visibleRows.map((row) => {
              const ready = Boolean(row.master);
              const preview = bambuBatchRowPreview(row);
              const selectable = row.selectionMatches.length > 1;
              return (
                <div
                  key={row.key}
                  className="batch-row"
                  data-ready={ready}
                >
                  {row.master?.hex_color ? (
                    <InventorySwatchChip className="h-7 w-7 rounded-md" swatchColor={row.master.hex_color} />
                  ) : (
                    <ScanLine size={20} className="justify-self-center" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="font-mono font-semibold">{row.code ?? row.sourceText}</div>
                    {preview !== (row.code ?? row.sourceText) && (
                      <div className="batch-preview">{preview}</div>
                    )}
                    {selectable ? (
                      <label className="relative mt-2 block">
                        <span className="sr-only">
                          {t(
                            "inventory.bambuBatchChooseMatch",
                            "Choose catalog row",
                          )}
                        </span>
                        <select
                          value={row.master?.id ?? ""}
                          onChange={(event) =>
                            onRowSelectionChange(row.key, event.currentTarget.value || null)
                          }
                          className={bambuBatchRowSelectClassName}
                          disabled={!tauriAvailable}
                        >
                          <option value="">
                            {t(
                              "inventory.bambuBatchChooseMatch",
                              "Choose catalog row",
                            )}
                          </option>
                          {row.selectionMatches.map((master) => (
                            <option key={master.id} value={master.id}>
                              {bambuBatchSelectionOptionLabel(master, t)}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-1 text-[11px] font-semibold ${
                      ready
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200"
                        : "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-300"
                    }`}
                  >
                    {ready ? <CheckCircle2 size={14} aria-hidden="true" /> : <CircleAlert size={14} aria-hidden="true" />}
                    {bambuBatchRowStatusLabel(row, t)}
                  </span>
                </div>
              );
            })}
            {hasMore ? (
              <button
                type="button"
                className="batch-more app-control-focus app-soft-control w-full rounded-lg border p-2 text-xs font-semibold"
                onClick={() => setLimit(current => current + 30)}
              >
                {t("inventory.showMoreHistory", "Show more")} · {visibleRows.length}/{rows.length}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="mt-3 rounded-xl border border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {t(
              "inventory.bambuBatchNoRowsYet",
              "Scanned and typed codes will appear here.",
            )}
          </div>
        )}
      </ModalBody>

      <ModalFooter className="p-3">
        <ModalActionButton
          type="button"
          fullWidth
          variant="solid"
          size="roomy"
          onClick={onCreateBatch}
          disabled={disabledCreate}
        >
          {t("inventory.bambuBatchAddReady", "Add ready matches")} ·{" "}
          {batch.creatableRows.length}
        </ModalActionButton>
      </ModalFooter>
    </aside>
  );
}
