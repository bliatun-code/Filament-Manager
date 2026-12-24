import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLiveRfidCandidateRegistrationState,
  buildSavedRfidPrinterSlotAssignment,
  buildMeasuredTotalWeightDraft,
  buildSlotCatalogOnboardingCreateRequest,
  buildSlotCatalogOnboardingOpenState,
  buildSlotCatalogOnboardingPostCreateWrites,
  buildSlotCatalogOnboardingPrompt,
  buildSlotCatalogOnboardingSaveState,
  findPrinterSlotById,
  formatPrinterSpoolPlacement,
  filterSlotOptionsBySearch,
  parseWeightInput,
  prepareMeasuredWeightUpdate,
  preparePrinterSlotAssignment,
  resolveLiveRfidObservedAt,
} from "./printer_slot_model";
import type {
  BambuLiveIntegrationSettings,
  BambuLiveObservedTray,
  MasterCatalogRow,
  PrinterAmsSlotRow,
  PrinterOverviewRow,
  SpoolWithMasterRow,
} from "./tauri_client";

test("parseWeightInput accepts non-negative integer grams and rejects empty or invalid values", () => {
  assert.equal(parseWeightInput(" 42 "), 42);
  assert.equal(parseWeightInput(""), null);
  assert.equal(parseWeightInput("-1"), null);
  assert.equal(parseWeightInput("abc"), null);
});

test("buildMeasuredTotalWeightDraft combines remaining filament and empty spool weight", () => {
  assert.equal(buildMeasuredTotalWeightDraft(750, 250), "1000");
  assert.equal(buildMeasuredTotalWeightDraft(-50, 20), "0");
  assert.equal(buildMeasuredTotalWeightDraft(null, 250), "");
});

test("findPrinterSlotById resolves the current slot snapshot", () => {
  const firstSlot = { slot_id: "slot-1", ams_id: "ams-1", slot_index: 1 } as PrinterAmsSlotRow;
  const secondSlot = { slot_id: "slot-2", ams_id: "ams-1", slot_index: 2 } as PrinterAmsSlotRow;
  const printers = [
    {
      printer: { id: "printer-1", name: "P1S", model: "Bambu Lab P1S" },
      slots: [firstSlot],
    },
    {
      printer: { id: "printer-2", name: "X1C", model: "Bambu Lab X1 Carbon" },
      slots: [secondSlot],
    },
  ] as PrinterOverviewRow[];

  assert.equal(findPrinterSlotById(printers, "printer-2", "slot-2"), secondSlot);
  assert.equal(findPrinterSlotById(printers, "printer-2", "missing"), null);
});

test("prepareMeasuredWeightUpdate separates host usage and local no-op decisions", () => {
  assert.deepEqual(prepareMeasuredWeightUpdate(800, 950, 200), {
    safeMeasuredTotal: 950,
    safeTareWeight: 200,
    measuredFilament: 750,
    baseline: 800,
    usedGrams: 50,
    clientAction: "record_usage",
    localAction: "record_usage",
  });
  assert.equal(prepareMeasuredWeightUpdate(750, 950, 200).localAction, "none");
  assert.equal(prepareMeasuredWeightUpdate(null, 950, 200).localAction, "update_weight");
});

test("preparePrinterSlotAssignment derives unknown live override from observed tag uid", () => {
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 1,
    spool_id: null,
    rfid_override_tray_uuid: null,
    rfid_override_color_hex: null,
  } as PrinterAmsSlotRow;
  const liveTray = {
    loaded: true,
    observed_rfid_tag: " TAG-UID-ONLY ",
    tray_uuid: null,
    color_hex: "#00FF00",
    match_status: "unknown_rfid",
  } as BambuLiveObservedTray;

  const prepared = preparePrinterSlotAssignment("printer-1", slot, "spool-1", liveTray);

  assert.equal(prepared.assignInput.rfid_override_tray_uuid, "TAG-UID-ONLY");
  assert.equal(prepared.assignInput.rfid_override_color_hex, "#00FF00");
  assert.equal(prepared.overrideChanged, true);
});

