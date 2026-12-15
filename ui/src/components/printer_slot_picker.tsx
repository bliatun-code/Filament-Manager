import { CircleMinus, Search } from "lucide-react";
import { PRINTER_PICKER_PAGE_SIZE, usePrinterPickerPage } from "../lib/printer_picker_page";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  formatFilamentDisplayTitle,
  formatSpoolReference,
} from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import {
  formatGrams,
  liveTrayDisagreesWithTag,
  liveTrayIdentity,
  printerSwatchInteractiveInsetStyle,
} from "../lib/printer_live_display";
import {
  filterSlotOptionsBySearch,
  formatPrinterSpoolPlacement,
  type SlotSwapDraft,
} from "../lib/printer_slot_model";
import type { ResolvedTheme } from "../lib/theme_mode";
import type {
  BambuLiveObservedTray,
  PrinterAmsSlotRow,
  SpoolWithMasterRow,
} from "../lib/tauri_client";
import { formInputChromeClassName } from "./form_control_class";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { PrinterObservedRfidPicker, type ObservedRfidPickerReview } from "./printer_observed_rfid_picker";
import { isCurrentSlotRfidReview } from "../lib/printer_slot_display";

const slotOptionSwatchClassName =
  "h-4.5 w-4.5 shrink-0 rounded";
const slotSelectorButtonClassName =
  "flex w-full items-center justify-between gap-2 rounded-xl border border-slate-600/70 bg-white/70 px-2.5 py-2 text-left text-sm text-slate-800 outline-none transition focus-visible:border-sky-300 focus-visible:ring-2 focus-visible:ring-sky-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-transparent dark:bg-slate-900/55 dark:text-slate-100 dark:focus-visible:border-sky-400/60 dark:focus-visible:ring-sky-500/20";


function slotOptionButtonClassName(selected: boolean, selectedExtraClassName = ""): string {
  const base =
    "flex w-full items-center justify-between gap-2.5 rounded-xl px-3 text-left text-sm outline-none transition focus-visible:border-sky-300 focus-visible:ring-2 focus-visible:ring-sky-100 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:border-sky-400/60 dark:focus-visible:ring-sky-500/20";
  const selectedClasses =
    `border border-slate-300 bg-slate-100 text-slate-900 dark:border-slate-500 dark:bg-slate-800 dark:text-slate-50 ${selectedExtraClassName}`.trim();
  const idleClasses =
    "border border-transparent text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800/70";
  return `${base} ${selected ? selectedClasses : idleClasses}`;
}

type PrinterSlotPickerProps = {
  compact?: boolean;
  needsRollSelection?: boolean;
  observedTray?: BambuLiveObservedTray;
  rfidReview?: ObservedRfidPickerReview;
  conflictingAssignment?: boolean;
  suggestedIds: string[];
  printerId: string;
  slot: PrinterAmsSlotRow;
  slotLabel: string;
  busy: boolean;
  tauri: boolean;
  resolvedTheme: ResolvedTheme;
  isDropdownOpen: boolean;
  selectedTargetSpool: SpoolWithMasterRow | null;
  slotSwatchHex: string | null;
  slotSelectorStyle?: CSSProperties;
  slotOptions: SpoolWithMasterRow[];
  slotLabelById?: ReadonlyMap<string, string>;
  draft: SlotSwapDraft;
  requestPickerSpools: () => void;
  spoolPickerNotice: string | null;
  setOpenDropdownSlotId: Dispatch<SetStateAction<string | null>>;
  setSlotDraft: (slotId: string, next: SlotSwapDraft) => void;
  assignPrinterSlotRoll: (
    printerId: string,
    slot: PrinterAmsSlotRow,
    row: SpoolWithMasterRow,
  ) => void;
  clearPrinterSlot: (printerId: string, slot: PrinterAmsSlotRow) => void;
};

