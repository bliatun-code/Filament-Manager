import { ContentState } from "../components/feedback_content";
import { clientPairingActionHint } from "../lib/error_text";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { InventoryPageWorkspace } from "../components/inventory_page_workspace";
import { InventoryLinkedLocationView } from "../components/inventory_linked_location_view";
import { InventoryLocationDatalist } from "../components/inventory_location_datalist";
import type { InventoryWorkspaceView } from "../components/inventory_workspace_navigation";
import { InventoryRfidCaptureModal } from "../components/inventory_rfid_capture_modal";
import { InventoryLabelSheetModal } from "../components/inventory_label_sheet_modal";

import type { LoanWorkspaceCounts } from "../lib/tauri_loan_client";
import type { InventoryNavigationIntent } from "../lib/app_navigation_model";
import { useInventoryMarkEmptyAction } from "../lib/use_inventory_mark_empty_action";
import { useInventoryPaletteExport } from "../lib/use_inventory_palette_export";
import { useI18n } from "../lib/i18n";
import { resolveDesktopVisualQaScenario } from "../lib/desktop_visual_qa_scenario";
import {
  isInventorySpoolLoanedOut,
  hasInventorySpoolLoan,
  isInventorySpoolLoanTrackingCandidate,
} from "../lib/inventory_list_model";
import { isOutboundLoanDirection } from "../lib/inventory_domain";
import {
  selectableInventoryLocations,
  type InventoryLocationMutationContext,
} from "../lib/inventory_location_data_source";
import { useInventoryLocationActions } from "../lib/use_inventory_location_actions";
import type { RfidCaptureField } from "../lib/inventory_rfid_capture";
import {
  buildInventoryDetailVisualFixture,
  isInventoryDetailVisualFixtureEnabled,
} from "../lib/inventory_visual_fixture";
import { useResolvedTheme } from "../lib/theme_mode";
import { useWishlistQueue } from "../lib/use_wishlist_queue";
import { useInventoryAddWorkflow } from "../lib/use_inventory_add_workflow";
import { useInventoryBulkActions } from "../lib/use_inventory_bulk_actions";
import { useInventoryDesktopVisualQa } from "../lib/use_inventory_desktop_visual_qa";
import { useInventoryDetailVisualFixture } from "../lib/use_inventory_detail_visual_fixture";
import { useInventoryFeedbackTimeout } from "../lib/use_inventory_feedback_timeout";
import { useInventoryFilters } from "../lib/use_inventory_filters";
import { useInventoryHistoryFormatters } from "../lib/use_inventory_history_formatters";
import { useInventoryLinkedLocation } from "../lib/use_inventory_linked_location";
import { useInventoryLoanTrackingModal } from "../lib/use_inventory_loan_tracking_modal";
import { useInventoryLabelSheetAction } from "../lib/use_inventory_label_sheet_action";
import { useInventoryLoadSpoolAction } from "../lib/use_inventory_load_spool_action";
import { useInventoryNavigationIntent, type ReviewedPurchase } from "../lib/use_inventory_navigation_intent";
import type { ClientSnapshotSource } from "../lib/page_refresh_state";
import { useInventoryPageData, type InventoryReloadReporter } from "../lib/use_inventory_page_data";
import { useInventoryPrinterSlots } from "../lib/use_inventory_printer_slots";
import { useInventoryRfidCaptureRefresh } from "../lib/use_inventory_rfid_capture_refresh";
import { useInventoryRfidCaptureViewModel } from "../lib/use_inventory_rfid_capture_view_model";
import { useInventoryRollModalEscape } from "../lib/use_inventory_roll_modal_escape";
import { useInventorySelectedSpool } from "../lib/use_inventory_selected_spool";
import { useInventorySelectedSpoolDetailState } from "../lib/use_inventory_selected_spool_detail_state";
import { useInventorySelectedSpoolViewModel } from "../lib/use_inventory_selected_spool_view_model";
import { useInventoryWeightAction } from "../lib/use_inventory_weight_action";
import { useInventoryStockPage } from "../lib/use_inventory_stock_page";
import { useInventoryStatusActions } from "../lib/use_inventory_status_actions";
import { useInventoryRemovalActions } from "../lib/use_inventory_removal_actions";
import { useInventorySpoolDetailActions } from "../lib/use_inventory_spool_detail_actions";
import { useInventorySpoolDetailUtilityActions } from "../lib/use_inventory_spool_detail_utility_actions";
import { useInventorySpoolQrArtifacts } from "../lib/use_inventory_spool_qr_artifacts";
import { useInventorySpoolSelection } from "../lib/use_inventory_spool_selection";
import { useInventoryWriteGuards } from "../lib/use_inventory_write_guards";
import { useDefaultPurchaseCurrency } from "../lib/use_default_purchase_currency";
import {
  useInventoryUnsavedChangesGuard,
  type InventoryNavigationGuard,
} from "../lib/use_inventory_unsaved_changes_guard";
import { isTauri } from "../lib/tauri_client";

const LoanOutModal = lazy(() => import("../components/loan_out_modal").then(module => ({ default: module.LoanOutModal })));

const InventoryColorMap = lazy(() => import("../components/inventory_color_map"));
const LoansPage = lazy(() => import("./loans"));
const InventoryLoadSpoolModal = lazy(() =>
  import("../components/inventory_load_spool_modal").then(module => ({ default: module.InventoryLoadSpoolModal })),
);

const InventorySpoolDetailModal = lazy(() =>
  import("../components/inventory_spool_detail_modal").then((module) => ({
    default: module.InventorySpoolDetailModal,
  })),
);

type InventoryPageProps = {
  onOpenPrinters?: () => void;
  initialWorkspaceView?: InventoryWorkspaceView;
  navigationIntent?: InventoryNavigationIntent;
  onConsumeNavigationIntent?: () => void;
  onNavigationGuardChange?: (guard: InventoryNavigationGuard | null) => void;
};

function hasCount(source: ClientSnapshotSource): boolean {
  return source === "LIVE" || source === "CACHED";
}

