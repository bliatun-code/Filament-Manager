import test from "node:test";
import assert from "node:assert/strict";
import {
  formatInventoryOwnershipLabel,
  formatInventoryOwnershipSummary,
  formatInventoryStatusLabel,
  formatInventoryDisplayTitle,
  formatMasterDisplayTitle,
  formatRollReference,
  filterInventorySpools,
  inventoryOwnershipTone,
  inventoryStatusTone,
  isInventorySpoolLoanedOut,
  hasInventorySpoolLoan,
  isInventorySpoolLoanTrackingCandidate,
  isInventorySpoolLowStockCandidate,
  isInventorySpoolVisibleForStatusFilter,
  normalizeDisplayToken,
  remainingBarClass,
  resolveInventoryCollectionEmptyState,
  spoolRemainingRatio,
  type InventorySpool,
} from "./inventory_list_model";

const t = (_key: string, fallback = "") => fallback;

function spool(overrides: Partial<InventorySpool> = {}): InventorySpool {
  return {
    id: "spool_1",
    masterId: "master_1",
    vendor: "Generic",
    material: "PLA",
    filamentName: "Basic",
    colorName: "Blue",
    initialWeightGrams: 1000,
    status: "IN_STOCK",
    ownershipType: "OWNED",
    remainingGrams: 500,
    ...overrides,
  };
}

const defaultFilterOptions: Parameters<typeof filterInventorySpools>[1] = {
  search: "",
  statusFilter: "ALL",
  ownershipFilter: "ALL",
  materialFilter: "ALL",
  vendorFilter: "ALL",
  lowStockOnly: false,
};

test("formatRollReference keeps the short user-facing spool suffix", () => {
  assert.equal(formatRollReference({ id: "spool_1234567890" }), "#567890");
  assert.equal(formatRollReference({ id: "ROLL-42" }), "#OLL-42");
});

test("normalizeDisplayToken trims empty placement text", () => {
  assert.equal(normalizeDisplayToken(" Shelf A "), "Shelf A");
  assert.equal(normalizeDisplayToken(" "), null);
  assert.equal(normalizeDisplayToken(null), null);
});

test("loaned-out policy covers canonical status and authoritative outbound loan ids", () => {
  assert.equal(isInventorySpoolLoanedOut(null, new Set()), false);
  assert.equal(isInventorySpoolLoanedOut(spool({ status: "BORROWED" }), new Set()), true);
  assert.equal(
    isInventorySpoolLoanedOut(spool({ status: "IN_STOCK" }), new Set(["spool_1"])),
    true,
  );
  assert.equal(
    isInventorySpoolLoanedOut(spool({ status: "IN_STOCK" }), new Set(["another-spool"])),
    false,
  );
});

test("formatInventoryDisplayTitle removes immediate duplicate display tokens", () => {
  assert.equal(
    formatInventoryDisplayTitle("PLA", "PLA", "Blue"),
    "PLA · Blue",
  );
});

test("formatInventoryDisplayTitle collapses material prefixes from filament names", () => {
  assert.equal(
    formatInventoryDisplayTitle("PETG", "PETG-CF", "Black"),
    "PETG-CF · Black",
  );
  assert.equal(
    formatInventoryDisplayTitle("PLA", "PLA Basic", "Ocean Blue"),
    "PLA Basic · Ocean Blue",
  );
});

test("formatInventoryDisplayTitle splits existing middle-dot labels and falls back empty", () => {
  assert.equal(
    formatInventoryDisplayTitle("PLA · Matte", "Matte", "Blue"),
    "PLA · Matte · Blue",
  );
  assert.equal(formatInventoryDisplayTitle("", null, undefined), "—");
});

test("formatInventoryDisplayTitle narrowly normalizes catalog color presentation", () => {
  const cases = [
    ["PETG", "PETG Basic", "Gray(30107)", "PETG Basic · Gray (30107)"],
    ["PETG", "PETG-CF", "Titan Gray  (31101)", "PETG-CF · Titan Gray (31101)"],
    ["PLA", "PLA+", "Dark blue", "PLA+ · Dark Blue"],
    [
      "PLA",
      "PLA Matte",
      "Matte Lilac purple (11700)",
      "PLA Matte · Matte Lilac Purple (11700)",
    ],
    ["PLA", "PLA Basic", "Mistletoe Green (10502)", "PLA Basic · Mistletoe Green (10502)"],
    [
      "PLA",
      "PLA Basic Gradient",
      "Ocean to Meadow (10902)",
      "PLA Basic Gradient · Ocean to Meadow (10902)",
    ],
    ["PLA", "PLA+ Refilament", "eSpool+", "PLA+ Refilament · eSpool+"],
    ["PLA", "PLA Basic", "Color (1234)", "PLA Basic · Color (1234)"],
    [
      "PLA",
      "PLA-Silk Magic",
      "Black Purple+black Gold+black Green+black Red",
      "PLA-Silk Magic · Black Purple+black Gold+black Green+black Red",
    ],
  ] as const;

  for (const [material, filament, color, expected] of cases) {
    assert.equal(formatInventoryDisplayTitle(material, filament, color), expected);
  }
});

