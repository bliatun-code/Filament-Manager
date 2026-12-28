import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createInitialCompanionState } from "./session_state.js";
import { renderAddFilamentTaskSheetBody, renderStorageShell } from "./storage_shell.js";

const storageShellSource = readFileSync(new URL("./storage_shell.js", import.meta.url), "utf8");

function createSpoolRow(id, overrides = {}) {
  return {
    spool: {
      id,
      status: "IN_STOCK",
      ownership_type: "OWNED",
      owner_name: "",
      qr_code: "",
      location_id: "Shelf A",
      remaining_g: 850,
      ...overrides.spool,
    },
    master: {
      material: "PLA",
      filament_name: "Basic",
      color_name: "White",
      vendor: "Bambu",
      ...overrides.master,
    },
    location_name: overrides.location_name ?? null,
    home_location_name: overrides.home_location_name ?? null,
  };
}

function renderShell(overrides = {}) {
  const state = {
    ...createInitialCompanionState(),
    ...overrides.state,
  };
  state.borrowedInDraft = overrides.state?.borrowedInDraft ?? createInitialCompanionState().borrowedInDraft;
  state.catalogMasters = overrides.state?.catalogMasters ?? [];
  state.wishlistItems = overrides.state?.wishlistItems ?? [];

  return renderStorageShell({
    state,
    spools: overrides.spools ?? [createSpoolRow("spool-1")],
    selectedSpool: "selectedSpool" in overrides ? overrides.selectedSpool : createSpoolRow("spool-1"),
    escapeHtml: (value) => String(value ?? ""),
    formatGrams: (value) => `${value ?? 0} g`,
    formatPlacementLabel: (value) => value || "Unplaced",
    ownershipLabel: (spool) => (spool.ownership_type === "BORROWED_IN" ? "Borrowed in" : "Owned"),
  });
}

test("storage shell keeps search and primary actions close to the spool list", () => {
  const html = renderShell({
    state: {
      search: "pla",
    },
  });

  assert.match(html, /Inventory/);
  assert.match(html, /Add spool/);
  assert.doesNotMatch(html, /Scan QR/);
  assert.doesNotMatch(html, /data-action="start-loan-(?:picker|create)"/);
  assert.doesNotMatch(html, />Lend spool</);
  assert.match(html, /data-action="select-spool"/);
  assert.doesNotMatch(html, /Selected spool/);
  assert.doesNotMatch(html, /Browse inventory and open the spool you need\./);
});

test("inventory shows the page heading on phones and keeps the result count beside search on every layout", () => {
  for (const layoutMode of ["phone", "tablet", "desktop"]) {
    const html = renderShell({ state: { layoutMode } });
    const heading = layoutMode === "phone" ? "<h1>Inventory</h1>" : '<h1 class="sr-only">Inventory</h1>';
    assert.ok(html.includes(heading), layoutMode);
    assert.match(html, /class="storage-controls">[\s\S]*?1 visible[\s\S]*?id="companion-inventory-search"/);
  }
});

test("storage keeps its associated search label without repeating the visible placeholder", () => {
  const shellHtml = renderShell();
  assert.match(
    shellHtml,
    /<label class="search-field toolbar-search" for="companion-inventory-search">[\s\S]*?<span class="search-field-label visually-hidden">Search filament, color, owner, or placement<\/span>[\s\S]*?<input[\s\S]*?id="companion-inventory-search"[\s\S]*?name="inventory-search"[\s\S]*?type="search"/,
  );

  const state = createInitialCompanionState();
  const catalogHtml = renderAddFilamentTaskSheetBody(
    state,
    false,
    (value) => String(value ?? ""),
  );
  assert.match(
    catalogHtml,
    /<label class="search-field" for="companion-filament-catalog-search">[\s\S]*?<span class="search-field-label visually-hidden">Search material, color, or filament code<\/span>[\s\S]*?<input[\s\S]*?id="companion-filament-catalog-search"[\s\S]*?name="filament-catalog-search"/,
  );
});

