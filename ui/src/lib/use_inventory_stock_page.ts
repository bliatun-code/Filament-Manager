import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { InventoryWorkspaceView } from "../components/inventory_workspace_navigation";
import type { InventoryNavigationIntent } from "./app_navigation_model";
import type { I18nContextValue } from "./i18n";
import type { useInventoryFilters } from "./use_inventory_filters";
import type { LinkedLocation } from "./use_inventory_linked_location";
import type { useInventoryPageData } from "./use_inventory_page_data";
import { isLocationSpoolTargetCurrent } from "./tauri_location_client";
import { defaultInventorySort } from "./inventory_sort";

const defaultListFilters = { list_rows: true, low_stock: false, include_options: false };

type PageData = ReturnType<typeof useInventoryPageData>;
type Filters = ReturnType<typeof useInventoryFilters>;
/** These need every roll, not only the cards that are on the screen. */
export type FullStockAction = "labels" | "bulk" | "map";

type UseInventoryStockPageInput = Pick<
  PageData,
  | "cardPage"
  | "clientReadOnly"
  | "librarySyncReady"
  | "loading"
  | "refreshInventoryData"
  | "refreshing"
  | "reloadSpools"
  | "retryLibrarySyncRole"
> & {
  activeWorkspaceView: InventoryWorkspaceView;
  authorityKey: string;
  filters: Pick<
    Filters,
    | "advancedFiltersOpen"
    | "inventorySort"
    | "inventoryView"
    | "lowStockOnly"
    | "materialFilter"
    | "otherFilterCount"
    | "ownershipFilter"
    | "statusFilter"
    | "vendorFilter"
  > & { locationId: string | undefined };
  fullStockNeeded: boolean;
  navigationKind: NonNullable<InventoryNavigationIntent>["kind"] | null;
  openRollModal: (spoolId: string) => void;
  pendingLocationStockRef: RefObject<(LinkedLocation & { spoolId?: string }) | null>;
  search: string;
  selectedSpoolId: string | null;
  setError: (error: string | null) => void;
  tauriAvailable: boolean;
  t: I18nContextValue["t"];
};

/**
 * Loads the inventory page. Stock starts with the cards that fit on the screen
 * and reads every roll only when something on the page needs them.
 */
