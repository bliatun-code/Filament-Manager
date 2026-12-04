import test from "node:test";
import assert from "node:assert/strict";

import { createBorrowedInDraft, createInitialCompanionState } from "./session_state.js";
import { createCompanionMutations } from "./companion_mutations.js";
import { handleCompanionClickEvent } from "./companion_dom_events.js";
import { renderAddFilamentTaskSheetBody } from "./storage_shell.js";
import { createWishlistReceiptAttempts } from "./wishlist_receipt_attempt.js";

function createMutationHarness(overrides = {}) {
  const state = {
    ...createInitialCompanionState(),
    csrfToken: "csrf-token",
    ...overrides.state,
  };
  const statusCalls = [];
  const busyCalls = [];
  const detailFeedbackCalls = [];
  const renderCalls = [];
  const openSpoolDetailCalls = [];
  const setDetailReturnContextCalls = [];
  let refreshCount = 0;

  const mutations = createCompanionMutations({
    state,
    wishlistReceiptAttempts: overrides.wishlistReceiptAttempts,
    fetchJson: (path, init) => path === "/api/v1/health"
      ? Promise.resolve(overrides.readHealth?.() ?? { library_id: "test-library", capabilities: [] })
      : (overrides.fetchJson ?? (async () => ({})))(path, init),
    refreshOverview:
      overrides.refreshOverview ??
      (async () => {
        refreshCount += 1;
      }),
    setBusy: (nextBusy) => {
      state.busy = nextBusy;
      busyCalls.push(nextBusy);
    },
    setStatus: (message, tone = "default") => {
      state.statusMessage = message;
      state.statusTone = tone;
      statusCalls.push({ message, tone });
    },
    render: () => {
      renderCalls.push("render");
    },
    clearDetailFeedback: (spoolId = "") => {
      if (!spoolId || state.detailFeedback?.spoolId === spoolId) {
        state.detailFeedback = null;
      }
    },
    setDetailFeedback: (spoolId, message) => {
      state.detailFeedback = { spoolId, message };
      detailFeedbackCalls.push({ spoolId, message });
    },
    createBorrowedInDraft,
    setDetailReturnContext: (rootFlow) => {
      setDetailReturnContextCalls.push(rootFlow);
    },
    openSpoolDetail: (spoolId, source) => {
      openSpoolDetailCalls.push({ spoolId, source });
    },
  });

  return {
    state,
    mutations,
    statusCalls,
    busyCalls,
    detailFeedbackCalls,
    renderCalls,
    openSpoolDetailCalls,
    setDetailReturnContextCalls,
    get refreshCount() {
      return refreshCount;
    },
  };
}

test("submitQrLookup opens the matched spool in storage mode", async () => {
  const harness = createMutationHarness({
    fetchJson: async (path) => {
      assert.match(path, /\/api\/v1\/spools\/by-qr\?/);
      return { spool: { id: "spool-7" } };
    },
  });

  await harness.mutations.submitQrLookup("QR-7");

  assert.equal(harness.state.activeRootFlow, "storage");
  assert.deepEqual(harness.openSpoolDetailCalls, [
    { spoolId: "spool-7", source: { rootFlow: "storage" } },
  ]);
  assert.deepEqual(harness.busyCalls, [true, false]);
  assert.equal(harness.state.statusTone, "success");
});

test("submitQrLookup accepts versioned deep-link payloads", async () => {
  const fetchCalls = [];
  const harness = createMutationHarness({
    fetchJson: async (path) => {
      fetchCalls.push(path);
      return { spool: { id: "spool-9" } };
    },
  });

  await harness.mutations.submitQrLookup("https://local/companion?spool_qr=v1:QR-9");

  assert.equal(fetchCalls[0], "/api/v1/spools/by-qr?qr_code=QR-9");
  assert.deepEqual(harness.openSpoolDetailCalls, [
    { spoolId: "spool-9", source: { rootFlow: "storage" } },
  ]);
});

test("submitSpoolLoanReturn subtracts the Bambu spool weight from measured total weight", async () => {
  const fetchCalls = [];
  const harness = createMutationHarness({
    state: {
      activeTaskSheet: { type: "loan-return", loanId: "loan-1" },
      expandedLoanReturnId: "loan-1",
      spools: [
        {
          spool: {
            id: "spool-1",
            spool_tare_weight_g: null,
          },
          master: {
            vendor: "Bambu",
          },
        },
      ],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolLoanReturn("loan-1", "spool-1", "1250", "");

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/loans/loan-1/return",
      {
        returned_grams: 1000,
        note: null,
      },
    ],
  ]);
  assert.equal(harness.refreshCount, 1);
  assert.deepEqual(harness.busyCalls, [true, false]);
  assert.equal(harness.state.activeTaskSheet, null);
  assert.equal(harness.state.expandedLoanReturnId, "");
  assert.equal(harness.state.statusTone, "success");
});

