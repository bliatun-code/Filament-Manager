import { useEffect } from "react";

import type { InventoryWorkspaceView } from "../components/inventory_workspace_navigation";
import { dashboardPurchaseNotice, type InventoryNavigationIntent } from "./app_navigation_model";
import type { I18nContextValue } from "./i18n";
import { isLocationSpoolTargetCurrent } from "./tauri_location_client";
import { matchesWishlistPurchaseTarget } from "./tauri_wishlist_client";
import type { useInventoryAddWorkflow } from "./use_inventory_add_workflow";
import type { useInventoryFilters } from "./use_inventory_filters";
import type { useInventoryPageData } from "./use_inventory_page_data";

export type ReviewedPurchase = Extract<InventoryNavigationIntent, { kind: "PURCHASES" }>;

type UseInventoryNavigationIntentInput = Pick<
  ReturnType<typeof useInventoryPageData>,
  | "clientHostBaseUrl"
  | "clientHostWritePaired"
  | "clientLibraryId"
  | "clientReadOnly"
  | "clientTargetGeneration"
  | "libraryStatus"
  | "librarySyncReady"
  | "librarySyncResolving"
  | "loadError"
  | "loading"
  | "refreshing"
  | "setInfoMessage"
  | "spools"
> & Pick<ReturnType<typeof useInventoryFilters>, "resetFilters" | "setSearch" | "showLowStockList"> &
  Pick<ReturnType<typeof useInventoryAddWorkflow>, "openAddModal" | "resetPurchaseQueue"> & {
    activeWorkspaceView: InventoryWorkspaceView;
    navigationIntent: InventoryNavigationIntent;
    onConsumeNavigationIntent?: () => void;
    openPurchaseQueue: () => void;
    openRollModal: (spoolId: string) => void;
    setActiveWorkspaceView: (view: InventoryWorkspaceView) => void;
    setError: (error: string | null) => void;
    setReviewedPurchase: (purchase: ReviewedPurchase) => void;
    /** Only the cards on the screen are loaded, so a roll may be missing from the list. */
    stockIsPaged: boolean;
    t: I18nContextValue["t"];
  };

/** Opens the part of Inventory that another page asked for. */
export function useInventoryNavigationIntent({
  activeWorkspaceView,
  clientHostBaseUrl,
  clientHostWritePaired,
  clientLibraryId,
  clientReadOnly,
  clientTargetGeneration,
  libraryStatus,
  librarySyncReady,
  librarySyncResolving,
  loadError,
  loading,
  navigationIntent,
  onConsumeNavigationIntent,
  openAddModal,
  openPurchaseQueue,
  openRollModal,
  refreshing,
  resetFilters,
  resetPurchaseQueue,
  setActiveWorkspaceView,
  setError,
  setInfoMessage,
  setReviewedPurchase,
  setSearch,
  showLowStockList,
  spools,
  stockIsPaged,
  t,
}: UseInventoryNavigationIntentInput) {
  useEffect(() => {
    if (!navigationIntent) {
      return;
    }
    if (navigationIntent.kind === "LOANS") {
      setActiveWorkspaceView("LOANS");
    } else if (navigationIntent.kind === "LOCATIONS" || navigationIntent.kind === "STOCK") {
      setActiveWorkspaceView(navigationIntent.kind);
    } else if (navigationIntent.kind === "SEARCH") {
      resetFilters();
      setSearch(navigationIntent.query);
      setActiveWorkspaceView("STOCK");
    } else if (navigationIntent.kind === "SPOOL_DETAIL") {
      const target = navigationIntent.target;
      if (target) {
        if (librarySyncResolving) return;
        if (!librarySyncReady || (target.base_url !== null) !== clientReadOnly || target.expected_library_id !== clientLibraryId ||
            target.target_generation !== clientTargetGeneration ||
            target.base_url !== (clientReadOnly ? clientHostBaseUrl : null)) {
          onConsumeNavigationIntent?.();
          return;
        }
        if (activeWorkspaceView !== "STOCK") {
          setActiveWorkspaceView("STOCK");
          return;
        }
        if (loading || refreshing) return;
        if (stockIsPaged) {
          if (loadError) onConsumeNavigationIntent?.();
          return;
        }
        let current = true;
        const id = navigationIntent.spoolId;
        void isLocationSpoolTargetCurrent(target).catch(() => false).then(valid => {
          if (!current) return;
          if (valid && spools.some(spool => spool.id === id)) {
            resetFilters();
            openRollModal(id);
          } else {
            setError(t("inventory.noMatch", "No spools match current filters."));
          }
          onConsumeNavigationIntent?.();
        });
        return () => { current = false; };
      }
      if (!librarySyncReady || loading) {
        return;
      }
      const targetSpool = spools.find((spool) => spool.id === navigationIntent.spoolId);
      if (!targetSpool) {
        return;
      }
      resetFilters();
      setActiveWorkspaceView("STOCK");
      openRollModal(targetSpool.id);
    } else if (navigationIntent.kind === "LOW_STOCK") {
      setActiveWorkspaceView("STOCK");
      showLowStockList();
    } else if (navigationIntent.kind === "ADD_SPOOL") {
      if (librarySyncResolving) return;
      setActiveWorkspaceView("STOCK");
      openAddModal();
    } else if (navigationIntent.kind === "PURCHASES") {
      if (navigationIntent.notice) {
        if (!librarySyncReady) return;
        const target = navigationIntent.purchaseTarget;
        if (!target || !matchesWishlistPurchaseTarget(libraryStatus, target) ||
            (clientReadOnly && !clientHostWritePaired)) {
          onConsumeNavigationIntent?.();
          return;
        }
      }
      setReviewedPurchase(navigationIntent);
      resetPurchaseQueue(navigationIntent.status);
      openPurchaseQueue();
      if (navigationIntent.notice) setInfoMessage(dashboardPurchaseNotice(navigationIntent.notice, t));
    }
    onConsumeNavigationIntent?.();
  }, [
    navigationIntent,
    activeWorkspaceView,
    clientHostBaseUrl,
    clientLibraryId,
    clientTargetGeneration,
    refreshing,
    stockIsPaged,
    loadError,
    setError,
    setSearch,
    librarySyncResolving,
    libraryStatus,
    clientHostWritePaired,
    clientReadOnly,
    librarySyncReady,
    loading,
    onConsumeNavigationIntent,
    openAddModal,
    openPurchaseQueue,
    openRollModal,
    resetFilters,
    resetPurchaseQueue,
    setActiveWorkspaceView,
    setInfoMessage,
    setReviewedPurchase,
    showLowStockList,
    spools,
    t,
  ]);
}
