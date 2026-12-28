import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nContext, type I18nContextValue } from "../lib/i18n";
import {
  groupInventorySpools,
  type InventorySpool,
} from "../lib/inventory_list_model";
import { formatMessage } from "../../../src-tauri/companion_browser/message_format.js";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".svg")) {
      return {
        format: "module",
        shortCircuit: true,
        source: `export default ${JSON.stringify(url)};`,
      };
    }
    return nextLoad(url, context);
  },
});

const { InventorySpoolCollection } = await import("./inventory_spool_collection");

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const i18nValue: I18nContextValue = {
  locale: "en",
  setLocale: () => {},
  t: (_key, fallback = "", params = {}) => formatMessage(fallback, params, "en"),
};

function renderEmptyCollection(options: {
  addSpoolDisabled?: boolean;
  loading?: boolean;
  totalSpoolCount?: number;
} = {}): string {
  return renderToStaticMarkup(
    <I18nContext.Provider value={i18nValue}>
      <InventorySpoolCollection
        addSpoolDisabled={options.addSpoolDisabled ?? false}
        bulkSelectionActive={false}
        bulkSelectionDisabled={false}
        filteredSpools={[]}
        groupedSpools={[]}
        inventoryView="CARDS"
        loading={options.loading ?? false}
        onAddSpool={() => {}}
        onBulkSelectionChange={() => {}}
        onResetFilters={() => {}}
        onSelectRoll={() => {}}
        recentlyAddedSpoolId={null}
        resolvedTheme="light"
        selectedSpoolId={null}
        selectedBulkSpoolIds={new Set()}
        totalSpoolCount={options.totalSpoolCount ?? 0}
      />
    </I18nContext.Provider>,
  );
}

test("empty inventory explains how to start and offers the add-spool action", () => {
  const html = renderEmptyCollection();

  assert.match(html, /aria-live="polite"/);
  assert.match(html, /Add or import inventory/);
  assert.match(html, /Start with one spool, or import an existing inventory or backup\./);
  assert.match(html, /<button[^>]*>Add spool<\/button>/);
  assert.doesNotMatch(html, /No spools match current filters|Reset filters/);
});

test("filtered empty results explain the mismatch and offer a one-click reset", () => {
  const html = renderEmptyCollection({ totalSpoolCount: 8 });

  assert.match(html, /No spools match current filters\./);
  assert.match(html, /Try adjusting search, status, material or ownership filters\./);
  assert.match(html, /<button[^>]*>Reset filters<\/button>/);
  assert.doesNotMatch(html, /Add or import inventory|>Add spool<\/button>/);
});

test("loading an empty collection does not present premature recovery actions", () => {
  const html = renderEmptyCollection({ loading: true, totalSpoolCount: 8 });

  assert.match(html, /Loading spools\.\.\./);
  assert.doesNotMatch(html, /No spools match current filters|Add or import inventory/);
  assert.doesNotMatch(html, /<button/);
});

test("empty inventory respects read-only add restrictions", () => {
  const html = renderEmptyCollection({ addSpoolDisabled: true });

  assert.match(html, /<button[^>]*disabled=""[^>]*>Add spool<\/button>/);
});