test("submitLiveSlotCandidateRfidUpdate saves a current unknown live RFID candidate", async () => {
  const observedAt = new Date().toISOString();
  const fetchCalls = [];
  const harness = createMutationHarness({
    state: {
      spools: [
        {
          spool: {
            id: "spool-candidate",
            rfid_tag: null,
          },
          master: {
            vendor: "Bambu Lab",
          },
        },
      ],
      printers: [
        {
          printer: {
            id: "printer-1",
          },
          slots: [
            {
              slot_id: "slot-1",
              spool_id: null,
              live_loaded: true, live_mqtt_connected: true,
              live_printer_last_seen_at: observedAt,
              live_match_status: "unknown_rfid",
              live_tray_uuid: "RFID-1",
              live_last_identity_seen_at: observedAt,
            },
          ],
        },
      ],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      const request = fetchCalls.at(-1)[1];
      return {batch_id:request.request_id, spool_ids:[request.spool_id]};
    },
  });

  await harness.mutations.submitLiveSlotCandidateRfidUpdate(
    "spool-candidate",
    "printer-1",
    "slot-1",
    "RFID-1",
    observedAt,
  );

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/spools/ams-rfid",
      {
        request_id: fetchCalls[0][1].request_id, spool_id: "spool-candidate",
        expected_rfid: null, assign_empty_slot: true,
        observation: {printer_id:"printer-1",slot_id:"slot-1",rfid_tag:"RFID-1",observed_at:observedAt},
      },
    ],
  ]);
  assert.equal(harness.refreshCount, 1);
  assert.equal(harness.state.statusTone, "success");
  assert.equal(harness.state.statusMessage, "RFID saved.");
});

test("submitLiveSlotCandidateRfidUpdate saves RFID on the already assigned candidate", async () => {
  const observedAt = new Date().toISOString();
  const fetchCalls = [];
  const harness = createMutationHarness({
    state: {
      spools: [
        {
          spool: {
            id: "spool-candidate",
            rfid_tag: null,
            status: "ASSIGNED",
          },
          master: {
            vendor: "Bambu Lab",
          },
        },
      ],
      printers: [
        {
          printer: {
            id: "printer-1",
          },
          slots: [
            {
              slot_id: "slot-1",
              spool_id: "spool-candidate",
              live_loaded: true, live_mqtt_connected: true,
              live_last_identity_seen_at: observedAt,
              live_match_status: "unknown_rfid",
              live_tray_uuid: "RFID-1",
              live_printer_last_seen_at: observedAt,
            },
          ],
        },
      ],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      const request = fetchCalls.at(-1)[1];
      return {batch_id:request.request_id, spool_ids:[request.spool_id]};
    },
  });

  await harness.mutations.submitLiveSlotCandidateRfidUpdate(
    "spool-candidate",
    "printer-1",
    "slot-1",
    "RFID-1",
    observedAt,
  );

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/spools/ams-rfid",
      {
        request_id: fetchCalls[0][1].request_id, spool_id: "spool-candidate",
        expected_rfid: null, assign_empty_slot: false,
        observation: {printer_id:"printer-1",slot_id:"slot-1",rfid_tag:"RFID-1",observed_at:observedAt},
      },
    ],
  ]);
  assert.equal(harness.refreshCount, 1);
  assert.equal(harness.state.statusTone, "success");
});

test("submitLiveSlotCandidateRfidUpdate rejects stale or occupied live slots", async () => {
  let fetchCount = 0;
  const harness = createMutationHarness({
    state: {
      spools: [
        {
          spool: {
            id: "spool-candidate",
            rfid_tag: null,
          },
          master: {
            vendor: "Bambu Lab",
          },
        },
      ],
      printers: [
        {
          printer: {
            id: "printer-1",
          },
          slots: [
            {
              slot_id: "slot-1",
              spool_id: "already-loaded",
              live_loaded: true,
              live_match_status: "unknown_rfid",
              live_tray_uuid: "RFID-1",
            },
          ],
        },
      ],
    },
    fetchJson: async () => {
      fetchCount += 1;
      return {};
    },
  });

  await harness.mutations.submitLiveSlotCandidateRfidUpdate(
    "spool-candidate",
    "printer-1",
    "slot-1",
    "RFID-1",
    "2026-04-17T18:45:56Z",
  );

  assert.equal(fetchCount, 0);
  assert.equal(harness.state.statusTone, "error");
  assert.match(harness.state.statusMessage, /live slot identity changed/);
  assert.deepEqual(harness.renderCalls, ["render"]);
});

test("submitLiveSlotCandidateRfidUpdate rejects candidates that already have RFID", async () => {
  let fetchCount = 0;
  const harness = createMutationHarness({
    state: {
      spools: [
        {
          spool: {
            id: "spool-candidate",
            rfid_tag: "EXISTING-RFID",
          },
          master: {
            vendor: "Bambu Lab",
          },
        },
      ],
      printers: [
        {
          printer: {
            id: "printer-1",
          },
          slots: [
            {
              slot_id: "slot-1",
              spool_id: null,
              live_loaded: true,
              live_match_status: "unknown_rfid",
              live_tray_uuid: "RFID-1",
            },
          ],
        },
      ],
    },
    fetchJson: async () => {
      fetchCount += 1;
      return {};
    },
  });

  await harness.mutations.submitLiveSlotCandidateRfidUpdate(
    "spool-candidate",
    "printer-1",
    "slot-1",
    "RFID-1",
    "2026-04-17T18:45:56Z",
  );

  assert.equal(fetchCount, 0);
  assert.equal(harness.state.statusTone, "error");
  assert.equal(harness.state.statusMessage, "This roll already has an RFID saved.");
  assert.deepEqual(harness.renderCalls, ["render"]);
});

