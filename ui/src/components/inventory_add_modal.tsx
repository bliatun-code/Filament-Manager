import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { AppModal } from "./app_modal";
import { InventoryBambuBatchModal } from "./inventory_bambu_batch_modal";
import { InventoryCreateActionsPanel } from "./inventory_create_actions_panel";
import { InventoryCreateSuccessPanel } from "./inventory_create_success_panel";
import type { InventoryCreateSuccess } from "../lib/inventory_create_success";
import type { BambuBatchRegistrationSnapshot } from "../lib/bambu_batch_registration";
import {
  inventoryModalOverlayClassName,
  inventoryTwoColumnModalGridClassName,
  inventoryWideContentModalPanelClassName,
  inventoryWideModalPanelClassName,
} from "./inventory_modal_chrome";
import { InventoryStockSourcePanel } from "./inventory_stock_source_panel";
import { ModalBody, ModalHeader, ModalHeaderActionButton, ModalNotice } from "./modal_chrome";
import { useI18n } from "../lib/i18n";
import type {
  BambuFilamentCodeBatch,
  BambuFilamentCodeBatchCreateState,
} from "../lib/bambu_filament_code_batch";
import {
  buildInventoryCreateSelectionSummary,
  type InventoryCreateMode,
} from "../lib/inventory_create_model";
import type { InventoryCatalogLoadState } from "../lib/use_inventory_catalog_reload";
import type { OwnershipType } from "../lib/inventory_list_model";
import type { MasterCatalogRow } from "../lib/tauri_client";

export type InventoryEntryPurpose = "STOCK" | "PURCHASE";

export type InventoryAddModalProps = {
  actionStyle?: CSSProperties;
  activeCatalogMasters: MasterCatalogRow[];
  autoOpenBambuBatch?: boolean;
  bambuBatchInput: string;
  bambuBatchCreateState: BambuFilamentCodeBatchCreateState;
  bambuCodeBatch: BambuFilamentCodeBatch;
  batchRegistration: BambuBatchRegistrationSnapshot | null;
  batchBusy: boolean;
  borrowedFromContact: string;
  borrowedFromName: string;
  borrowedInNote: string;
  busy: boolean;
  createdSpool: InventoryCreateSuccess | null;
  catalogLoadState: InventoryCatalogLoadState;
  catalogMasterById: Map<string, MasterCatalogRow>;
  catalogQuery: string;
  createMode: InventoryCreateMode;
  disabledBambuBatchCreate: boolean;
  disabledCreate: boolean;
  disabledWishlistCreate: boolean;
  error: string | null;
  infoMessage: string | null;
  initialWeight: string;
  isCatalogCreateMode: boolean;
  location: string;
  manualColorName: string;
  manualFilamentName: string;
  manualHexColor: string;
  manualMaterial: string;
  manualVendor: string;
  onAddCurrentToWishlist: () => void;
  onBorrowedFromContactChange: (value: string) => void;
  onBorrowedFromNameChange: (value: string) => void;
  onBorrowedInNoteChange: (value: string) => void;
  onBambuBatchInputChange: (value: string) => void;
  onBambuBatchRowSelectionChange: (rowKey: string, masterId: string | null) => void;
  onCatalogQueryChange: (value: string) => void;
  onClose: () => void;
  onCreateBambuCodeBatch: () => void;
  onRetryBambuBatch: () => void;
  onNewBambuBatch: () => void;
  onOpenBambuBatchSpool: (spoolId: string) => void;
  onCreateModeChange: (value: InventoryCreateMode) => void;
  onCreateSpool: () => void;
  onInitialWeightChange: (value: string) => void;
  onLocationChange: (value: string) => void;
  onManualColorNameChange: (value: string) => void;
  onManualFilamentNameChange: (value: string) => void;
  onManualHexColorChange: (value: string) => void;
  onManualMaterialChange: (value: string) => void;
  onManualVendorChange: (value: string) => void;
  onOwnershipTypeChange: (value: OwnershipType) => void;
  onOpenCreatedSpool: (spoolId: string) => void;
  onRegisterAnotherSpool: (reuseLocation: boolean) => void;
  onRetryCatalog: () => void;
  onSelectCatalogMaster: (master: MasterCatalogRow) => void;
  onUseManualFromCatalog: () => void;
  open: boolean;
  ownershipType: OwnershipType;
  panelStyle?: CSSProperties;
  purpose: InventoryEntryPurpose;
  returnFocusElement?: HTMLElement | null;
  selectedCatalogMasterId: string | null;
  tauriAvailable: boolean;
};

