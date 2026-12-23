import { Plus, Printer } from "lucide-react";
import { ContentState } from "../components/feedback_content";
import { loadLibrarySyncPageState } from "../lib/library_sync_state";
import { getPrinterPickerPage } from "../lib/tauri_printer_client";
import { PrinterPickerPageContext, type ReadPrinterPickerPage } from "../lib/printer_picker_page";
import { intlLocaleFor } from "../../../src-tauri/companion_browser/supported_locales.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isTauri,
  signalDesktopVisualQaReadiness,
  type SpoolWithMasterRow,
} from "../lib/tauri_client";
import { FeedbackBanner } from "../components/feedback_banner";
import { AddPrinterModal } from "../components/add_printer_modal";
import { IncomingWeightModal } from "../components/incoming_weight_modal";
import { PageDataFallbackBanner } from "../components/page_data_fallback_banner";
import { PageHeaderButton } from "../components/page_header_button";
import { PageLoadErrorBanner } from "../components/page_load_error_banner";
import { PrinterOverviewCard } from "../components/printer_overview_card";
import { PrinterUsageRecovery } from "../components/printer_usage_recovery";
import { RfidOverrideModal } from "../components/rfid_override_modal";
import { SlotCatalogOnboardingModal } from "../components/slot_catalog_onboarding_modal";
import { useInventoryPrinterSlots } from "../lib/use_inventory_printer_slots";
import { usePrinterLiveFreshness } from "../lib/use_printer_live_freshness";
import { useI18n } from "../lib/i18n";
import { formatDateTime } from "../lib/printer_live_display";
import { resolveDesktopVisualQaScenario } from "../lib/desktop_visual_qa_scenario";
import {
  DESKTOP_VISUAL_QA_ADD_PRINTER_READINESS_TOKEN,
  DESKTOP_VISUAL_QA_PRINTER_AMS_WEIGHT_ESTIMATE_READINESS_TOKEN,
  DESKTOP_VISUAL_QA_PRINTER_LIVE_READINESS_TOKEN,
  hasFreshPrinterLiveTelemetry,
} from "../lib/desktop_visual_qa_readiness";
import { findPrinterSlotById } from "../lib/printer_slot_model";
import { derivePrinterSlotDisplayState } from "../lib/printer_slot_display";
import { shouldShowClientSnapshotWarning } from "../lib/page_refresh_state";
import { useResolvedTheme } from "../lib/theme_mode";
import { useClientWriteGuards } from "../lib/use_client_write_guards";
import { listSupportedPrinterModels } from "../lib/printer_profiles";
import { printerOrderKey, usePrinterDisplayOrder } from "../lib/printer_order";
import { usePrinterPageData } from "./use_printer_page_data";
import { useLibrarySyncState } from "./use_library_sync_state";
import { useAddPrinterWorkflow } from "./use_add_printer_workflow";
import { usePrinterSlotInteractions } from "./use_printer_slot_interactions";

function isNonBambuSpool(row: SpoolWithMasterRow | null | undefined): boolean {
  return !row?.master.vendor.toLowerCase().includes("bambu");
}

function isColorfulNonBambuSpool(
  row: SpoolWithMasterRow | null | undefined,
): boolean {
  return (
    isNonBambuSpool(row) &&
    !/\b(black|white|gray|grey|silver|transparent|clear|natural)\b/i.test(
      row?.master.color_name ?? "",
    )
  );
}

