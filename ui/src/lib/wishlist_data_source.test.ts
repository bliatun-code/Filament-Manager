import assert from "node:assert/strict";
import test from "node:test";

import {
  buildWishlistDraft,
  canStockWishlistItem,
  createWishlistEntry,
  deleteWishlistEntry,
  filterWishlistCatalogMasters,
  filterWishlistItems,
  filterWishlistQueueItems,
  listWishlistCatalogMastersByVendor,
  loadWishlistItems,
  loadWishlistItemsSnapshot,
  normalizeWishlistReceiptQuantity,
  normalizeWishlistStatus,
  receiveWishlistEntry,
  selectWishlistCatalogMaster,
  summarizeWishlistQueue,
  updateWishlistEntryStatus,
} from "./wishlist_data_source";
import type {
  CreateWishlistItemInput,
  MasterCatalogRow,
  ReceiveWishlistItemInput,
  WishlistItemRow,
} from "./tauri_client";

function wishlistItem(id: string): WishlistItemRow {
  return {
    id,
    master_id: "master-1",
    status: "WISHLIST",
    desired_quantity: 1,
    note: null,
    created_at: "2026-04-01 10:00:00",
    updated_at: "2026-04-01 10:00:00",
    material: "PLA",
    filament_name: "Basic",
    color_name: "Gray",
    hex_color: "#808080",
    default_weight: 1000,
    vendor: "Generic",
  };
}