test("formatMasterDisplayTitle uses the shared inventory display title formatter", () => {
  assert.equal(
    formatMasterDisplayTitle({
      material: "PLA",
      filament_name: "PLA Basic",
      color_name: "Blue",
    }),
    "PLA Basic · Blue",
  );
});

test("inventory status labels and tones normalize legacy status values", () => {
  assert.equal(formatInventoryStatusLabel(t, "IN_USE"), "Assigned");
  assert.equal(formatInventoryStatusLabel(t, "BORROWED"), "Loaned out");
  assert.equal(formatInventoryStatusLabel(t, "EMPTY"), "Empty");
  assert.equal(formatInventoryStatusLabel(t, "MISSING"), "Missing");
  assert.equal(formatInventoryStatusLabel(t, "DELETED"), "Deleted");
  assert.equal(formatInventoryStatusLabel(t, "unknown"), "In stock");
  assert.equal(inventoryStatusTone("IN_STOCK"), "success");
  assert.equal(inventoryStatusTone("ASSIGNED"), "info");
  assert.equal(inventoryStatusTone("BORROWED"), "warning");
  assert.equal(inventoryStatusTone("EMPTY"), "neutral");
  assert.equal(inventoryStatusTone("LOST"), "danger");
  assert.equal(inventoryStatusTone("MISSING"), "danger");
  assert.equal(inventoryStatusTone("DELETED"), "danger");
});

test("inventory ownership labels, summaries, and tones normalize borrowed-in metadata", () => {
  assert.equal(formatInventoryOwnershipLabel(t, "BORROWED-IN"), "Borrowed in");
  assert.equal(formatInventoryOwnershipLabel(t, null), "Owned");
  assert.equal(inventoryOwnershipTone("BORROWED_IN"), "warning");
  assert.equal(inventoryOwnershipTone("OWNED"), "neutral");
  assert.equal(
    formatInventoryOwnershipSummary(t, {
      id: "spool_a",
      masterId: "master_a",
      vendor: "Bambu",
      material: "PLA",
      filamentName: "PLA Basic",
      colorName: "Blue",
      initialWeightGrams: 1000,
      status: "IN_STOCK",
      ownershipType: "BORROWED_IN",
      ownerName: "Ada",
    }),
    "Borrowed from: Ada",
  );
});

test("inventory spool status predicates centralize list visibility and low-stock rules", () => {
  assert.equal(isInventorySpoolVisibleForStatusFilter(spool({ status: "IN_STOCK" }), "ALL"), true);
  assert.equal(isInventorySpoolVisibleForStatusFilter(spool({ status: "ASSIGNED" }), "ALL"), true);
  assert.equal(isInventorySpoolVisibleForStatusFilter(spool({ status: "LOST" }), "ALL"), true);
  assert.equal(isInventorySpoolVisibleForStatusFilter(spool({ status: "EMPTY" }), "ALL"), false);
  assert.equal(isInventorySpoolVisibleForStatusFilter(spool({ status: "MISSING" }), "ALL"), true);
  assert.equal(isInventorySpoolVisibleForStatusFilter(spool({ status: "DELETED" }), "ALL"), true);
  assert.equal(
    isInventorySpoolVisibleForStatusFilter(spool({ status: "ASSIGNED" }), "ASSIGNED"),
    true,
  );
  assert.equal(
    isInventorySpoolVisibleForStatusFilter(spool({ status: "IN_STOCK" }), "ASSIGNED"),
    false,
  );

  assert.equal(isInventorySpoolLowStockCandidate(spool({ remainingGrams: 90 })), true);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ status: "ASSIGNED", remainingGrams: 90 })), true);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ status: "BORROWED", remainingGrams: 90 })), false);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ status: "EMPTY", remainingGrams: 90 })), false);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ status: "LOST", remainingGrams: 90 })), false);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ remainingGrams: 0 })), true);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ remainingGrams: null, currentWeightGrams: 0 })), true);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ remainingGrams: 200 })), true);
  assert.equal(isInventorySpoolLowStockCandidate(spool({ remainingGrams: 201 })), false);
});