test("submitLiveSlotCandidateRfidUpdate rejects stale or inactive candidates", async () => {
  for (const row of [
    null,
    {
      spool: {
        id: "spool-candidate",
        rfid_tag: null,
        status: "BORROWED",
      },
      master: {
        vendor: "Bambu Lab",
      },
    },
    {
      spool: {
        id: "spool-candidate",
        rfid_tag: null,
        status: "IN_STOCK",
      },
      master: {
        vendor: "eSUN",
      },
    },
  ]) {
    let fetchCount = 0;
    const harness = createMutationHarness({
      state: {
        spools: row ? [row] : [],
        printers: [
          {
            printer: {
              id: "printer-1",
            },
            slots: [
              {
                slot_id: "slot-1",
                spool_id: null,
                live_match_status: "unknown_rfid",
                live_tray_uuid: "RFID-1",
              },
            ],
          },
        ],
      },
      fetchJson: async () => {
        fetchCount += 1;
        return {};
      },
    });

    await harness.mutations.submitLiveSlotCandidateRfidUpdate(
      "spool-candidate",
      "printer-1",
      "slot-1",
      "RFID-1",
      "2026-04-17T18:45:56Z",
    );

    assert.equal(fetchCount, 0);
    assert.equal(harness.state.statusTone, "error");
    assert.match(harness.state.statusMessage, /live slot identity changed/);
    assert.deepEqual(harness.renderCalls, ["render"]);
  }
});

test("submitLiveSlotCandidateRfidUpdate rejects unloaded live slots", async () => {
  let fetchCount = 0;
  const harness = createMutationHarness({
    state: {
      spools: [
        {
          spool: {
            id: "spool-candidate",
            rfid_tag: null,
          },
          master: {
            vendor: "Bambu Lab",
          },
        },
      ],
      printers: [
        {
          printer: {
            id: "printer-1",
          },
          slots: [
            {
              slot_id: "slot-1",
              spool_id: null,
              live_loaded: false,
              live_match_status: "unknown_rfid",
              live_tray_uuid: "RFID-1",
            },
          ],
        },
      ],
    },
    fetchJson: async () => {
      fetchCount += 1;
      return {};
    },
  });

  await harness.mutations.submitLiveSlotCandidateRfidUpdate(
    "spool-candidate",
    "printer-1",
    "slot-1",
    "RFID-1",
    "2026-04-17T18:45:56Z",
  );

  assert.equal(fetchCount, 0);
  assert.equal(harness.state.statusTone, "error");
  assert.match(harness.state.statusMessage, /live slot identity changed/);
  assert.deepEqual(harness.renderCalls, ["render"]);
});

test("submitManualSpoolRegistration routes borrowed-in spools through the inbound create path", async () => {
  const harness = createMutationHarness({
    state: {
      showBorrowedInForm: true,
      borrowedInDraft: {
        ...createBorrowedInDraft(),
        ownerName: "Before",
      },
    },
    fetchJson: async (path) => {
      assert.equal(path, "/api/v1/spools/borrowed-in");
      return { spool_id: "borrowed-1" };
    },
  });

  await harness.mutations.submitManualSpoolRegistration({
    source: "manual",
    ownershipType: "BORROWED_IN",
    ownerName: "Alex",
    ownerContact: "alex@example.com",
    material: "PLA",
    filamentName: "Loaner",
    colorName: "Orange",
    vendor: "Generic",
    hexColor: "#F97316",
    initialWeight: "640",
    location: "Shelf B",
    note: "Borrowed for testing",
  });

  assert.equal(harness.refreshCount, 1);
  assert.equal(harness.state.activeRootFlow, "storage");
  assert.equal(harness.state.selectedSpoolId, "borrowed-1");
  assert.equal(harness.state.detailOpen, true);
  assert.equal(harness.state.showBorrowedInForm, false);
  assert.equal(harness.state.borrowedInDraft.ownerName, "");
  assert.deepEqual(harness.setDetailReturnContextCalls, ["storage"]);
  assert.deepEqual(harness.detailFeedbackCalls, [
    { spoolId: "borrowed-1", message: "Borrowed-in spool registered just now." },
  ]);
});

test("submitManualSpoolRegistration routes owned stock through the owned create path", async () => {
  const harness = createMutationHarness({
    state: {
      catalogMasters: [
        {
          id: "master-1",
          material: "PLA",
          filament_name: "Basic",
          color_name: "Red",
          vendor: "Bambu",
          default_weight: 1000,
        },
      ],
    },
    fetchJson: async (path, init) => {
      assert.equal(path, "/api/v1/spools/owned");
      const payload = JSON.parse(String(init?.body || "{}"));
      assert.equal(payload.master_id, "master-1");
      assert.equal(payload.initial_weight_g, 1000);
      return { spool_id: "owned-2" };
    },
  });

  await harness.mutations.submitManualSpoolRegistration({
    source: "bambu",
    masterId: "master-1",
    ownershipType: "OWNED",
    ownerName: "Nora",
    ownerContact: "nora@example.com",
    material: "PLA",
    filamentName: "Basic",
    colorName: "Red",
    vendor: "Bambu",
    hexColor: "",
    initialWeight: "1000",
    qrCode: "QR-22",
    location: "Shelf A",
    note: "Desk loaner",
  });

  assert.equal(harness.state.selectedSpoolId, "owned-2");
  assert.equal(harness.state.statusTone, "success");
  assert.equal(harness.state.statusMessage, "Spool added to inventory.");
  assert.deepEqual(harness.detailFeedbackCalls, [
    { spoolId: "owned-2", message: "Spool added to inventory just now." },
  ]);
});

