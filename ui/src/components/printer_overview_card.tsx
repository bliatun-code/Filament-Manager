import { useId, useState, type Dispatch, type SetStateAction } from "react";
import { useI18n } from "../lib/i18n";
import {
  readVersionedLocalPreference,
  writeVersionedLocalPreference,
} from "../lib/local_preference_storage";
import {
  findLiveTrayForSlot,
  resolveLiveConnectionIndicator,
} from "../lib/printer_live_display";
import { hasConfiguredMultiMaterial, integratedAmsForModel, isExternalSlotId } from "../lib/printer_profiles";
import { type SlotSwapDraft } from "../lib/printer_slot_model";
import type { PrinterSnapshotSource } from "../lib/printer_data_source";
import type { ResolvedTheme } from "../lib/theme_mode";
import type {
  BambuLiveIntegrationEntry,
  BambuLiveObservedTray,
  MasterCatalogRow,
  PrinterAmsSlotRow,
  PrinterOverviewRow,
  SpoolWithMasterRow,
} from "../lib/tauri_client";
import { PrinterOverviewCardHeader } from "./printer_overview_card_header";
import { PrinterSlotCard } from "./printer_slot_card";
import { PrinterSlotSummaryStrip } from "./printer_slot_summary_strip";
import { derivePrinterSlotDisplayState, observedPrinterSlots } from "../lib/printer_slot_display";

function normalizeSlotVisibility(value: unknown) {
  return value === "expanded" || value === "collapsed" ? value : null;
}

type PrinterOverviewCardProps = {
  printer: PrinterOverviewRow;
  defaultSlotsExpanded?: boolean;
  busy: boolean;
  tauri: boolean;
  clientReadOnly: boolean;
  clientPrinterSource: PrinterSnapshotSource;
  resolvedTheme: ResolvedTheme;
  bambuLiveIntegrations: Record<string, BambuLiveIntegrationEntry["config"]>;
  catalogMasters: MasterCatalogRow[];
  openDropdownSlotId: string | null;
  requestPickerSpools: () => void;
  refreshObservedSlot?: () => void;
  onOpenInventory?: () => void;
  spoolPickerNotice: string | null;
  setOpenDropdownSlotId: Dispatch<SetStateAction<string | null>>;
  spools: SpoolWithMasterRow[];
  slotLabelById?: ReadonlyMap<string, string>;
  allowedSpoolsForSlot: (slotSpoolId?: string | null) => SpoolWithMasterRow[];
  findAllowedSpoolForSlot: (
    slotSpoolId: string | null | undefined,
    targetSpoolId: string,
  ) => SpoolWithMasterRow | null;
  getSlotDraft: (slot: PrinterAmsSlotRow) => SlotSwapDraft;
  setSlotDraft: (slotId: string, next: SlotSwapDraft) => void;
  findSpoolById: (spoolId?: string | null) => SpoolWithMasterRow | null;
  assignPrinterSlotRoll: (
    printerId: string,
    slot: PrinterAmsSlotRow,
    row: SpoolWithMasterRow,
  ) => void;
  clearPrinterSlot: (printerId: string, slot: PrinterAmsSlotRow) => void;
  openRfidOverrideDialog: (
    printer: PrinterOverviewRow,
    slot: PrinterAmsSlotRow,
    liveTray: BambuLiveObservedTray,
  ) => void;
  registerLiveRfidCandidate: (
    printer: PrinterOverviewRow,
    slot: PrinterAmsSlotRow,
    liveTray: BambuLiveObservedTray,
    row: SpoolWithMasterRow,
  ) => void;
  createLiveBambuCatalogSpool: (
    printer: PrinterOverviewRow,
    slot: PrinterAmsSlotRow,
    liveTray: BambuLiveObservedTray,
    master: MasterCatalogRow,
  ) => void;
  openWeightPromptForDraft: (
    printer: PrinterOverviewRow["printer"],
    slot: PrinterAmsSlotRow,
  ) => void;
};