test("storage shell routes empty states through shared companion cards", () => {
  assert.match(storageShellSource, /renderCompanionStateCard/);
  assert.doesNotMatch(storageShellSource, /<div class="(?:empty-card|info-card)"/);

  const html = renderShell({
    spools: [],
  });

  assert.match(html, /class="empty-card"><svg[\s\S]*?0 spools/);
  assert.doesNotMatch(html, /clear-inventory-search|matched the current search/);
});

test("storage shell shows the selected hidden banner when a search hides the active spool", () => {
  const html = renderShell({
    state: {
      search: "PETG",
      loanHistory: [{ loan: { spool_id: "spool-1" } }],
    },
    spools: [createSpoolRow("spool-2", { master: { material: "PETG" } })],
    selectedSpool: createSpoolRow("spool-1"),
  });

  assert.match(html, /Selected spool hidden/);
  assert.match(html, /850 g/);
  assert.match(html, /Shelf A/);
  assert.match(html, /data-root-flow="loans"/);
  assert.match(html, /data-action="open-current-detail"/);
  assert.match(html, /Detail/);
});

test("storage shell renders Host location names instead of opaque location ids", () => {
  const named = createSpoolRow("spool-named", {
    spool: {
      location_id: "location_aaaaaaaa",
      home_location_id: "location_bbbbbbbb",
    },
    location_name: "Dry box",
    home_location_name: "Shelf 2",
  });
  const html = renderShell({ spools: [named], selectedSpool: named });

  assert.match(html, /Dry box/);
  assert.match(html, /Home: Shelf 2/);
  assert.doesNotMatch(html, />location_aaaaaaaa</);
  assert.doesNotMatch(html, />location_bbbbbbbb</);
});

test("storage shell localizes hidden selection recovery in norwegian", () => {
  const html = renderShell({
    state: {
      locale: "nb",
      search: "PETG",
      loanHistory: [{ loan: { spool_id: "spool-1" } }],
    },
    spools: [createSpoolRow("spool-2", { master: { material: "PETG" } })],
    selectedSpool: createSpoolRow("spool-1"),
  });

  assert.match(html, /role="status">\s*1 rull\s*</);
  assert.match(html, /Valgt rull er skjult/);
  assert.match(html, /forblir valgt for detaljer, printerspor og utlån/);
  assert.match(html, /Tøm søk/);
  assert.match(html, /data-root-flow="loans"[\s\S]*Utlån/);
  assert.match(html, /Detaljer/);
});

test("storage shell localizes borrowed-in row owner metadata", () => {
  const html = renderShell({
    state: {
      locale: "nb",
    },
    spools: [
      createSpoolRow("borrowed-1", {
        spool: {
          ownership_type: "BORROWED_IN",
          owner_name: "Erik",
        },
      }),
    ],
    selectedSpool: createSpoolRow("borrowed-1", {
      spool: {
        ownership_type: "BORROWED_IN",
        owner_name: "Erik",
      },
    }),
  });

  assert.match(html, /Lånt fra Erik/);
});

test("an empty search offers one reset with or without a hidden selection", () => {
  const html = renderShell({
    state: { search: "not-in-stock" },
    spools: [],
    selectedSpool: null,
  });

  assert.match(html, /No local spools matched the current search/);
  assert.equal((html.match(/clear-inventory-search/g) || []).length, 1);
  const withSelection = renderShell({ state: { search: "no-match" }, spools: [] });
  assert.equal((withSelection.match(/clear-inventory-search/g) || []).length, 1);
});

test("storage shell bounds a 10,000-spool render while keeping the full total visible", () => {
  const spools = Array.from({ length: 10_000 }, (_, index) =>
    createSpoolRow(`spool-${index}`),
  );
  const html = renderShell({
    spools,
    selectedSpool: spools[0],
  });

  assert.equal((html.match(/data-action="select-spool"/g) || []).length, 150);
  assert.match(html, /10000 visible/);
  assert.match(html, /data-action="show-more-inventory"/);
  assert.match(html, />\+150 · 300\/10000</);
});

