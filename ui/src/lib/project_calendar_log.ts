import { readProductionLive } from "./inventory_production_live";
import { loadLibrarySyncPageState, type LibrarySyncPageState } from "./library_sync_state";
import { loadPrinterOverviewData } from "./printer_data_source";
import { resolvePrinterBrandTone } from "./printer_branding";
import type { ProjectRun } from "./tauri_printer_client";

export type PrinterLog = { printer: string; printerId?: string; runs: ProjectRun[] };

// This opt-in view of existing records has no capture/import side effects.
export async function readCalendarLog(source: LibrarySyncPageState, readers = {
  library: loadLibrarySyncPageState, printers: loadPrinterOverviewData, printer: readProductionLive,
}) {
  async function checkTarget() {
    const now = await readers.library();
    if (!source.clientLibraryId || source.clientTargetGeneration == null ||
        source.clientReadOnly !== now.clientReadOnly || source.clientLibraryId !== now.clientLibraryId ||
        source.clientHostBaseUrl !== now.clientHostBaseUrl || source.clientTargetGeneration !== now.clientTargetGeneration ||
        (source.clientReadOnly && (!now.clientHostWritePaired || !now.clientHostBaseUrl))) throw new Error("Library changed");
  }
  await checkTarget();
  const overview = await readers.printers(source);
  if (overview.source !== "LIVE") throw new Error("No live snapshot");
  const logs: PrinterLog[] = [];
  let incomplete = false;
  for (const { printer } of overview.printers) {
    if (resolvePrinterBrandTone(printer.model) !== "bambu") continue;
    const config = await readers.printer({ ...source, client: source.clientReadOnly, printerSourceLive: true },
      printer.id, undefined, true).catch(() => { incomplete = true; return null; });
    if (config?.tls_trust_state === "TRUSTED" && Array.isArray(config.runs))
      logs.push({ printer: printer.name, printerId: printer.id, runs: config.runs });
  }
  await checkTarget();
  return { logs, incomplete };
}
