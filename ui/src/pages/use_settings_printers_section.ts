import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { Locale } from "../lib/i18n";
import { printerOrderKey } from "../lib/printer_order";
import { resolveDesktopVisualQaScenario } from "../lib/desktop_visual_qa_scenario";
import type {
  BambuLiveIntegrationEntry,
  MasterCatalogRow,
  PrinterOverviewRow,
  PrinterRow,
  TrustedLanInterfaceOption,
} from "../lib/tauri_client";
import type { NormalizedSpoolWithMasterRow } from "../lib/spool_row_normalization";
import { buildSettingsPrintersRouteProps } from "./settings_printers_route_props";
import {
  chooseSettingsPrinterEditorVisualQaPrinter,
  type SettingsPrinterMessageLabels,
} from "./settings_printer_model";
import { useSettingsBambuLiveToggleActions } from "./use_settings_bambu_live_toggle_actions";
import { useSettingsBambuLiveDiscovery } from "./use_settings_bambu_live_discovery";
import { useSettingsPrinterActions } from "./use_settings_printer_actions";
import { useSettingsPrinterSectionState } from "./use_settings_printer_section_state";

type UseSettingsPrintersSectionInput = {
  bambuLiveIntegrations: Record<string, BambuLiveIntegrationEntry["config"]>;
  busy: boolean;
  catalogRows: MasterCatalogRow[];
  loading: boolean;
  initialPrinterId?: string | null;
  locale: Locale;
  printerOverview: PrinterOverviewRow[];
  printers: PrinterRow[];
  reloadSettings: () => Promise<void>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
  settingsClientHostBaseUrl: string | null;
  settingsClientHostWritePaired: boolean;
  settingsClientLibraryId: string | null;
  settingsClientTargetGeneration: number | null;
  settingsClientReadOnly: boolean;
  settingsPrinterMessageLabels: () => SettingsPrinterMessageLabels;
  spoolRows: NormalizedSpoolWithMasterRow[];
  tauri: boolean;
  trustedLanInterfaces: TrustedLanInterfaceOption[];
};