test("buildSavedRfidPrinterSlotAssignment assigns a persisted RFID spool without stale manual override", () => {
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 1,
    spool_id: null,
    rfid_override_tray_uuid: "OLD-UNKNOWN-RFID",
    rfid_override_color_hex: "#00FF00",
  } as PrinterAmsSlotRow;

  assert.deepEqual(buildSavedRfidPrinterSlotAssignment("printer-1", slot, "spool-1"), {
    printer_id: "printer-1",
    slot_id: "slot-1",
    spool_id: "spool-1",
    rfid_override_tray_uuid: null,
    rfid_override_color_hex: null,
    clear_live_cache_before_next_refresh: false,
  });
});

test("resolveLiveRfidObservedAt prefers the freshest confirmed live identity timestamp", () => {
  const liveTray = {
    loaded: true,
    observed_rfid_tag: "RFID-1",
    last_identity_seen_at: "2099-01-01T00:00:00Z",
  } as BambuLiveObservedTray;

  assert.equal(
    resolveLiveRfidObservedAt({
      liveTray,
      currentLiveTray: {
        loaded: true,
        observed_rfid_tag: "RFID-1",
        last_identity_seen_at: "2099-01-02T00:00:00Z",
      } as BambuLiveObservedTray,
      observedAtFallback: "2099-01-03T00:00:00Z",
    }),
    "2099-01-02T00:00:00Z",
  );
  assert.equal(
    resolveLiveRfidObservedAt({
      liveTray,
      currentLiveTray: {
        loaded: true,
        observed_rfid_tag: "RFID-1",
        last_identity_seen_at: null,
      } as BambuLiveObservedTray,
      observedAtFallback: "2099-01-03T00:00:00Z",
    }),
    "2099-01-01T00:00:00Z",
  );
  assert.equal(
    resolveLiveRfidObservedAt({
      liveTray: {
        loaded: true,
        observed_rfid_tag: "RFID-1",
        last_identity_seen_at: null,
      } as BambuLiveObservedTray,
      observedAtFallback: "2099-01-03T00:00:00Z",
    }),
    "2099-01-03T00:00:00Z",
  );
});

test("buildSlotCatalogOnboardingPostCreateWrites saves RFID before assigning the created spool", () => {
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 1,
    rfid_override_tray_uuid: "OLD-UNKNOWN-RFID",
    rfid_override_color_hex: "#00FF00",
  } as PrinterAmsSlotRow;

  const writes = buildSlotCatalogOnboardingPostCreateWrites({
    printerId: "printer-1",
    slot,
    createdSpoolId: "host-created-spool",
    observedRfid: "RFID-NEW",
    rfidObservedAt: "2099-01-02T00:00:00Z",
  });

  assert.deepEqual(writes.rfidInput, {
    spool_id: "host-created-spool",
    rfid_tag: "RFID-NEW",
    rfid_observed_at: "2099-01-02T00:00:00Z",
  });
  assert.deepEqual(writes.assignInput, {
    printer_id: "printer-1",
    slot_id: "slot-1",
    spool_id: "host-created-spool",
    rfid_override_tray_uuid: null,
    rfid_override_color_hex: null,
    clear_live_cache_before_next_refresh: false,
  });
});