test("All status filter excludes empty rolls while the Empty filter retains them", () => {
  const rows = [
    spool({ id: "in-stock", status: "IN_STOCK" }),
    spool({ id: "assigned", status: "ASSIGNED" }),
    spool({ id: "borrowed", status: "BORROWED" }),
    spool({ id: "empty", status: "EMPTY", remainingGrams: 0 }),
    spool({ id: "lost", status: "LOST" }),
    spool({ id: "missing", status: "MISSING" }),
    spool({ id: "deleted", status: "DELETED" }),
  ];

  assert.deepEqual(
    filterInventorySpools(rows, defaultFilterOptions).map((row) => row.id),
    rows.filter((row) => row.status !== "EMPTY").map((row) => row.id),
  );

  for (const status of ["IN_STOCK", "ASSIGNED", "BORROWED", "EMPTY", "LOST"] as const) {
    assert.deepEqual(
      filterInventorySpools(rows, {
        ...defaultFilterOptions,
        statusFilter: status,
      }).map((row) => row.status),
      [status],
    );
  }
});

test("search, status and low-stock filters compose without widening results", () => {
  const rows = [
    spool({
      id: "ocean-low",
      colorName: "Ocean Blue",
      location: "Workshop",
      qrCode: "QR-OCEAN",
      remainingGrams: 200,
      status: "IN_STOCK",
    }),
    spool({
      id: "ocean-high",
      colorName: "Ocean Blue",
      remainingGrams: 201,
      status: "IN_STOCK",
    }),
    spool({ id: "assigned-low", remainingGrams: 80, status: "ASSIGNED" }),
    spool({
      id: "borrowed-low",
      ownerName: "Ada Lovelace",
      remainingGrams: 120,
      status: "BORROWED",
    }),
    spool({ id: "empty-low", remainingGrams: 120, status: "EMPTY" }),
    spool({ id: "lost-low", remainingGrams: 120, status: "LOST" }),
    spool({ id: "zero-stock", remainingGrams: 0, status: "IN_STOCK" }),
  ];

  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      lowStockOnly: true,
    }).map((row) => row.id),
    ["ocean-low", "assigned-low", "zero-stock"],
  );
  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      lowStockOnly: true,
      search: "ocean",
      statusFilter: "IN_STOCK",
    }).map((row) => row.id),
    ["ocean-low"],
  );
  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      lowStockOnly: true,
      search: "ada lovelace",
      statusFilter: "BORROWED",
    }).map((row) => row.id),
    [],
  );
  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      lowStockOnly: true,
      statusFilter: "EMPTY",
    }),
    [],
  );
});

test("inventory search includes vendors and matches all words in any order across fields", () => {
  const rows = [
    spool({ id: "spool_a", vendor: "Bambu Lab", filamentName: "PLA Basic", colorName: "Red", location: "Workshop shelf" }),
    spool({ id: "spool_b", vendor: "Bambu Lab", filamentName: "PLA Basic", colorName: "Blue" }),
    spool({ id: "spool_c", vendor: "Generic", filamentName: "PLA Basic", colorName: "Red" }),
    spool({ id: "spool_d", vendor: "Bambu Lab", material: "PETG", filamentName: "PETG Basic", colorName: "Red" }),
  ];
  const searchIds = (search: string) => filterInventorySpools(rows, {
    ...defaultFilterOptions,
    search,
  }).map((row) => row.id);

  assert.deepEqual(searchIds("Bambu"), ["spool_a", "spool_b", "spool_d"]);
  assert.deepEqual(searchIds("PLA Red"), ["spool_a", "spool_c"]);
  assert.deepEqual(searchIds("red PLA Bambu"), ["spool_a"]);
  assert.deepEqual(searchIds("  BAMBU\tred\npla   workshop\u00a0shelf  "), ["spool_a"]);
  assert.deepEqual(searchIds("Bambu PLA purple"), []);
  assert.deepEqual(searchIds("Bambu PLA rød"), []);
  assert.deepEqual(searchIds(" \t\n "), rows.map((row) => row.id));
});

