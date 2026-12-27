import { useCallback, useEffect, useMemo, useReducer, useState, type Dispatch, type SetStateAction } from "react";
import type {
  InventoryAddModalProps,
  InventoryEntryPurpose,
} from "../components/inventory_add_modal";
import type { WishlistQueuePanelProps } from "../components/wishlist_queue_panel";
import { buildBambuFilamentCodeBatchCreateState } from "./bambu_filament_code_batch";
import { isBorrowedInOwnership } from "./inventory_domain";
import { isInventoryCreateDisabled } from "./inventory_create_model";
import {
  inventoryCreateSessionReducer,
  newInventoryCreateSession,
  type InventoryCreateSuccess,
} from "./inventory_create_success";
import {
  inventoryCreatePreviewPanelStyle,
  inventorySwatchActionButtonStyle,
} from "./inventory_swatch_style";
import { useInventoryCatalogReload } from "./use_inventory_catalog_reload";
import { useInventoryCreateActions } from "./use_inventory_create_actions";
import { useInventoryCreateDraft } from "./use_inventory_create_draft";
import { PURCHASE_PAGE_SIZE, type PurchaseQueuePage } from "./purchase_queue_page";
import { filterWishlistQueueItems, summarizeWishlistQueue } from "./wishlist_data_source";
import type { useWishlistQueue } from "./use_wishlist_queue";
import { parsePositiveWeight } from "./weight_display";
import type { useI18n } from "./i18n";
import type { ResolvedTheme } from "./theme_mode";
import type { WishlistStatusFilter } from "./wishlist_data_source";
import type { MasterCatalogRow, WishlistItemRow } from "./tauri_client";

type SidePanelMode = "MANAGE" | "ADD";

type OpenAddModalOptions = {
  purpose?: InventoryEntryPurpose;
};

type InventoryAddWorkflowInput = {
  purchaseQueue: ReturnType<typeof useWishlistQueue>;
  queuePage?: PurchaseQueuePage;
  canUseClientHostWrite: () => boolean;
  clientHostBaseUrl: string | null;
  clientLibraryId: string | null;
  clientReadOnly: boolean;
  clientTargetGeneration: number | null;
  libraryMode: string | null;
  defaultPurchaseCurrency: string;
  ensureLocalWriteAllowed: () => boolean;
  error: string | null;
  infoMessage: string | null;
  librarySyncReady: boolean;
  onOpenPurchaseQueue: () => void;
  onOpenCreatedSpool: (spoolId: string) => boolean;
  purchaseActionsDisabled: boolean;
  reloadSpools: () => Promise<void>;
  reloadWishlist: () => Promise<void>;
  resolvedTheme: ResolvedTheme;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfoMessage: Dispatch<SetStateAction<string | null>>;
  setRecentlyAddedSpoolId: Dispatch<SetStateAction<string | null>>;
  setSelectedSpoolId: Dispatch<SetStateAction<string | null>>;
  tauriAvailable: boolean;
  t: ReturnType<typeof useI18n>["t"];
  wishlistItems: WishlistItemRow[];
  wishlistLoading: boolean;
};