export function useInventoryStockPage({
  activeWorkspaceView,
  authorityKey,
  cardPage,
  clientReadOnly,
  filters: {
    advancedFiltersOpen,
    inventorySort,
    inventoryView,
    locationId,
    lowStockOnly,
    materialFilter,
    otherFilterCount,
    ownershipFilter,
    statusFilter,
    vendorFilter,
  },
  fullStockNeeded,
  librarySyncReady,
  loading,
  navigationKind,
  openRollModal,
  pendingLocationStockRef,
  refreshInventoryData,
  refreshing,
  reloadSpools,
  retryLibrarySyncRole,
  search,
  selectedSpoolId,
  setError,
  tauriAvailable,
  t,
}: UseInventoryStockPageInput) {
  // Belongs to one library. The map closes when the library or the view changes.
  const [mapAuthority, setMapAuthority] = useState<string | null>(null);
  const [requiresFullStock, setRequiresFullStock] = useState(false);
  const [pendingStockAction, setPendingStockAction] = useState<{ authority: string; kind: FullStockAction } | null>(null);
  useEffect(() => {
    setMapAuthority(null);
    setRequiresFullStock(false);
    setPendingStockAction(null);
  }, [activeWorkspaceView, authorityKey]);
  const requestCards = !requiresFullStock && !fullStockNeeded;
  useEffect(() => {
    if (cardPage && !requestCards && activeWorkspaceView === "STOCK" && librarySyncReady) {
      void refreshInventoryData();
    }
  }, [cardPage, requestCards, activeWorkspaceView, librarySyncReady, refreshInventoryData]);
  // Leave the default out, so Hosts without sorting can still send one page.
  const sort = inventorySort === defaultInventorySort(inventoryView) ? undefined : inventorySort;
  const cardFilters = useMemo(() => advancedFiltersOpen || otherFilterCount || sort ? {
    sort,
    list_rows: inventoryView === "LIST" || undefined,
    status: statusFilter === "ALL" ? undefined : statusFilter,
    ownership: ownershipFilter === "ALL" ? undefined : ownershipFilter,
    material: materialFilter === "ALL" ? undefined : materialFilter,
    vendor: vendorFilter === "ALL" ? undefined : vendorFilter,
    location_id: locationId, low_stock: lowStockOnly, include_options: advancedFiltersOpen,
  } : inventoryView === "LIST" ? defaultListFilters : undefined, [sort, inventoryView, advancedFiltersOpen, otherFilterCount, statusFilter, ownershipFilter, materialFilter,
    vendorFilter, locationId, lowStockOnly]);
  const cardSearch = search.trim();
  const cardRequest = useMemo(() => requestCards && (
    cardSearch || cardFilters ? { search: cardSearch, filters: cardFilters } : true
  ), [requestCards, cardSearch, cardFilters]);
  const hasCardPage = cardPage != null;
  // The order is a choice for this device. Filters belong to the library they were set in.
  const unfiltered = !cardSearch && !advancedFiltersOpen && !otherFilterCount;
  const stockViewRef = useRef({ cardRequest, hasCardPage, unfiltered });
  useEffect(() => {
    stockViewRef.current = { cardRequest, hasCardPage, unfiltered };
  }, [cardRequest, hasCardPage, unfiltered]);
  const lastCardSearchAt = useRef(-Infinity);
  const pendingCardSearch = requestCards && cardPage != null && (cardPage.search !== cardSearch || cardPage.filters !== cardFilters);
  const loadingLocationStock = Boolean(locationId && (loading || refreshing));
  useEffect(() => {
    if (loadingLocationStock || !pendingCardSearch || activeWorkspaceView !== "STOCK" || !librarySyncReady) return;
    let current = true;
    const delay = cardSearch ? Math.max(0, 100 - (performance.now() - lastCardSearchAt.current)) : 0;
    const timer = window.setTimeout(() => {
      lastCardSearchAt.current = performance.now();
      void reloadSpools(undefined, undefined, true, undefined, undefined, {
        text: cardSearch, filters: cardFilters, current: () => current,
      });
    }, delay);
    return () => { current = false; window.clearTimeout(timer); };
  }, [activeWorkspaceView, cardFilters, cardSearch, librarySyncReady, authorityKey, pendingCardSearch, reloadSpools, loadingLocationStock]);
  const waitingForAllRows = Boolean(cardPage && (!requestCards || pendingCardSearch));
  const cardTotals = useMemo(() => new Map(cardPage?.cards.map(card =>
    [card.rows[0]?.id, {count: card.count, remaining: card.remaining}])), [cardPage]);
  const locationsOnly = activeWorkspaceView === "LOCATIONS";
  const loansOnly = activeWorkspaceView === "LOANS";
  const purchasesOnly = activeWorkspaceView === "PURCHASES";
  const pendingLoanNavigation = navigationKind === "LOANS";
  const pendingPurchaseNavigation = navigationKind === "PURCHASES" && !purchasesOnly;
  useEffect(() => {
    if (activeWorkspaceView !== "STOCK" || pendingLocationStockRef.current?.authority !== authorityKey) {
      pendingLocationStockRef.current = null;
    }
    if (!tauriAvailable || !librarySyncReady || pendingPurchaseNavigation || loansOnly || pendingLoanNavigation) return;
    let current = true;
    const handoff = pendingLocationStockRef.current;
    const view = stockViewRef.current;
    // A retained card page belongs to the current library. A new target starts
    // fresh unless the user explicitly opened its shelf.
    const initialPage = typeof view.cardRequest === "object" && view.cardRequest.filters?.list_rows
      ? { search: "", filters: defaultListFilters } : Boolean(view.cardRequest);
    const cardPage = !handoff?.spoolId &&
      (handoff || view.hasCardPage || view.unfiltered ? view.cardRequest : initialPage);
    void refreshInventoryData({ purchasesOnly, locationsOnly, cardPage, onStockLoaded: handoff ? async rows => {
      if (!current || pendingLocationStockRef.current !== handoff) return;
      try {
        const sameTarget = await isLocationSpoolTargetCurrent(handoff.target);
        if (!current || pendingLocationStockRef.current !== handoff) return;
        pendingLocationStockRef.current = null;
        if (!sameTarget) { retryLibrarySyncRole(); return; }
        if (handoff.spoolId) {
          if (rows.some(row => row.id === handoff.spoolId &&
            (row.locationId === handoff.location.id || row.homeLocationId === handoff.location.id))) {
            openRollModal(handoff.spoolId);
          } else {
            setError(t("inventory.noMatch", "No spools match current filters."));
          }
        } else {
          window.requestAnimationFrame(() => document.getElementById("inventory-location-filter-chip")?.focus());
        }
      } catch {
        if (current && pendingLocationStockRef.current === handoff) {
          pendingLocationStockRef.current = null;
          setError(t("inventory.error.loadInventory", "Failed to load inventory."));
        }
      }
    } : undefined });
    return () => { current = false; };
  }, [activeWorkspaceView, librarySyncReady, authorityKey, pendingPurchaseNavigation, loansOnly,
    pendingLoanNavigation, purchasesOnly, locationsOnly, refreshInventoryData, tauriAvailable, openRollModal,
    pendingLocationStockRef, retryLibrarySyncRole, setError, t]);

  const refreshInventoryPage = useCallback(() => {
    if (loansOnly) return;
    void refreshInventoryData({
      // Explicit Client refresh also renews the complete offline inventory.
      purchasesOnly, locationsOnly, cardPage: !clientReadOnly && cardRequest,
      selectedSpoolId,
    });
  }, [cardRequest, clientReadOnly, loansOnly, purchasesOnly, locationsOnly, refreshInventoryData, selectedSpoolId]);

  const retryInventoryPageLoad = useCallback(() => {
    if (!librarySyncReady) {
      retryLibrarySyncRole();
      return;
    }
    refreshInventoryPage();
  }, [librarySyncReady, refreshInventoryPage, retryLibrarySyncRole]);

  /** Runs now, or first asks for every roll when only cards are loaded. */
  const runWithFullStock = useCallback((kind: FullStockAction, run: () => void) => {
    if (!cardPage) {
      run();
      return;
    }
    setPendingStockAction({ authority: authorityKey, kind });
    setRequiresFullStock(true);
  }, [authorityKey, cardPage]);

  /** The action that waited for every roll, once they are here. */
  const readyStockAction = !pendingStockAction || pendingStockAction.authority !== authorityKey ||
    activeWorkspaceView !== "STOCK" || cardPage || loading || refreshing || !librarySyncReady
    ? null : pendingStockAction.kind;
  const clearStockAction = useCallback(() => setPendingStockAction(null), []);
  const setColorMapOpen = useCallback((open: boolean) => setMapAuthority(open ? authorityKey : null), [authorityKey]);

  return {
    cardTotals,
    clearStockAction,
    colorMapOpen: mapAuthority === authorityKey && librarySyncReady && activeWorkspaceView === "STOCK" && !cardPage,
    readyStockAction,
    refreshInventoryPage,
    retryInventoryPageLoad,
    runWithFullStock,
    setColorMapOpen,
    waitingForAllRows,
  };
}