export default function InventoryPage({
  onOpenPrinters,
  initialWorkspaceView = "STOCK",
  navigationIntent = null,
  onConsumeNavigationIntent,
  onNavigationGuardChange,
}: InventoryPageProps) {
  const { t, locale } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const tauri = isTauri();
  const detailVisualFixture = useMemo(
    () => (isInventoryDetailVisualFixtureEnabled() ? buildInventoryDetailVisualFixture() : null),
    [],
  );
  const desktopVisualQaScenario = useMemo(() => resolveDesktopVisualQaScenario(), []);
  const [error, setError] = useState<string | null>(null);
  const [activeWorkspaceView, setActiveWorkspaceView] =
    useState<InventoryWorkspaceView>(initialWorkspaceView);
  const [reviewedPurchase, setReviewedPurchase] =
    useState<ReviewedPurchase | null>(null);
  const pendingLoanNavigation = navigationIntent?.kind === "LOANS";
  const loansOnly = activeWorkspaceView === "LOANS";
  const [loanCounts, setLoanCounts] = useState<LoanWorkspaceCounts | null>(null);
  const locationsOnly = activeWorkspaceView === "LOCATIONS";
  const purchasesOnly = activeWorkspaceView === "PURCHASES";
  const purchaseQueue = useWishlistQueue(purchasesOnly);
  const [rfidCaptureFieldsBySlotId, setRfidCaptureFieldsBySlotId] = useState<
    Record<string, RfidCaptureField[]>
  >({});
  const {
    activeLoans,
    bambuLiveIntegrations,
    clientHostBaseUrl,
    clientHostDeviceName,
    clientHostWritePaired,
    clientInventoryPartial,
    clientInventorySource,
    clientInventoryUpdatedAt,
    clientLibraryId,
    clientReadOnly,
    clientTargetGeneration,
    domainSources,
    invalidateInventoryDataRequests,
    cardPage,
    completeDataLoad,
    detailUnavailable,
    historyLoading,
    historyRows,
    librarySyncReady,
    libraryStatus,
    infoMessage,
    setInfoMessage,
    librarySyncResolving,
    loadError,
    loading,
    locations,
    locationCounts,
    locationsUpdatedAt,
    locationsLoading,
    locationMutationsSupported,
    locationSource,
    printerOverview,
    refreshInventoryData,
    refreshing,
    reloadActiveLoans,
    reloadLocations,
    reloadPrinterOverview,
    retryLibrarySyncRole,
    reloadSpoolDetail,
    reloadSpools,
    reloadWishlist,
    setBambuLiveIntegrations,
    setHistoryLoading,
    setHistoryRows,
    setPrinterOverview,
    setSpools,
    setUsageLoading,
    setUsagePoints,
    spools,
    usageLoading,
    usagePoints,
    purchaseCount,
    queuePage,
    wishlistItems,
    wishlistLoading,
  } = useInventoryPageData({
    setPurchaseSearchText: purchaseQueue.setWishlistQueueQuery,
    queueQuery: purchasesOnly ? purchaseQueue.query : undefined,
    purchaseIntent: purchasesOnly ? reviewedPurchase : null,
    setRfidCaptureFieldsBySlotId,
    tauriAvailable: tauri,
    t,
  });
  useEffect(() => invalidateInventoryDataRequests, [activeWorkspaceView, invalidateInventoryDataRequests]);
  const compactCounts = loansOnly ? loanCounts : locationCounts;
  const compactBadges = loansOnly || locationsOnly;
  const defaultPurchaseCurrency = useDefaultPurchaseCurrency({
    clientHostBaseUrl,
    clientLibraryId,
    clientReadOnly,
    clientTargetGeneration,
    tauriAvailable: tauri && librarySyncReady && !loansOnly && !locationsOnly && !pendingLoanNavigation,
  });
  const {
    activeFilterCount,
    otherFilterCount,
    advancedFiltersOpen,
    clearLocationFilter,
    filteredSpools,
    groupedSpools,
    inventorySort,
    inventoryView,
    locationFilter,
    lowStockOnly,
    materialFilter,
    materialOptions,
    ownershipFilter,
    resetFilters,
    search,
    setAdvancedFiltersOpen,
    setInventorySort,
    setInventoryView,
    setLowStockOnly,
    setMaterialFilter,
    setOwnershipFilter,
    setSearch,
    setStatusFilter,
    setVendorFilter,
    showLowStockList,
    showLocationSpools,
    statusFilter,
    vendorFilter,
    vendorOptions,
    visibleInventoryCount,
  } = useInventoryFilters(spools, {
    alreadySorted: cardPage != null,
    deterministicPagePreferences: Boolean(desktopVisualQaScenario || detailVisualFixture),
  });
  const {
    closeRfidCaptureModal,
    closeRollModal,
    openRfidCaptureModal,
    openRollModal,
    selectedSpoolId,
    setSelectedSpoolId,
    setShowRfidCaptureModal,
    setShowRollModal,
    showRfidCaptureModal,
    showRollModal,
  } = useInventorySpoolSelection();
  const [manageBusy, setManageBusy] = useState(false);
  const paletteExportReady = tauri && librarySyncReady && activeWorkspaceView === "STOCK";
  const { exporting: exportingPalettes, exportPalettes } = useInventoryPaletteExport({
    ready: paletteExportReady, clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
    setError, setInfoMessage, t,
  });
  const [recentlyAddedSpoolId, setRecentlyAddedSpoolId] = useState<string | null>(null);
  const [selectedRfidCaptureSlotId, setSelectedRfidCaptureSlotId] = useState<string | null>(null);
  const [rfidCaptureError, setRfidCaptureError] = useState<string | null>(null);
  const [rfidCaptureLoading, setRfidCaptureLoading] = useState(false);

  const locationMutationContext = useMemo<InventoryLocationMutationContext>(() => ({
    clientHostBaseUrl, clientHostWritePaired, clientLibraryId, clientReadOnly, clientTargetGeneration,
    mutationsSupported: locationMutationsSupported,
  }), [clientHostBaseUrl, clientHostWritePaired, clientLibraryId, clientReadOnly,
    clientTargetGeneration, locationMutationsSupported]);
  const refreshLocations = useCallback((report?: InventoryReloadReporter) =>
    reloadLocations(undefined, report), [reloadLocations]);
  const { authorityKey: locationAuthorityKey, locationError, locationInfo,
    createLocation, renameLocation, archiveLocation, restoreLocation, deleteLocation, mergeLocations,
  } = useInventoryLocationActions({
    active: locationsOnly, ready: librarySyncReady,
    loading: locationsLoading, source: locationSource, context: locationMutationContext,
    tauri, manageBusy, setManageBusy, setError, setInfoMessage, refreshLocations, reloadSpools, t,
  });

  const openStock = useCallback(() => setActiveWorkspaceView("STOCK"), []);
  const {
    closeLinkedLocation, linkedLocation, openLinkedLocationInStock, openLinkedLocationSpools, pendingLocationStockRef,
  } = useInventoryLinkedLocation({
    active: locationsOnly, authorityKey: locationAuthorityKey, librarySyncReady,
    clientHostBaseUrl, clientLibraryId, clientReadOnly, clientTargetGeneration,
    clearLocationFilter, openStock, setSearch, showLocationSpools,
  });

  const openPurchaseQueue = useCallback(() => {
    setActiveWorkspaceView("PURCHASES");
  }, []);

  const { canUseClientHostWrite, ensureLocalWriteAllowed } = useInventoryWriteGuards({
    clientHostBaseUrl,
    clientHostWritePaired,
    clientLibraryId,
    clientReadOnly,
    setError,
    setInfoMessage,
    t,
  });

  const {
    addModalActive,
    modalProps: addModalProps,
    openAddModal,
    purchaseQueueProps,
    reloadCatalog,
    resetPurchaseQueue,
    setMasters,
    switchToManageMode,
  } = useInventoryAddWorkflow({
    libraryMode: libraryStatus?.mode ?? null,
    purchaseQueue,
    queuePage,
    canUseClientHostWrite,
    clientHostBaseUrl,
    clientLibraryId,
    clientReadOnly,
    clientTargetGeneration,
    defaultPurchaseCurrency,
    ensureLocalWriteAllowed,
    error,
    infoMessage,
    librarySyncReady,
    onOpenCreatedSpool: (spoolId) => {
      if (!spools.some((spool) => spool.id === spoolId)) {
        setError(t("inventory.error.loadInventory", "Failed to load inventory."));
        void reloadSpools();
        return false;
      }
      setActiveWorkspaceView("STOCK");
      openRollModal(spoolId);
      return true;
    },
    onOpenPurchaseQueue: openPurchaseQueue,
    purchaseActionsDisabled:
      !librarySyncReady || (clientReadOnly ? !clientHostWritePaired : false),
    reloadSpools,
    reloadWishlist,
    resolvedTheme,
    setError,
    setInfoMessage,
    setRecentlyAddedSpoolId,
    setSelectedSpoolId,
    tauriAvailable: tauri,
    t,
    wishlistItems,
    wishlistLoading: wishlistLoading || (tauri && purchasesOnly && domainSources.wishlist === "UNRESOLVED" && !loadError),
  });
  const { onBambuBatchInputChange, onCatalogQueryChange, onCreateModeChange } = addModalProps;
  const inventoryAddModalProps = {
    ...addModalProps,
    autoOpenBambuBatch: desktopVisualQaScenario === "bambu-batch-add",
  };

  const {
    cardTotals, clearStockAction, colorMapOpen, readyStockAction, retryInventoryPageLoad,
    runWithFullStock, setColorMapOpen, waitingForAllRows,
  } = useInventoryStockPage({
    activeWorkspaceView, authorityKey: locationAuthorityKey, cardPage, clientReadOnly,
    filters: { advancedFiltersOpen, inventorySort, inventoryView, locationId: locationFilter?.id, lowStockOnly,
      materialFilter, otherFilterCount, ownershipFilter, statusFilter, vendorFilter },
    fullStockNeeded: Boolean(navigationIntent || showRollModal || recentlyAddedSpoolId || detailVisualFixture),
    librarySyncReady, loading, navigationKind: navigationIntent?.kind ?? null, openRollModal, pendingLocationStockRef,
    refreshInventoryData, refreshing, reloadSpools, retryLibrarySyncRole, search,
    selectedSpoolId: showRollModal ? selectedSpoolId : null, setError, tauriAvailable: tauri, t,
  });

  useInventoryNavigationIntent({
    activeWorkspaceView, clientHostBaseUrl, clientHostWritePaired, clientLibraryId, clientReadOnly, clientTargetGeneration,
    libraryStatus, librarySyncReady, librarySyncResolving, loadError, loading, navigationIntent,
    onConsumeNavigationIntent, openAddModal, openPurchaseQueue, openRollModal, refreshing, resetFilters,
    resetPurchaseQueue, setActiveWorkspaceView, setError, setInfoMessage, setReviewedPurchase, setSearch,
    showLowStockList, spools, stockIsPaged: cardPage != null, t,
  });

  useInventoryDetailVisualFixture({
    completeDataLoad,
    detailVisualFixture,
    resetFilters,
    setBambuLiveIntegrations,
    setError,
    setHistoryLoading,
    setHistoryRows,
    setInfoMessage,
    setMasters,
    setPrinterOverview,
    setRfidCaptureFieldsBySlotId,
    setSelectedRfidCaptureSlotId,
    setSelectedSpoolId,
    setShowRollModal,
    setSpools,
    setUsageLoading,
    setUsagePoints,
    switchToManageMode,
    t,
  });

  useInventoryFeedbackTimeout({
    infoMessage,
    setInfoMessage,
    setRecentlyAddedSpoolId,
  });

  const activeLoanSpoolIds = useMemo(
    () => new Set(activeLoans.map((loan) => loan.loan.spool_id)),
    [activeLoans],
  );
  const selectedSpool = useInventorySelectedSpool(spools, selectedSpoolId);

  const {
    commonDetailsDirty,
    editMasterColorName,
    editMasterFilamentName,
    editMasterHexColor,
    editMasterMaterial,
    editMasterVendor,
    markCommonDetailsSaved,
    markMasterMetadataSaved,
    masterEditUnlocked,
    masterMetadataDirty,
    resetDetailDrafts,
    selectedSpoolLocationDraft,
    selectedSpoolOwnerContactDraft,
    selectedSpoolOwnerNameDraft,
    selectedSpoolOwnershipDraft,
    selectedSpoolOwnershipNoteDraft,
    selectedSpoolPurchasePriceBatchLockedDraft,
    selectedSpoolPurchaseMetadataDraft,
    selectedSpoolPurchaseMetadataErrors,
    selectedSpoolTareDraft,
    setEditMasterColorName,
    setEditMasterFilamentName,
    setEditMasterHexColor,
    setEditMasterMaterial,
    setEditMasterVendor,
    setMasterEditUnlocked,
    setSelectedSpoolLocationDraft,
    setSelectedSpoolOwnerContactDraft,
    setSelectedSpoolOwnerNameDraft,
    setSelectedSpoolOwnershipDraft,
    setSelectedSpoolOwnershipNoteDraft,
    setSelectedSpoolPurchasePriceBatchLockedDraft,
    setSelectedSpoolPurchaseMetadataDraft,
    setSelectedSpoolPurchaseMetadataErrors,
    setSelectedSpoolTareDraft,
    setShowRfidCapturedFields,
    setShowRollHistory,
    showRfidCapturedFields,
    showRollHistory,
  } = useInventorySelectedSpoolDetailState({
    closeRfidCaptureModal,
    closeRollModal,
    detailVisualFixture,
    reloadSpoolDetail,
    selectedSpool,
    setHistoryRows,
    setRfidCaptureFieldsBySlotId,
    setRfidCaptureError,
    setRfidCaptureLoading,
    setSelectedRfidCaptureSlotId,
    setShowRfidCaptureModal,
    setShowRollModal,
    setUsagePoints,
  });

  const clearSelectedSpoolDetail = useCallback(() => {
    setSelectedSpoolId(null);
    setHistoryRows([]);
    setUsagePoints([]);
  }, [setHistoryRows, setSelectedSpoolId, setUsagePoints]);

  const {
    confirmDelete, confirmPurge, handleDeleteSelected, handlePurgeSelected, removalError,
    cancelConfirmation: cancelDangerZoneConfirmation,
  } = useInventoryRemovalActions({
    selectedSpool: showRollModal ? selectedSpool : null,
    activeLoan: hasInventorySpoolLoan(selectedSpool, activeLoanSpoolIds),
    clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
    tauriAvailable: tauri, manageBusy, canUseClientHostWrite, ensureLocalWriteAllowed,
    setManageBusy, setError, setInfoMessage, onRemoved: clearSelectedSpoolDetail,
    reloadSpools, reloadPrinterOverview, reloadActiveLoans, t,
  });

  const discardSelectedSpoolDetail = useCallback(() => {
    resetDetailDrafts();
    cancelDangerZoneConfirmation();
    closeRollModal();
  }, [cancelDangerZoneConfirmation, closeRollModal, resetDetailDrafts]);

  const [weightPending, setWeightPending] = useState(false);
  const hasUnsavedDetailChanges = commonDetailsDirty || masterMetadataDirty || weightPending;
  const {
    cancelDiscardConfirmation: cancelSelectedSpoolDiscardConfirmation,
    confirmDiscard: confirmSelectedSpoolDiscard,
    discardConfirmationOpen: selectedSpoolDiscardConfirmationOpen,
    requestDiscard: closeSelectedSpoolDetailModal,
    requestDiscardThen: closeSelectedSpoolDetailModalThen,
  } = useInventoryUnsavedChangesGuard({
    active: showRollModal,
    hasUnsavedChanges: hasUnsavedDetailChanges,
    onDiscard: discardSelectedSpoolDetail,
    onNavigationGuardChange,
  });

  const {
    authorityKey: selectedSpoolQrAuthorityKey,
    companionShellUrl: selectedSpoolQrCompanionShellUrl,
    dataUrl: selectedSpoolQrDataUrl,
    loading: selectedSpoolQrLoading,
    target: selectedSpoolQrTarget,
    retry: retrySelectedSpoolQr,
  } = useInventorySpoolQrArtifacts({
    clientHostBaseUrl,
    clientLibraryId,
    clientTargetGeneration,
    clientReadOnly,
    selectedSpool,
    showRollModal,
  });

  const borrowerBySpoolId = useMemo(
    () =>
      new Map(
        activeLoans
          .filter((loan) => isOutboundLoanDirection(loan.loan.loan_direction))
          .map((loan) => [loan.loan.spool_id, loan.loan.borrower_name] as const),
      ),
    [activeLoans],
  );
  const activeOutboundLoanSpoolIds = useMemo(() => new Set(borrowerBySpoolId.keys()), [borrowerBySpoolId]);
  const selectedSpoolLoanedOut = isInventorySpoolLoanedOut(
    selectedSpool,
    activeOutboundLoanSpoolIds,
  );

  const { printerNameById, printerSlotBySpoolId, printerSlotOptions, slotLabelById } =
    useInventoryPrinterSlots(printerOverview, t);
  const assignedDesktopVisualQaSpoolIds = useMemo(
    () => new Set(printerSlotBySpoolId.keys()),
    [printerSlotBySpoolId],
  );

  const selectedSpoolAssignedSlot = useMemo(
    () => (selectedSpool ? printerSlotBySpoolId.get(selectedSpool.id) ?? null : null),
    [printerSlotBySpoolId, selectedSpool],
  );

  const {
    effectiveRfidCaptureFields,
    observedTrayCaptureSnapshot,
    rfidCaptureFields,
    rfidCaptureLastSeenAt,
    rfidCaptureMatchMetaForSelected,
    rfidCaptureSlotSummaries,
    rfidCaptureSummary,
    selectedRfidCaptureLiveIntegration,
    selectedRfidCaptureSlot,
    selectedSpoolRfidBindingMeta,
    selectedSpoolRfidCaptureSlots,
    selectedSpoolRfidSlotLabel,
    selectedSpoolSupportsRfidCapture,
  } = useInventoryRfidCaptureViewModel({
    bambuLiveIntegrations,
    clientReadOnly,
    printerSlotOptions,
    rfidCaptureFieldsBySlotId,
    selectedRfidCaptureSlotId,
    selectedSpool,
    selectedSpoolAssignedSlot,
    tauriAvailable: tauri,
    t,
    useObservedSlotFixture: desktopVisualQaScenario === "rfid-capture",
  });

  const loanTrackingCandidates = useMemo(
    () =>
      spools.filter((spool) =>
        isInventorySpoolLoanTrackingCandidate(spool, activeLoanSpoolIds),
      ),
    [activeLoanSpoolIds, spools],
  );

  const {
    formatHistoryEventDetails,
    formatHistoryEventType,
    hasHiddenHistoryRows,
    visibleHistoryRows,
  } = useInventoryHistoryFormatters({
    historyRows,
    locale,
    printerNameById,
    slotLabelById,
    t,
  });

  const {
    selectedSpoolDisplayTitle,
    selectedSpoolLocationValue,
    selectedSpoolMeasuredTotal,
    selectedSpoolOwnershipLabel,
    selectedSpoolOwnershipTone,
    selectedSpoolQrCompanionAvailable,
    selectedSpoolResolvedTare,
    selectedSpoolStatusLabel,
    selectedSpoolStatusTone,
  } = useInventorySelectedSpoolViewModel({
    assignedSlot: selectedSpoolAssignedSlot,
    qrCompanionShellUrl: selectedSpoolQrCompanionShellUrl,
    selectedSpool,
    slotLabelById,
    t,
  });

  const [activityRollId, setActivityRollId] = useState<string | null>(null);
  useEffect(() => {
    if (!showRollModal) setActivityRollId(null);
  }, [showRollModal]);

  const selectRollForManage = useCallback((spoolId: string, activity = false) => {
    // An explicit selection supersedes any pending drilldown into Stock.
    pendingLocationStockRef.current = null;
    const openSelectedRoll = () => {
      setActiveWorkspaceView("STOCK");
      if (clientReadOnly && !clientHostWritePaired) {
        setInfoMessage(
          t(
            "inventory.clientReadOnlyManage",
            "This device is connected as a client. You can review the roll here, and paired host actions will stay limited and explicit.",
          ),
        );
      } else {
        setInfoMessage(null);
      }
      switchToManageMode();
      setActivityRollId(activity ? spoolId : null);
      setShowRollHistory(false);
      openRollModal(spoolId);
    };
    if (
      showRollModal &&
      selectedSpoolId !== spoolId &&
      !closeSelectedSpoolDetailModalThen(openSelectedRoll)
    ) {
      return;
    }
    openSelectedRoll();
  }, [
    clientHostWritePaired,
    clientReadOnly,
    closeSelectedSpoolDetailModalThen,
    openRollModal,
    pendingLocationStockRef,
    selectedSpoolId,
    setInfoMessage,
    setShowRollHistory,
    showRollModal,
    switchToManageMode,
    t,
  ]);

  const {
    closeLoanTrackingModal,
    handleLoanCreated,
    loanTrackingSpoolId,
    openLoanTrackingModal,
    showLoanTrackingModal,
  } = useInventoryLoanTrackingModal({
    canUseClientHostWrite,
    clientReadOnly,
    ensureLocalWriteAllowed,
    loanTrackingCandidates,
    reloadActiveLoans,
    reloadPrinterOverview,
    reloadSpoolDetail,
    reloadSpools,
    selectedSpool,
    setInfoMessage,
    t,
  });

  const canLoanSelectedSpool = Boolean(
    selectedSpool && loanTrackingCandidates.some((candidate) => candidate.id === selectedSpool.id),
  );
  const {
    availableSlots: availableLoadSlots,
    canLoadSelectedSpool,
    closeLoadSpoolModal,
    confirmLoadSpool,
    openLoadSpoolModal,
    loadSpoolError,
    showLoadSpoolModal,
  } = useInventoryLoadSpoolAction({
    assignedSlot: selectedSpoolAssignedSlot,
    canUseClientHostWrite,
    clientHostBaseUrl,
    clientLibraryId,
    clientReadOnly,
    clientTargetGeneration,
    ensureLocalWriteAllowed,
    loanedOut: selectedSpoolLoanedOut,
    manageBusy,
    printerSlots: printerSlotOptions,
    reloadPrinterOverview,
    reloadSpoolDetail,
    reloadSpools,
    selectedSpool,
    setError,
    setInfoMessage,
    setManageBusy,
    tauriAvailable: tauri,
    t,
  });
  const {
    modalProps: inventoryLabelSheetModalProps,
    openLabelSheet: openInventoryLabelSheet,
  } = useInventoryLabelSheetAction({
    workspaceView: activeWorkspaceView, ready: librarySyncReady,
    loadingInventory: loading, clientLibraryId, clientTargetGeneration,
    busy: manageBusy,
    clientHostBaseUrl,
    clientReadOnly,
    locale,
    setError,
    setInfoMessage,
    spools,
    tauriAvailable: tauri,
    t,
  });


  const {
    bulkError, bulkInfo,
    collectionProps: inventoryBulkCollectionProps,
    panelProps: inventoryBulkActionsProps,
    selectionModeTriggerProps: inventoryBulkSelectionTriggerProps,
  } = useInventoryBulkActions({
    active: activeWorkspaceView === "STOCK", ready: librarySyncReady, clientTargetGeneration,
    clientDataLive: !clientReadOnly || (clientInventorySource === "LIVE" && !clientInventoryPartial),
    activeLoanSpoolIds,
    busy: manageBusy,
    clientHostBaseUrl,
    clientHostWritePaired,
    clientLibraryId,
    clientReadOnly,
    filteredSpools,
    loading: loading || !librarySyncReady,
    locations,
    openLabelSheet: openInventoryLabelSheet,
    printerSlotBySpoolId,
    reloadActiveLoans,
    reloadPrinterOverview,
    reloadSpools,
    setBusy: setManageBusy,
    setError,
    setInfoMessage,
    spools,
    tauriAvailable: tauri,
    t,
  });

  useEffect(() => {
    if (!readyStockAction) return;
    clearStockAction();
    if (loadError) return;
    if (readyStockAction === "labels") void openInventoryLabelSheet();
    else if (readyStockAction === "map") setColorMapOpen(true);
    else inventoryBulkSelectionTriggerProps.onActiveChange(true);
  }, [clearStockAction, inventoryBulkSelectionTriggerProps, loadError, openInventoryLabelSheet, readyStockAction,
    setColorMapOpen]);

  useInventoryRollModalEscape({
    closeRollModal: closeSelectedSpoolDetailModal,
    showRollModal,
  });

  useInventoryRfidCaptureRefresh({
    clientReadOnly,
    observedTrayCaptureSnapshot,
    rfidCaptureFieldsLength: rfidCaptureFields.length,
    reloadPrinterOverview,
    selectedRfidCaptureSlot,
    selectedSpoolRfidCaptureSlots,
    setBambuLiveIntegrations,
    setRfidCaptureError,
    setRfidCaptureFieldsBySlotId,
    setRfidCaptureLoading,
    showRfidCaptureModal,
    tauriAvailable: tauri,
    t,
  });

  const { handleRefillSpool, handleToggleLostStatus, statusError, clearStatusError } = useInventoryStatusActions({
    selectedSpool: showRollModal ? selectedSpool : null,
    assignedSlot: selectedSpoolAssignedSlot,
    activeLoan: hasInventorySpoolLoan(selectedSpool, activeLoanSpoolIds),
    loanedOut: selectedSpoolLoanedOut,
    clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
    tauriAvailable: tauri, manageBusy, canUseClientHostWrite, ensureLocalWriteAllowed,
    cancelDangerZoneConfirmation, setManageBusy, setError, setInfoMessage,
    reloadSpools, reloadPrinterOverview, reloadSpoolDetail, t,
  });

  const { handleWeightSubmit, weightError, clearWeightError } = useInventoryWeightAction({
    selectedSpool: showRollModal ? selectedSpool : null,
    assignedSlot: selectedSpoolAssignedSlot, resolvedTare: selectedSpoolResolvedTare,
    activeLoan: hasInventorySpoolLoan(selectedSpool, activeLoanSpoolIds), loanedOut: selectedSpoolLoanedOut,
    clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
    tauriAvailable: tauri, manageBusy, canUseClientHostWrite, ensureLocalWriteAllowed,
    cancelDangerZoneConfirmation, setManageBusy, setError, setInfoMessage,
    reloadSpools, reloadPrinterOverview, reloadSpoolDetail, t,
  });

  const handleMarkEmpty = useInventoryMarkEmptyAction({
    selectedSpool: showRollModal ? selectedSpool : null,
    assignedSlot: selectedSpoolAssignedSlot,
    activeLoan: hasInventorySpoolLoan(selectedSpool, activeLoanSpoolIds),
    loanedOut: selectedSpoolLoanedOut,
    clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
    tauriAvailable: tauri, manageBusy, canUseClientHostWrite, ensureLocalWriteAllowed,
    setManageBusy, setError, setInfoMessage, reloadSpools, reloadPrinterOverview,
    reloadSpoolDetail, t,
  });

  const {
    handleSaveMasterMetadata,
    handleSaveSpoolCommonDetails,
    detailSaveError,
  } = useInventorySpoolDetailActions({
    canUseClientHostWrite,
    cancelDangerZoneConfirmation,
    clientHostBaseUrl,
    clientLibraryId,
    clientTargetGeneration,
    clientReadOnly,
    editMasterColorName,
    editMasterFilamentName,
    editMasterHexColor,
    editMasterMaterial,
    editMasterVendor,
    ensureLocalWriteAllowed,
    manageBusy,
    locations,
    markCommonDetailsSaved,
    markMasterMetadataSaved,
    masterEditUnlocked,
    reloadActiveLoans,
    reloadCatalog,
    reloadPrinterOverview,
    reloadSpoolDetail,
    reloadSpools,
    selectedSpool: showRollModal ? selectedSpool : null,
    selectedSpoolLocationDraft,
    selectedSpoolLoanedOut,
    selectedSpoolOwnerContactDraft,
    selectedSpoolOwnerNameDraft,
    selectedSpoolOwnershipDraft,
    selectedSpoolOwnershipNoteDraft,
    selectedSpoolPurchasePriceBatchLockedDraft,
    selectedSpoolPurchaseMetadataDraft,
    selectedSpoolResolvedTare,
    selectedSpoolTareDraft,
    setError,
    setInfoMessage,
    setManageBusy,
    setMasterEditUnlocked,
    setSelectedSpoolOwnerContactDraft,
    setSelectedSpoolOwnerNameDraft,
    setSelectedSpoolOwnershipNoteDraft,
    setSelectedSpoolPurchaseMetadataErrors,
    setSelectedSpoolTareDraft,
    tauriAvailable: tauri,
    t,
  });

  const {
    handlePrintLabel,
    handleSaveCapturedRfid,
    handleRemoveRfid,
    handleStartRfidCapture,
  } = useInventorySpoolDetailUtilityActions({
    active: showRollModal, ready: librarySyncReady, captureOpen: showRfidCaptureModal,
    selectedRfidCaptureSlotId, clientTargetGeneration,
    canUseClientHostWrite,
    clientHostBaseUrl,
    clientLibraryId,
    clientReadOnly,
    closeRfidCaptureModal,
    ensureLocalWriteAllowed,
    manageBusy,
    openRfidCaptureModal,
    reloadPrinterOverview,
    reloadSpoolDetail,
    reloadSpools,
    rfidCaptureLastSeenAt,
    rfidCaptureSummary,
    selectedRfidCaptureLiveIntegration,
    selectedSpool,
    selectedSpoolAssignedSlot,
    selectedSpoolRfidCaptureSlots,
    setError,
    setInfoMessage,
    setManageBusy,
    setRfidCaptureError,
    setSelectedRfidCaptureSlotId,
    setShowRfidCapturedFields,
    tauriAvailable: tauri,
    t,
  });

  const toggleMasterEditUnlocked = useCallback(() => {
    setMasterEditUnlocked((value) => !value);
  }, [setMasterEditUnlocked]);

  const toggleRollHistory = useCallback(() => {
    setShowRollHistory((current) => !current);
  }, [setShowRollHistory]);

  const saveCapturedRfid = useCallback(() => {
    void handleSaveCapturedRfid();
  }, [handleSaveCapturedRfid]);

  const selectRfidCaptureSlot = useCallback(
    (slotId: string) => {
      setSelectedRfidCaptureSlotId(slotId);
      setRfidCaptureError(null);
    },
    [setSelectedRfidCaptureSlotId],
  );

  const toggleRfidCapturedFields = useCallback(() => {
    setShowRfidCapturedFields((current) => !current);
  }, [setShowRfidCapturedFields]);

  useInventoryDesktopVisualQa({
    addModalActive, assignedSpoolIds: assignedDesktopVisualQaSpoolIds, historyLoading, loading, loanTrackingCandidates,
    onBambuBatchInputChange, onCatalogQueryChange, onCreateModeChange, openAddModal,
    openLabelSheet: openInventoryLabelSheet, openLoanTrackingModal, openPurchaseQueue, resetPurchaseQueue,
    scenario: desktopVisualQaScenario, selectRoll: selectRollForManage, selectedSpool, selectedSpoolQrLoading,
    selectedSpoolRfidSlotCount: selectedSpoolRfidCaptureSlots.length, selectedSpoolSupportsRfidCapture,
    setActiveWorkspaceView, showRollHistory, showRollModal, spools, startRfidCapture: handleStartRfidCapture,
    tauriAvailable: tauri, usageLoading, visibleHistoryRowCount: visibleHistoryRows.length,
  });

  return (
    <div className="page-shell inventory-balanced-page">
      {showLoanTrackingModal ? <Suspense fallback={null}><LoanOutModal
        open={showLoanTrackingModal}
        onClose={closeLoanTrackingModal}
        onRetryLibrarySyncRole={retryLibrarySyncRole}
        preferredSpoolId={loanTrackingSpoolId}
        clientReadOnly={clientReadOnly}
        clientHostWritePaired={clientHostWritePaired}
        clientHostBaseUrl={clientHostBaseUrl}
        clientLibraryId={clientLibraryId}
        clientTargetGeneration={clientTargetGeneration}
        onLoanCreated={handleLoanCreated}
      /></Suspense> : null}

      {showLoadSpoolModal ? <Suspense fallback={null}>
      <InventoryLoadSpoolModal
        busy={manageBusy}
        error={loadSpoolError}
        onClose={closeLoadSpoolModal}
        onConfirm={(slotId) => void confirmLoadSpool(slotId)}
        open={showLoadSpoolModal}
        slotLabelById={slotLabelById}
        slots={availableLoadSlots}
        allSlots={printerSlotOptions}
        spool={selectedSpool}
      />
      </Suspense> : null}

      <InventoryLabelSheetModal {...inventoryLabelSheetModalProps} />

      <InventoryLocationDatalist rows={locations} />

      {showRollModal ? (
        <Suspense fallback={null}>
          <InventorySpoolDetailModal
            openActivity={activityRollId !== null && activityRollId === selectedSpool?.id}
            clientDataWarning={clientReadOnly && !clientHostWritePaired
              ? `${t("inventory.clientWriteRequiresPairing", "Pair this desktop client with the host before running protected sync actions.")} ${clientPairingActionHint(t)}`
              : clientReadOnly && (clientInventorySource === "CACHED" || clientInventorySource === "OFFLINE")
                ? t("errors.hostUnavailable", "Host is unavailable. Changes cannot be saved until it reconnects. Check the host and network, then refresh.")
                : null}
            detailUnavailable={detailUnavailable}
            onRefreshData={() => void refreshInventoryData({ selectedSpoolId: selectedSpool?.id })}
            refreshingData={refreshing}
            assignedSlot={selectedSpoolAssignedSlot}
            canLoadInPrinter={canLoadSelectedSpool}
            canLoanOut={canLoanSelectedSpool}
            colorName={editMasterColorName}
            confirmDelete={confirmDelete}
            confirmPurge={confirmPurge}
            deterministicLabelPreferences={desktopVisualQaScenario === "selected-roll-label"}
            displayTitle={selectedSpoolDisplayTitle}
            defaultPurchaseCurrency={defaultPurchaseCurrency}
            discardConfirmationOpen={selectedSpoolDiscardConfirmationOpen}
            error={detailSaveError ?? weightError ?? statusError ?? removalError ?? error}
            filamentName={editMasterFilamentName}
            formatHistoryEventDetails={formatHistoryEventDetails}
            formatHistoryEventType={formatHistoryEventType}
            hasCommonChanges={commonDetailsDirty}
            hasHiddenHistoryRows={hasHiddenHistoryRows}
            hasUnsavedChanges={hasUnsavedDetailChanges}
            weightPending={weightPending}
            onWeightPendingChange={setWeightPending}
            hexColor={editMasterHexColor}
            historyLoading={historyLoading}
            initialLabelPanelOpen={desktopVisualQaScenario === "selected-roll-label"}
            infoMessage={infoMessage}
            homeLocationLocked={selectedSpoolLoanedOut}
            locationDraft={selectedSpoolLocationDraft}
            locationValue={selectedSpoolLocationValue}
            manageBusy={manageBusy}
            masterEditUnlocked={masterEditUnlocked}
            material={editMasterMaterial}
            measuredTotal={selectedSpoolMeasuredTotal}
            onChangeColorName={setEditMasterColorName}
            onChangeFilamentName={setEditMasterFilamentName}
            onChangeHexColor={setEditMasterHexColor}
            onChangeLocation={setSelectedSpoolLocationDraft}
            onChangeMaterial={setEditMasterMaterial}
            onChangeOwnerContact={setSelectedSpoolOwnerContactDraft}
            onChangeOwnerName={setSelectedSpoolOwnerNameDraft}
            onChangeOwnershipNote={setSelectedSpoolOwnershipNoteDraft}
            onChangeOwnershipType={setSelectedSpoolOwnershipDraft}
            onChangePurchasePriceBatchLocked={
              setSelectedSpoolPurchasePriceBatchLockedDraft
            }
            onChangePurchaseMetadata={setSelectedSpoolPurchaseMetadataDraft}
            onChangeTare={setSelectedSpoolTareDraft}
            onChangeVendor={setEditMasterVendor}
            onCancelDangerZoneConfirmation={cancelDangerZoneConfirmation}
            onCancelDiscardConfirmation={cancelSelectedSpoolDiscardConfirmation}
            onClose={closeSelectedSpoolDetailModal}
            onConfirmDiscard={confirmSelectedSpoolDiscard}
            onDelete={() => { clearWeightError(); clearStatusError(); void handleDeleteSelected(); }}
            onOpenPrinters={onOpenPrinters}
            onLoadInPrinter={openLoadSpoolModal}
            onLoanOut={() => openLoanTrackingModal(selectedSpool)}
            onMarkEmpty={() => { clearWeightError(); void handleMarkEmpty(); }}
            onRetryQr={retrySelectedSpoolQr}
            onPrintLabel={handlePrintLabel}
            onPurge={() => { clearWeightError(); clearStatusError(); void handlePurgeSelected(); }}
            onRefill={() => { clearWeightError(); void handleRefillSpool(); }}
            onSaveCommonDetails={handleSaveSpoolCommonDetails}
            onSaveMasterMetadata={handleSaveMasterMetadata}
            onRemoveRfid={() => void handleRemoveRfid()}
            onStartRfidCapture={handleStartRfidCapture}
            onSubmitWeight={handleWeightSubmit}
            onToggleEditUnlocked={toggleMasterEditUnlocked}
            onToggleLostStatus={() => { clearWeightError(); void handleToggleLostStatus(); }}
            onToggleRollHistory={toggleRollHistory}
            open={showRollModal}
            ownershipLabel={selectedSpoolOwnershipLabel}
            ownershipTone={selectedSpoolOwnershipTone}
            ownershipTypeDraft={selectedSpoolOwnershipDraft}
            ownerContactDraft={selectedSpoolOwnerContactDraft}
            ownerNameDraft={selectedSpoolOwnerNameDraft}
            ownershipNoteDraft={selectedSpoolOwnershipNoteDraft}
            purchasePriceBatchLockedDraft={selectedSpoolPurchasePriceBatchLockedDraft}
            purchaseMetadataDraft={selectedSpoolPurchaseMetadataDraft}
            purchaseMetadataErrors={selectedSpoolPurchaseMetadataErrors}
            qrCompanionAvailable={selectedSpoolQrCompanionAvailable}
            qrAuthorityKey={selectedSpoolQrAuthorityKey}
            qrDataUrl={selectedSpoolQrDataUrl}
            qrLoading={selectedSpoolQrLoading}
            qrTarget={selectedSpoolQrTarget}
            rfidBindingMeta={selectedSpoolRfidBindingMeta}
            resolvedTheme={resolvedTheme}
            runtimeAvailable={tauri}
            showRollHistory={showRollHistory}
            spool={selectedSpool}
            statusLabel={selectedSpoolStatusLabel}
            statusTone={selectedSpoolStatusTone}
            supportsRfidCapture={selectedSpoolSupportsRfidCapture}
            tareDraft={selectedSpoolTareDraft}
            usageLoading={usageLoading}
            usagePoints={usagePoints}
            vendor={editMasterVendor}
            visibleHistoryRows={visibleHistoryRows}
          />
        </Suspense>
      ) : null}

      <InventoryRfidCaptureModal
        canSave={Boolean(rfidCaptureSummary.rfidTag)}
        clientReadOnly={clientReadOnly}
        displayTitle={selectedSpoolDisplayTitle}
        error={rfidCaptureError}
        fields={effectiveRfidCaptureFields}
        hasObservedSnapshotFields={Boolean(observedTrayCaptureSnapshot?.fields.length)}
        lastSlotDataAt={rfidCaptureLastSeenAt}
        liveIntegration={selectedRfidCaptureLiveIntegration}
        loading={rfidCaptureLoading}
        manageBusy={manageBusy}
        matchMeta={rfidCaptureMatchMetaForSelected}
        onCancel={closeRfidCaptureModal}
        onClose={closeRfidCaptureModal}
        onSave={saveCapturedRfid}
        onSelectSlot={selectRfidCaptureSlot}
        onToggleCapturedFields={toggleRfidCapturedFields}
        open={showRfidCaptureModal && showRollModal}
        selectedSlot={selectedRfidCaptureSlot}
        showCapturedFields={showRfidCapturedFields}
        slotLabel={selectedSpoolRfidSlotLabel}
        slotSummaries={rfidCaptureSlotSummaries}
        slots={selectedSpoolRfidCaptureSlots}
        spool={selectedSpool}
        summary={rfidCaptureSummary}
        supportsRfidCapture={selectedSpoolSupportsRfidCapture}
      />

      {colorMapOpen && (
        <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
          <InventoryColorMap printers={printerOverview} printerSourceLive={domainSources.printers === "LIVE"}
            slots={printerSlotOptions} assigned={printerSlotBySpoolId} slotLabels={slotLabelById} loanedOut={activeOutboundLoanSpoolIds}
            key={locationAuthorityKey} library={clientLibraryId} client={clientReadOnly}
            host={clientHostBaseUrl} generation={clientTargetGeneration} spools={spools} onClose={() => setColorMapOpen(false)}
            onOpen={id => { setColorMapOpen(false); selectRollForManage(id); }} />
        </Suspense>
      )}

      <InventoryPageWorkspace
        activeView={activeWorkspaceView}
        totalLoanCount={compactBadges ? compactCounts?.loans ?? null : hasCount(domainSources.loans) && hasCount(domainSources.spools)
          ? activeLoans.length + (cardPage?.borrowed ?? spools.filter(spool => spool.ownershipType === "BORROWED_IN").length) : null}
        loansPanel={<Suspense fallback={<ContentState kind="loading">{t("loans.loading", "Loading loans...")}</ContentState>}>
          <LoansPage embedded onCountsChange={setLoanCounts}
            library={{ clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, clientHostWritePaired,
              clientHostDeviceName, librarySyncReady, librarySyncResolving, librarySyncError: !librarySyncReady && !librarySyncResolving,
              retryLibrarySyncRole }}
            onOpenSpool={selectRollForManage} />
        </Suspense>}
        addModalActive={addModalActive}
        addModalProps={inventoryAddModalProps}
        bulkActionsProps={inventoryBulkActionsProps}
        bulkSelectionTriggerProps={{...inventoryBulkSelectionTriggerProps, onActiveChange: active => {
          if (active) runWithFullStock("bulk", () => inventoryBulkSelectionTriggerProps.onActiveChange(true));
          else inventoryBulkSelectionTriggerProps.onActiveChange(false);
        }}}
        clientHostDeviceName={clientHostDeviceName}
        clientHostWritePaired={clientHostWritePaired}
        clientInventoryPartial={!purchasesOnly && !locationsOnly && clientInventoryPartial}
        clientInventorySource={purchasesOnly ? domainSources.wishlist : locationsOnly ? domainSources.locations : clientInventorySource}
        clientInventoryUpdatedAt={purchasesOnly ? null : locationsOnly ? locationsUpdatedAt : clientInventoryUpdatedAt}
        clientReadOnly={clientReadOnly}
        librarySyncReady={librarySyncReady}
        loading={loading}
        collectionProps={{
          ...inventoryBulkCollectionProps,
          cardPage: cardPage && !waitingForAllRows ? {
            totals: cardTotals, visible: cardPage.visible, hasMore: cardPage.cards.length < cardPage.groups,
            next: () => void reloadSpools(undefined, undefined, true, cardPage),
            moreRolls: id => void reloadSpools(undefined, undefined, true, cardPage, id),
          } : undefined,
          filteredSpools: waitingForAllRows ? [] : filteredSpools,
          groupedSpools: waitingForAllRows ? [] : groupedSpools,
          slotLabelById,
          loanedTo: borrowerBySpoolId,
          inventoryView,
          loading: loading || waitingForAllRows,
          onSelectRoll: selectRollForManage,
          onShowActivity: id => selectRollForManage(id, true),
          recentlyAddedSpoolId,
          resolvedTheme,
          selectedSpoolId,
        }}
        controlsProps={{
          activeFilterCount,
          advancedFiltersOpen,
          inventoryView,
          locationFilter,
          materialFilter,
          materialOptions: cardPage ? cardPage.options?.materials ?? ["ALL"] : materialOptions,
          onAdvancedFiltersOpenChange: setAdvancedFiltersOpen,
          inventorySort,
          onInventorySortChange: setInventorySort,
          onInventoryViewChange: setInventoryView,
          onLocationFilterClear: clearLocationFilter,
          onMaterialFilterChange: setMaterialFilter,
          onOwnershipFilterChange: setOwnershipFilter,
          onResetFilters: resetFilters,
          onVendorFilterChange: setVendorFilter,
          ownershipFilter,
          vendorFilter,
          vendorOptions: cardPage ? cardPage.options?.vendors ?? ["ALL"] : vendorOptions,
          visibleInventoryCount: waitingForAllRows ? null : cardPage?.visible ?? visibleInventoryCount,
        }}
        error={activeWorkspaceView === "LOCATIONS" ? locationError ?? error : activeWorkspaceView === "STOCK" ? bulkError ?? error : error}
        loadError={loadError}
        loadErrorRetryDisabled={!tauri || librarySyncResolving || manageBusy}
        loadErrorRetrying={librarySyncResolving || refreshing}
        linkedLocationPanel={linkedLocation &&
          <InventoryLinkedLocationView key={linkedLocation.authority + linkedLocation.location.id}
            location={linkedLocation.location} target={linkedLocation.target}
            onTargetChanged={retryLibrarySyncRole}
            onBack={closeLinkedLocation}
            onOpenInventory={openLinkedLocationInStock} />}
        locationPanelProps={{
          authorityKey: locationAuthorityKey,
          busy: manageBusy,
          canMutate:
            tauri &&
            librarySyncReady &&
            (!clientReadOnly || clientHostWritePaired),
          loading: locationsLoading,
          mutationsSupported: locationMutationsSupported,
          onArchive: archiveLocation,
          onCreate: createLocation,
          onDelete: deleteLocation,
          onOpenLinkedSpools: openLinkedLocationSpools,
          onMerge: mergeLocations,
          onReload: () => reloadLocations(),
          onRename: renameLocation,
          onRestore: restoreLocation,
          rows: locations,
          source: locationSource,
        }}
        onActiveViewChange={(view) => {
          if (view !== "PURCHASES") setReviewedPurchase(null);
          setActiveWorkspaceView(view);
        }}
        onRetryLoadError={retryInventoryPageLoad}
        purchaseQueueProps={purchaseQueueProps}
        headerActionsProps={{
          labelSheetDisabled: !tauri || manageBusy || loading || !librarySyncReady,
          onColorMap: () => runWithFullStock("map", () => setColorMapOpen(true)),
          onExportPalettes: exportPalettes,
          paletteExportDisabled: !paletteExportReady || manageBusy || loading || exportingPalettes,
          lowStockOnly,
          onAddSpool: () => openAddModal(),
          onCreateLabelSheet: () => runWithFullStock("labels", () => void openInventoryLabelSheet()),
          onLowStockOnlyChange: setLowStockOnly,
          onSearchChange: setSearch,
          onStatusFilterChange: setStatusFilter,
          primaryActionsDisabled:
            !librarySyncReady || (clientReadOnly ? !clientHostWritePaired : false),
          search,
          showStockFilters: activeWorkspaceView === "STOCK",
          statusFilter,
        }}
        infoMessage={activeWorkspaceView === "LOCATIONS" ? locationInfo ?? infoMessage : activeWorkspaceView === "STOCK" ? bulkInfo ?? infoMessage : infoMessage}
        showRollModal={showRollModal}
        totalInventoryCount={compactBadges ? compactCounts?.stock ?? null : hasCount(domainSources.spools) || detailVisualFixture ? (cardPage?.total ?? spools.length) : null}
        totalLocationCount={loansOnly ? loanCounts?.locations ?? null : hasCount(domainSources.locations) ? selectableInventoryLocations(locations).length : null}
        totalPurchaseCount={compactBadges ? compactCounts?.purchases ?? null : hasCount(domainSources.wishlist) ? purchaseCount ?? wishlistItems.length : null}
      />
    </div>
  );
}