test("inventory search retains complete spool references, QR targets and RFID identifiers", () => {
  const rows = [
    spool({
      id: "spool_1234567890",
      qrCode: "https://host.example:4173/companion/spool/spool_1234567890?source=qr",
      rfidTag: "A1B2-C3D4-E5F6",
    }),
    spool({
      id: "spool_1234567891",
      qrCode: "https://host.example:4173/companion/spool/spool_1234567891?source=qr",
      rfidTag: "A1B2-C3D4-E5F7",
    }),
  ];
  for (const search of [
    "spool_1234567890",
    "#567890",
    " https://host.example:4173/companion/spool/spool_1234567890?source=qr ",
    "a1b2-c3d4-e5f6",
  ]) {
    assert.deepEqual(filterInventorySpools(rows, {
      ...defaultFilterOptions,
      search,
    }).map((row) => row.id), ["spool_1234567890"], search);
  }
  assert.deepEqual(filterInventorySpools(rows, {
    ...defaultFilterOptions,
    search: "A1B2-C3D4-E5F8",
  }), []);
});

test("inventory search finds the batch code and supplier reference from a receipt", () => {
  const rows = [
    spool({ id: "received", batchCode: "B7781", supplierReference: "Order 5512" }),
    spool({ id: "other", batchCode: "B7782", supplierReference: null }),
    spool({ id: "plain" }),
  ];
  const find = (search: string) => filterInventorySpools(rows, { ...defaultFilterOptions, search }).map(row => row.id);
  assert.deepEqual(find("b7781"), ["received"]);
  assert.deepEqual(find("5512 blue order"), ["received"]);
  assert.deepEqual(find("b778"), ["received", "other"]);
  assert.deepEqual(find("null"), []);
});

test("multi-word inventory search composes with every explicit filter", () => {
  const matching = spool({
    id: "match",
    vendor: "Bambu Lab",
    colorName: "Red",
    status: "ASSIGNED",
    ownershipType: "BORROWED_IN",
    remainingGrams: 100,
    locationId: "shelf-1",
  });
  const rows = [
    matching,
    { ...matching, id: "other-status", status: "IN_STOCK" as const },
    { ...matching, id: "other-owner", ownershipType: "OWNED" as const },
    { ...matching, id: "other-material", material: "PETG", filamentName: "PLA-like" },
    { ...matching, id: "other-vendor", vendor: "Bambu Other" },
    { ...matching, id: "high-stock", remainingGrams: 900 },
    { ...matching, id: "other-location", locationId: "shelf-10" },
  ];
  assert.deepEqual(filterInventorySpools(rows, {
    search: "red Bambu PLA",
    statusFilter: "ASSIGNED",
    ownershipFilter: "BORROWED_IN",
    materialFilter: "PLA",
    vendorFilter: "Bambu Lab",
    lowStockOnly: true,
    locationFilterId: "shelf-1",
  }).map((row) => row.id), ["match"]);
});

test("location search and drilldown include home placement while filtering by exact ID", () => {
  const rows = [
    spool({
      id: "shelf-xx",
      location: "Shelf xx",
      locationId: "location-xx",
    }),
    spool({
      id: "shelf-xxx",
      location: "Shelf xxx",
      locationId: "location-xxx",
    }),
    spool({
      id: "loaned-hakon",
      location: "Loaned to: Håkon",
      locationId: "loan-hakon",
      homeLocation: "Shelf Håkon",
      homeLocationId: "location-hakon",
      status: "BORROWED",
    }),
  ];

  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      search: "Shelf Håkon",
    }).map((row) => row.id),
    ["loaned-hakon"],
  );
  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      locationFilterId: "location-xx",
    }).map((row) => row.id),
    ["shelf-xx"],
  );
  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      locationFilterId: "location-hakon",
    }).map((row) => row.id),
    ["loaned-hakon"],
  );
});

test("low-stock search and status filters use each material-effective threshold", () => {
  const rows = [
    spool({
      id: "pla-below",
      material: "PLA",
      colorName: "Blue",
      remainingGrams: 299,
      lowStockThresholdGrams: 300,
    }),
    spool({
      id: "pla-boundary",
      material: "PLA",
      colorName: "Blue",
      remainingGrams: 300,
      lowStockThresholdGrams: 300,
      status: "ASSIGNED",
    }),
    spool({
      id: "pla-above",
      material: "PLA",
      colorName: "Blue",
      remainingGrams: 301,
      lowStockThresholdGrams: 300,
    }),
    spool({
      id: "petg-boundary",
      material: "PETG",
      colorName: "Clear",
      remainingGrams: 150,
      lowStockThresholdGrams: 150,
    }),
    spool({
      id: "petg-above",
      material: "PETG",
      colorName: "Clear",
      remainingGrams: 151,
      lowStockThresholdGrams: 150,
    }),
  ];

  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      lowStockOnly: true,
    }).map((row) => row.id),
    ["pla-below", "pla-boundary", "petg-boundary"],
  );
  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      lowStockOnly: true,
      search: "blue",
      statusFilter: "ASSIGNED",
    }).map((row) => row.id),
    ["pla-boundary"],
  );
  assert.deepEqual(
    filterInventorySpools(rows, {
      ...defaultFilterOptions,
      lowStockOnly: true,
      materialFilter: "PETG",
    }).map((row) => row.id),
    ["petg-boundary"],
  );
});