test("buildSlotCatalogOnboardingPrompt prepares safe owned defaults from live catalog fallback", () => {
  const printer = {
    printer: {
      id: "printer-1",
      name: "X1C",
      model: "Bambu Lab X1 Carbon",
    },
  } as PrinterOverviewRow;
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 2,
  } as PrinterAmsSlotRow;
  const master = {
    id: "master-1",
    vendor: "Bambu",
    material: "PLA",
    filament_name: "PLA Matte",
    color_name: "Black",
    hex_color: "#000000",
    default_weight: 750,
    product_url: null,
    is_discontinued: false,
    discontinued_at: null,
  } as MasterCatalogRow;
  const liveTray = {
    loaded: true,
    tray_uuid: "RFID-1",
    last_identity_seen_at: null,
  } as BambuLiveObservedTray;
  const liveConfig = {
    enabled: true,
    observed_state: {
      last_seen_at: "2099-01-02T00:00:00Z",
    },
  } as BambuLiveIntegrationSettings;

  const prompt = buildSlotCatalogOnboardingPrompt(printer, slot, master, liveTray, liveConfig);

  assert.equal(prompt.printerId, "printer-1");
  assert.equal(prompt.master.id, "master-1");
  assert.equal(prompt.observedAt, "2099-01-02T00:00:00Z");
  assert.equal(prompt.initialWeight, "750");
  assert.equal(prompt.ownershipType, "OWNED");
  assert.equal(prompt.borrowedFromName, "");
});

test("a fresh direct AMS sample suggests the capacity, never its remaining grams or a cached weight", () => {
  const at = new Date().toISOString();
  const printer = { printer: { id: "rack", model: "Bambu Lab P3C" } } as PrinterOverviewRow;
  const master = { default_weight: 500 } as MasterCatalogRow;
  const slot: PrinterAmsSlotRow = {
    slot_id: "sample", ams_id: "rack_ams_34", slot_index: 4,
    live_loaded: true, live_mqtt_connected: true, live_weight_is_direct: true,
    live_remaining_grams: 247, live_tray_weight_g: 250, live_weight_seen_at: at,
    live_last_identity_seen_at: at,
  };
  const tray: BambuLiveObservedTray = {
    ams_index: 33, tray_index: 3, loaded: true, tray_uuid: "SAMPLE",
    tray_weight_g: 250, remaining_percent: 24, remaining_grams: 247,
    last_weight_seen_at: at, last_identity_seen_at: at,
  };
  assert.equal(buildSlotCatalogOnboardingPrompt(printer, slot, master, tray, null, "LIVE").initialWeight, "250");
  assert.equal(buildSlotCatalogOnboardingPrompt(printer, slot, master, tray, null, "CACHED").initialWeight, "500");
  for (const patch of [
    { live_weight_is_direct: false }, { live_last_identity_seen_at: null },
    { live_mqtt_connected: false }, { live_cache_cleared_at: at },
  ]) {
    assert.equal(buildSlotCatalogOnboardingPrompt(
      printer, { ...slot, ...patch }, master, tray, null, "LIVE",
    ).initialWeight, "500");
  }
});

