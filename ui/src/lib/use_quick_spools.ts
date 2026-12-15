import { useEffect, useState } from "react";
import { getLibrarySyncPageStatus, type LibraryReadTarget } from "./tauri_library_sync_client";
import { isLocationSpoolTargetCurrent } from "./tauri_location_client";
import { getStockCardPage } from "./tauri_stock_cards_client";
import { mapSpoolRowToInventorySpool } from "./inventory_data_source";
import type { InventorySpool } from "./inventory_list_model";
import { isTauri } from "./tauri_client";

type Matches = { term: string; target: LibraryReadTarget; rows: InventorySpool[] };

export function useQuickSpools(term: string) {
  const [matches, setMatches] = useState<Matches | null>(null);
  useEffect(() => {
    setMatches(null);
    if (!term || !isTauri()) return;
    let current = true;
    async function search() {
      const status = await getLibrarySyncPageStatus();
      if (!current || !status.library_id || status.target_generation == null ||
          (status.mode === "CLIENT" && !status.host_base_url)) return;
      const target = {
        base_url: status.mode === "CLIENT" ? status.host_base_url! : null,
        expected_library_id: status.library_id,
        target_generation: status.target_generation,
      };
      const page = await getStockCardPage(target, 0, undefined, term, {
        list_rows: true, low_stock: false, include_options: false,
      });
      if (!page || !current) return;
      const valid = await isLocationSpoolTargetCurrent(target);
      if (!valid || !current) return;
      const rows = page.cards.flatMap(card => card.rows).slice(0, 4).map(mapSpoolRowToInventorySpool);
      setMatches({ term, target, rows });
    }
    // Older Hosts and offline libraries still have the ordinary inventory search.
    const timer = window.setTimeout(() => { void search().catch(() => {
      if (current) setMatches(null);
    }); }, 180);
    return () => { current = false; window.clearTimeout(timer); };
  }, [term]);
  return matches?.term === term ? matches : null;
}