test("visible inventory rows expose selection only while multi-select mode is active", () => {
  const spool: InventorySpool = {
    colorName: "Black",
    filamentName: "Basic",
    id: "spool-a",
    initialWeightGrams: 1_000,
    masterId: "master-a",
    material: "PLA",
    ownershipType: "OWNED",
    remainingGrams: 640,
    status: "IN_STOCK",
    vendor: "Bambu Lab",
  };
  const renderCollection = (bulkSelectionActive: boolean) =>
    renderToStaticMarkup(
      <I18nContext.Provider value={i18nValue}>
        <InventorySpoolCollection
          addSpoolDisabled={false}
          bulkSelectionActive={bulkSelectionActive}
          bulkSelectionDisabled={false}
          filteredSpools={[spool]}
          groupedSpools={groupInventorySpools([spool])}
          inventoryView="LIST"
          loading={false}
          onAddSpool={() => {}}
          onBulkSelectionChange={() => {}}
          onResetFilters={() => {}}
          onSelectRoll={() => {}}
          recentlyAddedSpoolId={null}
          resolvedTheme="light"
          selectedSpoolId={null}
          selectedBulkSpoolIds={new Set([spool.id])}
          totalSpoolCount={1}
        />
      </I18nContext.Provider>,
    );

  const inactiveHtml = renderCollection(false);
  assert.doesNotMatch(inactiveHtml, /type="checkbox"|Select #pool-a/);
  assert.match(inactiveHtml, /<button[^>]*type="button"/);

  const html = renderCollection(true);

  assert.match(
    html,
    /<input(?=[^>]*type="checkbox")(?=[^>]*checked="")[^>]*>/,
  );
  assert.match(html, /<span class="sr-only">Select #pool-a<\/span>/);
  assert.match(html, /<button[^>]*type="button"/);
});

test("card and list placements use printer metadata for opaque slot IDs", () => {
  const spool: InventorySpool = {
    id: "spool-a", masterId: "master-a", vendor: "Bambu Lab", material: "PLA",
    filamentName: "Basic", colorName: "Black", initialWeightGrams: 1000,
    remainingGrams: 640, ownershipType: "OWNED", status: "ASSIGNED",
    location: "Printer:Workshop:opaque-slot-id",
  };
  for (const inventoryView of ["CARDS", "LIST"] as const) {
    for (const count of [1, 2]) {
      const spools = Array.from({ length: count }, (_, index) => ({ ...spool, id: `spool-${index}` }));
      const html = renderToStaticMarkup(<I18nContext.Provider value={i18nValue}>
        <InventorySpoolCollection addSpoolDisabled={false} bulkSelectionActive={false}
          bulkSelectionDisabled={false} filteredSpools={spools} groupedSpools={groupInventorySpools(spools)}
          inventoryView={inventoryView} loading={false} onAddSpool={() => {}}
          onBulkSelectionChange={() => {}} onResetFilters={() => {}} onSelectRoll={() => {}}
          recentlyAddedSpoolId={null} resolvedTheme="dark" selectedSpoolId={null}
          selectedBulkSpoolIds={new Set()} totalSpoolCount={count}
          slotLabelById={new Map([["opaque-slot-id", "Workshop · AMS 1 · Slot 4"]])} />
      </I18nContext.Provider>);
      assert.match(html, /Workshop · AMS 1 · Slot 4/);
      assert.doesNotMatch(html, /opaque-slot-id/);
    }
  }
});

test("cards and rows name the borrower of a loaned-out roll", () => {
  const spools = ["lent", "home"].map((id): InventorySpool => ({
    id, masterId: "master-a", vendor: "Bambu Lab", material: "PLA", filamentName: "Basic", colorName: "Black",
    initialWeightGrams: 1000, remainingGrams: 640, ownershipType: "OWNED",
    status: id === "lent" ? "BORROWED" : "IN_STOCK", location: "Shelf A",
  }));
  for (const inventoryView of ["CARDS", "LIST"] as const) {
    const render = (loanedTo?: ReadonlyMap<string, string>) => renderToStaticMarkup(<I18nContext.Provider value={i18nValue}>
      <InventorySpoolCollection addSpoolDisabled={false} bulkSelectionActive={false}
        bulkSelectionDisabled={false} filteredSpools={spools} groupedSpools={groupInventorySpools(spools)}
        inventoryView={inventoryView} loading={false} loanedTo={loanedTo} onAddSpool={() => {}}
        onBulkSelectionChange={() => {}} onResetFilters={() => {}} onSelectRoll={() => {}}
        recentlyAddedSpoolId={null} resolvedTheme="dark" selectedSpoolId={null}
        selectedBulkSpoolIds={new Set()} totalSpoolCount={2} slotLabelById={new Map()} />
    </I18nContext.Provider>);
    assert.equal(render(new Map([["lent", "Alex"]])).match(/class="inventory-loaned-to"><svg.*?<\/svg>[^<]*: Alex<\/strong>/g)?.length, 1);
    // The loan list can arrive after the rolls. The status alone still shows the loan.
    assert.equal(render().match(/class="inventory-loaned-to"/g)?.length, 1);
  }
});

test("remaining meters consistently follow the configured low-stock threshold for every filament colour", () => {
  const cases = [
    {remainingGrams:null, lowStockThresholdGrams:200, status:"IN_STOCK", low:false},
    {remainingGrams:3, lowStockThresholdGrams:200, status:"IN_STOCK", low:true},
    {remainingGrams:70, lowStockThresholdGrams:50, status:"IN_STOCK", low:false},
    {remainingGrams:260, lowStockThresholdGrams:300, status:"IN_STOCK", low:true},
    {remainingGrams:200, lowStockThresholdGrams:200, status:"ASSIGNED", low:true},
    {remainingGrams:201, lowStockThresholdGrams:200, status:"ASSIGNED", low:false},
    {remainingGrams:0, lowStockThresholdGrams:200, status:"EMPTY", low:false},
    {remainingGrams:70, lowStockThresholdGrams:200, status:"BORROWED", low:false},
  ] as const;
  for(const inventoryView of ["CARDS","LIST"] as const) {
    for(const color of ["#000000","#FFFFFF","#FFC72C","#DA281F","#407EDB","multi(#E6005C,#2266FF)"]) {
      for(const scenario of cases) {
        const spool:InventorySpool={id:"meter-spool",masterId:"meter-master",vendor:"Generic",material:"PLA",filamentName:"Test",colorName:"Test",hexColor:color,initialWeightGrams:1000,ownershipType:"OWNED",...scenario};
        const html=renderToStaticMarkup(<I18nContext.Provider value={i18nValue}>
          <InventorySpoolCollection addSpoolDisabled={false} bulkSelectionActive={false} bulkSelectionDisabled={false}
            filteredSpools={[spool]} groupedSpools={groupInventorySpools([spool])} inventoryView={inventoryView}
            loading={false} onAddSpool={()=>{}} onBulkSelectionChange={()=>{}} onResetFilters={()=>{}} onSelectRoll={()=>{}}
            recentlyAddedSpoolId={null} resolvedTheme="dark" selectedSpoolId={null} selectedBulkSpoolIds={new Set()} totalSpoolCount={1}/>
        </I18nContext.Provider>);
        assert.equal(html.includes("inventory-low-indicator"), scenario.low);
        const meter=html.match(/<div class="inventory-remaining-fill[^>]+>/)?.[0];
        assert.ok(meter);
        if (scenario.remainingGrams === null) {
          assert.doesNotMatch(html, /inventory-roll-percent/);
          assert.match(html, /inventory-remaining-track is-unknown/);
        } else if (scenario.remainingGrams === 3) {
          assert.match(html, /&lt;1%/);
        }
        assert.equal(/\bis-low\b/.test(meter),scenario.low,`${inventoryView}: ${color}, ${scenario.remainingGrams}g, limit ${scenario.lowStockThresholdGrams}g`);
        assert.doesNotMatch(meter,/background|#[a-f0-9]{3,8}/i);
      }
    }
  }
});
