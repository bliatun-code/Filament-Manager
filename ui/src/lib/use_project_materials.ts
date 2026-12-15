import { useEffect, useState } from "react";
import { useI18n } from "./i18n";
import type { LibrarySyncPageState } from "./library_sync_state";
import { loadStock } from "./project_stock";
import { loadPrinterOverviewData } from "./printer_data_source";
import { useInventoryPrinterSlots } from "./use_inventory_printer_slots";

export function useProjectMaterials(source: LibrarySyncPageState, detail: boolean, selectedDigest?: string) {
  const { t } = useI18n();
  const [revision, setRevision] = useState(0);
  const [stock, setStock] = useState<Awaited<ReturnType<typeof loadStock>> | null>();
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof loadPrinterOverviewData>>>();
  const printers = overview?.printers ?? [];
  const slots = useInventoryPrinterSlots(printers, t);
  useEffect(() => {
    if (!detail) return;
    let current = true;
    void loadStock(source).catch(() => null).then(value => { if (current) setStock(value); });
    // LiveReadings refreshes temperatures, but its sanitized snapshot has no trays.
    // Refresh the slot identities independently, without reloading all inventory.
    let busy = false;
    async function refresh() {
      if (!current || busy || document.hidden) return;
      busy = true;
      const next = await loadPrinterOverviewData(source).catch(() => ({
        printers: [], bambuLiveIntegrations: {}, source: "OFFLINE" as const, updatedAt: null,
      }));
      busy = false;
      if (current) setOverview(next);
    }
    void refresh();
    const timer = selectedDigest ? window.setInterval(refresh, 45000) : undefined;
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [detail, selectedDigest, source, revision]);
  return {
    stock, slots, printers, overview,
    refresh() { setStock(undefined); setRevision(n => n + 1); },
    reset() { setStock(undefined); setOverview(undefined); },
  };
}