test("add filament task sheet exposes stock and wishlist flows from the same selection", () => {
  const state = createInitialCompanionState();
  state.catalogMasters = [
    {
      id: "master-1",
      material: "PLA",
      filament_name: "Basic",
      color_name: "Blue",
      hex_color: "#2563EB",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];
  state.wishlistItems = [
    {
      id: "wish-1",
      master_id: "master-1",
      material: "PLA",
      filament_name: "Basic",
      color_name: "Blue",
      vendor: "Bambu",
      status: "WISHLIST",
      quantity: 2,
      note: "Restock",
      created_at: "",
      updated_at: "",
    },
  ];
  const html = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(html, /data-action="set-filament-source"/);
  assert.match(html, /data-action="select-master"/);
  assert.match(html, /data-action="set-filament-ownership"/);
  assert.ok(html.indexOf('data-collapsible="wishlist-queue"') < html.indexOf('class="add-spool-source-head"'));
  assert.match(html, /class="wishlist-count">1</);
  assert.match(html, /add-spool-wishlist-row-head">\s*<img class="companion-spool-visual"/);
  assert.match(html, /data-wishlist-status="WISHLIST" aria-pressed="true"/);
  assert.match(html, /data-action="wishlist-update-status"/);
  assert.match(html, /data-action="wishlist-stock-form"/);
  assert.match(html, /data-form-key="wishlist-stock:wish-1"/);
  assert.match(html, /name="received-quantity"\s+type="number"\s+required/);
  assert.match(html, /type="button" data-action="wishlist-receive-all"/);
  assert.match(html, /max="2"/);
  assert.match(html, /Purchase details \(optional\)/);
  assert.match(html, /saved to every roll received in this action/);
  assert.match(html, /name="purchase_price"/);
  assert.match(html, /name="purchase_currency"/);
  assert.match(html, /name="purchase_date"/);
  assert.match(html, /name="batch_code"/);
  assert.match(html, /name="supplier_reference"/);
  assert.match(html, /data-collapsible="wishlist-receipt:wish-1"/);
  assert.match(html, /data-action="wishlist-delete"/);
  assert.match(html, /data-action="add-spool-form"/);
  assert.match(html, /data-action="wishlist-item-form"/);
  assert.match(html, /filter-chip-button add-spool-filter-button/);
  assert.match(html, /surface-card companion-selection-card swatch-surface add-spool-section add-spool-selection-card/);
  assert.match(html, /companion-selection-card-head/);
  assert.match(html, /class="primary-button swatch-action-button" type="submit"/);
  assert.match(html, /class="secondary-button swatch-action-button" type="submit"/);
  assert.match(html, /Add spool to inventory/);
  assert.match(html, /Home location \(optional\)/);
  assert.match(html, /Add current selection to wishlist/);
});

test("a pending legacy receipt offers Host review in place of a second stock action", () => {
  const state = createInitialCompanionState();
  state.wishlistItems = [{
    id: "wish-1", material: "PLA", filament_name: "Basic", color_name: "Blue",
    vendor: "Bambu", status: "ON_ORDER", quantity: 2, created_at: "", updated_at: "",
  }];
  const pendingReceipt = { requiresReview: true, requestId: "request" };
  const html = renderAddFilamentTaskSheetBody(
    state, false, (value) => String(value ?? ""), itemId => itemId === "wish-1" ? pendingReceipt : null,
  );
  assert.match(html, /Check the order on the Host before receiving any remaining rolls/);
  assert.match(html, /data-action="wishlist-receipt-reviewed"/);
  assert.match(html, /I checked the order on the Host/);
  assert.doesNotMatch(html, /data-action="wishlist-stock-form"/);
});

test("wishlist purchase receipt fields localize in norwegian", () => {
  const state = createInitialCompanionState();
  state.locale = "nb";
  state.wishlistItems = [
    {
      id: "wish-nb",
      status: "ON_ORDER",
      quantity: 1,
      material: "PLA",
      filament_name: "Basic",
      color_name: "Blå",
      vendor: "Bambu",
    },
  ];

  const html = renderAddFilamentTaskSheetBody(
    state,
    false,
    (value) => String(value ?? ""),
  );

  assert.match(html, /Innkjøpsdetaljer \(valgfritt\)/);
  assert.match(html, /Pris per rull/);
  assert.match(html, /Leverandørreferanse/);
});

test("add filament task sheet keeps Bambu filament code lookup in catalog search without help card", () => {
  const state = createInitialCompanionState();
  state.catalogMasters = [
    {
      id: "master-code",
      material: "TPU",
      filament_name: "TPU for AMS",
      color_name: "Yellow (53400)",
      hex_color: "#FACC15",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];

  const initialHtml = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));
  assert.ok(
    initialHtml.indexOf('name="filament-catalog-search"') <
      initialHtml.indexOf("add-spool-catalog-list"),
  );
  assert.match(initialHtml, /Search material, color, or filament code/);
  assert.doesNotMatch(initialHtml, /add-spool-code-lookup/);
  assert.doesNotMatch(initialHtml, /add-spool-code-details/);
  assert.doesNotMatch(initialHtml, /name="filament-code-search"/);
  assert.doesNotMatch(initialHtml, /Find this field on the box label/);
  assert.doesNotMatch(initialHtml, /Manual lookup from the box label/);
  assert.doesNotMatch(initialHtml, /camera/i);
  assert.doesNotMatch(initialHtml, /webcam/i);

  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    catalogSearch: "53400",
  };
  const lookupHtml = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));
  assert.match(lookupHtml, /name="filament-catalog-search"[\s\S]*value="53400"/);
  assert.match(lookupHtml, /name="filament-master-id" value="master-code"/);
  assert.match(lookupHtml, /TPU for AMS/);
  assert.doesNotMatch(lookupHtml, /add-spool-code-lookup/);
  assert.doesNotMatch(lookupHtml, /add-spool-code-details/);
  assert.doesNotMatch(lookupHtml, /One active Bambu catalog entry matched and is selected/);
});