test("buildSlotCatalogOnboardingCreateRequest prepares owned and borrowed catalog writes", () => {
  const printer = {
    printer: {
      id: "printer-1",
      name: "X1C",
      model: "Bambu Lab X1 Carbon",
    },
  } as PrinterOverviewRow;
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 2,
  } as PrinterAmsSlotRow;
  const master = {
    id: "master-1",
    vendor: "Bambu",
    material: "PLA",
    filament_name: "PLA Matte",
    color_name: "Black",
    hex_color: "#000000",
    default_weight: 750,
    product_url: null,
    is_discontinued: false,
    discontinued_at: null,
  } as MasterCatalogRow;
  const prompt = buildSlotCatalogOnboardingPrompt(
    printer,
    slot,
    master,
    {
      loaded: true,
      observed_rfid_tag: "RFID-1",
      last_identity_seen_at: "2099-01-01T00:00:00Z",
    } as BambuLiveObservedTray,
    null,
  );

  const ownedRequest = buildSlotCatalogOnboardingCreateRequest(prompt, {
    id: "spool-owned",
    currentLiveTray: {
      loaded: true,
      observed_rfid_tag: "RFID-1",
      last_identity_seen_at: "2099-01-02T00:00:00Z",
    } as BambuLiveObservedTray,
  });

  assert.equal(ownedRequest.ok, true);
  if (!ownedRequest.ok) {
    throw new Error("expected owned catalog onboarding request");
  }
  assert.equal(ownedRequest.observedRfid, "RFID-1");
  assert.equal(ownedRequest.rfidObservedAt, "2099-01-02T00:00:00Z");
  assert.equal(ownedRequest.request.input.id, "spool-owned");
  assert.equal(ownedRequest.request.input.master_id, "master-1");
  assert.equal(ownedRequest.request.input.ownership_type, "OWNED");
  assert.equal(ownedRequest.request.input.owner_name, null);

  const borrowedRequest = buildSlotCatalogOnboardingCreateRequest(
    {
      ...prompt,
      initialWeight: "900",
      location: " Shelf A ",
      ownershipType: "BORROWED_IN",
      borrowedFromName: " Ada ",
      borrowedFromContact: " ada@example.com ",
      borrowedInNote: " Return later ",
    },
    {
      id: "spool-borrowed",
      observedAtFallback: "2099-01-03T00:00:00Z",
    },
  );

  assert.equal(borrowedRequest.ok, true);
  if (!borrowedRequest.ok) {
    throw new Error("expected borrowed catalog onboarding request");
  }
  assert.equal(borrowedRequest.rfidObservedAt, "2099-01-01T00:00:00Z");
  assert.deepEqual(
    {
      id: borrowedRequest.request.input.id,
      ownership_type: borrowedRequest.request.input.ownership_type,
      owner_name: borrowedRequest.request.input.owner_name,
      owner_contact: borrowedRequest.request.input.owner_contact,
      ownership_note: borrowedRequest.request.input.ownership_note,
      initial_weight_g: borrowedRequest.request.input.initial_weight_g,
      current_weight_g: borrowedRequest.request.input.current_weight_g,
      location_id: borrowedRequest.request.input.location_id,
    },
    {
      id: "spool-borrowed",
      ownership_type: "BORROWED_IN",
      owner_name: "Ada",
      owner_contact: "ada@example.com",
      ownership_note: "Return later",
      initial_weight_g: 900,
      current_weight_g: 900,
      location_id: "Shelf A",
    },
  );

  assert.deepEqual(
    buildSlotCatalogOnboardingCreateRequest(
      {
        ...prompt,
        initialWeight: "750.5",
      },
      { id: "spool-invalid-weight" },
    ),
    { ok: false, error: "initial_weight_invalid" },
  );
  assert.deepEqual(
    buildSlotCatalogOnboardingCreateRequest(prompt, {
      id: "spool-occupied",
      currentSlot: { ...slot, spool_id: "freshly-assigned-spool" } as PrinterAmsSlotRow,
    }),
    { ok: false, error: "occupied_slot" },
  );
  assert.deepEqual(
    buildSlotCatalogOnboardingCreateRequest(
      {
        ...prompt,
        ownershipType: "BORROWED_IN",
        borrowedFromName: " ",
      },
      { id: "spool-missing-owner" },
    ),
    { ok: false, error: "borrowed_owner_required" },
  );
  assert.deepEqual(
    buildSlotCatalogOnboardingCreateRequest(prompt, {
      id: "spool-stale-rfid",
      currentLiveTray: {
        loaded: true,
        observed_rfid_tag: "RFID-2",
      } as BambuLiveObservedTray,
    }),
    { ok: false, error: "live_identity_changed" },
  );
});

