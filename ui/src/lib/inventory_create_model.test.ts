import assert from "node:assert/strict";
import test from "node:test";

import {
  activeCatalogMastersForMode,
  buildBambuCatalogBatchCreateRequests,
  buildInventoryCreateSelectionSummary,
  buildInventoryCreateSpoolRequest,
  currentCreateSwatchHexForMode,
  formatInventoryCreateAddedLabel,
  isInventoryCatalogCreateMode,
  isInventoryCreateDisabled,
  selectedCatalogMasterForMode,
} from "./inventory_create_model";
import type { MasterCatalogRow } from "./tauri_client";

function master(overrides: Partial<MasterCatalogRow> = {}): MasterCatalogRow {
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

test("inventory create mode helpers select catalog state by mode", () => {
  const bambu = master({ id: "bambu", vendor: "Bambu" });
  const esun = master({ id: "esun", vendor: "eSUN" });
  const other = master({ id: "other", vendor: "Spectrum" });

  assert.equal(isInventoryCatalogCreateMode("bambu"), true);
  assert.equal(isInventoryCatalogCreateMode("other"), true);
  assert.equal(isInventoryCatalogCreateMode("manual"), false);
  assert.deepEqual(activeCatalogMastersForMode("bambu", [bambu], [esun], [other]), [bambu]);
  assert.deepEqual(activeCatalogMastersForMode("other", [bambu], [esun], [other]), [other]);
  assert.deepEqual(activeCatalogMastersForMode("manual", [bambu], [esun], [other]), []);
  assert.equal(selectedCatalogMasterForMode("esun", bambu, esun, other), esun);
  assert.equal(selectedCatalogMasterForMode("other", bambu, esun, other), other);
  assert.equal(selectedCatalogMasterForMode("manual", bambu, esun, other), null);
});

test("a filament from another brand is registered from its catalog row", () => {
  const input = {
    id: "roll-1",
    mode: "other" as const,
    selectedBambuMaster: master(),
    selectedEsunMaster: master({ vendor: "eSUN" }),
    initialWeightRaw: "750",
    ownershipType: "OWNED" as const,
  };
  assert.deepEqual(
    buildInventoryCreateSpoolRequest(input),
    { ok: false, error: "OTHER_MASTER_REQUIRED" },
  );
  assert.equal(isInventoryCreateDisabled({ ...input, tauriAvailable: true, busy: false }), true);

  const selected = {
    ...input,
    selectedOtherMaster: master({
      id: "spectrum-red", vendor: "Spectrum", filament_name: "Spectrum PLA Matt", color_name: "Red",
    }),
  };
  const request = buildInventoryCreateSpoolRequest(selected);
  assert.ok(request.ok && request.kind === "catalog");
  assert.equal(request.input.master_id, "spectrum-red");
  assert.equal(request.input.initial_weight_g, 750);
  assert.equal(request.addedLabel, "Spectrum PLA Matt · Red");
  assert.equal(isInventoryCreateDisabled({ ...selected, tauriAvailable: true, busy: false }), false);
});

test("currentCreateSwatchHexForMode normalizes manual hex and uses catalog swatches", () => {
  assert.equal(
    currentCreateSwatchHexForMode({
      mode: "manual",
      manualHexColor: "abc",
    }),
    "#ABC",
  );
  assert.equal(
    currentCreateSwatchHexForMode({
      mode: "manual",
      manualHexColor: "multi(#720062, #3A913F)",
    }),
    "multi(#720062,#3A913F)",
  );
  assert.equal(
    currentCreateSwatchHexForMode({
      mode: "manual",
      manualHexColor: "not-a-color",
    }),
    null,
  );
  assert.equal(
    currentCreateSwatchHexForMode({
      mode: "bambu",
      selectedCatalogMaster: master({ hex_color: "#2563EB" }),
    }),
    "#2563EB",
  );
});

test("isInventoryCreateDisabled guards runtime, required selection, and borrowed-in owner", () => {
  assert.equal(
    isInventoryCreateDisabled({
      tauriAvailable: false,
      busy: false,
      mode: "manual",
      manualFilamentName: "PLA",
      manualColorName: "Blue",
      initialWeightRaw: "1000",
      ownershipType: "OWNED",
    }),
    true,
  );
  assert.equal(
    isInventoryCreateDisabled({
      tauriAvailable: true,
      busy: false,
      mode: "bambu",
      selectedBambuMaster: null,
      initialWeightRaw: "1000",
      ownershipType: "OWNED",
    }),
    true,
  );
  assert.equal(
    isInventoryCreateDisabled({
      tauriAvailable: true,
      busy: false,
      mode: "manual",
      manualFilamentName: "PLA",
      manualColorName: "Blue",
      initialWeightRaw: "1000",
      ownershipType: "BORROWED_IN",
      borrowedFromName: " ",
    }),
    true,
  );
  assert.equal(
    isInventoryCreateDisabled({
      tauriAvailable: true,
      busy: false,
      mode: "bambu",
      selectedBambuMaster: master(),
      initialWeightRaw: "1000",
      ownershipType: "BORROWED_IN",
      borrowedFromName: " ",
    }),
    true,
  );
  assert.equal(
    isInventoryCreateDisabled({
      tauriAvailable: true,
      busy: false,
      mode: "esun",
      selectedEsunMaster: master({ vendor: "eSUN" }),
      initialWeightRaw: "1000",
      ownershipType: "BORROWED_IN",
      borrowedFromName: "Ada",
    }),
    false,
  );
  assert.equal(
    isInventoryCreateDisabled({
      tauriAvailable: true,
      busy: false,
      mode: "manual",
      manualFilamentName: "PLA",
      manualColorName: "Blue",
      initialWeightRaw: "1000",
      ownershipType: "BORROWED_IN",
      borrowedFromName: "Ada",
    }),
    false,
  );
  for (const initialWeightRaw of ["", "0", "-250", "750.5", "750 g"]) {
    assert.equal(
      isInventoryCreateDisabled({
        tauriAvailable: true,
        busy: false,
        mode: "manual",
        manualFilamentName: "PLA",
        manualColorName: "Blue",
        initialWeightRaw,
        ownershipType: "OWNED",
      }),
      true,
      `invalid weight ${JSON.stringify(initialWeightRaw)} should disable creation`,
    );
  }
});

test("formatInventoryCreateAddedLabel mirrors catalog and manual success labels", () => {
  assert.equal(
    formatInventoryCreateAddedLabel({
      mode: "bambu",
      selectedBambuMaster: master({ filament_name: "PLA Matte", color_name: "Ivory" }),
    }),
    "PLA Matte · Ivory",
  );
  assert.equal(
    formatInventoryCreateAddedLabel({
      mode: "manual",
      manualFilamentName: " Tough ",
      manualColorName: " Blue ",
    }),
    "Tough · Blue",
  );
});

test("buildInventoryCreateSelectionSummary previews catalog selections", () => {
  assert.deepEqual(
    buildInventoryCreateSelectionSummary({
      mode: "bambu",
      selectedBambuMaster: master({
        vendor: "Bambu",
        material: "PETG HF",
        filament_name: "PETG HF",
        color_name: "Green",
        hex_color: "#22AA55",
        default_weight: 1000,
      }),
      initialWeightRaw: "1250",
    }),
    {
      title: "PETG HF · Green",
      detail: "Bambu · PETG HF",
      hexColor: "#22AA55",
      initialWeightGrams: 1250,
    },
  );
});

test("buildInventoryCreateSelectionSummary exposes invalid manual weight without substituting it", () => {
  assert.deepEqual(
    buildInventoryCreateSelectionSummary({
      mode: "manual",
      manualVendor: " ",
      manualMaterial: " ",
      manualFilamentName: " Tough ",
      manualColorName: " Blue ",
      manualHexColor: "2563eb",
      initialWeightRaw: "invalid",
    }),
    {
      title: "Tough · Blue",
      detail: "Generic · PLA",
      hexColor: "#2563EB",
      initialWeightGrams: null,
    },
  );
});

test("buildInventoryCreateSelectionSummary returns null until a selection exists", () => {
  assert.equal(
    buildInventoryCreateSelectionSummary({
      mode: "bambu",
      selectedBambuMaster: null,
      initialWeightRaw: "1000",
    }),
    null,
  );
  assert.equal(
    buildInventoryCreateSelectionSummary({
      mode: "manual",
      manualFilamentName: " ",
      manualColorName: " ",
      initialWeightRaw: "1000",
    }),
    null,
  );
});

test("buildInventoryCreateSpoolRequest builds catalog create payloads", () => {
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-1",
      mode: "bambu",
      selectedBambuMaster: master({ id: "master-bambu", default_weight: 750 }),
      initialWeightRaw: "900",
      ownershipType: "BORROWED_IN",
      borrowedFromName: " Ada ",
      borrowedFromContact: " ada@example.com ",
      borrowedInNote: " Return later ",
      location: " Shelf A ",
    }),
    {
      ok: true,
      kind: "catalog",
      addedLabel: "PLA Basic · Gray",
      input: {
        id: "spool-1",
        master_id: "master-bambu",
        qr_code: null,
        status: "IN_STOCK",
        ownership_type: "BORROWED_IN",
        owner_name: "Ada",
        owner_contact: "ada@example.com",
        ownership_note: "Return later",
        initial_weight_g: 900,
        current_weight_g: 900,
        location_id: "Shelf A",
        purchase_date: null,
        purchase_price: null,
        batch_code: null,
      },
    },
  );
});

