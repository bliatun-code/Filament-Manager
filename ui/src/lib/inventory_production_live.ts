import { sanitizeDashboardBambuLiveIntegrations } from "./dashboard_overview_data";
import { resolveClientHostCacheTarget, type ClientHostTargetInput } from "./host_write_target";
import { fetchLibrarySyncPrinterSettings, getPrinterSettings } from "./tauri_client";

export type ProductionSource = ClientHostTargetInput & { client: boolean; printerSourceLive: boolean };

export async function readProductionLive(source: ProductionSource, printerId: string, readers = {
  local: getPrinterSettings, host: fetchLibrarySyncPrinterSettings,
}, history = false) {
  const target = source.client ? resolveClientHostCacheTarget(source) : null;
  // Never fall back to the local printer or to a saved Host observation.
  if (source.client && (!source.printerSourceLive || !target)) return null;
  const snapshot = target
    ? await readers.host(target.baseUrl, target.libraryId, target.targetGeneration, ...(history ? [printerId] as const : []))
    : await readers.local(history ? printerId : undefined);
  const entry = snapshot.bambu_live_integrations?.find(item => item.printer_id === printerId);
  return entry ? {
    ...sanitizeDashboardBambuLiveIntegrations([entry], source.client ? "snapshot" : "local-live")[0].config,
    runs: history ? snapshot.project_runs : undefined,
  } : null;
}