test("unknown stock totals do not imply a new library", () => {
  assert.equal(resolveInventoryCollectionEmptyState({
    loading: false, totalSpoolCount: null, visibleSpoolCount: 0,
  }), null);
});

test("inventory collection empty state distinguishes loading, empty data and filtered results", () => {
  assert.equal(
    resolveInventoryCollectionEmptyState({
      loading: true,
      totalSpoolCount: 0,
      visibleSpoolCount: 0,
    }),
    "LOADING",
  );
  assert.equal(
    resolveInventoryCollectionEmptyState({
      loading: false,
      totalSpoolCount: 0,
      visibleSpoolCount: 0,
    }),
    "EMPTY_INVENTORY",
  );
  assert.equal(
    resolveInventoryCollectionEmptyState({
      loading: false,
      totalSpoolCount: 8,
      visibleSpoolCount: 0,
    }),
    "NO_RESULTS",
  );
  assert.equal(
    resolveInventoryCollectionEmptyState({
      loading: true,
      totalSpoolCount: 8,
      visibleSpoolCount: 3,
    }),
    null,
  );
});

test("inventory loan tracking candidates normalize ownership and excluded states", () => {
  const activeLoanIds = new Set(["loaned"]);
  assert.equal(isInventorySpoolLoanTrackingCandidate(spool(), activeLoanIds), true);
  assert.equal(
    isInventorySpoolLoanTrackingCandidate(
      spool({ id: "borrowed-in", ownershipType: "BORROWED_IN" }),
      activeLoanIds,
    ),
    false,
  );
  assert.equal(
    isInventorySpoolLoanTrackingCandidate(spool({ id: "empty", status: "EMPTY" }), activeLoanIds),
    false,
  );
  assert.equal(
    isInventorySpoolLoanTrackingCandidate(spool({ id: "lost", status: "LOST" }), activeLoanIds),
    false,
  );
  assert.equal(
    isInventorySpoolLoanTrackingCandidate(spool({ id: "loaned" }), activeLoanIds),
    false,
  );
});

test("spoolRemainingRatio clamps missing, negative, and overfilled weights", () => {
  assert.equal(spoolRemainingRatio({ initialWeightGrams: 0, remainingGrams: 500 }), 1);
  assert.equal(spoolRemainingRatio({ initialWeightGrams: 1000, remainingGrams: -50 }), 0);
  assert.equal(spoolRemainingRatio({ initialWeightGrams: 1000, remainingGrams: 1250 }), 1);
  assert.equal(spoolRemainingRatio({ initialWeightGrams: 1000, remainingGrams: 250 }), 0.25);
});

test("remainingBarClass keeps stock level color thresholds stable", () => {
  assert.equal(remainingBarClass(0.2), "bg-rose-500 dark:bg-rose-300");
  assert.equal(remainingBarClass(0.21), "bg-amber-500 dark:bg-amber-300");
  assert.equal(remainingBarClass(0.45), "bg-amber-500 dark:bg-amber-300");
  assert.equal(remainingBarClass(0.46), "bg-emerald-500 dark:bg-emerald-300");
});

test("single-roll loan review includes inbound ownership despite an outbound-only feed", () => {
  assert.equal(hasInventorySpoolLoan(null, new Set()), false);
  assert.equal(hasInventorySpoolLoan(spool(), new Set()), false);
  assert.equal(hasInventorySpoolLoan(spool(), new Set(["spool_1"])), true);
  for (const status of ["IN_STOCK", "EMPTY", "LOST"] as const) {
    assert.equal(hasInventorySpoolLoan(spool({ownershipType:"BORROWED_IN",status}), new Set()), true);
    assert.equal(isInventorySpoolLoanedOut(spool({ownershipType:"BORROWED_IN",status}), new Set()), false);
  }
});
