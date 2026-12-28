import { useEffect, useRef, useState } from "react";

import type { InventoryLocationFilter } from "./inventory_list_model";
import type { LocationSpoolTarget } from "./tauri_location_client";

export type LinkedLocation = {
  location: InventoryLocationFilter;
  target: LocationSpoolTarget;
  authority: string;
};

type UseInventoryLinkedLocationInput = {
  active: boolean;
  authorityKey: string;
  librarySyncReady: boolean;
  clientHostBaseUrl: string | null;
  clientLibraryId: string | null;
  clientReadOnly: boolean;
  clientTargetGeneration: number | null;
  clearLocationFilter: () => void;
  openStock: () => void;
  setSearch: (search: string) => void;
  showLocationSpools: (location: InventoryLocationFilter) => void;
};

/** The shelf opened from Locations, and the way from it into Stock. */
export function useInventoryLinkedLocation({
  active,
  authorityKey,
  librarySyncReady,
  clientHostBaseUrl,
  clientLibraryId,
  clientReadOnly,
  clientTargetGeneration,
  clearLocationFilter,
  openStock,
  setSearch,
  showLocationSpools,
}: UseInventoryLinkedLocationInput) {
  const [linkedLocation, setLinkedLocation] = useState<LinkedLocation | null>(null);
  const origin = useRef<HTMLElement | null>(null);
  const pendingLocationStockRef = useRef<(LinkedLocation & { spoolId?: string }) | null>(null);
  const stockFilterAuthority = useRef<string | null>(null);
  const current = active && linkedLocation?.authority === authorityKey ? linkedLocation : null;

  useEffect(() => {
    if (!active || linkedLocation?.authority !== authorityKey) setLinkedLocation(null);
    if (stockFilterAuthority.current && stockFilterAuthority.current !== authorityKey) {
      stockFilterAuthority.current = null;
      clearLocationFilter();
      setSearch("");
    }
  }, [active, linkedLocation, authorityKey, clearLocationFilter, setSearch]);

  const openLinkedLocationSpools = (location: InventoryLocationFilter) => {
    if (!librarySyncReady || !clientLibraryId || clientTargetGeneration == null || (clientReadOnly && !clientHostBaseUrl)) return;
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLinkedLocation({ location, authority: authorityKey, target: {
      base_url: clientReadOnly ? clientHostBaseUrl : null, expected_library_id: clientLibraryId, target_generation: clientTargetGeneration,
    } });
  };

  const closeLinkedLocation = () => {
    setLinkedLocation(null);
    const opener = origin.current;
    window.requestAnimationFrame(() => (opener?.isConnected ? opener : document.getElementById("inventory-location-active-heading"))?.focus());
  };

  const openLinkedLocationInStock = (query: string, spoolId?: string) => {
    if (!current) return;
    pendingLocationStockRef.current = { ...current, spoolId };
    stockFilterAuthority.current = current.authority;
    showLocationSpools(current.location);
    setSearch(query);
    openStock();
  };

  return { closeLinkedLocation, linkedLocation: current, openLinkedLocationInStock, openLinkedLocationSpools, pendingLocationStockRef };
}