export function InventoryAddModal({
  actionStyle,
  activeCatalogMasters,
  autoOpenBambuBatch = false,
  bambuBatchInput,
  bambuBatchCreateState,
  bambuCodeBatch,
  batchRegistration,
  batchBusy,
  borrowedFromContact,
  borrowedFromName,
  borrowedInNote,
  busy,
  createdSpool,
  catalogLoadState,
  catalogMasterById,
  catalogQuery,
  createMode,
  disabledBambuBatchCreate,
  disabledCreate,
  disabledWishlistCreate,
  error,
  infoMessage,
  initialWeight,
  isCatalogCreateMode,
  location,
  manualColorName,
  manualFilamentName,
  manualHexColor,
  manualMaterial,
  manualVendor,
  onAddCurrentToWishlist,
  onBorrowedFromContactChange,
  onBorrowedFromNameChange,
  onBorrowedInNoteChange,
  onBambuBatchInputChange,
  onBambuBatchRowSelectionChange,
  onCatalogQueryChange,
  onClose,
  onCreateBambuCodeBatch,
  onRetryBambuBatch,
  onNewBambuBatch,
  onOpenBambuBatchSpool,
  onCreateModeChange,
  onCreateSpool,
  onInitialWeightChange,
  onLocationChange,
  onManualColorNameChange,
  onManualFilamentNameChange,
  onManualHexColorChange,
  onManualMaterialChange,
  onManualVendorChange,
  onOwnershipTypeChange,
  onOpenCreatedSpool,
  onRegisterAnotherSpool,
  onRetryCatalog,
  onSelectCatalogMaster,
  onUseManualFromCatalog,
  open,
  ownershipType,
  panelStyle,
  purpose,
  returnFocusElement,
  selectedCatalogMasterId,
  tauriAvailable,
}: InventoryAddModalProps) {
  const { t } = useI18n();
  const [bambuBatchModalOpen, setBambuBatchModalOpen] = useState(false);
  const [autoOpenedBambuBatch, setAutoOpenedBambuBatch] = useState(false);
  const form = useRef<HTMLFieldSetElement>(null);
  const showCreatedSpool = purpose === "STOCK" ? createdSpool : null;
  const formLocked = busy || batchBusy || (purpose === "STOCK" && Boolean(batchRegistration));

  useEffect(() => {
    if (!open || showCreatedSpool || bambuBatchModalOpen) return;
    if (formLocked || form.current?.querySelector('input[type="search"]:disabled')) {
      form.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
    } else {
      form.current?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
    }
  }, [open, showCreatedSpool, formLocked, bambuBatchModalOpen]);
  useEffect(() => {
    if (catalogLoadState !== "READY" || !form.current) return;
    const dialog = form.current.closest('[role="dialog"]');
    if (dialog === document.activeElement) {
      form.current.querySelector<HTMLInputElement>('input[type="search"]:enabled')?.focus();
    }
  }, [catalogLoadState]);
  const selectedCatalogMaster = selectedCatalogMasterId
    ? (catalogMasterById.get(selectedCatalogMasterId) ?? null)
    : null;
  const selectionSummary = buildInventoryCreateSelectionSummary({
    mode: createMode,
    selectedBambuMaster: createMode === "bambu" ? selectedCatalogMaster : null,
    selectedEsunMaster: createMode === "esun" ? selectedCatalogMaster : null,
    selectedOtherMaster: createMode === "other" ? selectedCatalogMaster : null,
    manualVendor,
    manualMaterial,
    manualFilamentName,
    manualColorName,
    manualHexColor,
    initialWeightRaw: initialWeight,
  });

  const openBambuBatchModal = useCallback(() => {
    if (batchRegistration) {
      setBambuBatchModalOpen(true);
      return;
    }
    if (busy || batchBusy || showCreatedSpool || catalogLoadState !== "READY") {
      return;
    }
    if (createMode !== "bambu") {
      onCreateModeChange("bambu");
    }
    setBambuBatchModalOpen(true);
  }, [batchRegistration, busy, batchBusy, showCreatedSpool, catalogLoadState, createMode, onCreateModeChange]);

  useEffect(() => {
    if (!open) {
      setBambuBatchModalOpen(false);
      setAutoOpenedBambuBatch(false);
      return;
    }
    if (
      !autoOpenBambuBatch ||
      autoOpenedBambuBatch ||
      (!batchRegistration && catalogLoadState !== "READY")
    ) {
      return;
    }
    openBambuBatchModal();
    setAutoOpenedBambuBatch(true);
  }, [
    autoOpenBambuBatch,
    autoOpenedBambuBatch,
    batchRegistration,
    catalogLoadState,
    open,
    openBambuBatchModal,
  ]);

  useEffect(() => {
    if (!batchRegistration && catalogLoadState !== "READY") {
      setBambuBatchModalOpen(false);
    }
  }, [batchRegistration, catalogLoadState]);

  if (!open) {
    return null;
  }

  return (
    <AppModal
      closeOnBackdrop={!busy && !batchBusy}
      onBackdropClose={busy || batchBusy ? undefined : onClose}
      overlayClassName={inventoryModalOverlayClassName}
      panelClassName={showCreatedSpool ? `${inventoryWideContentModalPanelClassName} max-w-2xl` : inventoryWideModalPanelClassName}
      returnFocusElement={returnFocusElement}
    >
      <>
        <ModalHeader
          eyebrow={
            purpose === "PURCHASE"
              ? t("inventory.wishlistWorkflow", "Wishlist workflow")
              : t("inventory.stockEntry", "Stock entry")
          }
          title={
            purpose === "PURCHASE"
              ? t("inventory.addToWishlist", "Add to wishlist / order")
              : t("inventory.addFilament", "Add filament")
          }
          subtitle={
            !showCreatedSpool && purpose === "PURCHASE"
              ? t(
                  "inventory.wishlistQueueHelp",
                  "Keep planned purchases here, move them to on order, then stock them when they arrive.",
                )
              : undefined
          }
          closeLabel={t("common.close", "Close")}
          onClose={onClose}
          disabled={busy || batchBusy}
          className="sticky top-0 z-10 backdrop-blur-xl"
          aside={
            purpose === "STOCK" && !showCreatedSpool ? (
              <ModalHeaderActionButton
                onClick={openBambuBatchModal}
                disabled={!batchRegistration && (busy || batchBusy || catalogLoadState !== "READY")}
                aria-label={t("inventory.bambuBatchHeaderAction", "Batch add from boxes")}
                title={t("inventory.bambuBatchHeaderAction", "Batch add from boxes")}
              >
                <span className="hidden sm:inline">
                  {t("inventory.bambuBatchHeaderAction", "Batch add from boxes")}
                </span>
                <span className="sm:hidden">
                  {t("inventory.bambuBatchHeaderActionShort", "Batch")}
                </span>
              </ModalHeaderActionButton>
            ) : null
          }
        />

        <ModalBody
          className="px-5 pb-5 pt-4 sm:px-6 sm:pb-6"
          data-inventory-add-scroll
        >
          {error ? (
            <ModalNotice tone="danger" className="mb-4">
              {error}
            </ModalNotice>
          ) : null}

          {!showCreatedSpool && !error && infoMessage ? (
            <ModalNotice tone="success" className="mb-4">
              {infoMessage}
            </ModalNotice>
          ) : null}

          {showCreatedSpool ? (
            <InventoryCreateSuccessPanel
              busy={busy}
              receipt={showCreatedSpool}
              onOpenRoll={onOpenCreatedSpool}
              onRegisterAnother={onRegisterAnotherSpool}
            />
          ) : (
          <fieldset ref={form} disabled={formLocked} className={`min-w-0 ${inventoryTwoColumnModalGridClassName}`}>
            <div className="space-y-4">
              <InventoryStockSourcePanel
                activeCatalogMasters={activeCatalogMasters}
                autoFocusCatalogSearch
                catalogLoadState={catalogLoadState}
                catalogQuery={catalogQuery}
                createMode={createMode}
                isCatalogCreateMode={isCatalogCreateMode}
                manualColorName={manualColorName}
                manualFilamentName={manualFilamentName}
                manualHexColor={manualHexColor}
                manualMaterial={manualMaterial}
                manualVendor={manualVendor}
                onCatalogQueryChange={onCatalogQueryChange}
                onCreateModeChange={onCreateModeChange}
                onManualColorNameChange={onManualColorNameChange}
                onManualFilamentNameChange={onManualFilamentNameChange}
                onManualHexColorChange={onManualHexColorChange}
                onManualMaterialChange={onManualMaterialChange}
                onManualVendorChange={onManualVendorChange}
                onRetryCatalog={onRetryCatalog}
                onSelectCatalogMaster={onSelectCatalogMaster}
                onUseManualFromCatalog={onUseManualFromCatalog}
                selectedCatalogMasterId={selectedCatalogMasterId}
                tauriAvailable={tauriAvailable}
              />
            </div>

            <div className="space-y-4 self-start min-[900px]:sticky min-[900px]:top-0">
              <InventoryCreateActionsPanel
                actionStyle={actionStyle}
                borrowedFromContact={borrowedFromContact}
                borrowedFromName={borrowedFromName}
                borrowedInNote={borrowedInNote}
                disabledCreate={disabledCreate}
                disabledWishlistCreate={disabledWishlistCreate}
                initialWeight={initialWeight}
                location={location}
                onAddCurrentToWishlist={onAddCurrentToWishlist}
                onBorrowedFromContactChange={onBorrowedFromContactChange}
                onBorrowedFromNameChange={onBorrowedFromNameChange}
                onBorrowedInNoteChange={onBorrowedInNoteChange}
                onCreateSpool={onCreateSpool}
                onInitialWeightChange={onInitialWeightChange}
                onLocationChange={onLocationChange}
                onOwnershipTypeChange={onOwnershipTypeChange}
                ownershipType={ownershipType}
                panelStyle={panelStyle}
                purpose={purpose}
                selectionSummary={selectionSummary}
                tauriAvailable={tauriAvailable}
              />
            </div>
          </fieldset>
          )}
        </ModalBody>
        <InventoryBambuBatchModal
          batch={bambuCodeBatch}
          batchRegistration={batchRegistration}
          batchBusy={batchBusy}
          createState={bambuBatchCreateState}
          disabledCreate={disabledBambuBatchCreate}
          input={bambuBatchInput}
          error={error}
          onClose={() => { if (!batchBusy) setBambuBatchModalOpen(false); }}
          onCreateBatch={onCreateBambuCodeBatch}
          onRetryBambuBatch={onRetryBambuBatch}
          onNewBambuBatch={onNewBambuBatch}
          onOpenBambuBatchSpool={onOpenBambuBatchSpool}
          onInputChange={onBambuBatchInputChange}
          onRowSelectionChange={onBambuBatchRowSelectionChange}
          open={bambuBatchModalOpen}
          tauriAvailable={tauriAvailable}
        />
      </>
    </AppModal>
  );
}
