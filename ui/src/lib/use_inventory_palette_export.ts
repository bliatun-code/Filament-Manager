import { useLayoutEffect, useRef, useState } from "react";
import { toErrorMessage } from "./error_text";
import type { I18nContextValue } from "./i18n";
import { loadInventoryRowsForExport } from "./inventory_export_source";
import { buildInventoryPalettes } from "./inventory_palettes";
import { exportInventoryColorPalettes } from "./tauri_inventory_client";
import type { SpoolDataSourceOptions } from "./spool_data_source";

type Options = SpoolDataSourceOptions & {
  ready: boolean;
  setError: (message: string | null) => void;
  setInfoMessage: (message: string | null) => void;
  t: I18nContextValue["t"];
};

export function useInventoryPaletteExport({
  ready, clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
  setError, setInfoMessage, t,
}: Options) {
  const [exporting, setExporting] = useState(false);
  const operation = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    setExporting(false);
    return () => { operation.current = null; };
  }, [ready, clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration]);

  async function exportPalettes() {
    if (!ready || operation.current) return;
    const request = Symbol();
    operation.current = request;
    setExporting(true);
    setError(null);
    setInfoMessage(null);
    try {
      const rows = await loadInventoryRowsForExport({
        clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
      });
      if (operation.current !== request) return;
      const palettes = buildInventoryPalettes(rows);
      if (!palettes.length) {
        setError(t("inventory.noPaletteColors", "No spools on hand have a brand, a name and a usable color code."));
        return;
      }
      const path = await exportInventoryColorPalettes(palettes);
      if (operation.current === request) {
        setInfoMessage(t("inventory.bambuPalettesSaved", "Color palettes saved to {path}. In Bambu Studio on macOS, open Colors → Color Palettes → … → Open.", { path }));
      }
    } catch (error) {
      if (operation.current === request) {
        setError(toErrorMessage(error, t("errors.exportWriteFailed", "The export could not be saved."), t));
      }
    } finally {
      if (operation.current === request) {
        operation.current = null;
        setExporting(false);
      }
    }
  }
  return { exporting, exportPalettes };
}