test("buildInventoryCreateSpoolRequest builds manual create payloads with defaults", () => {
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-manual",
      mode: "manual",
      manualVendor: " ",
      manualMaterial: " ",
      manualFilamentName: " Tough ",
      manualColorName: " Blue ",
      manualHexColor: "2563eb",
      initialWeightRaw: "1000",
      ownershipType: "OWNED",
      location: " ",
    }),
    {
      ok: true,
      kind: "manual",
      addedLabel: "Tough · Blue",
      input: {
        id: "spool-manual",
        vendor: "Generic",
        material: "PLA",
        filament_name: "Tough",
        color_name: "Blue",
        hex_color: "#2563EB",
        product_url: null,
        default_weight_g: 1000,
        qr_code: null,
        status: "IN_STOCK",
        ownership_type: "OWNED",
        owner_name: null,
        owner_contact: null,
        ownership_note: null,
        initial_weight_g: 1000,
        location: null,
      },
    },
  );
});

test("buildInventoryCreateSpoolRequest clears owner fields for owned spools", () => {
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-owned",
      mode: "bambu",
      selectedBambuMaster: master({ id: "master-owned" }),
      initialWeightRaw: "1000",
      ownershipType: "OWNED",
      borrowedFromName: " Ada ",
      borrowedFromContact: " ada@example.com ",
      borrowedInNote: " Return later ",
    }),
    {
      ok: true,
      kind: "catalog",
      addedLabel: "PLA Basic · Gray",
      input: {
        id: "spool-owned",
        master_id: "master-owned",
        qr_code: null,
        status: "IN_STOCK",
        ownership_type: "OWNED",
        owner_name: null,
        owner_contact: null,
        ownership_note: null,
        initial_weight_g: 1000,
        current_weight_g: 1000,
        location_id: null,
        purchase_date: null,
        purchase_price: null,
        batch_code: null,
      },
    },
  );
});