test("buildSlotCatalogOnboardingOpenState blocks stale catalog onboarding opens", () => {
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 2,
  } as PrinterAmsSlotRow;
  const liveTray = {
    loaded: true,
    observed_rfid_tag: "RFID-1",
  } as BambuLiveObservedTray;

  assert.deepEqual(buildSlotCatalogOnboardingOpenState(slot, liveTray), {
    disabled: false,
    reason: null,
    observedRfid: "RFID-1",
    slot,
  });
  assert.equal(
    buildSlotCatalogOnboardingOpenState(slot, { loaded: true } as BambuLiveObservedTray)
      .reason,
    "missing_rfid",
  );
  assert.equal(
    buildSlotCatalogOnboardingOpenState(slot, {
      loaded: false,
      observed_rfid_tag: "RFID-1",
    } as BambuLiveObservedTray).reason,
    "live_slot_unloaded",
  );
  assert.equal(
    buildSlotCatalogOnboardingOpenState(slot, liveTray, {
      currentSlot: { ...slot, spool_id: "fresh-spool" } as PrinterAmsSlotRow,
    }).reason,
    "occupied_slot",
  );
  assert.equal(
    buildSlotCatalogOnboardingOpenState(slot, liveTray, {
      currentLiveTray: {
        loaded: true,
        observed_rfid_tag: "RFID-2",
      } as BambuLiveObservedTray,
    }).reason,
    "live_identity_changed",
  );
});

test("buildLiveRfidCandidateRegistrationState blocks unsafe candidate RFID saves", () => {
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 2,
  } as PrinterAmsSlotRow;
  const liveTray = {
    loaded: true,
    observed_rfid_tag: "RFID-1",
  } as BambuLiveObservedTray;
  const row = {
    spool: {
      id: "spool-1",
      master_id: "master-1",
      status: "IN_STOCK",
      rfid_tag: null,
    },
    master: {
      id: "master-1",
      vendor: "Bambu",
      material: "PLA",
      filament_name: "PLA Matte",
      color_name: "Black",
      hex_color: "#000000",
      default_weight: 1000,
    },
  } as SpoolWithMasterRow;

  assert.deepEqual(buildLiveRfidCandidateRegistrationState(slot, liveTray, row), {
    disabled: false,
    reason: null,
    observedRfid: "RFID-1",
    slot,
  });
  assert.equal(
    buildLiveRfidCandidateRegistrationState(
      slot,
      { loaded: true } as BambuLiveObservedTray,
      row,
    ).reason,
    "missing_rfid",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(
      slot,
      { loaded: false, observed_rfid_tag: "RFID-1" } as BambuLiveObservedTray,
      row,
    ).reason,
    "live_slot_unloaded",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, row, {
      currentLiveTray: {
        loaded: false,
        observed_rfid_tag: "RFID-1",
      } as BambuLiveObservedTray,
    }).reason,
    "live_slot_unloaded",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, {
      ...row,
      spool: { ...row.spool, rfid_tag: "SAVED-RFID" },
    }).reason,
    "candidate_has_rfid",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, row, {
      currentLiveTray: {
        loaded: true,
        observed_rfid_tag: "RFID-2",
      } as BambuLiveObservedTray,
    }).reason,
    "live_identity_changed",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, {
      ...row,
      spool: { ...row.spool, status: "BORROWED" },
    }).reason,
    "candidate_unavailable",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, {
      ...row,
      spool: { ...row.spool, status: "MISSING" },
    }).reason,
    "candidate_unavailable",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, {
      ...row,
      master: { ...row.master, vendor: "eSUN" },
    }).reason,
    "candidate_unavailable",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, {
      ...row,
      spool: { ...row.spool, ownership_type: "BORROWED_IN" },
    }).reason,
    null,
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, row, {
      currentSlot: { ...slot, spool_id: "different-spool" } as PrinterAmsSlotRow,
    }).reason,
    "select_candidate_first",
  );
  assert.equal(
    buildLiveRfidCandidateRegistrationState(slot, liveTray, row, {
      currentSlot: { ...slot, spool_id: "spool-1" } as PrinterAmsSlotRow,
    }).reason,
    null,
  );
});