export default function PrintersPage({ onOpenInventory }: { onOpenInventory?: () => void } = {}) {
  const { t, locale } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const tauri = isTauri();
  const desktopVisualQaScenario = useMemo(
    () => resolveDesktopVisualQaScenario(),
    [],
  );
  const [desktopVisualQaPrinterObservedAfterMs] = useState(() => Date.now());
  const desktopVisualQaReadinessSignaledRef = useRef(false);
  const desktopVisualQaNeedsPrinterAction =
    desktopVisualQaScenario === "add-printer" ||
    desktopVisualQaScenario === "printer-slot-assignment" ||
    desktopVisualQaScenario === "printer-slot-onboarding" ||
    desktopVisualQaScenario === "printer-rfid-override" ||
    desktopVisualQaScenario === "printer-ams-weight-estimate" ||
    desktopVisualQaScenario === "printer-slot-replacement" ||
    desktopVisualQaScenario === "printer-slot-clear";
  const [desktopVisualQaApplied, setDesktopVisualQaApplied] = useState(
    () => !desktopVisualQaNeedsPrinterAction,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const resetPrinterInteractionStateRef = useRef<() => void>(() => {});
  const handleInteractiveReload = useCallback(
    () => resetPrinterInteractionStateRef.current(),
    [],
  );
  const {
    clientReadOnly,
    clientHostWritePaired,
    clientHostDeviceName,
    clientHostBaseUrl,
    clientLibraryId,
    clientTargetGeneration,
    librarySyncError,
    librarySyncReady,
    librarySyncResolving,
    retryLibrarySyncRole,
  } = useLibrarySyncState(tauri);
  const supportedPrinterModels = useMemo(
    () => listSupportedPrinterModels(),
    [],
  );

  const {
    loading,
    loadError,
    printers,
    spools,
    bambuLiveIntegrations,
    catalogMasters,
    clientPrinterSource,
    clientPrinterUpdatedAt,
    printerModels,
    refreshing,
    reloadData,
    requestPickerSpools,
    spoolReadState,
  } = usePrinterPageData({
    tauri,
    librarySyncReady,
    clientReadOnly,
    clientHostBaseUrl,
    clientLibraryId,
    clientTargetGeneration,
    supportedPrinterModels,
    loadErrorMessage: t(
      "printers.error.load",
      "Failed to load printer overview.",
    ),
    onInteractiveReload: handleInteractiveReload,
    onTargetChanged: retryLibrarySyncRole,
  });
  const displayedPrinters = usePrinterDisplayOrder(printers, printerOrderKey({
    clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
  }));
  const { slotLabelById } = useInventoryPrinterSlots(printers, t);
  usePrinterLiveFreshness(clientPrinterSource === "LIVE" && Object.values(bambuLiveIntegrations)
    .some((config) => config.enabled && config.observed_state?.last_seen_at));

  const readPickerPage = useMemo<ReadPrinterPickerPage | null>(() => {
    if (!librarySyncReady || spoolReadState !== "deferred") return null;
    if (!clientLibraryId || clientTargetGeneration == null || (clientReadOnly && !clientHostBaseUrl)) return null;
    const target = {
      base_url: clientReadOnly ? clientHostBaseUrl : null,
      expected_library_id: clientLibraryId, target_generation: clientTargetGeneration,
    };
    const placements = {
      slots: Object.fromEntries(slotLabelById), unassigned: t("inventory.unassigned", "Unassigned"),
      loaned_to: t("dashboard.loanedTo", "Loaned to"), ext: t("printers.extSlot", "EXT Slot"),
      slot: t("printers.slot", "Slot"), channel: t("printers.channel", "Channel"),
      toolhead: t("printers.toolhead", "Toolhead"),
    };
    return async (query, isCurrent) => {
      try {
        return await getPrinterPickerPage({
          ...query, locale: intlLocaleFor(locale), placements: query.search ? placements : undefined,
        }, target);
      } catch (error) {
        if (!isCurrent()) throw error;
        const current = await loadLibrarySyncPageState();
        if (!isCurrent()) throw error;
        if (current.clientReadOnly !== clientReadOnly || current.clientLibraryId !== clientLibraryId ||
            current.clientTargetGeneration !== clientTargetGeneration ||
            (clientReadOnly && current.clientHostBaseUrl !== clientHostBaseUrl)) {
          retryLibrarySyncRole();
          throw error;
        }
        return null;
      }
    };
  }, [clientHostBaseUrl, clientLibraryId, clientReadOnly, clientTargetGeneration, librarySyncReady, locale, retryLibrarySyncRole, slotLabelById, spoolReadState, t]);

  const spoolPickerError = loadError ?? (spoolReadState === "unavailable"
    ? t("errors.requestFailed", "The request could not be completed.") : null);
  const spoolPickerNotice = spoolReadState === "available" ? null
    : (!refreshing && spoolPickerError) || t("common.loading", "Loading...");

  const clientHostWarningVisible = shouldShowClientSnapshotWarning({
    clientReadOnly,
    initialLoadSettled: librarySyncReady && !loading,
    source: clientPrinterSource,
  });
  const desktopVisualQaHasFreshPrinterTelemetry = useMemo(
    () =>
      desktopVisualQaScenario === "printer-board" &&
      hasFreshPrinterLiveTelemetry(
        bambuLiveIntegrations,
        desktopVisualQaPrinterObservedAfterMs,
        t,
      ),
    [
      bambuLiveIntegrations,
      desktopVisualQaPrinterObservedAfterMs,
      desktopVisualQaScenario,
      t,
    ],
  );

  useEffect(() => {
    if (
      !tauri ||
      loading ||
      !desktopVisualQaHasFreshPrinterTelemetry ||
      desktopVisualQaReadinessSignaledRef.current
    ) {
      return;
    }
    desktopVisualQaReadinessSignaledRef.current = true;
    void signalDesktopVisualQaReadiness(
      DESKTOP_VISUAL_QA_PRINTER_LIVE_READINESS_TOKEN,
    ).catch((signalError) => {
      desktopVisualQaReadinessSignaledRef.current = false;
      console.error(
        "Failed to signal desktop visual QA readiness.",
        signalError,
      );
    });
  }, [desktopVisualQaHasFreshPrinterTelemetry, loading, tauri]);

  const { canUseClientHostWrite, ensureLocalWriteAllowed } =
    useClientWriteGuards({
      clientHostBaseUrl,
      clientHostWritePaired,
      clientLibraryId,
      clientReadOnly,
      copy: {
        clientReadOnlyAction: t(
          "printers.clientReadOnlyAction",
          "This device is connected as a client. Use the host for printer changes.",
        ),
        clientHostUnavailable: t(
          "printers.clientHostUnavailable",
          "Host connection details are missing for this client device.",
        ),
        clientWriteRequiresPairing: t(
          "printers.clientWriteRequiresPairing",
          "Pair this desktop client with the host before running protected printer actions.",
        ),
      },
      setError,
      setInfoMessage: setInfo,
    });

  const {
    showAddPrinterModal,
    newPrinterModel,
    newPrinterName,
    newAmsUnits,
    newSlotsPerUnit,
    selectedModelProfile,
    newPrinterCapacity,
    newBambuLiveEnabled,
    newBambuLiveMediaEnabled,
    newBambuLiveHost,
    newBambuLiveAccessCode,
    newBambuLivePrinterSerial,
    newBambuLiveTlsCertificateFingerprint,
    newBambuLiveTlsSpkiFingerprint,
    newBambuLiveTlsTrustAction,
    setNewPrinterName,
    setNewAmsUnits,
    setNewSlotsPerUnit,
    setNewBambuLiveEnabled,
    setNewBambuLiveMediaEnabled,
    changeBambuLiveHost,
    setNewBambuLiveAccessCode,
    changeBambuLivePrinterSerial,
    setNewBambuLiveTlsTrustAction,
    selectPrinterModel,
    closeAddPrinterModal,
    openAddPrinterModal,
    openAddPrinterModalForVisualQa,
    handleAddPrinter,
    handleInspectBambuLiveIdentity,
  } = useAddPrinterWorkflow({
    busy,
    tauri,
    clientReadOnly,
    clientHostBaseUrl,
    clientLibraryId,
    clientTargetGeneration,
    ensureLocalWriteAllowed,
    canUseClientHostWrite,
    reloadData,
    setBusy,
    setError,
    setInfo,
  });

  const {
    acceptIncomingAmsWeightEstimate,
    allowedSpoolsForSlot,
    cancelIncomingWeightDialog,
    confirmIncomingWeightDialog,
    findAllowedSpoolForSlot,
    findLiveTrayForSlot,
    findSpoolById,
    getSlotDraft,
    handleSaveOverrideRfid,
    handleCreateLiveBambuCatalogSpool,
    incomingWeightPrompt,
    incomingWeightValue,
    liveAmsWeightAvailable,
    openDropdownSlotId,
    clearPrinterSlot,
    assignPrinterSlotRoll,
    openRfidOverrideDialog,
    registerLiveRfidCandidate,
    createLiveBambuCatalogSpool,
    openWeightPromptForDraft,
    resetPrinterInteractionState,
    rfidOverridePrompt,
    setIncomingWeightValue,
    setOpenDropdownSlotId,
    closeRfidOverrideDialog,
    closeCatalogDialog, acknowledgeLegacyRegistration, catalogRecovery,
    setSlotCatalogOwnershipType,
    setSlotDraft,
    slotCatalogOnboardingPrompt,
    updateSlotCatalogOnboardingPrompt,
  } = usePrinterSlotInteractions({
    bambuLiveIntegrations,
    busy,
    canUseClientHostWrite,
    clientHostBaseUrl,
    clientLibraryId,
    clientPrinterSource,
    clientReadOnly,
    clientTargetGeneration,
    ensureLocalWriteAllowed,
    librarySyncReady,
    locale,
    printers,
    reloadData,
    setBusy,
    setError,
    setInfo,
    spools,
    tauri,
    t,
  });
  useEffect(() => {
    resetPrinterInteractionStateRef.current = resetPrinterInteractionState;
  }, [resetPrinterInteractionState]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "add-printer" ||
      desktopVisualQaApplied ||
      loading ||
      !tauri
    ) {
      return;
    }
    openAddPrinterModalForVisualQa({ showBambuLiveStep: true });
    setDesktopVisualQaApplied(true);
  }, [
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    loading,
    openAddPrinterModalForVisualQa,
    tauri,
  ]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "add-printer" ||
      loading ||
      !tauri ||
      !desktopVisualQaApplied ||
      !showAddPrinterModal ||
      !newBambuLiveEnabled ||
      desktopVisualQaReadinessSignaledRef.current
    ) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      if (
        !document.querySelector('[data-testid="add-printer-bambu-live-step"]')
      ) {
        return;
      }
      desktopVisualQaReadinessSignaledRef.current = true;
      void signalDesktopVisualQaReadiness(
        DESKTOP_VISUAL_QA_ADD_PRINTER_READINESS_TOKEN,
      ).catch((signalError) => {
        desktopVisualQaReadinessSignaledRef.current = false;
        console.error(
          "Failed to signal desktop add-printer readiness.",
          signalError,
        );
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    loading,
    newBambuLiveEnabled,
    showAddPrinterModal,
    tauri,
  ]);

  useEffect(() => {
    if ((desktopVisualQaScenario === "printer-slot-assignment" || desktopVisualQaScenario === "printer-slot-replacement") &&
        !desktopVisualQaApplied && !loading && !loadError && spoolReadState === "deferred" &&
        printers.some(printer => printer.slots.length)) {
      requestPickerSpools();
    }
  }, [desktopVisualQaApplied, desktopVisualQaScenario, loadError, loading, printers, requestPickerSpools, spoolReadState]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "printer-slot-assignment" ||
      desktopVisualQaApplied ||
      loading ||
      !tauri
    ) {
      return;
    }
    for (const printer of printers) {
      const slot = printer.slots.find(
        (candidate) => allowedSpoolsForSlot(candidate.spool_id).length > 0,
      );
      if (slot) {
        setOpenDropdownSlotId(slot.slot_id);
        setDesktopVisualQaApplied(true);
        return;
      }
    }
  }, [
    allowedSpoolsForSlot,
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    loading,
    printers,
    setOpenDropdownSlotId,
    tauri,
  ]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "printer-slot-onboarding" ||
      desktopVisualQaApplied ||
      loading ||
      !tauri
    ) {
      return;
    }
    for (const printer of printers) {
      for (const slot of printer.slots) {
        const { liveConfig, tray } = findLiveTrayForSlot(
          printer.printer.id,
          slot,
        );
        const displayState = derivePrinterSlotDisplayState({
          slot,
          liveConfig,
          liveTray: tray,
          spoolRows: spools,
          catalogRows: catalogMasters,
          selectedTargetSpool: null,
          clientReadOnly,
          clientPrinterSource,
          locale,
          t,
          findSpoolById,
        });
        if (
          !displayState.effectiveLiveTray ||
          (displayState.liveCatalogMatch.kind !== "catalog_single" &&
            displayState.liveCatalogMatch.kind !== "catalog_multiple")
        ) {
          continue;
        }
        const [master] = displayState.liveCatalogMatch.candidates;
        if (
          master &&
          createLiveBambuCatalogSpool(
            printer,
            slot,
            displayState.effectiveLiveTray,
            master,
          )
        ) {
          setDesktopVisualQaApplied(true);
          return;
        }
      }
    }
  }, [
    catalogMasters,
    clientPrinterSource,
    clientReadOnly,
    createLiveBambuCatalogSpool,
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    findLiveTrayForSlot,
    findSpoolById,
    loading,
    locale,
    printers,
    spools,
    t,
    tauri,
  ]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "printer-rfid-override" ||
      desktopVisualQaApplied ||
      loading ||
      !tauri
    ) {
      return;
    }
    for (const printer of printers) {
      for (const slot of printer.slots) {
        const { liveConfig, tray } = findLiveTrayForSlot(
          printer.printer.id,
          slot,
        );
        const displayState = derivePrinterSlotDisplayState({
          slot,
          liveConfig,
          liveTray: tray,
          spoolRows: spools,
          catalogRows: catalogMasters,
          selectedTargetSpool: null,
          clientReadOnly,
          clientPrinterSource,
          locale,
          t,
          findSpoolById,
        });
        if (displayState.rfidOverridden && displayState.effectiveLiveTray) {
          openRfidOverrideDialog(printer, slot, displayState.effectiveLiveTray);
          setDesktopVisualQaApplied(true);
          return;
        }
      }
    }
  }, [
    catalogMasters,
    clientPrinterSource,
    clientReadOnly,
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    findLiveTrayForSlot,
    findSpoolById,
    loading,
    locale,
    openRfidOverrideDialog,
    printers,
    spools,
    t,
    tauri,
  ]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "printer-ams-weight-estimate" ||
      desktopVisualQaApplied ||
      loading ||
      !tauri
    ) {
      return;
    }
    for (const printer of printers) {
      for (const slot of printer.slots) {
        const row = findSpoolById(slot.spool_id);
        const { tray } = findLiveTrayForSlot(printer.printer.id, slot);
        if (
          !row ||
          !tray?.loaded ||
          tray.match_status !== "clear_match" ||
          tray.matched_inventory_mode !== "exact_rfid" ||
          tray.matched_inventory_spool_id !== row.spool.id
        ) {
          continue;
        }
        openWeightPromptForDraft(printer.printer, slot);
        setDesktopVisualQaApplied(true);
        return;
      }
    }
  }, [
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    findLiveTrayForSlot,
    findSpoolById,
    loading,
    openWeightPromptForDraft,
    printers,
    tauri,
  ]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "printer-ams-weight-estimate" ||
      loading ||
      !tauri ||
      !desktopVisualQaApplied ||
      !incomingWeightPrompt?.amsWeightEstimate ||
      desktopVisualQaReadinessSignaledRef.current
    ) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      if (
        !document.querySelector(
          '[data-testid="printer-ams-weight-estimate"]',
        )
      ) {
        return;
      }
      desktopVisualQaReadinessSignaledRef.current = true;
      void signalDesktopVisualQaReadiness(
        DESKTOP_VISUAL_QA_PRINTER_AMS_WEIGHT_ESTIMATE_READINESS_TOKEN,
      ).catch((signalError) => {
        desktopVisualQaReadinessSignaledRef.current = false;
        console.error(
          "Failed to signal desktop AMS weight estimate readiness.",
          signalError,
        );
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    incomingWeightPrompt,
    loading,
    tauri,
  ]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "printer-slot-replacement" ||
      desktopVisualQaApplied ||
      loading ||
      !tauri
    ) {
      return;
    }
    for (const printer of printers) {
      for (const slot of printer.slots) {
        if (!slot.spool_id) {
          continue;
        }
        const replacements = allowedSpoolsForSlot(slot.spool_id).filter(
          (row) => row.spool.id !== slot.spool_id,
        );
        const replacement =
          replacements.find(isColorfulNonBambuSpool) ??
          replacements.find(isNonBambuSpool) ??
          replacements[0] ??
          null;
        if (replacement) {
          setOpenDropdownSlotId(slot.slot_id);
          setDesktopVisualQaApplied(true);
          return;
        }
      }
    }
  }, [
    allowedSpoolsForSlot,
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    loading,
    setOpenDropdownSlotId,
    printers,
    tauri,
  ]);

  useEffect(() => {
    if (
      desktopVisualQaScenario !== "printer-slot-clear" ||
      desktopVisualQaApplied ||
      loading ||
      !tauri
    ) {
      return;
    }
    for (const printer of printers) {
      const slotsWithSpools = printer.slots.filter(
        (candidate) => candidate.spool_id,
      );
      const slot =
        slotsWithSpools.find((candidate) =>
          isColorfulNonBambuSpool(findSpoolById(candidate.spool_id)),
        ) ??
        slotsWithSpools.find((candidate) =>
          isNonBambuSpool(findSpoolById(candidate.spool_id)),
        ) ??
        slotsWithSpools[0] ??
        null;
      if (slot) {
        setOpenDropdownSlotId(slot.slot_id);
        setDesktopVisualQaApplied(true);
        return;
      }
    }
  }, [
    desktopVisualQaApplied,
    desktopVisualQaScenario,
    findSpoolById,
    loading,
    setOpenDropdownSlotId,
    printers,
    tauri,
  ]);

  return (
    <div className="page-shell printers-balanced-page">
      <div className="workspace-views flex flex-wrap items-center justify-between gap-2">
        <h1 className="sr-only">{t("nav.printers", "Printers")}</h1>
        <div className="flex min-h-11 min-w-0 items-center gap-2 text-sm font-semibold">
          <Printer size={18} aria-hidden="true" className="shrink-0 text-[var(--app-theme-accent)]" />{t("printers.configuredPrinters", "Configured printers")}
          {!loading && !librarySyncError && !loadError && clientPrinterSource !== "OFFLINE" &&
            <span className="rounded-lg bg-[var(--app-theme-subtle-background)] px-2 py-1 text-xs tabular-nums">{printers.length}</span>}
        </div>
        <div className="page-subtitle max-w-2xl">
          {t(
            "printers.subtitle",
            "Track printer slot placement and printer-linked material consumption.",
          )}
        </div>
        {tauri && librarySyncReady && !librarySyncError && !loadError && clientLibraryId &&
          clientTargetGeneration != null && clientPrinterSource === "LIVE" &&
          (!clientReadOnly || (clientHostBaseUrl && clientHostWritePaired)) &&
          <PrinterUsageRecovery
            key={JSON.stringify([clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration])}
            target={{ base_url: clientReadOnly ? clientHostBaseUrl : null,
              expected_library_id: clientLibraryId, target_generation: clientTargetGeneration }}
            printers={displayedPrinters.map(row => row.printer).filter(p => bambuLiveIntegrations[p.id]?.enabled)}
            disabled={busy} changed={() => void reloadData()} />}
        <PageHeaderButton
          variant="primary"
          responsive={false}
          onClick={openAddPrinterModal}
          disabled={
            !tauri ||
            !librarySyncReady ||
            busy ||
            (clientReadOnly ? !clientHostWritePaired : false)
          }
        >
          <Plus size={16} aria-hidden="true" className="mr-2" />{t("settings.addPrinter", "Add printer")}
        </PageHeaderButton>
      </div>

      {!tauri ? (
        <FeedbackBanner tone="warning" className="mt-4">
          {t(
            "printers.desktopOnly",
            "Printer overview is available in the desktop app build.",
          )}
        </FeedbackBanner>
      ) : null}
      {error ? (
        <FeedbackBanner tone="danger" className="mt-4">
          {error}
        </FeedbackBanner>
      ) : null}
      {librarySyncError ? (
        <PageLoadErrorBanner
          message={t(
            "errors.libraryRoleLoadFailed",
            "Could not determine this device's library role. No local data or changes are available until the role is loaded.",
          )}
          onRetry={retryLibrarySyncRole}
          retryDisabled={!tauri || busy}
          retryLabel={t("common.refresh", "Refresh")}
          retrying={librarySyncResolving}
        />
      ) : loadError ? (
        <PageLoadErrorBanner
          message={loadError}
          onRetry={() => void reloadData()}
          retryDisabled={!tauri || busy || loading}
          retryLabel={t("common.refresh", "Refresh")}
          retrying={refreshing}
        />
      ) : null}
      {info ? (
        <FeedbackBanner tone="success" className="mt-4">
          {info}
        </FeedbackBanner>
      ) : null}

      {clientHostWarningVisible && !librarySyncError && !loadError ? (
        <PageDataFallbackBanner
          message={`${clientHostDeviceName ? `${clientHostDeviceName}. ` : ""}${
            clientPrinterSource === "CACHED"
              ? t(
                  "printers.clientReadOnlyCached",
                  "Host unavailable. Showing the last cached printer snapshot.",
                )
              : t(
                  "printers.clientReadOnlyOffline",
                  "Host unavailable and no cached printer snapshot is available yet.",
                )
          }${
            clientPrinterUpdatedAt
              ? ` ${t("printers.clientReadOnlyUpdated", "Updated")}: ${formatDateTime(clientPrinterUpdatedAt, locale)}.`
              : ""
          }`}
          onRetry={() => void reloadData()}
          retryDisabled={!tauri || busy || loading}
          retryLabel={t("common.refresh", "Refresh")}
          retrying={refreshing}
        />
      ) : null}

      {loading && !librarySyncError ? (
        <ContentState kind="loading" className="mt-6">{t("common.loadingPrinters", "Loading printers...")}</ContentState>
      ) : null}

      {!loading && !librarySyncError && !loadError && clientPrinterSource !== "OFFLINE" && printers.length === 0 ? (
        <ContentState kind="empty" className="mt-6">
          {t(
            "printers.noPrinters",
            "No printers configured yet. Use Add printer to create one.",
          )}
        </ContentState>
      ) : null}

      <PrinterPickerPageContext.Provider value={readPickerPage}>
        <div className="content-section space-y-4">
          {displayedPrinters.map((printer) => (
            <PrinterOverviewCard
              key={printer.printer.id}
              printer={printer}
              defaultSlotsExpanded={true}
              busy={busy}
              tauri={tauri}
              clientReadOnly={clientReadOnly}
              clientPrinterSource={clientPrinterSource}
              resolvedTheme={resolvedTheme}
              bambuLiveIntegrations={bambuLiveIntegrations}
              catalogMasters={catalogMasters}
              openDropdownSlotId={openDropdownSlotId}
              requestPickerSpools={requestPickerSpools}
              refreshObservedSlot={() => void reloadData({silent:true})} onOpenInventory={onOpenInventory}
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
        </div>
      </PrinterPickerPageContext.Provider>

      {incomingWeightPrompt ? (
        <IncomingWeightModal
          amsEstimateAvailable={liveAmsWeightAvailable}
          busy={busy}
          error={error}
          prompt={incomingWeightPrompt}
          incomingWeightValue={incomingWeightValue}
          onIncomingWeightChange={setIncomingWeightValue}
          onCancel={cancelIncomingWeightDialog}
          onAcceptAmsEstimate={() => void acceptIncomingAmsWeightEstimate()}
          onSave={() => void confirmIncomingWeightDialog()}
        />
      ) : null}

      {rfidOverridePrompt ? (
        <RfidOverrideModal
          busy={busy}
          error={error}
          locale={locale}
          prompt={rfidOverridePrompt}
          onClose={closeRfidOverrideDialog}
          onSave={() => void handleSaveOverrideRfid()}
        />
      ) : null}

      {slotCatalogOnboardingPrompt ? (
        <SlotCatalogOnboardingModal
          busy={busy}
          currentSlot={findPrinterSlotById(
            printers,
            slotCatalogOnboardingPrompt.printerId,
            slotCatalogOnboardingPrompt.slot.slot_id,
          )}
          currentLiveTray={
            findLiveTrayForSlot(
              slotCatalogOnboardingPrompt.printerId,
              slotCatalogOnboardingPrompt.slot,
            ).tray
          }
          locale={locale}
          prompt={slotCatalogOnboardingPrompt}
          onClose={closeCatalogDialog}
          recovery={catalogRecovery ? (catalogRecovery.legacy ? "legacy" : "atomic") : null}
          error={error}
          onOpenInventory={onOpenInventory}
          onBorrowedFromContactChange={(value) =>
            updateSlotCatalogOnboardingPrompt({ borrowedFromContact: value })
          }
          onBorrowedFromNameChange={(value) =>
            updateSlotCatalogOnboardingPrompt({ borrowedFromName: value })
          }
          onBorrowedInNoteChange={(value) =>
            updateSlotCatalogOnboardingPrompt({ borrowedInNote: value })
          }
          onInitialWeightChange={(value) =>
            updateSlotCatalogOnboardingPrompt({ initialWeight: value })
          }
          onLocationChange={(value) =>
            updateSlotCatalogOnboardingPrompt({ location: value })
          }
          onOwnershipTypeChange={setSlotCatalogOwnershipType}
          onSave={catalogRecovery?.legacy ? acknowledgeLegacyRegistration : handleCreateLiveBambuCatalogSpool}
        />
      ) : null}

      {showAddPrinterModal ? (
        <AddPrinterModal
          busy={busy}
          tauri={tauri}
          printerModels={printerModels}
          resolvedTheme={resolvedTheme}
          newPrinterModel={newPrinterModel}
          newPrinterName={newPrinterName}
          newAmsUnits={newAmsUnits}
          newSlotsPerUnit={newSlotsPerUnit}
          selectedModelProfile={selectedModelProfile}
          newPrinterCapacity={newPrinterCapacity}
          bambuLiveAvailable={
            selectedModelProfile.systemKind === "AMS" && !clientReadOnly
          }
          newBambuLiveEnabled={newBambuLiveEnabled}
          newBambuLiveMediaEnabled={newBambuLiveMediaEnabled}
          newBambuLiveHost={newBambuLiveHost}
          newBambuLiveAccessCode={newBambuLiveAccessCode}
          newBambuLivePrinterSerial={newBambuLivePrinterSerial}
          newBambuLiveTlsCertificateFingerprint={
            newBambuLiveTlsCertificateFingerprint
          }
          newBambuLiveTlsSpkiFingerprint={newBambuLiveTlsSpkiFingerprint}
          newBambuLiveTlsTrustAction={newBambuLiveTlsTrustAction}
          initialStep={
            desktopVisualQaScenario === "add-printer" ? "LIVE" : "PRINTER"
          }
          onClose={closeAddPrinterModal}
          onSelectPrinterModel={selectPrinterModel}
          onPrinterNameChange={setNewPrinterName}
          onAmsUnitsChange={setNewAmsUnits}
          onSlotsPerUnitChange={setNewSlotsPerUnit}
          onBambuLiveEnabledChange={setNewBambuLiveEnabled}
          onBambuLiveMediaEnabledChange={setNewBambuLiveMediaEnabled}
          onBambuLiveHostChange={changeBambuLiveHost}
          onBambuLiveAccessCodeChange={setNewBambuLiveAccessCode}
          onBambuLivePrinterSerialChange={changeBambuLivePrinterSerial}
          onBambuLiveIdentityCheck={() => void handleInspectBambuLiveIdentity()}
          onBambuLiveTlsTrustActionChange={setNewBambuLiveTlsTrustAction}
          onAddPrinter={() => void handleAddPrinter()}
        />
      ) : null}
    </div>
  );
}
