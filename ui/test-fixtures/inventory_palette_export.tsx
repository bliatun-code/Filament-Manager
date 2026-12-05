/* eslint-disable react-refresh/only-export-components -- Isolated browser fixture exposes a mount function to change library generation. */
import React, { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { InventoryHeaderActions, InventoryStockFilters } from "../src/components/inventory_controls_panel";
import { I18nContext, type I18nContextValue } from "../src/lib/i18n";
import { useInventoryPaletteExport } from "../src/lib/use_inventory_palette_export";
import { formatMessage } from "../../src-tauri/companion_browser/message_format.js";

const root = createRoot(document.getElementById("root")!);
const i18n: I18nContextValue = {
  locale: "en", setLocale: () => {},
  t: (_key, fallback = "", params) => formatMessage(fallback, params, "en"),
};

function PaletteView({ generation }: { generation: number }) {
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfoMessage] = useState<string | null>(null);
  const { exportPalettes, exporting } = useInventoryPaletteExport({
    ready: true, clientReadOnly: true, clientHostBaseUrl: "http://host",
    clientLibraryId: "library", clientTargetGeneration: generation, setInfoMessage, setError, t: i18n.t,
  });
  const controls = {
    search, onSearchChange: setSearch, statusFilter: "ALL" as const, lowStockOnly: false,
    onAddSpool() {}, onCreateLabelSheet() {}, onLowStockOnlyChange() {}, onStatusFilterChange() {},
    showStockFilters: true, primaryActionsDisabled: false, labelSheetDisabled: false,
    onExportPalettes: exportPalettes, paletteExportDisabled: exporting,
  };
  return <I18nContext.Provider value={i18n}>
    <InventoryHeaderActions {...controls} />
    <InventoryStockFilters {...controls} />
    <output>{error ?? info}</output>
  </I18nContext.Provider>;
}

export function mount(generation: number) {
  flushSync(() => root.render(<PaletteView generation={generation} />));
}