export function PrinterSlotPicker({
  compact = false,
  needsRollSelection = false,
  observedTray,
  rfidReview,
  conflictingAssignment = false,
  suggestedIds,
  printerId,
  slot,
  slotLabel,
  busy,
  tauri,
  resolvedTheme,
  isDropdownOpen,
  selectedTargetSpool,
  slotSwatchHex,
  slotSelectorStyle,
  slotOptions,
  slotLabelById,
  draft,
  requestPickerSpools,
  spoolPickerNotice,
  setOpenDropdownSlotId,
  setSlotDraft,
  assignPrinterSlotRoll,
  clearPrinterSlot,
}: PrinterSlotPickerProps) {
  const { locale, t } = useI18n();
  const popupId = useId();
  const searchInputId = useId();
  const selectorButtonRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const dropdownFallbackScrolledRef = useRef(false);
  const [selectorHovered, setSelectorHovered] = useState(false);
  const [hoveredTargetSpoolId, setHoveredTargetSpoolId] = useState<string | null>(null);
  const [dropdownPlacement, setDropdownPlacement] = useState<"above" | "below">("below");
  const [visibleOptionLimit, setVisibleOptionLimit] = useState(PRINTER_PICKER_PAGE_SIZE);
  const [reviewedTray, setReviewedTray] = useState(isDropdownOpen && rfidReview && observedTray ? {...observedTray} : null);
  const [reviewedAssignment, setReviewedAssignment] = useState(slot.spool_id ?? null);
  const assignmentChanged = reviewedAssignment !== (slot.spool_id ?? null);
  const candidateIds = suggestedIds.filter(id => id !== slot.spool_id);
  const rank = new Map(candidateIds.map((id, index) => [id, index]));
  const paged = usePrinterPickerPage(slot.slot_id, draft.search, isDropdownOpen && !reviewedTray && !rfidReview, requestPickerSpools, candidateIds);
  const searchOptions = (options: SpoolWithMasterRow[]) =>
    filterSlotOptionsBySearch(options, draft.search, (row) => formatPrinterSpoolPlacement(t, row, slotLabelById));
  const options = !isDropdownOpen ? [] : paged.enabled ? paged.page?.rows ?? [] : searchOptions(slotOptions);
  const filteredSlotOptions = rank.size ? [...options].sort((a, b) =>
    (rank.get(a.spool.id) ?? rank.size) - (rank.get(b.spool.id) ?? rank.size)) : options;
  const total = paged.enabled ? paged.page?.total ?? 0 : filteredSlotOptions.length;
  const notice = assignmentChanged
    ? t("errors.printerSlotChanged", "The roll in this slot changed. Reopen the slot action and confirm the current roll.")
    : paged.enabled && paged.failed
    ? t("errors.requestFailed", "The request could not be completed.")
    : paged.enabled && paged.page ? null : spoolPickerNotice;
  useEffect(() => {
    setVisibleOptionLimit(PRINTER_PICKER_PAGE_SIZE);
  }, [draft.search, isDropdownOpen, slotOptions]);
  const renderedSlotOptions = paged.enabled ? [...filteredSlotOptions] : filteredSlotOptions.slice(0, visibleOptionLimit);
  const listedCount = renderedSlotOptions.length;
  const selectedFilteredOption = paged.enabled && selectedTargetSpool && paged.page?.current_match === selectedTargetSpool.spool.id
    ? selectedTargetSpool
    : filteredSlotOptions.find((row) => row.spool.id === draft.targetSpoolId);
  if (selectedFilteredOption && !renderedSlotOptions.some((row) => row.spool.id === selectedFilteredOption.spool.id)) {
    renderedSlotOptions.push(selectedFilteredOption);
  }
  const selectorEmphasis =
    isDropdownOpen
      ? "selected"
      : selectorHovered
        ? "hovered"
        : "default";
  const renderedSlotSelectorStyle =
    resolvedTheme === "light" && (slotSelectorStyle || selectorEmphasis !== "default")
      ? {
          ...slotSelectorStyle,
          ...printerSwatchInteractiveInsetStyle(
            slotSwatchHex,
            resolvedTheme,
            selectorEmphasis,
          ),
          borderWidth: 1,
        }
      : slotSelectorStyle;

  useLayoutEffect(() => {
    if (!isDropdownOpen) {
      dropdownFallbackScrolledRef.current = false;
      return;
    }

    const syncDropdownPlacement = () => {
      const selectorBounds = selectorButtonRef.current?.getBoundingClientRect();
      const popupHeight = popupRef.current?.getBoundingClientRect().height ?? 352;
      if (!selectorBounds) {
        return;
      }

      const spaceAbove = selectorBounds.top - 16;
      const spaceBelow = window.innerHeight - selectorBounds.bottom - 16;
      const nextPlacement =
        spaceBelow < popupHeight && spaceAbove > spaceBelow ? "above" : "below";
      setDropdownPlacement((current) =>
        current === nextPlacement ? current : nextPlacement,
      );
      if (
        Math.max(spaceAbove, spaceBelow) < popupHeight &&
        !dropdownFallbackScrolledRef.current
      ) {
        dropdownFallbackScrolledRef.current = true;
        selectorButtonRef.current?.scrollIntoView({
          behavior: "auto",
          block: "center",
          inline: "nearest",
        });
      }
    };

    syncDropdownPlacement();
    const frameId = window.requestAnimationFrame(syncDropdownPlacement);
    const timerIds = [100, 350, 900].map((delay) =>
      window.setTimeout(syncDropdownPlacement, delay),
    );
    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(syncDropdownPlacement);
    if (document.body) {
      resizeObserver?.observe(document.body);
    }
    if (selectorButtonRef.current) {
      resizeObserver?.observe(selectorButtonRef.current);
    }
    window.addEventListener("resize", syncDropdownPlacement);
    window.addEventListener("scroll", syncDropdownPlacement, true);

    return () => {
      window.cancelAnimationFrame(frameId);
      timerIds.forEach((timerId) => window.clearTimeout(timerId));
      resizeObserver?.disconnect();
      window.removeEventListener("resize", syncDropdownPlacement);
      window.removeEventListener("scroll", syncDropdownPlacement, true);
    };

  }, [isDropdownOpen]);

  return (
    <div className={`relative ${compact ? "printer-compact-picker" : "mt-2"}`} data-slot-dropdown={slot.slot_id}>
      <button
        ref={selectorButtonRef}
        type="button"
        className={`${slotSelectorButtonClassName}${needsRollSelection ? " printer-select-observed" : ""}`}
        aria-controls={popupId}
        aria-expanded={isDropdownOpen}
        aria-haspopup="dialog"
        onMouseEnter={() => setSelectorHovered(true)}
        onMouseLeave={() => setSelectorHovered(false)}
        onClick={() => {
          if (!isDropdownOpen) {
            setReviewedAssignment(slot.spool_id ?? null);
            setReviewedTray(rfidReview && observedTray ? {...observedTray} : null);
            if (rfidReview || !paged.enabled) requestPickerSpools();
            const selectorBounds = selectorButtonRef.current?.getBoundingClientRect();
            if (selectorBounds) {
              const spaceAbove = selectorBounds.top - 16;
              const spaceBelow = window.innerHeight - selectorBounds.bottom - 16;
              setDropdownPlacement(
                spaceBelow < 352 && spaceAbove > spaceBelow ? "above" : "below",
              );
            }
          }
          setOpenDropdownSlotId((current) =>
            current === slot.slot_id ? null : slot.slot_id,
          );
        }}
        disabled={!tauri || busy}
        style={renderedSlotSelectorStyle}
      >
        {compact ? <span>{needsRollSelection && !liveTrayIdentity(observedTray) ? t("printers.selectRoll", "Select roll")
          : observedTray ? t("printers.linkObserved", "Link observed roll")
          : slot.spool_id ? t("printers.replaceRoll", "Replace roll") : t("printers.selectRoll", "Select roll")}</span> : <span className="flex min-w-0 items-center gap-2">
          <InventorySwatchChip
            className="h-4.5 w-4.5 rounded"
            swatchColor={slotSwatchHex}
            tone="current"
          />
          <span className="min-w-0">
            <span className="block truncate font-semibold">
              {selectedTargetSpool
                ? formatFilamentDisplayTitle(
                    selectedTargetSpool.master.material,
                    selectedTargetSpool.master.filament_name,
                    selectedTargetSpool.master.color_name,
                  )
                : t("printers.emptySlot", "Empty slot")}
            </span>
            <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
              {selectedTargetSpool
                ? `${selectedTargetSpool.master.vendor} · ${formatSpoolReference(selectedTargetSpool.spool.id)} · ${formatGrams(selectedTargetSpool.spool.remaining_g, "dash", locale)}`
                : t("printers.targetEmpty", "Target: Empty slot")}
            </span>
          </span>
        </span>
        }
        <span className="sr-only">{`${t("printers.chooseRollForSlot", "Choose roll for slot")} ${slotLabel}`}</span>
        <span aria-hidden="true" className="text-xs text-slate-500 dark:text-slate-400">▾</span>
      </button>

      {isDropdownOpen ? (
        <div
          ref={popupRef}
          id={popupId}
          role="dialog"
          aria-label={`${t("printers.availableRollsForSlot", "Available rolls for")} ${slotLabel}`}
          className={`absolute ${compact ? "printer-compact-popup" : "left-0 right-0"} z-30 max-h-[22rem] overflow-hidden rounded-xl border border-slate-200 bg-white p-3 shadow-xl shadow-slate-300/20 dark:border-slate-600 dark:bg-slate-900 dark:shadow-black/30 ${
            dropdownPlacement === "above" ? "bottom-full mb-2" : "top-full mt-2"
          }`}
        >
          {reviewedTray || rfidReview ? <PrinterObservedRfidPicker
            reviewedTray={reviewedTray} review={!assignmentChanged && reviewedTray && isCurrentSlotRfidReview(slot, observedTray, reviewedTray) ? rfidReview : undefined} notice={spoolPickerNotice}
            busy={!tauri || busy} close={() => setOpenDropdownSlotId(null)}/> : <>
          <div className="mb-2 flex items-center justify-end gap-3">
            <label
              htmlFor={searchInputId}
              className="sr-only"
            >
              {t("printers.searchAvailableRolls", "Search available rolls")}
            </label>
            <div className="flex items-center gap-2">
              <span
                className="text-[11px] font-medium text-slate-500 dark:text-slate-400"
                aria-live="polite"
              >
                {notice ?? t(
                  "printers.rollResultCount",
                  "{count, plural, one {# roll} other {# rolls}}",
                  { count: total },
                )}
              </span>
              <button
                type="button"
                className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
                onClick={() => setOpenDropdownSlotId(null)}
              >
                {t("common.close", "Close")}
              </button>
            </div>
          </div>
          <div className="relative">
            <Search aria-hidden="true" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" />
            <input
              id={searchInputId}
              type="text"
              style={{ paddingInlineStart: "2.3rem" }}
              value={draft.search}
              onChange={(event) =>
                setSlotDraft(slot.slot_id, {
                  ...draft,
                  search: event.target.value,
                })
              }
              placeholder={t("printers.searchRolls", "Search rolls by name/vendor")}
              className={`w-full text-slate-700 ${formInputChromeClassName}`}
              disabled={!tauri || busy}
            />
          </div>
          <div hidden={!!notice} className="mt-2.5 max-h-44 space-y-1.5 overflow-y-auto rounded-xl border border-slate-200 p-2.5 dark:border-slate-600">
            <button
              type="button"
              className={`${slotOptionButtonClassName(draft.targetSpoolId === "", "font-semibold")} py-2`}
              onMouseEnter={() => setHoveredTargetSpoolId("")}
              onMouseLeave={() => setHoveredTargetSpoolId(null)}
              onClick={() => {

                setOpenDropdownSlotId(null);
                if (!slot.spool_id) {
                  return;
                }
                clearPrinterSlot(printerId, slot);
              }}
              disabled={!tauri || busy}
              style={
                draft.targetSpoolId === "" ||
                (resolvedTheme === "light" && hoveredTargetSpoolId === "")
                  ? printerSwatchInteractiveInsetStyle(
                      null,
                      resolvedTheme,
                      draft.targetSpoolId === "" ? "selected" : "hovered",
                    )
                  : undefined
              }
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <CircleMinus size={18} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block truncate font-semibold">
                    {t("printers.emptySlot", "Empty slot")}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-slate-600 dark:text-slate-400">
                    {t(
                      "printers.clearSlotOptionHint",
                      "Remove current roll from this slot",
                    )}
                  </span>
                </span>
              </span>
            </button>
            {renderedSlotOptions.map((row, index) => {
              const candidate = rank.has(row.spool.id);
              const unsafeTarget = (conflictingAssignment && row.spool.id === slot.spool_id) ||
                liveTrayDisagreesWithTag(observedTray, row.spool.rfid_tag);
              const previousCandidate = index > 0 && rank.has(renderedSlotOptions[index - 1].spool.id);
              const heading = candidate && index === 0 ? t("printers.suggestedRolls", "Suggested rolls")
                : !candidate && previousCandidate ? t("printers.otherRolls", "Other rolls") : null;
              const placementLabel = formatPrinterSpoolPlacement(t, row, slotLabelById);
              const displayTitle = formatFilamentDisplayTitle(
                row.master.material,
                row.master.filament_name,
                row.master.color_name,
              );
              return (
                <Fragment key={row.spool.id}>
                {heading && <div className="px-3 pt-2 text-xs font-semibold">{heading}</div>}
                <button
                  type="button"
                  className={`${slotOptionButtonClassName(draft.targetSpoolId === row.spool.id)} py-1.5`}
                  onMouseEnter={() => setHoveredTargetSpoolId(row.spool.id)}
                  onMouseLeave={() => setHoveredTargetSpoolId(null)}
                  style={printerSwatchInteractiveInsetStyle(
                    row.master.hex_color,
                    resolvedTheme,
                    draft.targetSpoolId === row.spool.id
                      ? "selected"
                      : hoveredTargetSpoolId === row.spool.id
                        ? "hovered"
                        : "default",
                  )}
                  onClick={() => {

                    setOpenDropdownSlotId(null);
                    assignPrinterSlotRoll(printerId, slot, row);
                  }}
                  disabled={!tauri || busy || unsafeTarget}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <InventorySwatchChip
                      className={slotOptionSwatchClassName}
                      swatchColor={row.master.hex_color}
                      tone="tiny"
                    />
                    <span className="min-w-0">
                      <span
                        className="block truncate font-semibold leading-tight"
                        title={displayTitle}
                      >
                        {displayTitle}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-slate-600 dark:text-slate-400">
                        {formatSpoolReference(row.spool.id)} · {row.master.vendor}
                      </span>
                      <span className="mt-px block truncate text-[11px] leading-tight text-slate-500 dark:text-slate-400">
                        {placementLabel}
                      </span>
                    </span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums">
                    {formatGrams(row.spool.remaining_g, "dash", locale)}
                  </span>
                </button>
                </Fragment>
              );
            })}
            {listedCount < total ? (
              <button
                type="button"
                className={`${slotOptionButtonClassName(false, "font-semibold")} justify-center border-dashed py-2`}
                onClick={() =>
                  paged.enabled ? paged.more() : setVisibleOptionLimit((current) => current + PRINTER_PICKER_PAGE_SIZE)
                }
                disabled={!tauri || busy}
              >
                {listedCount} / {total}{" "}
                {t("inventory.showMoreHistory", "Show more")}
              </button>
            ) : null}
            {filteredSlotOptions.length === 0 ? (
              <div className="px-1 py-2 text-xs text-slate-500 dark:text-slate-400">
                {t("inventory.noMatch", "No spools match current filters.")}
              </div>
            ) : null}
          </div>
          </>}
        </div>
      ) : null}
    </div>
  );
}