test("buildInventoryCreateSpoolRequest reports validation failures", () => {
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-1",
      mode: "manual",
      manualFilamentName: "PLA",
      manualColorName: "Blue",
      initialWeightRaw: "-100",
      ownershipType: "OWNED",
    }),
    { ok: false, error: "INITIAL_WEIGHT_INVALID" },
  );
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-1",
      mode: "bambu",
      selectedBambuMaster: master(),
      initialWeightRaw: "999.5",
      ownershipType: "OWNED",
    }),
    { ok: false, error: "INITIAL_WEIGHT_INVALID" },
  );
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-1",
      mode: "manual",
      manualFilamentName: "PLA",
      manualColorName: "Blue",
      initialWeightRaw: "1000",
      ownershipType: "BORROWED_IN",
      borrowedFromName: " ",
    }),
    { ok: false, error: "BORROWED_OWNER_REQUIRED" },
  );
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-1",
      mode: "bambu",
      selectedBambuMaster: null,
      initialWeightRaw: "1000",
      ownershipType: "OWNED",
    }),
    { ok: false, error: "BAMBU_MASTER_REQUIRED" },
  );
  assert.deepEqual(
    buildInventoryCreateSpoolRequest({
      id: "spool-1",
      mode: "manual",
      manualFilamentName: " ",
      manualColorName: "Blue",
      initialWeightRaw: "1000",
      ownershipType: "OWNED",
    }),
    { ok: false, error: "MANUAL_FIELDS_REQUIRED" },
  );
});

test("buildBambuCatalogBatchCreateRequests applies shared stock details to every match", () => {
  const request = buildBambuCatalogBatchCreateRequests({
    idPrefix: "batch-1",
    selectedMasters: [
      master({ id: "yellow", filament_name: "TPU for AMS", color_name: "Yellow (53400)" }),
      master({ id: "blue", filament_name: "PLA Basic", color_name: "Blue (53600)" }),
    ],
    initialWeightRaw: "880",
    ownershipType: "BORROWED_IN",
    borrowedFromName: " Ada ",
    borrowedFromContact: " ada@example.com ",
    borrowedInNote: " Return soon ",
    location: " Shelf B ",
  });

  assert.equal(request.ok, true);
  if (!request.ok) {
    return;
  }
  assert.deepEqual(
    request.requests.map((entry) => ({
      id: entry.input.id,
      master_id: entry.input.master_id,
      ownership_type: entry.input.ownership_type,
      owner_name: entry.input.owner_name,
      initial_weight_g: entry.input.initial_weight_g,
      location_id: entry.input.location_id,
    })),
    [
      {
        id: "batch-1_1",
        master_id: "yellow",
        ownership_type: "BORROWED_IN",
        owner_name: "Ada",
        initial_weight_g: 880,
        location_id: "Shelf B",
      },
      {
        id: "batch-1_2",
        master_id: "blue",
        ownership_type: "BORROWED_IN",
        owner_name: "Ada",
        initial_weight_g: 880,
        location_id: "Shelf B",
      },
    ],
  );
});

test("buildBambuCatalogBatchCreateRequests validates empty and borrowed-in batches before writes", () => {
  assert.deepEqual(
    buildBambuCatalogBatchCreateRequests({
      idPrefix: "batch-empty",
      selectedMasters: [],
      initialWeightRaw: "1000",
      ownershipType: "OWNED",
    }),
    { ok: false, error: "BATCH_EMPTY" },
  );
  assert.deepEqual(
    buildBambuCatalogBatchCreateRequests({
      idPrefix: "batch-borrowed",
      selectedMasters: [master()],
      initialWeightRaw: "1000",
      ownershipType: "BORROWED_IN",
      borrowedFromName: " ",
    }),
    { ok: false, error: "BORROWED_OWNER_REQUIRED" },
  );
});