test("buildSlotCatalogOnboardingSaveState blocks unsafe catalog slot onboarding writes", () => {
  const printer = {
    printer: {
      id: "printer-1",
      name: "X1C",
      model: "Bambu Lab X1 Carbon",
    },
  } as PrinterOverviewRow;
  const slot = {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 2,
  } as PrinterAmsSlotRow;
  const master = {
    id: "master-1",
    vendor: "Bambu",
    material: "PLA",
    filament_name: "PLA Matte",
    color_name: "Black",
    hex_color: "#000000",
    default_weight: 750,
    product_url: null,
    is_discontinued: false,
    discontinued_at: null,
  } as MasterCatalogRow;
  const liveConfig = null;
  const readyPrompt = buildSlotCatalogOnboardingPrompt(
    printer,
    slot,
    master,
    {
      loaded: true,
      observed_rfid_tag: "RFID-1",
    } as BambuLiveObservedTray,
    liveConfig,
  );

  assert.deepEqual(buildSlotCatalogOnboardingSaveState(readyPrompt), {
    disabled: false,
    reason: null,
    observedRfid: "RFID-1",
  });
  assert.deepEqual(
    buildSlotCatalogOnboardingSaveState(readyPrompt, { busy: true }),
    {
      disabled: true,
      reason: "busy",
      observedRfid: "RFID-1",
    },
  );
  for (const initialWeight of ["", "0", "-1", "1.5", "1e3", "invalid"]) {
    assert.deepEqual(
      buildSlotCatalogOnboardingSaveState({
        ...readyPrompt,
        initialWeight,
      }),
      {
        disabled: true,
        reason: "initial_weight_invalid",
        observedRfid: "RFID-1",
      },
      `expected ${JSON.stringify(initialWeight)} to block catalog onboarding`,
    );
  }
  assert.equal(
    buildSlotCatalogOnboardingSaveState({
      ...readyPrompt,
      liveTray: { loaded: true } as BambuLiveObservedTray,
    }).reason,
    "missing_rfid",
  );
  assert.equal(
    buildSlotCatalogOnboardingSaveState({
      ...readyPrompt,
      slot: { ...slot, spool_id: "existing-spool" } as PrinterAmsSlotRow,
    }).reason,
    "occupied_slot",
  );
  assert.equal(
    buildSlotCatalogOnboardingSaveState(readyPrompt, {
      currentSlot: { ...slot, spool_id: "freshly-assigned-spool" } as PrinterAmsSlotRow,
    }).reason,
    "occupied_slot",
  );
  assert.equal(
    buildSlotCatalogOnboardingSaveState(
      {
        ...readyPrompt,
        ownershipType: "BORROWED_IN",
        borrowedFromName: " ",
      },
      {
        currentSlot: { ...slot, spool_id: "freshly-assigned-spool" } as PrinterAmsSlotRow,
      },
    ).reason,
    "occupied_slot",
  );
  assert.equal(
    buildSlotCatalogOnboardingSaveState(readyPrompt, {
      currentLiveTray: {
        loaded: true,
        observed_rfid_tag: "RFID-2",
      } as BambuLiveObservedTray,
    }).reason,
    "live_identity_changed",
  );
  assert.equal(
    buildSlotCatalogOnboardingSaveState({
      ...readyPrompt,
      ownershipType: "BORROWED_IN",
      borrowedFromName: " ",
    }).reason,
    "borrowed_owner_required",
  );
  assert.equal(
    buildSlotCatalogOnboardingSaveState({
      ...readyPrompt,
      ownershipType: "BORROWED_IN",
      borrowedFromName: "Nora",
    }).reason,
    null,
  );
});

const placementTestTranslate = (_key: string, fallback: string) => fallback;
function placementTestRow(locationId: string | null, locationName?: string | null): SpoolWithMasterRow {
  return {
    spool: { id: "placement-test", location_id: locationId },
    master: { vendor: "Bambu", material: "PLA", filament_name: "PLA", color_name: "White" },
    location_name: locationName,
  } as SpoolWithMasterRow;
}

