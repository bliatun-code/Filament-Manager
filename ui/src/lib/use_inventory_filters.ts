import { useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import {
  buildMaterialOptions,
  buildVendorOptions,
  filterInventorySpools,
  groupInventorySpools,
  type InventoryLocationFilter,
  type InventorySpool,
  type OwnershipFilter,
  type SpoolGroup,
  type StatusFilter,
} from "./inventory_list_model";
import {
  readInventoryPagePreferences,
  writeInventoryPagePreferences,
  type InventoryViewMode,
} from "./inventory_page_preferences";

import { defaultInventorySort, sortInventoryGroups, sortInventorySpools, type InventorySort } from "./inventory_sort";

export type { InventoryViewMode } from "./inventory_page_preferences";

type UseInventoryFiltersOptions = {
  /** Paged rows carry the order of the whole stock. Sorting one page would break it. */
  alreadySorted?: boolean;
  deterministicPagePreferences?: boolean;
};

export function useInventoryFilters(
  spools: InventorySpool[],
  { alreadySorted = false, deterministicPagePreferences = false }: UseInventoryFiltersOptions = {},
) {
  const [initialPagePreferences] = useState(() =>
    readInventoryPagePreferences({ deterministic: deterministicPagePreferences }),
  );
  const persistedPagePreferencesRef = useRef(initialPagePreferences);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [ownershipFilter, setOwnershipFilter] = useState<OwnershipFilter>("ALL");
  const [vendorFilter, setVendorFilter] = useState("ALL");
  const [materialFilter, setMaterialFilter] = useState("ALL");
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [locationFilter, setLocationFilter] =
    useState<InventoryLocationFilter | null>(null);
  const [inventoryView, setInventoryViewState] = useState<InventoryViewMode>(
    initialPagePreferences.inventoryView,
  );
  const [advancedFiltersOpen, setAdvancedFiltersOpenState] = useState(
    initialPagePreferences.advancedFiltersOpen,
  );

  const [chosenSort, setChosenSort] = useState(initialPagePreferences.inventorySort);
  const inventorySort = chosenSort ?? defaultInventorySort(inventoryView);

  const setInventorySort = useCallback(
    (nextSort: InventorySort) => {
      setChosenSort(nextSort);
      const nextPreferences = { ...persistedPagePreferencesRef.current, inventorySort: nextSort };
      persistedPagePreferencesRef.current = nextPreferences;
      writeInventoryPagePreferences(nextPreferences, { deterministic: deterministicPagePreferences });
    },
    [deterministicPagePreferences],
  );

  const setInventoryView = useCallback(
    (nextView: InventoryViewMode) => {
      setInventoryViewState(nextView);
      const nextPreferences = {
        ...persistedPagePreferencesRef.current,
        inventoryView: nextView,
      };
      persistedPagePreferencesRef.current = nextPreferences;
      writeInventoryPagePreferences(nextPreferences, {
        deterministic: deterministicPagePreferences,
      });
    },
    [deterministicPagePreferences],
  );

  const setAdvancedFiltersOpen = useCallback(
    (nextOpen: boolean) => {
      setAdvancedFiltersOpenState(nextOpen);
      const nextPreferences = {
        ...persistedPagePreferencesRef.current,
        advancedFiltersOpen: nextOpen,
      };
      persistedPagePreferencesRef.current = nextPreferences;
      writeInventoryPagePreferences(nextPreferences, {
        deterministic: deterministicPagePreferences,
      });
    },
    [deterministicPagePreferences],
  );

  const vendorOptions = useMemo(() => buildVendorOptions(spools), [spools]);
  const materialOptions = useMemo(() => buildMaterialOptions(spools), [spools]);
  const matchingSpools = useMemo(
    () =>
      filterInventorySpools(spools, {
        search: deferredSearch,
        statusFilter,
        ownershipFilter,
        materialFilter,
        vendorFilter,
        lowStockOnly,
        locationFilterId: locationFilter?.id,
      }),
    [
      deferredSearch,
      lowStockOnly,
      locationFilter,
      materialFilter,
      ownershipFilter,
      spools,
      statusFilter,
      vendorFilter,
    ],
  );
  const filteredSpools = useMemo(
    () => alreadySorted || inventoryView === "CARDS" ? matchingSpools : sortInventorySpools(matchingSpools, inventorySort),
    [alreadySorted, inventorySort, inventoryView, matchingSpools],
  );
  const groupedSpools = useMemo<SpoolGroup[]>(() => {
    if (inventoryView !== "CARDS") return [];
    const groups = groupInventorySpools(matchingSpools);
    return alreadySorted ? groups : sortInventoryGroups(groups, inventorySort);
  }, [alreadySorted, inventorySort, inventoryView, matchingSpools]);
  const otherFilterCount = [
    statusFilter !== "ALL",
    lowStockOnly,
    ownershipFilter !== "ALL",
    vendorFilter !== "ALL",
    materialFilter !== "ALL",
    locationFilter != null,
  ].filter(Boolean).length;

  const resetFilters = useCallback(() => {
    setStatusFilter("ALL");
    setOwnershipFilter("ALL");
    setVendorFilter("ALL");
    setMaterialFilter("ALL");
    setSearch("");
    setLowStockOnly(false);
    setLocationFilter(null);
  }, []);

  const showLowStockList = useCallback(() => {
    setInventoryViewState("LIST");
    setStatusFilter("ALL");
    setOwnershipFilter("ALL");
    setVendorFilter("ALL");
    setMaterialFilter("ALL");
    setSearch("");
    setLowStockOnly(true);
    setLocationFilter(null);
  }, []);

  const clearLocationFilter = useCallback(() => {
    setLocationFilter(null);
  }, []);

  const showLocationSpools = useCallback((location: InventoryLocationFilter) => {
    const id = location.id.trim();
    if (!id) return;
    setStatusFilter("ALL");
    setOwnershipFilter("ALL");
    setVendorFilter("ALL");
    setMaterialFilter("ALL");
    setSearch("");
    setLowStockOnly(false);
    setLocationFilter({
      id,
      name: location.name.trim() || id,
    });
  }, []);

  return {
    activeFilterCount: otherFilterCount + Number(Boolean(deferredSearch.trim())),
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
    visibleInventoryCount: filteredSpools.length,
  };
}
