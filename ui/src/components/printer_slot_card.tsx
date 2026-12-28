import { CircleDashed } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { useI18n } from "../lib/i18n";
import {
  findLiveTrayForSlot as resolveLiveTrayForSlot,
} from "../lib/printer_live_display";
import { formatPrinterSlotLabelForModel, integratedAmsForModel } from "../lib/printer_profiles";
import { describePrintTool } from "../../../src-tauri/companion_browser/printer_print_tool.js";
import { formatFilamentDisplayTitle, formatSpoolReference } from "../lib/display_format";
import { formatDateTime, formatGrams, liveTrayDisagreesWithTag, liveTrayIdentity } from "../lib/printer_live_display";
import { formatDisplayPercent } from "../lib/number_display";
import { amsDisplayPercent, saneAmsRemainingGrams } from "../lib/ams_weight_estimate";
import { FilamentSpoolVisual } from "./filament_spool_visual";
import { isSpoolStatusDeleted, normalizeSpoolStatus } from "../lib/inventory_domain";
import { isInventorySpoolLowStockCandidate } from "../lib/inventory_list_model";
import { resolveSpoolLowStockThreshold } from "../lib/low_stock_policy";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { derivePrinterSlotDisplayState, freshUnknownSlotRfid, observedSlotFilament, observedSlotWeightIsFresh } from "../lib/printer_slot_display";
import { buildBambuLiveCatalogMatchResult } from "../lib/bambu_live_catalog_match";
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
import { PrinterSlotAssignmentStatus } from "./printer_slot_assignment_status";
import { buildAcceptableAmsWeightEstimate, canOfferAmsWeightEstimateFromSource } from "../lib/printer_ams_weight_estimate";
import { PrinterSlotPicker } from "./printer_slot_picker";

type PrinterSlotCardProps = {
  printer: PrinterOverviewRow;
  slot: PrinterAmsSlotRow;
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
    atomicOnly?: boolean,
  ) => void;
  createLiveBambuCatalogSpool: (
    printer: PrinterOverviewRow,
    slot: PrinterAmsSlotRow,
    liveTray: BambuLiveObservedTray,
    master: MasterCatalogRow,
    atomicOnly?: boolean,
  ) => void;
  openWeightPromptForDraft: (
    printer: PrinterOverviewRow["printer"],
    slot: PrinterAmsSlotRow,
  ) => void;
};