test("add filament task sheet localizes Bambu code catalog search in Norwegian without help card", () => {
  const state = createInitialCompanionState();
  state.locale = "nb";
  state.catalogMasters = [
    {
      id: "master-code",
      material: "TPU",
      filament_name: "TPU for AMS",
      color_name: "Yellow (53400)",
      hex_color: "#FACC15",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];

  const html = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(html, /Søk etter materiale, farge eller filamentkode/);
  assert.doesNotMatch(html, /femsifrede koden/);
  assert.doesNotMatch(html, /Filament Code/);
  assert.doesNotMatch(html, /eskeetiketten/);
  assert.doesNotMatch(html, /Manuelt oppslag fra eskeetiketten/);
  assert.doesNotMatch(html, /Skriv koden i/);
  assert.doesNotMatch(html, /add-spool-code-lookup/);
  assert.doesNotMatch(html, /add-spool-code-details/);
  assert.doesNotMatch(html, /camera/i);
  assert.doesNotMatch(html, /webcam/i);
});

test("add filament task sheet selects the active Bambu code match when discontinued history exists", () => {
  const state = createInitialCompanionState();
  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    catalogSearch: "53400",
  };
  state.catalogMasters = [
    {
      id: "old-yellow",
      material: "PLA",
      filament_name: "PLA Basic",
      color_name: "Old Yellow (53400)",
      hex_color: "#D97706",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: true,
      discontinued_at: "2024-01-01T00:00:00Z",
    },
    {
      id: "active-yellow",
      material: "TPU",
      filament_name: "TPU for AMS",
      color_name: "Yellow (53400)",
      hex_color: "#FACC15",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];

  const html = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(html, /name="filament-master-id" value="active-yellow"/);
  assert.match(html, /TPU for AMS/);
  assert.doesNotMatch(html, /One active Bambu catalog entry matched and is selected/);
  assert.doesNotMatch(html, /add-spool-code-lookup/);
  assert.doesNotMatch(html, /old-yellow/);
  assert.doesNotMatch(html, /Old Yellow/);
});

test("add filament task sheet keeps Bambu filament code lookup scoped to Bambu source", () => {
  const state = createInitialCompanionState();
  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    source: "esun",
    catalogSearch: "53400",
  };
  state.catalogMasters = [
    {
      id: "master-bambu-code",
      material: "TPU",
      filament_name: "TPU for AMS",
      color_name: "Yellow (53400)",
      hex_color: "#FACC15",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
    {
      id: "master-esun",
      material: "PLA",
      filament_name: "PLA+",
      color_name: "Yellow",
      hex_color: "#FBBF24",
      product_url: null,
      default_weight: 1000,
      vendor: "eSUN",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];

  const html = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.doesNotMatch(html, /add-spool-code-lookup/);
  assert.doesNotMatch(html, /Find this field on the box label/);
  assert.doesNotMatch(html, /One active Bambu catalog entry matched/);
  assert.doesNotMatch(html, /name="filament-master-id" value="master-bambu-code"/);
  assert.match(html, /No catalog entries match this vendor filter/);
});

test("add filament task sheet requires explicit row selection for ambiguous Bambu codes", () => {
  const state = createInitialCompanionState();
  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    catalogSearch: "65103",
  };
  state.catalogMasters = [
    {
      id: "petg-black",
      material: "PETG",
      filament_name: "PETG HF",
      color_name: "Black (65103)",
      hex_color: "#111111",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
    {
      id: "pla-black",
      material: "PLA",
      filament_name: "PLA Basic",
      color_name: "Black (65103)",
      hex_color: "#000000",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];

  const reviewHtml = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(reviewHtml, /class="catalog-code-review" role="status">\s*<strong>65103<\/strong>\s*Choose a catalog row \(2\)/);
  assert.match(reviewHtml, /data-master-id="petg-black"/);
  assert.match(reviewHtml, /data-master-id="pla-black"/);
  assert.match(reviewHtml, /name="filament-master-id" value=""/);
  assert.match(reviewHtml, /Choose a catalog row/);
  assert.doesNotMatch(reviewHtml, /This code is used by several active Bambu catalog entries/);
  assert.doesNotMatch(reviewHtml, /add-spool-code-lookup/);
  assert.match(
    reviewHtml,
    /<button class="primary-button swatch-action-button" type="submit" disabled>\s*Add spool to inventory/,
  );

  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    selectedMasterId: "pla-black",
  };
  const selectedHtml = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(selectedHtml, /name="filament-master-id" value="pla-black"/);
  assert.doesNotMatch(selectedHtml, /Choose a catalog row/);
  assert.doesNotMatch(
    selectedHtml,
    /<button class="primary-button swatch-action-button" type="submit" disabled>\s*Add spool to inventory/,
  );
});

test("add filament task sheet surfaces discontinued-only Bambu code matches under active filter", () => {
  const state = createInitialCompanionState();
  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    catalogSearch: "12345",
    catalogStatusFilter: "ACTIVE",
  };
  state.catalogMasters = [
    {
      id: "master-old",
      material: "PLA",
      filament_name: "PLA Basic",
      color_name: "Old Red (12345)",
      hex_color: "#B91C1C",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: true,
      discontinued_at: "2024-01-01T00:00:00Z",
    },
  ];

  const html = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(html, /Old Red \(12345\)/);
  assert.match(html, /Discontinued/);
  assert.match(html, /name="filament-master-id" value=""/);
  assert.match(html, /Choose a catalog row/);
  assert.doesNotMatch(html, /Only discontinued Bambu catalog entries use this code/);
  assert.doesNotMatch(html, /add-spool-code-lookup/);

  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    selectedMasterId: "master-old",
  };
  const selectedHtml = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(selectedHtml, /name="filament-master-id" value="master-old"/);
  assert.doesNotMatch(selectedHtml, /Only discontinued Bambu catalog entries use this code/);
  assert.doesNotMatch(selectedHtml, /add-spool-code-lookup/);
  assert.doesNotMatch(selectedHtml, /Choose a catalog row/);
  assert.doesNotMatch(
    selectedHtml,
    /<button class="primary-button swatch-action-button" type="submit" disabled>\s*Add spool to inventory/,
  );
});

