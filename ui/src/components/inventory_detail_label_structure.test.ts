import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nContext, type I18nContextValue } from "../lib/i18n";
import type { InventorySpool } from "../lib/inventory_list_model";
import { InventoryHeaderActions } from "./inventory_controls_panel";
import { InventoryPurchasePriceProtectionControl } from "./inventory_purchase_price_protection_control";
import { InventorySpoolQrRfidPanel } from "./inventory_spool_qr_rfid_panel";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

function readComponentSource(fileName: string): string {
  return readFileSync(new URL(`./${fileName}`, import.meta.url), "utf8");
}

test("inventory detail uses shared controls and balanced section headings", () => {
  const detailPanelClasses = readComponentSource("inventory_detail_panel_class.ts");
  const catalogMetadataPanel = readComponentSource("inventory_catalog_metadata_panel.tsx");
  const detailModal = readComponentSource("inventory_spool_detail_modal.tsx");
  const detailFactCard = readComponentSource("inventory_detail_fact_card.tsx");
  const maintenancePanels = readComponentSource("inventory_spool_maintenance_panels.tsx");
  const purchaseReceiptFields = readComponentSource("purchase_receipt_metadata_fields.tsx");
  const qrRfidPanel = readComponentSource("inventory_spool_qr_rfid_panel.tsx");
  const rfidCapturePanels = readComponentSource("inventory_rfid_capture_panels.tsx");
  const rollUsageChart = readComponentSource("roll_usage_chart.tsx");
  const rollHistoryPanel = readComponentSource("inventory_roll_history_panel.tsx");
  const spoolDetailSummary = readComponentSource("inventory_spool_detail_summary.tsx");
  const weightInput = readComponentSource("weight_input.tsx");
  const rawEyebrowClass =
    /text-xs uppercase tracking-\[0\.2em\] text-slate-500 dark:text-slate-400/;

  assert.match(detailPanelClasses, /inventoryDetailActionButtonClassName/);
  assert.match(detailPanelClasses, /inventoryDetailCompactActionButtonClassName/);
  assert.match(detailPanelClasses, /inventoryDetailCompactFormControlClassName/);
  assert.match(detailPanelClasses, /inventoryDetailDangerActionButtonClassName/);
  assert.match(detailPanelClasses, /inventoryDetailEyebrowClassName/);
  assert.match(detailPanelClasses, /inventoryDetailFormControlClassName/);
  assert.match(detailPanelClasses, /inventoryDetailLabelClassName/);
  assert.match(detailPanelClasses, /inventoryDetailSectionLabelClassName/);
  assert.match(detailPanelClasses, /inventoryDetailSaveButtonClassName/);
  assert.match(detailPanelClasses, /app-primary-action/);
  assert.doesNotMatch(detailPanelClasses, /app-soft-control[^"\n]*(?:bg-white|bg-slate)/);
  assert.doesNotMatch(detailPanelClasses, /app-primary-action[^"\n]*dark:bg-slate/);
  assert.match(detailPanelClasses, /inventoryPanelToggleButtonClassName/);
  assert.match(detailPanelClasses, /app-control-focus/);
  assert.match(detailPanelClasses, /app-modal-control/);
  assert.match(catalogMetadataPanel, /inventoryDetailCompactActionButtonClassName/);
  assert.match(catalogMetadataPanel, /inventoryDetailCompactFormControlClassName/);
  assert.match(catalogMetadataPanel, /inventoryDetailEyebrowClassName/);
  assert.match(detailFactCard, /inventoryDetailFactCardClassName/);
  assert.match(detailFactCard, /app-modal-inset-soft/);
  assert.match(detailFactCard, /inventoryDetailTintPanelClassName/);
  assert.match(detailFactCard, /app-modal-inset-soft rounded-xl border/);
  assert.match(detailFactCard, /function InventoryDetailTintPanel/);
  assert.match(detailFactCard, /inventoryDetailLabelClassName/);
  assert.match(detailFactCard, /joinClassNames/);
  assert.match(catalogMetadataPanel, /InventoryDetailTintPanel/);
  assert.match(catalogMetadataPanel, /app-soft-control/);
  assert.match(
    catalogMetadataPanel,
    /type="color"(?:(?!\/>)[\s\S])*?className="[^"]*app-modal-control app-control-focus/,
  );
  assert.doesNotMatch(
    catalogMetadataPanel,
    /type="color"(?:(?!\/>)[\s\S])*?className="[^"]*(?:border-slate|bg-white)/,
  );
  assert.match(catalogMetadataPanel, /inventorySwatchInsetStyle/);
  assert.match(detailModal, /inventory-balanced-section/);
  assert.doesNotMatch(detailModal, /inventorySwatchPanelStyle/);
  assert.match(maintenancePanels, /inventoryDetailEyebrowClassName/);
  assert.match(maintenancePanels, /inventoryDetailDangerActionButtonClassName/);
  assert.match(maintenancePanels, /inventoryDetailFormControlClassName/);
  assert.match(maintenancePanels, /inventoryDetailSaveButtonClassName/);
  assert.match(maintenancePanels, /SegmentedChoiceRow/);
  assert.match(maintenancePanels, /inventorySwatchPanelStyle/);
  assert.match(maintenancePanels, /groupClassName="w-full"/);
  assert.match(maintenancePanels, /optionSizeClassName="flex-1 justify-center px-3 py-2 text-sm"/);
  assert.match(qrRfidPanel, /inventoryDetailActionButtonClassName/);
  assert.match(qrRfidPanel, /inventoryDetailEyebrowClassName/);
  assert.match(qrRfidPanel, /InventoryDetailTintPanel/);
  assert.match(qrRfidPanel, /app-modal-inset-soft/);
  assert.match(qrRfidPanel, /app-modal-inset/);
  assert.match(qrRfidPanel, /inventorySwatchInsetStyle/);
  assert.match(qrRfidPanel, /bg-white object-contain/);
  assert.doesNotMatch(qrRfidPanel, /app-soft-control[^"\n]*(?:bg-white|bg-slate)/);
  assert.match(qrRfidPanel, /inventory\.labelSheetInventoryHint/);
  assert.match(rollHistoryPanel, /inventoryDetailEyebrowClassName/);
  assert.match(rollHistoryPanel, /app-modal-inset-soft/);
  assert.match(rollHistoryPanel, /var\(--app-theme-accent\)/);
  assert.match(rollHistoryPanel, /var\(--app-theme-accent-soft\)/);
  assert.doesNotMatch(rollHistoryPanel, /bg-slate-400/);
  assert.match(rollHistoryPanel, /inventorySwatchPanelStyle/);
  assert.match(rollUsageChart, /app-modal-inset-soft/);
  assert.match(rollUsageChart, /var\(--app-theme-accent\)/);
  assert.doesNotMatch(rollUsageChart, /bg-white\/70/);
  assert.doesNotMatch(rollUsageChart, /dark:text-sky/);
  assert.match(purchaseReceiptFields, /app-modal-inset/);
  assert.match(spoolDetailSummary, /InventoryDetailFactCard/);
  assert.match(spoolDetailSummary, /inventorySwatchInsetStyle/);
  assert.match(weightInput, /app-control-focus/);
  assert.match(weightInput, /app-accent-control/);
  assert.match(rfidCapturePanels, /inventoryDetailSectionLabelClassName/);
  assert.match(rfidCapturePanels, /inventoryPanelToggleButtonClassName/);
  assert.match(rollHistoryPanel, /inventoryPanelToggleButtonClassName/);
  assert.doesNotMatch(catalogMetadataPanel, rawEyebrowClass);
  assert.doesNotMatch(
    catalogMetadataPanel,
    /w-full rounded border border-slate-200 px-2 py-1 text-xs text-slate-900/,
  );
  assert.doesNotMatch(
    catalogMetadataPanel,
    /rounded-lg border border-slate-200 bg-white px-3 py-1\.5 text-xs font-semibold/,
  );
  assert.doesNotMatch(
    catalogMetadataPanel,
    /rounded-xl border border-slate-200 bg-slate-50 p-4/,
  );
  assert.doesNotMatch(detailModal, rawEyebrowClass);
  assert.doesNotMatch(detailFactCard, /border-slate-200 bg-slate-50/);
  assert.doesNotMatch(maintenancePanels, rawEyebrowClass);
  assert.doesNotMatch(
    maintenancePanels,
    /w-full rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-semibold/,
  );
  assert.doesNotMatch(
    maintenancePanels,
    /rounded-lg px-3 py-2 text-sm font-semibold transition disabled:cursor-not-allowed/,
  );
  assert.doesNotMatch(maintenancePanels, /ownershipSegmentBaseClass/);
  assert.doesNotMatch(maintenancePanels, /inventoryMaintenanceInputClass/);
  assert.doesNotMatch(maintenancePanels, /inventoryMaintenanceSaveButtonClass/);
  assert.doesNotMatch(qrRfidPanel, /qrRfidActionButtonClassName/);
  assert.doesNotMatch(qrRfidPanel, /rounded-xl border border-slate-200 bg-slate-50 p-4/);
  assert.doesNotMatch(qrRfidPanel, rawEyebrowClass);
  assert.doesNotMatch(rollHistoryPanel, rawEyebrowClass);
  assert.doesNotMatch(
    spoolDetailSummary,
    /text-\[10px\] font-semibold uppercase tracking-\[0\.18em\]/,
  );
  assert.doesNotMatch(
    spoolDetailSummary,
    /rounded-xl border border-white\/70 bg-white\/70 px-3\.5 py-3/,
  );
  assert.doesNotMatch(
    spoolDetailSummary,
    /rounded-xl border border-slate-200 bg-slate-50 p-3\.5/,
  );
  assert.doesNotMatch(
    rfidCapturePanels,
    /text-\[11px\] font-semibold uppercase tracking-\[0\.18em\]/,
  );
  assert.doesNotMatch(
    rfidCapturePanels,
    /rounded-lg border border-slate-200 px-2\.5 py-1 text-\[11px\] font-semibold/,
  );
  assert.doesNotMatch(
    rollHistoryPanel,
    /rounded-lg border border-slate-200 px-2\.5 py-1 text-\[11px\] font-semibold/,
  );
});

test("multi-roll label workflow is rendered in Inventory and linked from roll detail", () => {
  const i18nValue: I18nContextValue = {
    locale: "en",
    setLocale: () => {},
    t: (_key, fallback = "") => fallback,
  };
  const spool: InventorySpool = {
    id: "spool-label-placement",
    masterId: "master-label-placement",
    vendor: "Bambu Lab",
    material: "PLA",
    filamentName: "Basic",
    colorName: "Blue",
    initialWeightGrams: 1_000,
    status: "IN_STOCK",
    ownershipType: "OWNED",
  };
  const noop = () => {};
  const html = renderToStaticMarkup(
    React.createElement(
      I18nContext.Provider,
      { value: i18nValue },
      React.createElement(
        React.Fragment,
        null,
        React.createElement(InventoryHeaderActions, {
          labelSheetDisabled: false,
          paletteExportDisabled: false,
          onExportPalettes: noop,
          lowStockOnly: false,
          onAddSpool: noop,
          onCreateLabelSheet: noop,
          onLowStockOnlyChange: noop,
          onSearchChange: noop,
          onStatusFilterChange: noop,
          primaryActionsDisabled: false,
          search: "",
          showStockFilters: true,
          statusFilter: "ALL",
        }),
        React.createElement(InventorySpoolQrRfidPanel, {
          companionAvailable: true,
          dataUrl: "data:image/png;base64,AA==",
          loading: false,
          onPrintLabel: async () => {},
          onStartRfidCapture: noop,
          resolvedTheme: "light",
          runtimeAvailable: true,
          spool,
          supportsRfidCapture: false,
          target: "http://127.0.0.1/spools/spool-label-placement",
        }),
      ),
    ),
  );

  assert.match(html, /aria-haspopup="menu" aria-expanded="false"[^>]*>More /);
  assert.match(readComponentSource("inventory_controls_panel.tsx"), /<ActionMenu items=\{\[\s*\{ key: "labels", label: t\("inventory\.labelsAction", "Labels"\)/);
  assert.match(
    html,
    /Need labels for several rolls\? Choose “Select multiple” in Inventory, or create a label sheet for all stock from the header\./,
  );
  assert.doesNotMatch(html, /Settings → General/);
});

test("stock-specific header tools stay out of location management", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(
    React.createElement(
      I18nContext.Provider,
      {
        value: {
          locale: "en",
          setLocale: noop,
          t: (_key: string, fallback = "") => fallback,
        },
      },
      React.createElement(InventoryHeaderActions, {
        labelSheetDisabled: false,
        paletteExportDisabled: false,
        onExportPalettes: noop,
        lowStockOnly: false,
        onAddSpool: noop,
        onCreateLabelSheet: noop,
        onLowStockOnlyChange: noop,
        onSearchChange: noop,
        onStatusFilterChange: noop,
        primaryActionsDisabled: false,
        search: "",
        showStockFilters: false,
        statusFilter: "ALL",
      }),
    ),
  );

  assert.equal(html, "");
});

test("individual price protection is a described checkbox and keeps manual edits explicit", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nContext.Provider,
      {
        value: {
          locale: "en",
          setLocale: () => {},
          t: (_key: string, fallback = "") => fallback,
        },
      },
      React.createElement(InventoryPurchasePriceProtectionControl, {
        checked: true,
        disabled: false,
        onChange: () => {},
      }),
    ),
  );

  assert.match(html, /type="checkbox"/);
  assert.match(html, /class="app-accent-control [^"]*"/);
  assert.match(html, /checked=""/);
  assert.match(html, /aria-describedby="([^"]+)"/);
  const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(describedBy);
  assert.match(html, new RegExp(`id="${describedBy}"`));
  assert.match(html, /Protect individual price from group updates/);
  assert.match(html, /Manual price edits for this roll still work/);
  assert.match(html, /Filament defaults will skip it during group updates/);
});