export function PrinterSlotCard({
  printer,
  slot,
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
}: PrinterSlotCardProps) {
  const { t, locale } = useI18n();
  const { liveConfig, tray: liveTray } = resolveLiveTrayForSlot(
    printer.printer.id,
    slot,
    bambuLiveIntegrations,
    clientReadOnly,
    clientPrinterSource,
  );
  const slotOptions = allowedSpoolsForSlot(slot.spool_id);
  const draft = getSlotDraft(slot);
  const isDropdownOpen = openDropdownSlotId === slot.slot_id;
  const selectedTargetSpool =
    draft.targetSpoolId.length > 0
      ? findAllowedSpoolForSlot(slot.spool_id, draft.targetSpoolId)
      : null;
  const slotDisplay = derivePrinterSlotDisplayState({
    slot,
    liveConfig,
    liveTray,
    spoolRows: spools,
    catalogRows: catalogMasters,
    selectedTargetSpool,
    clientReadOnly,
    clientPrinterSource,
    locale,
    t,
    findSpoolById,
  });
  const { slotSwatchHex } = slotDisplay;
  const slotLabel = formatPrinterSlotLabelForModel(t, printer.printer.model, {
    ams_id: slot.ams_id,
    slot_index: slot.slot_index,
  });
  const current = findSpoolById(slot.spool_id);
  const printTool = clientPrinterSource === "LIVE" && liveConfig?.enabled && liveConfig.tls_trust_state === "TRUSTED"
    ? describePrintTool(slot, integratedAmsForModel(printer.printer.model), locale, t) : null;
  const physical = observedSlotFilament(slot, slotDisplay.effectiveLiveTray, liveConfig, clientPrinterSource === "LIVE");
  const observed = physical?.tray;
  const conflict = Boolean(observed && slot.spool_id);
  const color = observed ? observed.color_hex : current?.master.hex_color ?? slot.spool_hex_color;
  const assignedTitle = formatFilamentDisplayTitle(current?.master.material ?? slot.spool_material,
        current?.master.filament_name ?? slot.spool_filament_name,
        current?.master.color_name ?? slot.spool_color_name);
  const title = observed ? formatFilamentDisplayTitle(observed.filament_type, observed.filament_name, observed.color_hex)
    : slot.spool_id ? assignedTitle : t("printers.emptySlot", "Empty slot");
  const primaryId = observed
    ? (observed.matched_inventory_mode === "exact_rfid" ? observed.matched_inventory_spool_id : null)
    : slot.spool_id;
  const assignmentLabel = slotDisplay.liveIdentityLabel ??
    (slot.spool_id && slot.live_can_correct_estimated_assignment && slot.live_matched_inventory_mode !== "exact_rfid"
      ? t("printers.autoSelected", "Auto-selected") : null);
  const needsRollSelection = Boolean(physical?.fresh && !primaryId);
  const physicalWeight = physical?.fresh && observed && observedSlotWeightIsFresh(slot, observed);
  const amsGrams = physicalWeight ? saneAmsRemainingGrams(observed?.remaining_grams) : null;
  const amsPercent = physicalWeight
    ? amsDisplayPercent(observed.ams_index, amsGrams, observed.tray_weight_g, observed.remaining_percent) : null;
  const candidates = slotDisplay.liveSuggestedInventoryMatch.candidates;
  const connected = liveConfig ? liveConfig.observed_state?.online && liveConfig.observed_state.mqtt_connected : slot.live_mqtt_connected;
  const freshRfid = connected && slotDisplay.liveSignalEnabled && freshUnknownSlotRfid(slot, slotDisplay.effectiveLiveTray);
  const rfidTray = freshRfid && (!slot.spool_id || conflict) ? slotDisplay.effectiveLiveTray : null;
  const rfidReview = freshRfid && rfidTray ? {
    rfid: freshRfid,
    candidates: candidates.filter(row => slotOptions.some(option => option.spool.id === row.spool.id) && !row.spool.rfid_tag?.trim()),
    catalog: isDropdownOpen ? buildBambuLiveCatalogMatchResult(catalogMasters, rfidTray).candidates : [],
    catalogMasters,
    assigned: Boolean(slot.spool_id),
    claimed: spools.some(({spool}) => !!spool.rfid_tag?.trim() && !/^0+$/.test(spool.rfid_tag.trim()) &&
      !isSpoolStatusDeleted(spool.status) && !liveTrayDisagreesWithTag(rfidTray, spool.rfid_tag)),
    register: (row: SpoolWithMasterRow, reviewed: BambuLiveObservedTray) => registerLiveRfidCandidate(printer, slot, reviewed, row, true),
    create: (master: MasterCatalogRow, reviewed: BambuLiveObservedTray) => {
      setOpenDropdownSlotId(null);
      createLiveBambuCatalogSpool(printer, slot, reviewed, master, true);
    },
    refresh: refreshObservedSlot, openInventory: onOpenInventory,
  } : undefined;
  const reviewRemoval = !!slot.spool_id && slotDisplay.liveSignalEnabled &&
    !!slotDisplay.effectiveLiveTray && !slotDisplay.effectiveLiveTray.loaded;
  const showObserved = !conflict && slotDisplay.liveSignalEnabled && slotDisplay.liveIdentityFresh && (slotDisplay.unknownLiveRfid ||
    candidates.some(row => row.spool.id !== slot.spool_id));
  const rankedIds = observed?.candidate_spool_ids ?? [];
  const suggestedIds = physical?.fresh
    ? (liveTrayIdentity(observed) && !rankedIds.length ? candidates.map(row => row.spool.id) : rankedIds)
      .filter(id => id !== slot.spool_id && !liveTrayDisagreesWithTag(observed, findSpoolById(id)?.spool.rfid_tag))
    : [];
  const pickerIds = physical ? suggestedIds : slot.spool_id && slotDisplay.liveSignalEnabled &&
    slotDisplay.effectiveLiveTray?.loaded ? slotDisplay.effectiveLiveTray.candidate_spool_ids ?? [] : [];
  const duplicateRfidWarning = slotDisplay.liveSignalEnabled && slotDisplay.liveIdentityFresh && slotDisplay.duplicateRfidRolls.length > 1
    ? t("settings.bambuLiveMatchNoteDuplicateIdentity", "Multiple inventory rolls share this saved RFID/AMS identity.") : null;
  const observationLabel = duplicateRfidWarning ?? (reviewRemoval
    ? `${t("settings.bambuLiveAmsLabel", "AMS")} · ${t("settings.bambuLiveTrayEmptyUnknown", "Empty / unknown")}`
    : t("printers.linkObserved", "Link observed roll"));
  const hasDetails = !rfidReview && (Boolean(duplicateRfidWarning) || showObserved || reviewRemoval || slotDisplay.rfidOverridden);
  const observedLabel = physical?.fresh ? t("settings.bambuLiveAmsLabel", "AMS")
    : physical ? `${t("printers.lastKnownLive", "Last live update")} · ${formatDateTime(physical.seenAt, locale)}` : null;
  const savedSetup = clientPrinterSource !== "LIVE" || (liveConfig?.enabled && !liveConfig.observed_state?.mqtt_connected);
  const needsWeightReview = (slot.live_weight_review_samples ?? 0) >= 3 && !slotDisplay.duplicateRfidRolls.length &&
    canOfferAmsWeightEstimateFromSource(clientPrinterSource, liveConfig) && !!current &&
    !!buildAcceptableAmsWeightEstimate(slot, current, slotDisplay.effectiveLiveTray);
  const remaining = current?.spool.remaining_g ?? slot.spool_remaining_g;
  const initial = current?.spool.initial_weight_g ?? current?.master.default_weight ?? 1000;
  const low = !!current && isInventorySpoolLowStockCandidate({status: normalizeSpoolStatus(current.spool.status),
    remainingGrams:remaining,initialWeightGrams:initial,lowStockThresholdGrams:resolveSpoolLowStockThreshold(current).thresholdGrams});
  const ratio = remaining == null ? 0 : Math.min(1, Math.max(0, remaining / Math.max(1, initial)));

  return (
    <tbody className={`printer-slot-rowgroup ${hasDetails ? "has-observation" : ""}`}>
      <tr className="printer-slot-row" data-slot-id={slot.slot_id} tabIndex={-1}>
        <th scope="row" className="printer-slot-label">{slotLabel}</th>
        <td className="printer-filament-cell">
          <div className="printer-filament-identity">
            {slot.spool_id || observed ? <FilamentSpoolVisual color={color} className="printer-filament-spool" /> : <CircleDashed className="printer-empty-spool" size={23} aria-hidden="true" />}
            <div className="printer-filament-text">
              <div className="printer-filament-title">
                {slot.spool_id || observed ? <InventorySwatchChip swatchColor={color} className="h-3.5 w-3.5 rounded-sm" tone="tiny" /> : null}
                <span>{title}</span>
              </div>
              <div className="printer-secondary">{observedLabel ?? (slot.spool_id && savedSetup
                ? t("inventory.slotAssignment", "Slot assignment") : current?.master.vendor)}</div>
              {printTool && <div className="printer-secondary printer-tool-detail">{printTool.label}</div>}
            </div>
          </div>
        </td>
        <td className="printer-reference-cell">
          <span className={primaryId ? "printer-roll-reference" : undefined}>{primaryId ? formatSpoolReference(primaryId) : needsRollSelection
            ? t("inventory.unassigned", "Unassigned") : "—"}</span>
          {!observed && assignmentLabel ? <div className="printer-secondary">{assignmentLabel}</div> : null}
          {slotDisplay.liveSlotInUse ? <div className="printer-in-use">{t("inventory.statusInUse", "In use")}</div> : null}
          {/* The line below the row already offers to link the observed roll. */}
          {hasDetails && (duplicateRfidWarning || reviewRemoval) ? <div className="printer-observation-label">{duplicateRfidWarning ? <span title={duplicateRfidWarning}><span aria-hidden="true">⚠ </span>{t("inventory.rfidButton", "RFID")}</span> : observationLabel}</div> : null}
        </td>
        <td className="printer-weight-cell">
          <span>{observed ? amsGrams != null ? formatGrams(amsGrams, "dash", locale)
            : amsPercent != null ? formatDisplayPercent(amsPercent, locale) : "—"
            : slot.spool_id ? formatGrams(remaining, "dash", locale) : "—"}</span>
          {amsGrams != null || amsPercent != null ? <div className="printer-secondary">{t("settings.bambuLiveAmsWeightEstimate", "AMS estimate")}</div> : null}
          {!observed && slot.spool_id && remaining != null ? <span className={`printer-weight-track ${low ? "is-low" : ""}`} aria-hidden="true"><span style={{width: `${ratio * 100}%`}} /></span> : null}
        </td>
        <td className="printer-slot-actions">
          <PrinterSlotPicker compact needsRollSelection={needsRollSelection}
            observedTray={rfidTray ?? (physical?.fresh ? observed : undefined)} rfidReview={rfidReview} conflictingAssignment={conflict}
            suggestedIds={pickerIds}
            printerId={printer.printer.id} slot={slot} slotLabel={slotLabel}
            busy={busy} tauri={tauri} resolvedTheme={resolvedTheme}
            isDropdownOpen={isDropdownOpen} selectedTargetSpool={selectedTargetSpool}
            slotSwatchHex={slotSwatchHex} slotOptions={slotOptions}
            slotLabelById={slotLabelById} draft={draft}
            requestPickerSpools={requestPickerSpools}
            spoolPickerNotice={spoolPickerNotice}
            setOpenDropdownSlotId={setOpenDropdownSlotId} setSlotDraft={setSlotDraft}
            assignPrinterSlotRoll={assignPrinterSlotRoll} clearPrinterSlot={clearPrinterSlot}
          />
          {slot.spool_id && !conflict ? <button type="button" className={`printer-row-action ${needsWeightReview ? "printer-weight-review" : ""}`}
            title={needsWeightReview ? t("inventory.amsWeightReview", "Check weight: repeated AMS estimates differ from the saved weight.") : undefined}
            onClick={() => openWeightPromptForDraft(printer.printer, slot)}
            disabled={!tauri || busy || !current}>
            {t("printers.updateWeight", "Update weight")}
          </button> : null}
        </td>
      </tr>
      {conflict || (needsRollSelection && suggestedIds.length > 0) ? <tr className="printer-observation-row"><td colSpan={5}>
        {conflict && <div className="printer-secondary"><strong>{t("inventory.slotAssignment", "Slot assignment")}</strong>{" · "}{assignedTitle}{" · "}{formatSpoolReference(slot.spool_id)}</div>}
        {suggestedIds.length > 0 && <div className="printer-secondary"><strong>{t("printers.suggestedRolls", "Suggested rolls")}</strong>{" · "}{suggestedIds.slice(0, 3).map(id => {
          const candidate = findSpoolById(id);
          return [candidate && formatFilamentDisplayTitle(candidate.master.material, candidate.master.filament_name, candidate.master.color_name), formatSpoolReference(id)].filter(Boolean).join(" · ");
        }).join(", ")}</div>}
      </td></tr> : null}
      {hasDetails ? <tr className="printer-observation-row"><td colSpan={5}>
        <details className="printer-observation-details">
          <summary>{reviewRemoval && !duplicateRfidWarning
            ? t("printers.emptySlot", "Empty slot")
            : observationLabel}</summary>
          {reviewRemoval && !duplicateRfidWarning ? <button type="button" className="printer-row-action" disabled={!tauri || busy}
            onClick={() => clearPrinterSlot(printer.printer.id, slot)}>
            {t("printers.clearSlotOptionHint", "Remove current roll from this slot")}
          </button> : <PrinterSlotAssignmentStatus
            printer={printer} slot={slot} busy={busy || !tauri} displayState={{...slotDisplay,
              liveSuggestedInventoryMatch: {...slotDisplay.liveSuggestedInventoryMatch,
                candidates: candidates.filter(row => slotOptions.some(option => option.spool.id === row.spool.id))}}}
            openRfidOverrideDialog={openRfidOverrideDialog}
            clearSlot={() => clearPrinterSlot(printer.printer.id, slot)}
            registerLiveRfidCandidate={registerLiveRfidCandidate}
            createLiveBambuCatalogSpool={createLiveBambuCatalogSpool}
            selectCandidate={(row) => {
              setOpenDropdownSlotId(null);
              assignPrinterSlotRoll(printer.printer.id, slot, row);
            }}
          />}
        </details>
      </td></tr> : null}
    </tbody>
  );
}