export function useInventoryAddWorkflow({
  purchaseQueue,
  queuePage,
  canUseClientHostWrite,
  clientHostBaseUrl,
  clientLibraryId,
  clientReadOnly,
  clientTargetGeneration,
  libraryMode,
  defaultPurchaseCurrency,
  ensureLocalWriteAllowed,
  error,
  infoMessage,
  librarySyncReady,
  onOpenPurchaseQueue,
  onOpenCreatedSpool,
  purchaseActionsDisabled,
  reloadSpools,
  reloadWishlist,
  resolvedTheme,
  setError,
  setInfoMessage,
  setRecentlyAddedSpoolId,
  setSelectedSpoolId,
  tauriAvailable,
  t,
  wishlistItems,
  wishlistLoading,
}: InventoryAddWorkflowInput) {
  const [busy, setBusy] = useState(false);
  const [masters, setMasters] = useState<MasterCatalogRow[]>([]);
  const [sidePanelMode, setSidePanelMode] = useState<SidePanelMode>("MANAGE");
  const [showAddModal, setShowAddModal] = useState(false);
  const [entryPurpose, setEntryPurpose] = useState<InventoryEntryPurpose>("STOCK");
  const authorityKey = JSON.stringify([
    clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, libraryMode,
  ]);
  const [createSession, updateCreateSession] = useReducer(
    inventoryCreateSessionReducer, authorityKey, newInventoryCreateSession,
  );
  const createdSpool = createSession.authorityKey === authorityKey ? createSession.receipt : null;

  useEffect(() => {
    if (createSession.authorityKey === authorityKey) return;
    updateCreateSession({ type: "authority", authorityKey });
    setShowAddModal(false);
    setSidePanelMode("MANAGE");
    setBusy(false);
    setInfoMessage(null);
  }, [authorityKey, createSession.authorityKey, setInfoMessage]);

  const handleSpoolCreated = useCallback((receipt: InventoryCreateSuccess) => {
    updateCreateSession({ type: "completed", authorityKey, sessionId: createSession.sessionId, receipt });
  }, [authorityKey, createSession.sessionId]);

  const {
    activeCatalogMasters,
    applyCatalogDefaults,
    bambuBatchInput,
    bambuCodeBatch,
    borrowedFromContact,
    borrowedFromName,
    borrowedInNote,
    catalogQuery,
    createMode,
    currentCreateSwatchHex,
    handleCatalogQueryChange,
    isCatalogCreateMode,
    manualColorName,
    manualFilamentName,
    manualHexColor,
    manualMaterial,
    manualVendor,
    newInitialWeight,
    newLocation,
    newOwnershipType,
    resetAfterCreatedSpool,
    resetBambuBatchInput,
    resetBorrowedInDraft,
    selectCatalogMaster,
    selectedBambuMaster,
    selectedCatalogMaster,
    selectedEsunMaster,
    selectedOtherMaster,
    setBorrowedFromContact,
    setBorrowedFromName,
    setBorrowedInNote,
    setBambuBatchInput,
    setBambuBatchRowSelection,
    setCreateMode,
    setManualColorName,
    setManualFilamentName,
    setManualHexColor,
    setManualMaterial,
    setManualVendor,
    setNewInitialWeight,
    setNewLocation,
    setNewOwnershipType,
    useManualFromCatalog,
  } = useInventoryCreateDraft(masters);

  useEffect(() => {
    // A previous library's codes must not become a fresh request in a new target.
    resetBambuBatchInput();
  }, [authorityKey, resetBambuBatchInput]);

  const {
    removeConfirmation,
    resetWishlistQueue,
    setRemoveConfirmation,
    setWishlistQueueFilter,
    setWishlistQueueQuery,
    query: {status: wishlistQueueFilter, search: wishlistQueueQuery},
  } = purchaseQueue;

  const confirmWishlistRemoveId = removeConfirmation?.authorityKey === authorityKey ? removeConfirmation.itemId : null;
  const setConfirmWishlistRemoveId = useCallback((itemId: string | null) => {
    setRemoveConfirmation(itemId === null ? null : { authorityKey, itemId });
  }, [authorityKey, setRemoveConfirmation]);

  const cancelWishlistRemove = useCallback(() => {
    setConfirmWishlistRemoveId(null);
    setInfoMessage(null);
  }, [setConfirmWishlistRemoveId, setInfoMessage]);

  const requestWishlistRemove = useCallback((itemId: string) => {
    setConfirmWishlistRemoveId(itemId);
    setInfoMessage(null);
  }, [setConfirmWishlistRemoveId, setInfoMessage]);

  const handleWishlistFilterChange = useCallback((filter: WishlistStatusFilter) => {
    setWishlistQueueFilter(filter);
    if (confirmWishlistRemoveId) {
      cancelWishlistRemove();
    }
  }, [cancelWishlistRemove, confirmWishlistRemoveId, setWishlistQueueFilter]);

  const handleWishlistQueryChange = useCallback((query: string) => {
    setWishlistQueueQuery(query);
    if (confirmWishlistRemoveId) {
      cancelWishlistRemove();
    }
  }, [cancelWishlistRemove, confirmWishlistRemoveId, setWishlistQueueQuery]);

  const switchToManageMode = useCallback(() => {
    if (busy) return;
    updateCreateSession({ type: "reset" });
    setShowAddModal(false);
    setSidePanelMode("MANAGE");
  }, [busy]);

  const { catalogLoadState, reloadCatalog, resetCatalogLoadState } =
    useInventoryCatalogReload({
      applyCatalogDefaults,
      clientHostBaseUrl,
      clientLibraryId,
      clientTargetGeneration,
      clientReadOnly,
      librarySyncReady,
      reloadWishlist,
      setMasters,
      showAddModal,
      sidePanelMode,
      tauriAvailable,
    });

  const catalogMasterById = useMemo(
    () => new Map(masters.map((master) => [master.id, master])),
    [masters],
  );

  const finishPurchaseEntry = useCallback(() => {
    setShowAddModal(false);
    setSidePanelMode("MANAGE");
    resetCatalogLoadState();
    resetBorrowedInDraft();
    resetWishlistQueue("WISHLIST");
    onOpenPurchaseQueue();
  }, [
    onOpenPurchaseQueue,
    resetBorrowedInDraft,
    resetCatalogLoadState,
    resetWishlistQueue,
  ]);

  const {
    batchRegistration,
    batchBusy,
    handleRetryBambuBatch,
    handleNewBambuBatch,
    currentCreateDraft,
    getPendingWishlistReceipt,
    reconcileWishlistReceipt,
    handleAddCurrentToWishlist,
    handleCreateBambuCodeBatch,
    handleCreateSpool,
    handleDeleteWishlistItem,
    handleStockFromWishlist,
    handleWishlistStatus,
  } = useInventoryCreateActions({
    borrowedFromContact,
    borrowedFromName,
    borrowedInNote,
    bambuCodeBatch,
    bambuBatchInput,
    busy,
    canUseClientHostWrite,
    clientHostBaseUrl,
    clientLibraryId,
    clientReadOnly,
    confirmWishlistRemoveId,
    clientTargetGeneration,
    libraryMode,
    createSessionId: createSession.sessionId,
    createMode,
    ensureLocalWriteAllowed,
    manualColorName,
    manualFilamentName,
    manualHexColor,
    manualMaterial,
    manualVendor,
    newInitialWeight,
    newLocation,
    newOwnershipType,
    onWishlistItemCreated: finishPurchaseEntry,
    onSpoolCreated: handleSpoolCreated,
    reloadCatalog,
    reloadSpools,
    reloadWishlist,
    resetAfterCreatedSpool,
    resetBambuBatchInput,
    restoreBambuBatchDraft: (draft) => {
      setCreateMode("bambu");
      setBambuBatchInput(draft.rawInput);
      for (const [key, id] of Object.entries(draft.selections)) setBambuBatchRowSelection(key, id);
      setNewInitialWeight(String(draft.input.initial_weight_g));
      setNewLocation(draft.input.location ?? "");
      setNewOwnershipType(draft.input.ownership_type);
      setBorrowedFromName(draft.input.owner_name ?? "");
      setBorrowedFromContact(draft.input.owner_contact ?? "");
      setBorrowedInNote(draft.input.ownership_note ?? "");
    },
    selectedBambuMaster,
    selectedEsunMaster,
    selectedOtherMaster,
    setBusy,
    setConfirmWishlistRemoveId,
    setError,
    setInfoMessage,
    setRecentlyAddedSpoolId,
    setSelectedSpoolId,
    tauriAvailable,
    t,
  });

  const openAddModal = useCallback((options: OpenAddModalOptions = {}) => {
    if (busy) return;
    if (clientReadOnly) {
      if (!canUseClientHostWrite()) {
        return;
      }
    } else if (!ensureLocalWriteAllowed()) {
      return;
    }
    setEntryPurpose(options.purpose ?? "STOCK");
    updateCreateSession({ type: "reset" });
    setInfoMessage(null);
    setError(null);
    setSidePanelMode("ADD");
    resetCatalogLoadState();
    resetBorrowedInDraft();
    setShowAddModal(true);
  }, [
    busy,
    canUseClientHostWrite,
    clientReadOnly,
    ensureLocalWriteAllowed,
    resetBorrowedInDraft,
    resetCatalogLoadState,
    setError,
    setInfoMessage,
  ]);

  const openPurchaseModal = useCallback(() => {
    openAddModal({ purpose: "PURCHASE" });
  }, [openAddModal]);

  const closeAddModal = useCallback(() => {
    if (busy) return;
    updateCreateSession({ type: "reset" });
    setShowAddModal(false);
    setSidePanelMode("MANAGE");
    resetCatalogLoadState();
    resetBorrowedInDraft();
  }, [busy, resetBorrowedInDraft, resetCatalogLoadState]);

  const registerAnotherSpool = useCallback((reuseLocation = false) => {
    if (busy || !createdSpool) return;
    if (reuseLocation && createdSpool.reusableLocation) setNewLocation(createdSpool.reusableLocation);
    updateCreateSession({ type: "reset" });
    setError(null);
    setInfoMessage(null);
  }, [busy, createdSpool, setError, setInfoMessage, setNewLocation]);

  const openCreatedSpool = useCallback((spoolId: string) => {
    if (busy || createdSpool?.spoolId !== spoolId) return;
    if (onOpenCreatedSpool(spoolId)) closeAddModal();
  }, [busy, closeAddModal, createdSpool, onOpenCreatedSpool]);

  const openBambuBatchSpool = (spoolId: string) => {
    if (busy || batchBusy || batchRegistration?.status !== "COMPLETE" ||
      !batchRegistration.spoolIds.includes(spoolId)) return;
    if (onOpenCreatedSpool(spoolId)) closeAddModal();
  };

  const catalogSelectionUnavailable =
    isCatalogCreateMode && catalogLoadState !== "READY";
  const disableCreate =
    catalogSelectionUnavailable ||
    isInventoryCreateDisabled({
      tauriAvailable,
      busy,
      mode: createMode,
      selectedBambuMaster,
      selectedEsunMaster,
      selectedOtherMaster,
      manualFilamentName,
      manualColorName,
      initialWeightRaw: newInitialWeight,
      ownershipType: newOwnershipType,
      borrowedFromName,
    });

  const currentCreatePanelStyle = inventoryCreatePreviewPanelStyle(
    currentCreateSwatchHex,
    resolvedTheme,
  );
  const currentCreateActionStyle = currentCreateSwatchHex
    ? inventorySwatchActionButtonStyle(currentCreateSwatchHex, resolvedTheme)
    : undefined;
  const disableWishlistCreate =
    !tauriAvailable || busy || catalogSelectionUnavailable || !currentCreateDraft;
  const newSpoolBorrowedIn = isBorrowedInOwnership(newOwnershipType);
  const bambuBatchCreateState = buildBambuFilamentCodeBatchCreateState({
    batch: bambuCodeBatch,
    tauriAvailable,
    busy,
    isBambuMode: createMode === "bambu",
    initialWeightValid: parsePositiveWeight(newInitialWeight) !== null,
    borrowedOwnerRequired: newSpoolBorrowedIn && !borrowedFromName.trim(),
  });
  const addModalActive = showAddModal && sidePanelMode === "ADD" && createSession.authorityKey === authorityKey;

  const modalProps: InventoryAddModalProps = {
    batchRegistration,
    batchBusy,
    onRetryBambuBatch: handleRetryBambuBatch,
    onNewBambuBatch: handleNewBambuBatch,
    onOpenBambuBatchSpool: openBambuBatchSpool,
    actionStyle: currentCreateActionStyle,
    activeCatalogMasters,
    bambuBatchInput,
    bambuBatchCreateState,
    bambuCodeBatch,
    borrowedFromContact,
    borrowedFromName,
    borrowedInNote,
    busy,
    createdSpool,
    catalogLoadState,
    catalogMasterById,
    catalogQuery,
    createMode,
    disabledBambuBatchCreate:
      catalogLoadState !== "READY" || bambuBatchCreateState.disabled,
    disabledCreate: disableCreate,
    disabledWishlistCreate: disableWishlistCreate,
    error,
    infoMessage,
    initialWeight: newInitialWeight,
    isCatalogCreateMode,
    location: newLocation,
    manualColorName,
    manualFilamentName,
    manualHexColor,
    manualMaterial,
    manualVendor,
    onAddCurrentToWishlist: handleAddCurrentToWishlist,
    onBorrowedFromContactChange: setBorrowedFromContact,
    onBorrowedFromNameChange: setBorrowedFromName,
    onBorrowedInNoteChange: setBorrowedInNote,
    onBambuBatchInputChange: setBambuBatchInput,
    onBambuBatchRowSelectionChange: setBambuBatchRowSelection,
    onCatalogQueryChange: handleCatalogQueryChange,
    onClose: closeAddModal,
    onCreateBambuCodeBatch: handleCreateBambuCodeBatch,
    onCreateModeChange: setCreateMode,
    onCreateSpool: handleCreateSpool,
    onInitialWeightChange: setNewInitialWeight,
    onLocationChange: setNewLocation,
    onManualColorNameChange: setManualColorName,
    onManualFilamentNameChange: setManualFilamentName,
    onManualHexColorChange: setManualHexColor,
    onManualMaterialChange: setManualMaterial,
    onManualVendorChange: setManualVendor,
    onOwnershipTypeChange: setNewOwnershipType,
    onOpenCreatedSpool: openCreatedSpool,
    onRegisterAnotherSpool: registerAnotherSpool,
    onRetryCatalog: () => {
      void reloadCatalog();
    },
    onSelectCatalogMaster: selectCatalogMaster,
    onUseManualFromCatalog: useManualFromCatalog,
    open: addModalActive,
    ownershipType: newOwnershipType,
    panelStyle: currentCreatePanelStyle,
    purpose: entryPurpose,
    selectedCatalogMasterId: selectedCatalogMaster?.id ?? null,
    tauriAvailable,
  };

  const purchaseQueueProps: WishlistQueuePanelProps = {
    addPurchaseDisabled: !tauriAvailable || purchaseActionsDisabled || busy,
    authorityKey,
    busy,
    catalogMasterById,
    confirmWishlistRemoveId,
    defaultPurchaseCurrency,
    getPendingWishlistReceipt,
    items: wishlistItems,
    loading: wishlistLoading,
    onAddPurchase: openPurchaseModal,
    onCancelDeleteItem: cancelWishlistRemove,
    onDeleteItem: handleDeleteWishlistItem,
    onFilterChange: handleWishlistFilterChange,
    onQueryChange: handleWishlistQueryChange,
    onRequestDeleteItem: requestWishlistRemove,
    onReconcileReceipt: reconcileWishlistReceipt,
    onStatusChange: handleWishlistStatus,
    onStockItem: handleStockFromWishlist,
    query: purchaseQueue.searchText,
    resolvedTheme,
    summary: queuePage?.summary ?? summarizeWishlistQueue(wishlistItems),
    page: queuePage && {offset: queuePage.offset, matched: queuePage.matched, size: PURCHASE_PAGE_SIZE, select: purchaseQueue.setOffset},
    tauriAvailable,
    value: wishlistQueueFilter,
    visibleItems: queuePage?.rows ?? filterWishlistQueueItems(wishlistItems, wishlistQueueFilter, wishlistQueueQuery),
  };

  return {
    addModalActive,
    modalProps,
    openAddModal,
    purchaseQueueProps,
    reloadCatalog,
    resetPurchaseQueue: resetWishlistQueue,
    setMasters,
    switchToManageMode,
  };
}