test("loadWishlistItems uses host wishlist in client mode", async () => {
  const calls: Array<{ baseUrl: string; libraryId: string | null | undefined; limit: number }> = [];
  const rows = await loadWishlistItems(
    { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1" },
    {
      fetchHostWishlist: async (baseUrl, libraryId, limit) => {
        calls.push({ baseUrl, libraryId, limit });
        return [wishlistItem("host-item")];
      },
    },
  );

  assert.deepEqual(calls, [{ baseUrl: "http://host", libraryId: "library-1", limit: 500 }]);
  assert.deepEqual(rows.map((row) => row.id), ["host-item"]);
});

test("loadWishlistItemsSnapshot reports a live host snapshot", async () => {
  const result = await loadWishlistItemsSnapshot(
    { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1" },
    {
      fetchHostWishlist: async () => [wishlistItem("host-item")],
    },
  );

  assert.equal(result.source, "LIVE");
  assert.deepEqual(result.rows.map((row) => row.id), ["host-item"]);
});

test("filterWishlistItems applies the queue status filter", () => {
  const wishlist = wishlistItem("wishlist");
  const onOrder = { ...wishlistItem("order"), status: "ON_ORDER" };
  const received = { ...wishlistItem("received"), status: "RECEIVED" };

  assert.deepEqual(
    filterWishlistItems([wishlist, onOrder, received], "ALL").map((item) => item.id),
    ["wishlist", "order", "received"],
  );
  assert.deepEqual(
    filterWishlistItems([wishlist, onOrder, received], "ON_ORDER").map((item) => item.id),
    ["order"],
  );
});

test("filterWishlistQueueItems searches names, colors, materials, and vendors inside status", () => {
  const ocean: WishlistItemRow = {
    ...wishlistItem("ocean"),
    status: "ON_ORDER",
    vendor: "eSUN",
    material: "PETG+",
    filament_name: "Ocean",
    color_name: "Teal",
  };
  const peach: WishlistItemRow = {
    ...wishlistItem("peach"),
    vendor: "Bambu Lab",
    material: "PLA",
    filament_name: "Matte",
    color_name: "Peach Pink",
  };
  const rows = [ocean, peach];

  assert.deepEqual(filterWishlistQueueItems(rows, "ALL", " ocean ").map((item) => item.id), [
    "ocean",
  ]);
  assert.deepEqual(filterWishlistQueueItems(rows, "ALL", "pink").map((item) => item.id), [
    "peach",
  ]);
  assert.deepEqual(filterWishlistQueueItems(rows, "ALL", "esun").map((item) => item.id), [
    "ocean",
  ]);
  assert.deepEqual(filterWishlistQueueItems(rows, "ALL", "pink  bambu pla").map((item) => item.id), [
    "peach",
  ]);
  assert.deepEqual(filterWishlistQueueItems(rows, "ALL", "pink esun"), []);
  assert.deepEqual(filterWishlistQueueItems(rows, "WISHLIST", "petg"), []);
  assert.deepEqual(filterWishlistQueueItems(rows, "ON_ORDER", "petg").map((item) => item.id), [
    "ocean",
  ]);
});

test("summarizeWishlistQueue counts known queue states", () => {
  assert.deepEqual(
    summarizeWishlistQueue([
      wishlistItem("wishlist"),
      { ...wishlistItem("order"), status: "ON_ORDER" },
      { ...wishlistItem("received"), status: "RECEIVED" },
      { ...wishlistItem("unknown"), status: "ARCHIVED" },
    ]),
    { all: 4, wishlist: 1, onOrder: 1, received: 1 },
  );
});

test("normalizeWishlistStatus keeps known queue states and falls back to wishlist", () => {
  assert.equal(normalizeWishlistStatus("WISHLIST"), "WISHLIST");
  assert.equal(normalizeWishlistStatus("ON_ORDER"), "ON_ORDER");
  assert.equal(normalizeWishlistStatus("RECEIVED"), "RECEIVED");
  assert.equal(normalizeWishlistStatus("ARCHIVED"), "WISHLIST");
});

test("canStockWishlistItem rejects already received wishlist rows", () => {
  assert.equal(canStockWishlistItem("WISHLIST"), true);
  assert.equal(canStockWishlistItem("ON_ORDER"), true);
  assert.equal(canStockWishlistItem("RECEIVED"), false);
});

test("normalizeWishlistReceiptQuantity keeps receipt counts inside the remaining quantity", () => {
  assert.equal(normalizeWishlistReceiptQuantity("2", 5), 2);
  assert.equal(normalizeWishlistReceiptQuantity("99", 3), 3);
  assert.equal(normalizeWishlistReceiptQuantity("200", 300), 100);
  assert.equal(normalizeWishlistReceiptQuantity("0", 3), 1);
  assert.equal(normalizeWishlistReceiptQuantity("invalid", 3), 1);
});

function catalogMaster(overrides: Partial<MasterCatalogRow> = {}): MasterCatalogRow {
  return {
    id: "master-1",
    material: "PLA",
    filament_name: "PLA Basic",
    color_name: "Gray",
    hex_color: "#808080",
    product_url: null,
    default_weight: 1000,
    vendor: "Bambu",
    is_discontinued: false,
    discontinued_at: null,
    ...overrides,
  };
}

test("buildWishlistDraft maps selected catalog masters", () => {
  assert.deepEqual(
    buildWishlistDraft({
      source: "bambu",
      selectedBambuMaster: catalogMaster({ id: "bambu-1", vendor: "Bambu" }),
    }),
    {
      master_id: "bambu-1",
      vendor: "Bambu",
      material: "PLA",
      filament_name: "PLA Basic",
      color_name: "Gray",
    },
  );
  assert.deepEqual(
    buildWishlistDraft({
      source: "esun",
      selectedEsunMaster: catalogMaster({ id: "esun-1", vendor: "eSUN" }),
    }),
    {
      master_id: "esun-1",
      vendor: "eSUN",
      material: "PLA",
      filament_name: "PLA Basic",
      color_name: "Gray",
    },
  );
});

test("buildWishlistDraft keeps the brand of other catalog filaments", () => {
  const selectedEsunMaster = catalogMaster({ id: "esun-1", vendor: "eSUN" });
  assert.equal(buildWishlistDraft({ source: "other", selectedEsunMaster }), null);
  const draft = buildWishlistDraft({
    source: "other",
    selectedEsunMaster,
    selectedOtherMaster: catalogMaster({ id: "spectrum-1", vendor: "Spectrum" }),
  });
  assert.equal(draft?.master_id, "spectrum-1");
  assert.equal(draft?.vendor, "Spectrum");
});

test("buildWishlistDraft maps manual details with defaults", () => {
  assert.equal(
    buildWishlistDraft({
      source: "manual",
      manualFilamentName: " ",
      manualColorName: "Blue",
    }),
    null,
  );
  assert.deepEqual(
    buildWishlistDraft({
      source: "manual",
      manualVendor: " ",
      manualMaterial: " ",
      manualFilamentName: " Tough ",
      manualColorName: " Blue ",
    }),
    {
      master_id: null,
      vendor: "Generic",
      material: "PLA",
      filament_name: "Tough",
      color_name: "Blue",
    },
  );
});

test("listWishlistCatalogMastersByVendor filters vendor and keeps active rows first", () => {
  const masters = [
    catalogMaster({
      id: "discontinued-a",
      color_name: "Amber",
      is_discontinued: true,
    }),
    catalogMaster({
      id: "active-z",
      color_name: "Zinc",
    }),
    catalogMaster({
      id: "other-vendor",
      vendor: "Generic",
    }),
    catalogMaster({
      id: "active-a",
      color_name: "Aqua",
    }),
  ];

  assert.deepEqual(
    listWishlistCatalogMastersByVendor(masters, "bambu").map((master) => master.id),
    ["active-a", "active-z", "discontinued-a"],
  );
});

test("filterWishlistCatalogMasters applies state and search filters", () => {
  const active = catalogMaster({ id: "active", color_name: "Blue" });
  const discontinued = catalogMaster({
    id: "discontinued",
    color_name: "Red",
    is_discontinued: true,
  });

  assert.deepEqual(
    filterWishlistCatalogMasters([active, discontinued], "ACTIVE", "").map(
      (master) => master.id,
    ),
    ["active"],
  );
  assert.deepEqual(
    filterWishlistCatalogMasters([active, discontinued], "DISCONTINUED", "red").map(
      (master) => master.id,
    ),
    ["discontinued"],
  );
});

test("selectWishlistCatalogMaster prefers selected id and falls back to first row", () => {
  const first = catalogMaster({ id: "first" });
  const second = catalogMaster({ id: "second" });

  assert.equal(selectWishlistCatalogMaster([first, second], "second")?.id, "second");
  assert.equal(selectWishlistCatalogMaster([first, second], "missing")?.id, "first");
  assert.equal(selectWishlistCatalogMaster([], "missing"), null);
});

test("loadWishlistItems uses local wishlist outside client host mode", async () => {
  const calls: Array<{ limit: number }> = [];
  const rows = await loadWishlistItems(
    { clientReadOnly: false, limit: 25 },
    {
      listLocalWishlist: async (limit) => {
        calls.push({ limit });
        return [wishlistItem("local-item")];
      },
    },
  );

  assert.deepEqual(calls, [{ limit: 25 }]);
  assert.deepEqual(rows.map((row) => row.id), ["local-item"]);
});

test("loadWishlistItems avoids local fallback when client host details are incomplete", async () => {
  const rows = await loadWishlistItems(
    { clientReadOnly: true, clientHostBaseUrl: "", clientLibraryId: "library-1" },
    {
      fetchCachedWishlist: async () => null,
      fetchHostWishlist: async () => {
        throw new Error("host wishlist should not load without a complete target");
      },
      listLocalWishlist: async () => {
        throw new Error("local wishlist should not load in client mode");
      },
    },
  );

  assert.deepEqual(rows, []);
});

test("loadWishlistItemsSnapshot reports offline when client host details are incomplete", async () => {
  const result = await loadWishlistItemsSnapshot(
    { clientReadOnly: true, clientHostBaseUrl: "", clientLibraryId: "library-1" },
    {
      fetchHostWishlist: async () => {
        throw new Error("host wishlist should not load without a complete target");
      },
      listLocalWishlist: async () => {
        throw new Error("local wishlist should not load in client mode");
      },
    },
  );

  assert.deepEqual(result, { rows: [], source: "OFFLINE" });
});

test("loadWishlistItems ignores unscoped cache when client host details are incomplete", async () => {
  const rows = await loadWishlistItems(
    { clientReadOnly: true, clientHostBaseUrl: "", clientLibraryId: "library-1" },
    {
      fetchCachedWishlist: async () => ({
        captured_at: "cached-at",
        rows: [wishlistItem("cached-item")],
      }),
      fetchHostWishlist: async () => {
        throw new Error("host wishlist should not load without a complete target");
      },
      listLocalWishlist: async () => {
        throw new Error("local wishlist should not load in client mode");
      },
    },
  );

  assert.deepEqual(rows, []);
});

test("loadWishlistItems falls back to cached wishlist when host load fails", async () => {
  const rows = await loadWishlistItems(
    {
      clientReadOnly: true,
      clientHostBaseUrl: "http://host",
      clientLibraryId: "library-1",
      clientTargetGeneration: 7,
    },
    {
      fetchHostWishlist: async () => {
        throw new Error("host wishlist unavailable");
      },
      fetchCachedWishlist: async () => ({
        captured_at: "cached-at",
        rows: [wishlistItem("cached-item")],
      }),
      listLocalWishlist: async () => {
        throw new Error("local wishlist should not load in client mode");
      },
    },
  );

  assert.deepEqual(rows.map((row) => row.id), ["cached-item"]);
});

test("loadWishlistItemsSnapshot identifies cached fallback rows", async () => {
  const result = await loadWishlistItemsSnapshot(
    {
      clientReadOnly: true,
      clientHostBaseUrl: "http://host",
      clientLibraryId: "library-1",
      clientTargetGeneration: 7,
    },
    {
      fetchHostWishlist: async () => {
        throw new Error("host wishlist unavailable");
      },
      fetchCachedWishlist: async () => ({
        captured_at: "cached-at",
        rows: [wishlistItem("cached-item")],
      }),
    },
  );

  assert.equal(result.source, "CACHED");
  assert.deepEqual(result.rows.map((row) => row.id), ["cached-item"]);
});

test("loadWishlistItemsSnapshot reports offline instead of throwing without a cache", async () => {
  const result = await loadWishlistItemsSnapshot(
    {
      clientReadOnly: true,
      clientHostBaseUrl: "http://host",
      clientLibraryId: "library-1",
      clientTargetGeneration: 7,
    },
    {
      fetchHostWishlist: async () => {
        throw new Error("host wishlist unavailable");
      },
      fetchCachedWishlist: async () => null,
    },
  );

  assert.deepEqual(result, { rows: [], source: "OFFLINE" });
});

test("loadWishlistItems preserves its legacy host failure behavior without a cache", async () => {
  await assert.rejects(
    () =>
      loadWishlistItems(
        {
          clientReadOnly: true,
          clientHostBaseUrl: "http://host",
          clientLibraryId: "library-1",
          clientTargetGeneration: 7,
        },
        {
          fetchHostWishlist: async () => {
            throw new Error("host wishlist unavailable");
          },
          fetchCachedWishlist: async () => null,
        },
      ),
    /host wishlist unavailable/,
  );
});

function wishlistInput(overrides: Partial<CreateWishlistItemInput> = {}): CreateWishlistItemInput {
  return {
    id: "wish-1",
    master_id: "master-1",
    vendor: "Generic",
    material: "PLA",
    filament_name: "Basic",
    color_name: "Gray",
    quantity: 1,
    note: null,
    ...overrides,
  };
}

test("createWishlistEntry routes client writes to the host", async () => {
  const calls: Array<{
    baseUrl: string;
    libraryId: string;
    targetGeneration: number;
    input: CreateWishlistItemInput;
  }> = [];
  const input = wishlistInput();

  await createWishlistEntry(
    input,
    { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1", clientTargetGeneration: 7 },
    {
      createHostWishlistItem: async (target, createInput) => {
        calls.push({ ...target, input: createInput });
      },
    },
  );

  assert.deepEqual(calls, [{ baseUrl: "http://host", libraryId: "library-1", targetGeneration: 7, input }]);
});

test("createWishlistEntry uses local writes outside client mode", async () => {
  const calls: CreateWishlistItemInput[] = [];
  const input = wishlistInput({ id: "local-wish" });

  await createWishlistEntry(
    input,
    { clientReadOnly: false, libraryMode: "STANDALONE", clientLibraryId: "local", clientTargetGeneration: 1 },
    {
      createLocalWishlistItem: async (createInput) => {
        calls.push(createInput);
      },
    },
  );

  assert.deepEqual(calls, [input]);
});

test("updateWishlistEntryStatus routes status changes to the host", async () => {
  const calls: Array<{ baseUrl: string; libraryId: string; targetGeneration: number; itemId: string; status: string }> = [];

  await updateWishlistEntryStatus(
    { item_id: "wish-1", status: "RECEIVED" },
    { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1", clientTargetGeneration: 7 },
    {
      updateHostWishlistItemStatus: async (target, input) => {
        calls.push({ ...target, itemId: input.item_id, status: input.status });
      },
    },
  );

  assert.deepEqual(calls, [{ baseUrl: "http://host", libraryId: "library-1", targetGeneration: 7, itemId: "wish-1", status: "RECEIVED" }]);
});

test("receiveWishlistEntry uses the same quantity contract for host and local writes", async () => {
  const hostCalls: Array<{ baseUrl: string; input: ReceiveWishlistItemInput }> = [];
  const purchaseMetadata = {
    purchase_price: 249.5,
    purchase_currency: "NOK",
    purchase_date: "2026-08-21",
    batch_code: "LOT-7",
    supplier_reference: "PO-42",
  };
  const hostResult = await receiveWishlistEntry(
    { item_id: "wish-host", quantity: 2, purchase_metadata: purchaseMetadata, home_location: "QA Dry box" },
    { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1", clientTargetGeneration: 7 },
    {
      receiveHostWishlistItem: async (target, input) => {
        assert.equal(target.targetGeneration, 7);
        const baseUrl = target.baseUrl;
        hostCalls.push({ baseUrl, input });
        return {
          spool_ids: ["spool-1", "spool-2"],
          received_quantity: 2,
          remaining_quantity: 1,
          status: "ON_ORDER",
        };
      },
    },
  );
  assert.deepEqual(hostCalls, [
    {
      baseUrl: "http://host",
      input: {
        item_id: "wish-host",
        quantity: 2,
        purchase_metadata: purchaseMetadata,
        home_location: "QA Dry box",
      },
    },
  ]);
  assert.equal(hostResult.remaining_quantity, 1);

  const localCalls: ReceiveWishlistItemInput[] = [];
  const localResult = await receiveWishlistEntry(
    { item_id: "wish-local", quantity: 1, home_location: "QA Shelf A" },
    { clientReadOnly: false, libraryMode: "STANDALONE", clientLibraryId: "local", clientTargetGeneration: 1 },
    {
      receiveLocalWishlistItem: async (input) => {
        localCalls.push(input);
        return {
          spool_ids: ["spool-3"],
          received_quantity: 1,
          remaining_quantity: 0,
          status: "RECEIVED",
        };
      },
    },
  );
  assert.deepEqual(localCalls, [{ item_id: "wish-local", quantity: 1, home_location: "QA Shelf A" }]);
  assert.equal(localResult.status, "RECEIVED");
});

test("wishlist receipt Host rejection never writes to the local shadow library", async () => {
  let localCalls = 0;
  await assert.rejects(receiveWishlistEntry(
    { item_id: "wish-host", quantity: 1, home_location: "QA Dry box" },
    { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1", clientTargetGeneration: 7 },
    {
      receiveHostWishlistItem: async () => { throw new Error("Host capability unavailable"); },
      receiveLocalWishlistItem: async () => {
        localCalls += 1;
        throw new Error("unexpected local write");
      },
    },
  ), /Host capability unavailable/);
  assert.equal(localCalls, 0);
});

test("deleteWishlistEntry routes deletes to the host", async () => {
  const calls: unknown[] = [];

  await deleteWishlistEntry(
    "wish-1",
    { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1", clientTargetGeneration: 7 },
    {
      deleteHostWishlistItem: async (target, itemId) => {
        calls.push({ ...target, itemId });
      },
    },
  );

  assert.deepEqual(calls, [{ baseUrl: "http://host", libraryId: "library-1", targetGeneration: 7, itemId: "wish-1" }]);
});

test("wishlist host mutations reject missing client host details", async () => {
  await assert.rejects(
    () => createWishlistEntry(wishlistInput(), { clientReadOnly: true, clientHostBaseUrl: "" }),
    /common\.invalid_request/,
  );
  await assert.rejects(
    () =>
      receiveWishlistEntry(
        { item_id: "wish-1", quantity: 1 },
        { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library-1" },
      ),
    /wishlist\.receive\.not_sent/,
  );
  await assert.rejects(
    () =>
      updateWishlistEntryStatus(
        { item_id: "wish-1", status: "RECEIVED" },
        { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: " " },
      ),
    /common\.invalid_request/,
  );
  await assert.rejects(
    () =>
      deleteWishlistEntry("wish-1", {
        clientReadOnly: true,
        clientHostBaseUrl: "http://host",
        clientLibraryId: "library-1",
      }),
    /common\.invalid_request/,
  );
});

test("paired purchase writes require the displayed generation and honor a reviewed target", async () => {
  const options = { clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library" };
  const unexpected = async () => { throw new Error("unexpected write"); };
  const dependencies = {
    createHostWishlistItem: unexpected, createLocalWishlistItem: unexpected,
    updateHostWishlistItemStatus: unexpected, updateLocalWishlistItemStatus: unexpected,
  };
  await assert.rejects(createWishlistEntry(wishlistInput(), options, dependencies), /common\.invalid_request/);
  await assert.rejects(updateWishlistEntryStatus({ item_id: "one", status: "ON_ORDER" }, options, dependencies), /common\.invalid_request/);
  await assert.rejects(createWishlistEntry(wishlistInput(), {
    ...options, clientTargetGeneration: 3,
    reviewedTarget: { mode: "CLIENT", host_base_url: "http://host", library_id: "library", target_generation: 1 },
  }, dependencies), /common\.invalid_request/);
});

test("an explicitly reviewed purchase target supplies the generation for creation", async () => {
  const reviewedTarget = { mode: "CLIENT", host_base_url: "http://host", library_id: "library", target_generation: 4 };
  const calls: number[] = [];
  await createWishlistEntry(wishlistInput(), {
    clientReadOnly: true, clientHostBaseUrl: "http://host", clientLibraryId: "library", reviewedTarget,
  }, { createHostWishlistItem: async target => { calls.push(target.targetGeneration); } });
  assert.deepEqual(calls, [4]);
});