test("add filament task sheet blocks Bambu filament codes with no catalog match", () => {
  const state = createInitialCompanionState();
  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    catalogSearch: "99999",
  };
  state.catalogMasters = [
    {
      id: "master-code",
      material: "TPU",
      filament_name: "TPU for AMS",
      color_name: "Yellow (53400)",
      hex_color: "#FACC15",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];

  const html = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(html, /name="filament-master-id" value=""/);
  assert.match(html, /No catalog entries match this vendor filter/);
  assert.match(html, /Choose a catalog row/);
  assert.doesNotMatch(html, /No Bambu catalog entry uses this filament code yet/);
  assert.doesNotMatch(html, /add-spool-code-lookup/);
  assert.match(
    html,
    /<button class="primary-button swatch-action-button" type="submit" disabled>\s*Add spool to inventory/,
  );
});

test("add filament task sheet localizes key copy in norwegian", () => {
  const state = createInitialCompanionState();
  state.locale = "nb";
  state.borrowedInDraft = {
    ...state.borrowedInDraft,
    source: "manual",
    material: "PLA",
    filamentName: "Basic",
    colorName: "Blå",
  };
  state.catalogMasters = [
    {
      id: "master-1",
      material: "PLA",
      filament_name: "Basic",
      color_name: "Blå",
      hex_color: "#2563EB",
      product_url: null,
      default_weight: 1000,
      vendor: "Bambu",
      is_discontinued: false,
      discontinued_at: null,
    },
  ];
  const html = renderAddFilamentTaskSheetBody(state, false, (value) => String(value ?? ""));

  assert.match(html, /data-action="set-filament-source"/);
  assert.match(html, /Materiale/);
  assert.match(html, /Filamentnavn/);
  assert.match(html, /Legg rull i lager/);
  assert.match(html, /Hjemmeplassering \(valgfritt\)/);
  assert.match(html, /Ønskeliste \/ bestillingskø/);
});