export function PrinterOverviewCard({
  printer,
  defaultSlotsExpanded = true,
  busy,
  tauri,
  clientReadOnly,
  clientPrinterSource,
  resolvedTheme,
  bambuLiveIntegrations,
  catalogMasters,
  openDropdownSlotId,
  requestPickerSpools,
  refreshObservedSlot, onOpenInventory,
  spoolPickerNotice,
  setOpenDropdownSlotId,
  spools,
  slotLabelById,
  allowedSpoolsForSlot,
  findAllowedSpoolForSlot,
  getSlotDraft,
  setSlotDraft,
  findSpoolById,
  assignPrinterSlotRoll,
  clearPrinterSlot,
  openRfidOverrideDialog,
  registerLiveRfidCandidate,
  createLiveBambuCatalogSpool,
  openWeightPromptForDraft,
}: PrinterOverviewCardProps) {
  const { t, locale } = useI18n();
  const slotGridId = useId();
  const slotVisibilityPreference = {
    key: `bfm-printer-slot-visibility:${printer.printer.id}`,
    version: 1,
    normalize: normalizeSlotVisibility,
  };
  const [slotVisibility, setSlotVisibility] = useState(() =>
    readVersionedLocalPreference({
      ...slotVisibilityPreference,
      fallback: defaultSlotsExpanded ? "expanded" : "collapsed",
    }),
  );
  const hasMultiMaterial = hasConfiguredMultiMaterial(printer.slots);
  const rack = hasMultiMaterial && integratedAmsForModel(printer.printer.model);
  const hasOpenDropdown = printer.slots.some((slot) => slot.slot_id === openDropdownSlotId);
  const showSlots = slotVisibility === "expanded" || hasOpenDropdown;
  const printerLiveConfig = bambuLiveIntegrations[printer.printer.id] ?? null;
  const activeSlotIds = new Set<string>();
  if ((!showSlots || rack) && clientPrinterSource === "LIVE") {
    for (const slot of printer.slots) {
      const { liveConfig, tray } = findLiveTrayForSlot(
        printer.printer.id, slot, bambuLiveIntegrations, clientReadOnly, clientPrinterSource,
      );
      const state = derivePrinterSlotDisplayState({
        slot, liveConfig, liveTray: tray, selectedTargetSpool: null, clientReadOnly,
        clientPrinterSource, locale, t, findSpoolById,
      });
      if (state.liveSlotInUse) activeSlotIds.add(slot.slot_id);
    }
  }
  const liveConnectionIndicator = resolveLiveConnectionIndicator(
    printerLiveConfig,
    printer.slots,
    t,
  );
  function focusSlot(slotId: string) {
    if (hasOpenDropdown) setOpenDropdownSlotId(null);
    setSlotVisibility("expanded");
    requestAnimationFrame(() => {
      const rows = document.getElementById(slotGridId)?.querySelectorAll<HTMLElement>("[data-slot-id]");
      const row = Array.from(rows ?? []).find(item => item.dataset.slotId === slotId);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "center" });
    });
  }
  const summary = (!showSlots || rack) && <PrinterSlotSummaryStrip detailed
    showTools={clientPrinterSource === "LIVE" && printerLiveConfig?.enabled && printerLiveConfig.tls_trust_state === "TRUSTED"}
    activeSlotIds={activeSlotIds}
    model={printer.printer.model}
    slots={printer.slots}
    observations={observedPrinterSlots(printer, bambuLiveIntegrations, clientReadOnly, clientPrinterSource)}
    findSpoolById={findSpoolById}
    onSelectSlot={focusSlot}
  />;
  return (
    <section
      className={`surface-card printer-balanced-card relative ${hasOpenDropdown ? "z-40" : "z-0"}`}
    >
      <PrinterOverviewCardHeader
        printer={printer}
        hasMultiMaterial={hasMultiMaterial}
        liveConnectionIndicator={liveConnectionIndicator}
        liveConfig={clientPrinterSource === "LIVE" ? printerLiveConfig : null}
        resolvedTheme={resolvedTheme}
      />
      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-200/70 pt-3 dark:border-slate-700/70">
        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
          {t(
            "printers.slotCount",
            "{count, plural, one {# slot} other {# slots}}",
            { count: rack ? printer.slots.filter(slot => !isExternalSlotId(slot.ams_id)).length : printer.slots.length },
          )}
          {rack && printer.slots.some(slot => isExternalSlotId(slot.ams_id)) && " + EXT"}
        </span>
        {!rack && summary}
        {printer.slots.length > 0 ? (
          <button
            type="button"
            className="app-soft-control app-control-focus ml-auto min-h-9 rounded-lg border px-3 py-1.5 text-[13px] font-semibold"
            aria-controls={slotGridId}
            aria-expanded={showSlots}
            onClick={() => {
              if (hasOpenDropdown) {
                setOpenDropdownSlotId(null);
              }
              const value = showSlots ? "collapsed" : "expanded";
              setSlotVisibility(value);
              writeVersionedLocalPreference({ ...slotVisibilityPreference, value });
            }}
          >
            {showSlots
              ? t("printers.hideSlots", "Hide slots")
              : t("printers.showSlots", "Show slots")}
          </button>
        ) : null}
      </div>
      {rack && summary}
      {showSlots ? (
        <div id={slotGridId} className="printer-slot-table-wrap">
          <table className="printer-slot-table" aria-label={printer.printer.name}>
            <thead><tr>
              <th scope="col">{t("printers.slot", "Slot")}</th>
              <th scope="col">{t("inventory.material", "Material")}</th>
              <th scope="col">{t("inventory.reference", "Reference")}</th>
              <th scope="col">{t("inventory.remaining", "Remaining")}</th>
              <th scope="col">{t("common.actions", "Actions")}</th>
            </tr></thead>
          {printer.slots.map((slot) => (
            <PrinterSlotCard
              key={slot.slot_id}
              printer={printer}
              slot={slot}
              busy={busy}
              tauri={tauri}
              clientReadOnly={clientReadOnly}
              clientPrinterSource={clientPrinterSource}
              resolvedTheme={resolvedTheme}
              bambuLiveIntegrations={bambuLiveIntegrations}
              catalogMasters={catalogMasters}
              openDropdownSlotId={openDropdownSlotId}
              requestPickerSpools={requestPickerSpools}
              refreshObservedSlot={refreshObservedSlot} onOpenInventory={onOpenInventory}
              spoolPickerNotice={spoolPickerNotice}
              setOpenDropdownSlotId={setOpenDropdownSlotId}
              spools={spools}
              slotLabelById={slotLabelById}
              allowedSpoolsForSlot={allowedSpoolsForSlot}
              findAllowedSpoolForSlot={findAllowedSpoolForSlot}
              getSlotDraft={getSlotDraft}
              setSlotDraft={setSlotDraft}
              findSpoolById={findSpoolById}
              assignPrinterSlotRoll={assignPrinterSlotRoll}
              clearPrinterSlot={clearPrinterSlot}
              openRfidOverrideDialog={openRfidOverrideDialog}
              registerLiveRfidCandidate={registerLiveRfidCandidate}
              createLiveBambuCatalogSpool={createLiveBambuCatalogSpool}
              openWeightPromptForDraft={openWeightPromptForDraft}
            />
          ))}
          </table>
        </div>
      ) : null}
    </section>
  );
}