export function useSettingsPrintersSection({
  bambuLiveIntegrations,
  busy,
  catalogRows,
  loading,
  initialPrinterId = null,
  locale,
  printerOverview,
  printers,
  reloadSettings,
  setBusy,
  setError,
  setInfo,
  settingsClientHostBaseUrl,
  settingsClientHostWritePaired,
  settingsClientLibraryId,
  settingsClientTargetGeneration,
  settingsClientReadOnly,
  settingsPrinterMessageLabels,
  spoolRows,
  tauri,
  trustedLanInterfaces,
}: UseSettingsPrintersSectionInput) {
  const printerEditorDiscardAppliedRef = useRef(false);
  const initialPrinterEditAppliedRef = useRef<string | null>(null);
  const {
    acceptRecoveredBambuLiveHost,
    cancelPrinterEdit,
    confirmDeletePrinterId,
    diagnosticCaptureActiveByPrinterId,
    diagnosticCaptureByPrinterId,
    diagnosticChartFieldByPrinterId,
    diagnosticFilterByPrinterId,
    diagnosticSortByPrinterId,
    editAmsUnits,
    editBambuLiveAccessCode,
    editBambuLiveAccessCodeAction,
    editBambuLiveAccessCodeConfigured,
    editBambuLiveEnabled,
    baselineMediaEnabled,
    editBambuLiveMediaEnabled,
    editBambuLiveHost,
    editBambuLivePrinterSerial,
    editBambuLiveTlsCertificateFingerprint,
    editBambuLiveTlsSpkiFingerprint,
    editBambuLiveTlsTrustAction,
    editBambuLiveTlsTrustState,
    editModelProfile,
    editPrinterDirty,
    editPrinterId,
    editPrinterModel,
    editPrinterName,
    editSlotsPerUnit,
    ensureDiagnosticSession,
    expandedBambuDetailsPrinterId,
    printerSlotsByPrinterId,
    setConfirmDeletePrinterId,
    setDiagnosticChartFieldByPrinterId,
    setDiagnosticFilterByPrinterId,
    setDiagnosticSortByPrinterId,
    setEditAmsUnits,
    setEditBambuLiveAccessCode,
    setEditBambuLiveAccessCodeAction,
    setEditBambuLiveEnabled,
    setEditBambuLiveMediaEnabled,
    setEditBambuLiveHost,
    setEditBambuLivePrinterSerial,
    setEditBambuLiveTlsCertificateFingerprint,
    setEditBambuLiveTlsSpkiFingerprint,
    setEditBambuLiveTlsTrustAction,
    setEditBambuLiveTlsTrustState,
    setEditPrinterModel,
    setEditPrinterName,
    setEditSlotsPerUnit,
    setExpandedBambuDetailsPrinterId,
    sortedPrinters,
    startPrinterEdit,
    toggleBambuLiveCapture,
  } = useSettingsPrinterSectionState({
    bambuLiveIntegrations,
    locale,
    printerOverview,
    printers,
  });
  const {
    bambuDiscoveryCandidates,
    bambuDiscoveryHasScanned,
    bambuDiscoveryInterfaceAddress,
    bambuDiscoveryScanning,
    handleBambuDiscoveryInterfaceAddressChange,
    handleFindBambuPrinters,
    handleRecoverBambuLiveAddress,
    handleUseDiscoveredBambuPrinter,
  } = useSettingsBambuLiveDiscovery({
    acceptRecoveredBambuLiveHost,
    busy,
    editBambuLiveHost,
    editBambuLivePrinterSerial,
    editBambuLiveTlsCertificateFingerprint,
    editBambuLiveTlsSpkiFingerprint,
    editBambuLiveTlsTrustState,
    editPrinterDirty,
    editPrinterId,
    interfaces: trustedLanInterfaces,
    settingsClientLibraryId,
    settingsClientTargetGeneration,
    reloadSettings,
    setBusy,
    setEditBambuLiveHost,
    setEditBambuLivePrinterSerial,
    setEditBambuLiveTlsCertificateFingerprint,
    setEditBambuLiveTlsSpkiFingerprint,
    setEditBambuLiveTlsTrustAction,
    setEditBambuLiveTlsTrustState,
    setError,
    setInfo,
    settingsClientReadOnly,
    tauri,
  });
  const visualQaScenario = resolveDesktopVisualQaScenario();
  const isDiagnosticsVisualQaScenario =
    visualQaScenario === "settings-printer-diagnostics" ||
    visualQaScenario === "settings-printer-diagnostics-fields" ||
    visualQaScenario === "settings-printer-diagnostics-paused";
  const isPrinterEditorVisualQaScenario =
    visualQaScenario === "settings-printer-editor" ||
    visualQaScenario === "settings-printer-editor-dirty" ||
    visualQaScenario === "settings-printer-editor-discard";
  const isDirtyPrinterEditorVisualQaScenario =
    visualQaScenario === "settings-printer-editor-dirty" ||
    visualQaScenario === "settings-printer-editor-discard";

  useEffect(() => {
    if (
      !isPrinterEditorVisualQaScenario ||
      visualQaScenario === "settings-printer-editor-discard" ||
      !editPrinterId
    ) {
      return;
    }

    const timeoutIds: number[] = [];
    const revealEditorState = () => {
      const dirtyScenario = visualQaScenario === "settings-printer-editor-dirty";
      const selector = dirtyScenario
        ? "[data-desktop-visual-qa-target='settings-printer-editor-actions']"
        : "[data-desktop-visual-qa-target='settings-printer-editor']";
      document.querySelector(selector)?.scrollIntoView({
        behavior: "auto",
        block: dirtyScenario ? "end" : "center",
      });
    };
    const scheduleReveal = () => {
      for (const delay of [150, 450, 900]) {
        timeoutIds.push(window.setTimeout(revealEditorState, delay));
      }
    };

    scheduleReveal();
    window.addEventListener("resize", scheduleReveal);
    return () => {
      for (const timeoutId of timeoutIds) {
        window.clearTimeout(timeoutId);
      }
      window.removeEventListener("resize", scheduleReveal);
    };
  }, [editPrinterId, isPrinterEditorVisualQaScenario, visualQaScenario]);

  useEffect(() => {
    if (
      visualQaScenario !== "settings-printer-editor-discard" ||
      !editPrinterId ||
      !editPrinterDirty
    ) {
      return;
    }

    const timeoutIds: number[] = [];
    const revealDiscardConfirmation = () => {
      const confirmation = document.querySelector(
        "[data-desktop-visual-qa-target='settings-printer-discard-confirmation']",
      );
      if (confirmation) {
        printerEditorDiscardAppliedRef.current = true;
        confirmation.scrollIntoView({ behavior: "auto", block: "center" });
        return;
      }

      const cancelButton = document.querySelector<HTMLButtonElement>(
        "[data-desktop-visual-qa-action='settings-printer-cancel']",
      );
      if (!cancelButton || cancelButton.disabled) {
        return;
      }
      cancelButton.click();
    };
    const scheduleReveal = () => {
      for (const delay of [150, 450, 900, 1_400]) {
        timeoutIds.push(window.setTimeout(revealDiscardConfirmation, delay));
      }
    };

    scheduleReveal();
    window.addEventListener("resize", scheduleReveal);
    return () => {
      for (const timeoutId of timeoutIds) {
        window.clearTimeout(timeoutId);
      }
      window.removeEventListener("resize", scheduleReveal);
    };
  }, [busy, editPrinterDirty, editPrinterId, visualQaScenario]);

  useEffect(() => {
    if (!isDiagnosticsVisualQaScenario) {
      return;
    }
    const livePrinter = sortedPrinters.find(
      (printer) => bambuLiveIntegrations[printer.id]?.enabled,
    );
    if (!livePrinter) {
      return;
    }

    if (expandedBambuDetailsPrinterId !== livePrinter.id) {
      ensureDiagnosticSession(livePrinter.id);
      setExpandedBambuDetailsPrinterId(livePrinter.id);
      return;
    }

    if (
      !diagnosticCaptureByPrinterId[livePrinter.id] ||
      diagnosticCaptureActiveByPrinterId[livePrinter.id] == null
    ) {
      ensureDiagnosticSession(livePrinter.id);
      return;
    }

    if (visualQaScenario === "settings-printer-diagnostics-fields") {
      setDiagnosticSortByPrinterId((current) => {
        if (current[livePrinter.id] === "change_count") {
          return current;
        }
        return { ...current, [livePrinter.id]: "change_count" };
      });
      setDiagnosticFilterByPrinterId((current) => {
        if (current[livePrinter.id] === "all") {
          return current;
        }
        return { ...current, [livePrinter.id]: "all" };
      });
    }

    if (
      visualQaScenario === "settings-printer-diagnostics-paused" &&
      diagnosticCaptureActiveByPrinterId[livePrinter.id] === true
    ) {
      toggleBambuLiveCapture(livePrinter.id, true);
    }
  }, [
    bambuLiveIntegrations,
    diagnosticCaptureActiveByPrinterId,
    diagnosticCaptureByPrinterId,
    ensureDiagnosticSession,
    expandedBambuDetailsPrinterId,
    isDiagnosticsVisualQaScenario,
    setDiagnosticFilterByPrinterId,
    setDiagnosticSortByPrinterId,
    setExpandedBambuDetailsPrinterId,
    sortedPrinters,
    toggleBambuLiveCapture,
    visualQaScenario,
  ]);

  useEffect(() => {
    if (visualQaScenario !== "settings-printer-diagnostics-fields") {
      return;
    }
    if (!expandedBambuDetailsPrinterId) {
      return;
    }
    const capturedFieldCount =
      diagnosticCaptureByPrinterId[expandedBambuDetailsPrinterId]?.fields.length ?? 0;
    if (capturedFieldCount === 0) {
      return;
    }

    let frame: number | null = null;
    let timers: number[] = [];
    const revealCapturedFields = () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
      }
      frame = window.requestAnimationFrame(() => {
        document
          .querySelector("[data-desktop-visual-qa-target='bambu-live-captured-fields']")
          ?.scrollIntoView({ behavior: "auto", block: "start" });
      });
    };
    const scheduleReveal = () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers = [150, 450, 900].map((delay) =>
        window.setTimeout(revealCapturedFields, delay),
      );
      revealCapturedFields();
    };

    scheduleReveal();
    window.addEventListener("resize", scheduleReveal);
    return () => {
      window.removeEventListener("resize", scheduleReveal);
      timers.forEach((timer) => window.clearTimeout(timer));
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [diagnosticCaptureByPrinterId, expandedBambuDetailsPrinterId, visualQaScenario]);

  const { handleToggleBambuLiveCapture, handleToggleBambuLiveDetails } =
    useSettingsBambuLiveToggleActions({
      ensureDiagnosticSession,
      setExpandedBambuDetailsPrinterId,
      toggleBambuLiveCapture,
    });

  const {
    handleCancelEditPrinter,
    handleDeletePrinter,
    handleInspectBambuLiveTlsIdentity,
    handleSavePrinterReconfigure,
    handleStartEditPrinter,
  } = useSettingsPrinterActions({
    bambuLiveIntegrations,
    busy,
    cancelPrinterEdit,
    confirmDeletePrinterId,
    editAmsUnits,
    editBambuLiveAccessCode,
    editBambuLiveAccessCodeAction,
    editBambuLiveAccessCodeConfigured,
    editBambuLiveEnabled,
    baselineMediaEnabled,
    editBambuLiveMediaEnabled,
    editBambuLiveHost,
    editBambuLivePrinterSerial,
    editBambuLiveTlsCertificateFingerprint,
    editBambuLiveTlsSpkiFingerprint,
    editBambuLiveTlsTrustAction,
    editBambuLiveTlsTrustState,
    editPrinterId,
    editPrinterDirty,
    editPrinterModel,
    editPrinterName,
    editSlotsPerUnit,
    printerOverview,
    printers,
    reloadSettings,
    setBusy,
    setConfirmDeletePrinterId,
    setError,
    setInfo,
    setEditBambuLiveTlsCertificateFingerprint,
    setEditBambuLiveTlsSpkiFingerprint,
    setEditBambuLiveTlsTrustAction,
    setEditBambuLiveTlsTrustState,
    settingsClientHostBaseUrl,
    settingsClientHostWritePaired,
    settingsClientLibraryId,
    settingsClientTargetGeneration,
    settingsClientReadOnly,
    settingsPrinterMessageLabels,
    startPrinterEdit,
    tauri,
  });

  useEffect(() => {
    if (!isPrinterEditorVisualQaScenario || loading) {
      return;
    }
    const editorPrinter = chooseSettingsPrinterEditorVisualQaPrinter(
      sortedPrinters,
      bambuLiveIntegrations,
    );
    if (!editorPrinter) {
      return;
    }

    if (expandedBambuDetailsPrinterId !== null) {
      setExpandedBambuDetailsPrinterId(null);
    }
    if (editPrinterId !== editorPrinter.id) {
      handleStartEditPrinter(editorPrinter);
      return;
    }
    if (isDirtyPrinterEditorVisualQaScenario) {
      const dirtyPrinterName = `${editorPrinter.name} (draft)`;
      if (editPrinterName !== dirtyPrinterName) {
        setEditPrinterName(dirtyPrinterName);
      }
    }
  }, [
    bambuLiveIntegrations,
    editPrinterId,
    editPrinterName,
    expandedBambuDetailsPrinterId,
    isDirtyPrinterEditorVisualQaScenario,
    isPrinterEditorVisualQaScenario,
    loading,
    printerOverview,
    setEditPrinterName,
    setExpandedBambuDetailsPrinterId,
    sortedPrinters,
    handleStartEditPrinter,
    visualQaScenario,
  ]);

  useEffect(() => {
    if (
      !initialPrinterId ||
      loading ||
      initialPrinterEditAppliedRef.current === initialPrinterId
    ) {
      return;
    }
    const printer = sortedPrinters.find((candidate) => candidate.id === initialPrinterId);
    if (!printer) {
      return;
    }

    initialPrinterEditAppliedRef.current = initialPrinterId;
    setExpandedBambuDetailsPrinterId(null);
    handleStartEditPrinter(printer);
  }, [
    handleStartEditPrinter,
    initialPrinterId,
    loading,
    setExpandedBambuDetailsPrinterId,
    sortedPrinters,
  ]);

  useEffect(() => {
    if (!initialPrinterId || editPrinterId !== initialPrinterId) {
      return;
    }
    const timeoutIds = [150, 450, 900].map((delay) =>
      window.setTimeout(() => {
        document
          .querySelector("[data-desktop-visual-qa-target='settings-printer-editor']")
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, delay),
    );
    return () => timeoutIds.forEach((timeoutId) => window.clearTimeout(timeoutId));
  }, [editPrinterId, initialPrinterId]);

  const settingsPrintersRouteProps = buildSettingsPrintersRouteProps({
    orderKey: printerOrderKey({
      clientReadOnly: settingsClientReadOnly,
      clientHostBaseUrl: settingsClientHostBaseUrl,
      clientLibraryId: settingsClientLibraryId,
      clientTargetGeneration: settingsClientTargetGeneration,
    }),
    bambuLiveIntegrations,
    busy,
    catalogRows,
    confirmDeletePrinterId,
    diagnosticCaptureActiveByPrinterId,
    diagnosticCaptureByPrinterId,
    diagnosticChartFieldByPrinterId,
    diagnosticFilterByPrinterId,
    diagnosticSortByPrinterId,
    editAmsUnits,
    editBambuLiveAccessCode,
    editBambuLiveAccessCodeAction,
    editBambuLiveAccessCodeConfigured,
    editBambuLiveEnabled,
    editBambuLiveMediaEnabled,
    editBambuLiveHost,
    editBambuLivePrinterSerial,
    editBambuLiveTlsCertificateFingerprint,
    editBambuLiveTlsSpkiFingerprint,
    editBambuLiveTlsTrustAction,
    editBambuLiveTlsTrustState,
    bambuDiscoveryCandidates,
    bambuDiscoveryHasScanned,
    bambuDiscoveryInterfaceAddress,
    bambuDiscoveryScanning,
    editModelProfile,
    editPrinterDirty,
    editPrinterId,
    editPrinterModel,
    editPrinterName,
    editSlotsPerUnit,
    expandedBambuDetailsPrinterId,
    loading,
    printerSlotsByPrinterId,
    printers,
    settingsClientReadOnly,
    sortedPrinters,
    spoolRows,
    tauri,
    trustedLanInterfaces,
    onBambuLiveAccessCodeChange: setEditBambuLiveAccessCode,
    onBambuLiveAccessCodeActionChange: setEditBambuLiveAccessCodeAction,
    onBambuLiveEnabledChange: setEditBambuLiveEnabled,
    onBambuLiveMediaEnabledChange: setEditBambuLiveMediaEnabled,
    onBambuLiveHostChange: (value) => {
      setEditBambuLiveHost(value);
      setEditBambuLiveTlsCertificateFingerprint(null);
      setEditBambuLiveTlsSpkiFingerprint(null);
      setEditBambuLiveTlsTrustAction("KEEP");
      setEditBambuLiveTlsTrustState("UNPAIRED");
    },
    onBambuLiveIdentityCheck: handleInspectBambuLiveTlsIdentity,
    onBambuLivePrinterSerialChange: (value) => {
      setEditBambuLivePrinterSerial(value);
      setEditBambuLiveTlsCertificateFingerprint(null);
      setEditBambuLiveTlsSpkiFingerprint(null);
      setEditBambuLiveTlsTrustAction("KEEP");
      setEditBambuLiveTlsTrustState("UNPAIRED");
    },
    onBambuLiveTlsTrustActionChange: setEditBambuLiveTlsTrustAction,
    onBambuDiscoveryInterfaceAddressChange:
      handleBambuDiscoveryInterfaceAddressChange,
    onFindBambuPrinters: handleFindBambuPrinters,
    onRecoverBambuLiveAddress: handleRecoverBambuLiveAddress,
    onUseDiscoveredBambuPrinter: handleUseDiscoveredBambuPrinter,
    onCancelEditPrinter: handleCancelEditPrinter,
    onCopyError: setError,
    onCopySuccess: setInfo,
    onDeletePrinter: handleDeletePrinter,
    onDiagnosticChartFieldChange: setDiagnosticChartFieldByPrinterId,
    onDiagnosticFilterChange: setDiagnosticFilterByPrinterId,
    onDiagnosticSortChange: setDiagnosticSortByPrinterId,
    onEditAmsUnitsChange: setEditAmsUnits,
    onEditPrinterModelChange: setEditPrinterModel,
    onEditPrinterNameChange: setEditPrinterName,
    onEditSlotsPerUnitChange: setEditSlotsPerUnit,
    onSavePrinterReconfigure: handleSavePrinterReconfigure,
    onStartEditPrinter: handleStartEditPrinter,
    onToggleBambuLiveCapture: handleToggleBambuLiveCapture,
    onToggleBambuLiveDetails: handleToggleBambuLiveDetails,
  });

  return { settingsPrintersRouteProps };
}