test("submitManualSpoolRegistration routes borrowed-in catalog stock through the inbound create path", async () => {
  const harness = createMutationHarness({
    state: {
      catalogMasters: [
        {
          id: "master-borrowed-1",
          material: "PLA",
          filament_name: "Matte",
          color_name: "Ivory",
          vendor: "Bambu Lab",
          default_weight: 1000,
        },
      ],
    },
    fetchJson: async (path, init) => {
      assert.equal(path, "/api/v1/spools/borrowed-in");
      const payload = JSON.parse(String(init?.body || "{}"));
      assert.deepEqual(payload, {
        master_id: "master-borrowed-1",
        initial_weight_g: 1000,
        location: "Drybox 2",
        owner_name: "Mina",
        owner_contact: "mina@example.com",
        ownership_note: "AMS test loan",
      });
      return { spool_id: "borrowed-catalog-2" };
    },
  });

  await harness.mutations.submitManualSpoolRegistration({
    source: "bambu",
    masterId: "master-borrowed-1",
    ownershipType: "BORROWED_IN",
    ownerName: "Mina",
    ownerContact: "mina@example.com",
    initialWeight: "",
    location: "Drybox 2",
    note: "AMS test loan",
  });

  assert.equal(harness.state.selectedSpoolId, "borrowed-catalog-2");
  assert.equal(harness.state.statusTone, "success");
  assert.equal(harness.state.statusMessage, "Borrowed-in spool registered.");
  assert.deepEqual(harness.detailFeedbackCalls, [
    {
      spoolId: "borrowed-catalog-2",
      message: "Borrowed-in spool registered just now.",
    },
  ]);
});

test("submitManualSpoolRegistration requires an explicit catalog master before adding catalog stock", async () => {
  let fetchCount = 0;
  const harness = createMutationHarness({
    state: {
      catalogMasters: [
        {
          id: "master-1",
          material: "PLA",
          filament_name: "Basic",
          color_name: "Red",
          vendor: "Bambu",
          default_weight: 1000,
        },
      ],
    },
    fetchJson: async () => {
      fetchCount += 1;
      return { spool_id: "unexpected" };
    },
  });

  await harness.mutations.submitManualSpoolRegistration({
    source: "bambu",
    masterId: "",
    ownershipType: "OWNED",
    initialWeight: "1000",
  });

  assert.equal(fetchCount, 0);
  assert.equal(harness.state.statusTone, "error");
  assert.equal(harness.state.statusMessage, "Choose a catalog filament before adding stock.");
  assert.deepEqual(harness.busyCalls, []);
  assert.deepEqual(harness.renderCalls, ["render"]);
});

test("submitManualSpoolRegistration rejects stale catalog master selections from another source", async () => {
  let fetchCount = 0;
  const harness = createMutationHarness({
    state: {
      catalogMasters: [
        {
          id: "esun-1",
          material: "PLA",
          filament_name: "PLA+",
          color_name: "Blue",
          vendor: "eSUN",
          default_weight: 1000,
        },
        {
          id: "bambu-1",
          material: "PLA",
          filament_name: "Basic",
          color_name: "Red",
          vendor: "Bambu Lab",
          default_weight: 1000,
        },
      ],
    },
    fetchJson: async () => {
      fetchCount += 1;
      return { spool_id: "unexpected" };
    },
  });

  await harness.mutations.submitManualSpoolRegistration({
    source: "bambu",
    masterId: "esun-1",
    ownershipType: "BORROWED_IN",
    ownerName: "Mina",
    initialWeight: "1000",
  });

  assert.equal(fetchCount, 0);
  assert.equal(harness.state.statusTone, "error");
  assert.equal(harness.state.statusMessage, "Choose a catalog filament before adding stock.");
  assert.deepEqual(harness.busyCalls, []);
  assert.deepEqual(harness.renderCalls, ["render"]);
});

test("submitWishlistStock receives the selected quantity through one atomic endpoint", async () => {
  const fetchCalls = [];
  const harness = createMutationHarness({
    state: {
      catalogMasters: [
        {
          id: "master-1",
          material: "PLA",
          filament_name: "Basic",
          color_name: "Blue",
          vendor: "Bambu",
          default_weight: 1000,
        },
      ],
      wishlistItems: [
        {
          id: "wish-1",
          master_id: "master-1",
          material: "PLA",
          filament_name: "Basic",
          color_name: "Blue",
          vendor: "Bambu",
          status: "WISHLIST",
          quantity: 3,
        },
      ],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return {
        spool_ids: ["spool-88", "spool-89"],
        received_quantity: 2,
        remaining_quantity: 1,
        status: "WISHLIST",
      };
    },
  });

  await harness.mutations.submitWishlistStock("wish-1", "2");

  assert.deepEqual(fetchCalls, [
    ["/api/v1/wishlist/wish-1/receive", { quantity: 2 }],
  ]);
  assert.equal(harness.state.selectedSpoolId, "spool-88");
  assert.equal(harness.state.detailOpen, true);
  assert.equal(harness.state.statusMessage, "Wishlist spool added to inventory.");
});

test("submitWishlistStock normalizes one receipt and sends it with the atomic multi-roll receive", async () => {
  const fetchCalls = [];
  const harness = createMutationHarness({
    state: {
      wishlistItems: [
        {
          id: "wish-receipt",
          status: "ON_ORDER",
          quantity: 3,
        },
      ],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return {
        spool_ids: ["spool-1", "spool-2"],
        received_quantity: 2,
        remaining_quantity: 1,
      };
    },
  });

  await harness.mutations.submitWishlistStock("wish-receipt", "2", {
    pricePerRoll: " 249.50 ",
    currency: " nok ",
    purchaseDate: "2026-08-21",
    batchCode: " LOT-7 ",
    supplierReference: " PO-42 ",
  });

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/wishlist/wish-receipt/receive",
      {
        quantity: 2,
        purchase_metadata: {
          purchase_price: 249.5,
          purchase_currency: "NOK",
          purchase_date: "2026-08-21",
          batch_code: "LOT-7",
          supplier_reference: "PO-42",
        },
      },
    ],
  ]);
});