test("weight bars distinguish missing measurements, empty rolls and the Host low-stock threshold", () => {
  const render = (grams, status = "IN_STOCK") => renderShell({
    spools: [{
      ...createSpoolRow("meter", { spool: { remaining_g: grams, initial_weight_g: 500, status } }),
      low_stock_threshold_g: 100,
    }],
  });
  assert.doesNotMatch(render(null), /companion-remaining-track/);
  assert.match(render(0), /data-low="true"[^>]*><span style="width:0%"/);
  assert.match(render(100), /data-low="true"[^>]*><span style="width:20%"/);
  assert.match(render(100, "BORROWED"), /data-low="false"/);
  assert.match(render(560), /data-low="false"[^>]*><span style="width:100%"/);
});

test("catalog searches combine words and swatch codes without selecting another box code", () => {
  const state = createInitialCompanionState();
  const master = { vendor:"Bambu", material:"PLA", filament_name:"PLA Basic", default_weight:750 };
  state.catalogMasters = [
    { ...master, id:"blue", color_name:"Deep Blue", hex_color:"#12345A" },
    { ...master, id:"white", color_name:"White (12345)", hex_color:"#FFFFFF" },
  ];
  for (const query of ["blue   PLA", "basic #12345a"]) {
    state.borrowedInDraft.catalogSearch = query;
    const html = renderAddFilamentTaskSheetBody(state, false, String);
    assert.match(html, /name="filament-master-id" value="blue"/);
    assert.match(html, /#12345A · 750 g/);
    assert.doesNotMatch(html, /data-master-id="white"/);
  }
});

test("storage offers only filters that find rolls and explains an empty result", () => {
  const spools = [
    createSpoolRow("spool-1"),
    createSpoolRow("spool-2", { spool: { status: "BORROWED" } }),
  ];
  const html = renderShell({ state: { spools }, spools });
  assert.match(html, /<select[^>]*name="inventory-filter" aria-label="Filters"/);
  assert.match(html, /<option value="ALL" selected>All 2<\/option>\s*<option value="LOANED">Loaned out 1<\/option>\s*<\/select>/);

  const plain = renderShell({ state: { spools: [spools[0]] }, spools: [spools[0]] });
  assert.doesNotMatch(plain, /inventory-filter/);

  const empty = renderShell({ state: { spools: [spools[0]], inventoryFilter: "LOANED" }, spools: [] });
  assert.match(empty, /No spools match current filters\./);
  assert.match(empty, /<option value="LOANED" selected>Loaned out 0</);
  assert.match(empty, /Selected spool hidden/);
});