test("printer picker displays and searches a renamed storage location instead of its opaque ID", () => {
  const row = placementTestRow("location_opaque_uuid", "  Shelf Edited  ");
  assert.equal(formatPrinterSpoolPlacement(placementTestTranslate, row), "Shelf Edited");
  assert.deepEqual(filterSlotOptionsBySearch([row], "shelf edited"), [row]);
  assert.deepEqual(filterSlotOptionsBySearch([row], "location_opaque_uuid"), [row]);
});

test("printer picker matches every term on the same roll, including its displayed reference", () => {
  const target = placementTestRow("shelf_a", "Hylle Øst");
  target.spool.id = "spool_demo_100002";
  const other = placementTestRow("shelf_b", "Hylle Vest");
  other.spool.id = "spool_demo_100003";
  const rows = [target, other];
  assert.deepEqual(filterSlotOptionsBySearch(rows, "  ØST  white\tPLA #100002  "), [target]);
  assert.deepEqual(filterSlotOptionsBySearch(rows, "#100003 øst"), []);
  assert.deepEqual(filterSlotOptionsBySearch(rows, "  PLA \tBAMBU "), rows);
});

test("printer picker resolves raw and legacy printer slot IDs before backend display names", () => {
  const map = new Map([["qa_bambu_slot_4", "Atlas · AMS 1 · Slot 4"]]);
  for (const raw of ["qa_bambu_slot_4", "Printer:Atlas:qa_bambu_slot_4"]) {
    const row = placementTestRow(raw, "Atlas · qa_bambu_slot_4");
    assert.equal(formatPrinterSpoolPlacement(placementTestTranslate, row, map), "Atlas · AMS 1 · Slot 4");
    assert.deepEqual(filterSlotOptionsBySearch([row], "ams 1 · slot 4",
      (item) => formatPrinterSpoolPlacement(placementTestTranslate, item, map)), [row]);
  }
});

test("printer picker keeps legacy storage labels and unassigned fallbacks", () => {
  assert.equal(formatPrinterSpoolPlacement(placementTestTranslate, placementTestRow("Old Shelf", "  ")), "Old Shelf");
  assert.equal(formatPrinterSpoolPlacement(placementTestTranslate, placementTestRow(null)), "Unassigned");
});

test("submitting the same untagged replacement preserves its Host palette without issuing a write", () => {
  const slot = {
    slot_id: "p_ams_1_slot_4", ams_id: "p_ams_1", slot_index: 4, spool_id: "mint",
    rfid_override_tray_uuid: null, rfid_override_color_hex: "#0EE2A0",
  };
  const tray = { ams_index: 0, tray_index: 3, loaded: true, color_hex: "#0EE2A0" };
  const same = preparePrinterSlotAssignment("p", slot, "mint", tray);
  assert.equal(same.overrideChanged, false);
  assert.equal(same.shouldAssignSlot, false);
  assert.equal(same.assignInput.rfid_override_color_hex, "#0EE2A0");
  assert.equal(same.assignInput.rfid_override_tray_uuid, null);

  const swapped = preparePrinterSlotAssignment("p", slot, "peach", tray);
  assert.equal(swapped.shouldAssignSlot, true);
  assert.equal(swapped.assignInput.rfid_override_color_hex, null);

  const previouslyTagged = preparePrinterSlotAssignment(
    "p", { ...slot, rfid_override_tray_uuid: "OTHER" }, "mint", tray,
  );
  assert.equal(previouslyTagged.overrideChanged, true);
  assert.equal(previouslyTagged.assignInput.rfid_override_color_hex, null);

  const nowTagged = preparePrinterSlotAssignment(
    "p", slot, "mint", { ...tray, tray_uuid: "NEW", match_status: "unknown_rfid" },
  );
  assert.equal(nowTagged.overrideChanged, true);
  assert.equal(nowTagged.assignInput.rfid_override_tray_uuid, "NEW");
});