test("submitWishlistStock keeps zero-price receipts and blocks invalid purchase details locally", async () => {
  const fetchCalls = [];
  const harness = createMutationHarness({
    state: {
      wishlistItems: [{ id: "wish-zero", status: "WISHLIST", quantity: 1 }],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { spool_ids: ["spool-zero"], received_quantity: 1, remaining_quantity: 0 };
    },
  });

  await harness.mutations.submitWishlistStock("wish-zero", "1", {
    pricePerRoll: "0",
    currency: "eur",
    purchaseDate: "",
    batchCode: "",
    supplierReference: "",
  });
  assert.equal(fetchCalls[0][1].purchase_metadata.purchase_price, 0);
  assert.equal(fetchCalls[0][1].purchase_metadata.purchase_currency, "EUR");

  fetchCalls.length = 0;
  await harness.mutations.submitWishlistStock("wish-zero", "1", {
    pricePerRoll: "10",
    currency: "",
    purchaseDate: "2026-02-30",
    batchCode: "",
    supplierReference: "",
  });
  assert.deepEqual(fetchCalls, []);
  assert.equal(harness.state.statusTone, "error");
  assert.equal(harness.state.statusMessage, "Currency is required when the price changes.");
});

test("submitSpoolDetailsUpdate omits unchanged receipt metadata", async () => {
  const fetchCalls = [];
  const spool = {
    id: "spool-receipt",
    status: "IN_STOCK",
    location_id: "Shelf A",
    home_location_id: "Shelf A",
    purchase_price: 199,
    purchase_currency: "EUR",
    purchase_date: "2026-08-20",
    batch_code: "LOT-4",
    supplier_reference: "INVOICE-8",
  };
  const harness = createMutationHarness({
    state: { spools: [{ spool, master: {} }] },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolDetailsUpdate(
    spool.id,
    spool.status,
    spool.location_id,
    "Shelf B",
    {
      pricePerRoll: "0199.00",
      currency: " eur ",
      purchaseDate: spool.purchase_date,
      batchCode: ` ${spool.batch_code} `,
      supplierReference: spool.supplier_reference,
    },
  );

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/spools/spool-receipt/details",
      {
        status: "IN_STOCK",
        location: "Shelf A",
        home_location: "Shelf B",
      },
    ],
  ]);
  assert.equal(harness.state.statusMessage, "Home location saved.");
});

test("submitSpoolDetailsUpdate sends an explicit five-null receipt clear", async () => {
  const fetchCalls = [];
  const spool = {
    id: "spool-clear",
    status: "IN_STOCK",
    location_id: null,
    home_location_id: null,
    purchase_price: 249.5,
    purchase_currency: "NOK",
    purchase_date: "2026-08-21",
    batch_code: "LOT-7",
    supplier_reference: "PO-42",
  };
  const harness = createMutationHarness({
    state: { spools: [{ spool, master: {} }] },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolDetailsUpdate(
    spool.id,
    spool.status,
    "",
    "",
    {
      pricePerRoll: "",
      currency: "",
      purchaseDate: "",
      batchCode: "",
      supplierReference: "",
    },
  );

  assert.deepEqual(fetchCalls[0][1].purchase_metadata, {
    purchase_price: null,
    purchase_currency: null,
    purchase_date: null,
    batch_code: null,
    supplier_reference: null,
  });
  assert.equal(harness.state.statusMessage, "Spool details updated.");
});

test("submitSpoolDetailsUpdate preserves an unchanged legacy currency-less price only", async () => {
  const fetchCalls = [];
  const spool = {
    id: "spool-legacy",
    status: "IN_STOCK",
    location_id: null,
    home_location_id: null,
    purchase_price: 199,
    purchase_currency: null,
    purchase_date: null,
    batch_code: null,
    supplier_reference: null,
  };
  const harness = createMutationHarness({
    state: { spools: [{ spool, master: {} }] },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolDetailsUpdate(
    spool.id,
    spool.status,
    "",
    "",
    {
      pricePerRoll: "199",
      currency: "",
      purchaseDate: "",
      batchCode: "LEGACY-BATCH",
      supplierReference: "",
    },
  );
  assert.equal(fetchCalls[0][1].purchase_metadata.purchase_price, 199);
  assert.equal(fetchCalls[0][1].purchase_metadata.purchase_currency, null);

  fetchCalls.length = 0;
  await harness.mutations.submitSpoolDetailsUpdate(
    spool.id,
    spool.status,
    "",
    "",
    {
      pricePerRoll: "200",
      currency: "",
      purchaseDate: "",
      batchCode: "",
      supplierReference: "",
    },
  );
  assert.deepEqual(fetchCalls, []);
  assert.equal(harness.state.statusMessage, "Currency is required when the price changes.");
});

test("submitSpoolDetailsUpdate preserves ASSIGNED for a selected loaded spool receipt edit", async () => {
  const fetchCalls = [];
  const selectedSpool = {
    id: "spool-loaded",
    status: "ASSIGNED",
    location_id: "Printer:Brutus:printer_1_ams_1_slot_2",
    home_location_id: "Shelf A",
    purchase_price: null,
    purchase_currency: null,
    purchase_date: null,
    batch_code: null,
    supplier_reference: null,
  };
  const harness = createMutationHarness({
    state: {
      selectedDetail: { spool: { spool: selectedSpool, master: {} } },
      spools: [
        {
          spool: { ...selectedSpool, status: "IN_STOCK" },
          master: {},
        },
      ],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolDetailsUpdate(
    selectedSpool.id,
    "ASSIGNED",
    selectedSpool.location_id,
    selectedSpool.home_location_id,
    {
      pricePerRoll: "",
      currency: "",
      purchaseDate: "2026-08-21",
      batchCode: "",
      supplierReference: "DELIVERY-9",
    },
  );

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/spools/spool-loaded/details",
      {
        status: "ASSIGNED",
        location: "Printer:Brutus:printer_1_ams_1_slot_2",
        home_location: "Shelf A",
        purchase_metadata: {
          purchase_price: null,
          purchase_currency: null,
          purchase_date: "2026-08-21",
          batch_code: null,
          supplier_reference: "DELIVERY-9",
        },
      },
    ],
  ]);
  assert.equal(harness.state.statusMessage, "Spool details updated.");
});

test("submitSpoolDetailsUpdate sends an exact receipt-only payload for a selected BORROWED spool", async () => {
  const fetchCalls = [];
  const selectedSpool = {
    id: "spool-loaned",
    status: "BORROWED",
    location_id: "With Alice",
    home_location_id: "Shelf A",
    purchase_price: null,
    purchase_currency: null,
    purchase_date: null,
    batch_code: null,
    supplier_reference: null,
  };
  const harness = createMutationHarness({
    state: {
      selectedDetail: { spool: { spool: selectedSpool, master: {} } },
      spools: [
        {
          spool: { ...selectedSpool, status: "IN_STOCK" },
          master: {},
        },
      ],
    },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolDetailsUpdate(
    selectedSpool.id,
    "BORROWED",
    selectedSpool.location_id,
    selectedSpool.home_location_id,
    {
      pricePerRoll: "249.50",
      currency: "nok",
      purchaseDate: "2026-08-21",
      batchCode: "LOT-7",
      supplierReference: "PO-42",
    },
  );

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/spools/spool-loaned/details",
      {
        status: "BORROWED",
        purchase_metadata: {
          purchase_price: 249.5,
          purchase_currency: "NOK",
          purchase_date: "2026-08-21",
          batch_code: "LOT-7",
          supplier_reference: "PO-42",
        },
      },
    ],
  ]);
});

test("submitSpoolDetailsUpdate sends an exact five-null clear for a BORROWED spool", async () => {
  const fetchCalls = [];
  const spool = {
    id: "spool-loaned-clear",
    status: "BORROWED",
    location_id: "With Alice",
    home_location_id: "Shelf A",
    purchase_price: 249.5,
    purchase_currency: "NOK",
    purchase_date: "2026-08-21",
    batch_code: "LOT-7",
    supplier_reference: "PO-42",
  };
  const harness = createMutationHarness({
    state: { selectedDetail: { spool: { spool, master: {} } } },
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolDetailsUpdate(
    spool.id,
    "BORROWED",
    spool.location_id,
    spool.home_location_id,
    {
      pricePerRoll: "",
      currency: "",
      purchaseDate: "",
      batchCode: "",
      supplierReference: "",
    },
  );

  assert.deepEqual(fetchCalls, [
    [
      "/api/v1/spools/spool-loaned-clear/details",
      {
        status: "BORROWED",
        purchase_metadata: {
          purchase_price: null,
          purchase_currency: null,
          purchase_date: null,
          batch_code: null,
          supplier_reference: null,
        },
      },
    ],
  ]);
});

test("submitSpoolDetailsUpdate blocks non-receipt BORROWED detail mutations locally", async () => {
  let fetchCount = 0;
  const spool = {
    id: "spool-loaned-guard",
    status: "BORROWED",
    location_id: "With Alice",
    home_location_id: "Shelf A",
    purchase_price: null,
    purchase_currency: null,
    purchase_date: null,
    batch_code: null,
    supplier_reference: null,
  };
  const harness = createMutationHarness({
    state: { selectedDetail: { spool: { spool, master: {} } } },
    fetchJson: async () => {
      fetchCount += 1;
      return { ok: true };
    },
  });

  await harness.mutations.submitSpoolDetailsUpdate(
    spool.id,
    "BORROWED",
    spool.location_id,
    "Shelf B",
    {
      pricePerRoll: "100",
      currency: "NOK",
      purchaseDate: "",
      batchCode: "",
      supplierReference: "",
    },
  );

  assert.equal(fetchCount, 0);
  assert.equal(harness.state.statusTone, "error");
  assert.equal(
    harness.state.statusMessage,
    "Loaned-out spools use the companion loan return flow instead of manual status/location edits.",
  );
});

test("submitWishlistStock rejects quantities above the remaining wishlist count", async () => {
  let fetchCount = 0;
  const harness = createMutationHarness({
    state: {
      wishlistItems: [
        {
          id: "wish-1",
          status: "ON_ORDER",
          quantity: 2,
        },
      ],
    },
    fetchJson: async () => {
      fetchCount += 1;
      return {};
    },
  });

  await harness.mutations.submitWishlistStock("wish-1", "3");

  assert.equal(fetchCount, 0);
  assert.equal(harness.state.statusTone, "error");
  assert.deepEqual(harness.renderCalls, ["render"]);
});

test("a Companion retry sends the original receipt ID after a dropped reply", async () => {
  const requests = [];
  const harness = createMutationHarness({
    state: { wishlistItems: [{ id: "wish-retry", status: "ON_ORDER", quantity: 3 }] },
    readHealth: () => ({ library_id: "test-library", capabilities: ["wishlist-receipt-idempotency-v1"] }),
    fetchJson: async (path, init) => {
      assert.equal(path, "/api/v1/wishlist/wish-retry/receive-idempotent");
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) throw new Error("Response lost after commit");
      return {
        spool_ids: ["spool-received", "receipt-second"],
        received_quantity: 2,
        remaining_quantity: 1,
        status: "ON_ORDER",
      };
    },
    refreshOverview: async () => { throw new Error("Refresh is unavailable"); },
  });

  await harness.mutations.submitWishlistStock("wish-retry", "2");
  assert.match(harness.state.statusMessage, /unconfirmed/);
  assert.match(requests[0].request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  harness.state.wishlistItems[0].quantity = 1;
  await harness.mutations.submitWishlistStock("wish-retry", "1");
  assert.equal(requests.length, 1);
  await harness.mutations.submitWishlistStock("wish-retry", "2");
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(harness.state.statusTone, "success");
  assert.equal(harness.state.selectedSpoolId, "spool-received");
});

function clickRenderedWishlistAction(harness, action) {
  const html = renderAddFilamentTaskSheetBody(
    harness.state,
    false,
    value => String(value ?? ""),
    harness.mutations.getPendingWishlistReceipt,
  );
  const button = html.match(new RegExp(`<button[^>]+data-action="${action}"[^>]*>`));
  assert.ok(button, `The rendered wishlist must expose ${action}`);
  const target = {
    getAttribute(name) {
      return button[0].match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;
    },
  };
  let operation;
  const handled = handleCompanionClickEvent(
    { target: { closest: () => target } },
    {
      state: harness.state,
      retryWishlistStock: itemId => { operation = harness.mutations.retryWishlistStock(itemId); },
      reconcileWishlistStock: itemId => { operation = harness.mutations.reconcileWishlistStock(itemId); },
    },
  );
  assert.equal(handled, true);
  assert.ok(operation, "The normal delegated click must start the receipt operation");
  return operation;
}

for (const remaining of [1, 0]) {
  test(`Companion restores receipt after reload with ${remaining} rolls remaining`, async () => {
    const tabStorage = new Map();
    const storage = () => ({
      getItem: key => tabStorage.get(key),
      setItem: (key, value) => tabStorage.set(key, value),
      removeItem: key => tabStorage.delete(key),
    });
    const requests = [];
    const item = {
      id: "wish-reload", material: "PLA", filament_name: "Basic", color_name: "Blue",
      vendor: "Bambu", status: "ON_ORDER", quantity: 2 + remaining,
    };
    const status = remaining ? "ON_ORDER" : "RECEIVED";
    const receipt = {
      spool_ids: ["spool-1", "spool-2"], received_quantity: 2,
      remaining_quantity: remaining, status,
    };
    let liveLibraryId = "test-library";
    const makePage = (item, displayedLibraryId = liveLibraryId) => createMutationHarness({
      state: {
        wishlistItems: [item],
        wishlistReceiptLibraryId: displayedLibraryId,
        borrowedInDraft: { ...createBorrowedInDraft(), wishlistFilter: "ON_ORDER" },
      },
      wishlistReceiptAttempts: createWishlistReceiptAttempts(storage),
      readHealth: () => ({ ok: true, library_id: liveLibraryId, capabilities: ["wishlist-receipt-idempotency-v1"] }),
      fetchJson: async (path, init) => {
        assert.equal(path, "/api/v1/wishlist/wish-reload/receive-idempotent");
        requests.push(JSON.parse(init.body));
        if (requests.length === 1) throw new Error("Response lost after commit");
        return receipt;
      },
    });
    const original = makePage(item);
    await original.mutations.submitWishlistStock(
      item.id, "2", { pricePerRoll: "12.50", currency: "NOK", batchCode: "Receipt QA" },
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].purchase_metadata.batch_code, "Receipt QA");
    const refreshedItem = { ...item, quantity: remaining, status };
    const reloaded = makePage(refreshedItem);

    liveLibraryId = "different-library";
    await clickRenderedWishlistAction(reloaded, "wishlist-receipt-retry");
    assert.equal(requests.length, 1, "The stale recovery action cannot send anything to another library");
    assert.equal(reloaded.refreshCount, 1);

    liveLibraryId = "test-library";
    await clickRenderedWishlistAction(reloaded, "wishlist-receipt-retry");
    assert.deepEqual(requests, [requests[0], requests[0]]);
    assert.equal(reloaded.state.statusTone, "success");
    assert.equal(reloaded.mutations.getPendingWishlistReceipt(item.id), null);
  });
}

test("an uncertain legacy Companion receipt remains blocked after the Host upgrades", async () => {
  let capabilities = [];
  const requests = [];
  const harness = createMutationHarness({
    state: { wishlistItems: [{ id: "wish-legacy", status: "ON_ORDER", quantity: 3 }] },
    readHealth: () => ({ library_id: "test-library", capabilities }),
    fetchJson: async (path, init) => {
      requests.push([path, JSON.parse(init.body)]);
      if (requests.length === 1) throw new Error("Response lost after commit");
      return { spool_ids: ["confirmed-second"], received_quantity: 1, remaining_quantity: 1 };
    },
  });
  await harness.mutations.submitWishlistStock("wish-legacy", "1");
  capabilities = ["wishlist-receipt-idempotency-v1"];
  await harness.mutations.submitWishlistStock("wish-legacy", "1");
  const original = ["/api/v1/wishlist/wish-legacy/receive", { quantity: 1 }];
  assert.deepEqual(requests, [original]);
  assert.match(harness.state.statusMessage, /Check the order on the Host/);
  await harness.mutations.reconcileWishlistStock("wrong-order");
  assert.equal(harness.refreshCount, 0);
  await clickRenderedWishlistAction(harness, "wishlist-receipt-reviewed");
  assert.deepEqual(requests, [original], "reconciliation never sends a receipt");
  assert.equal(harness.refreshCount, 1);
  await harness.mutations.submitWishlistStock("wish-legacy", "1");
  assert.equal(requests.length, 2);
  assert.equal(requests[1][0], "/api/v1/wishlist/wish-legacy/receive-idempotent");
  assert.match(requests[1][1].request_id, /^[0-9a-f-]{36}$/);
  assert.equal(harness.state.statusTone, "success");
});

test("submitWishlistDelete removes an item through the host wishlist route", async () => {
  const fetchCalls = [];
  const harness = createMutationHarness({
    fetchJson: async (path, init) => {
      fetchCalls.push([path, JSON.parse(String(init?.body || "{}"))]);
      return { ok: true };
    },
  });

  await harness.mutations.submitWishlistDelete("wish-9");

  assert.deepEqual(fetchCalls, [["/api/v1/wishlist/wish-9/delete", {}]]);
  assert.equal(harness.refreshCount, 1);
  assert.deepEqual(harness.busyCalls, [true, false]);
  assert.equal(harness.state.statusTone, "success");
  assert.equal(harness.state.statusMessage, "Wishlist item removed.");
});

test("status messages follow selected locale for validation errors", async () => {
  const harness = createMutationHarness({
    state: {
      locale: "nb",
    },
  });

  await harness.mutations.submitWeightUpdate("spool-1", "-4");

  assert.equal(harness.state.statusTone, "error");
  assert.equal(harness.state.statusMessage, "Skriv inn en gyldig ikke-negativ vekt i gram.");
});

test("weight mutations reject exponent and fractional drafts before sending requests", async () => {
  for (const value of ["1e3", "2.5", "9007199254740992", "123abc"]) {
    const calls = [];
    const harness = createMutationHarness({
      state: { spools: [{ spool: { id: "spool-1", spool_tare_weight_g: 200 }, master: { vendor: "Generic" } }] },
      fetchJson: async (...args) => { calls.push(args); return {}; },
    });
    await harness.mutations.submitSpoolLoan("spool-1", "Borrower", value, "");
    await harness.mutations.submitSpoolLoanReturn("loan-1", "spool-1", value, "");
    await harness.mutations.submitTareWeightUpdate("spool-1", value);
    assert.equal(calls.length, 0, value);
    assert.equal(harness.statusCalls.length, 3);
    assert.ok(harness.statusCalls.every(call => call.tone === "error"));
  }
});

test("catalog creation from an observed slot registers and assigns the new roll in one request", async () => {
  const requests = [];
  const observedAt = new Date().toISOString();
  const observation = {printer_id: "p", slot_id: "a3", rfid_tag: "white-tag", observed_at: observedAt};
  const sheet = {type: "storage-add", returnFlow: "printers", printerId: "p", slotId: "a3",
    registrationId: "reviewed-white", observation};
  const harness = createMutationHarness({state: {activeTaskSheet: sheet,
    printers: [{printer: {id:"p"}, slots: [{slot_id:"a3", live_loaded:true, live_tray_uuid:"white-tag",
      live_match_status:"unknown_rfid", live_last_identity_seen_at:observedAt, live_printer_last_seen_at:observedAt, live_mqtt_connected:true}]}],
    catalogMasters:[{id:"tough",material:"PLA",filament_name:"PLA Tough+",color_name:"White",vendor:"Bambu",default_weight:1000}]},
    fetchJson:async (path, init) => {
      requests.push([path, JSON.parse(init.body)]);
      return {batch_id: "reviewed-white", spool_ids: ["new-roll"]};
    }});
  const values = {source:"bambu",masterId:"tough",ownershipType:"OWNED",initialWeight:"1000"};
  const previous = new Date(Date.parse(observedAt) - 5_000).toISOString();
  sheet.observation.observed_at = previous;
  harness.state.printers[0].slots[0].live_cache_cleared_at = previous;
  await harness.mutations.submitManualSpoolRegistration(values);
  assert.equal(requests.length,0,"a new reading of the same tag cannot revive a draft opened before a manual clear");
  sheet.observation.observed_at = observedAt;
  harness.state.printers[0].slots[0].live_tray_uuid = "another-tag";
  await harness.mutations.submitManualSpoolRegistration(values);
  assert.equal(requests.length, 0);
  harness.state.printers[0].slots[0].live_tray_uuid = "white-tag";
  await harness.mutations.submitManualSpoolRegistration(values);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], "/api/v1/spools/catalog-batch");
  assert.deepEqual(requests[0][1].ams_assignment, observation);
  assert.deepEqual(requests[0][1].master_ids, ["tough"]);
  assert.equal(harness.state.activeRootFlow,"printers");
  assert.equal(harness.state.detailOpen,false);
  assert.equal(harness.state.activeTaskSheet,null);
});
