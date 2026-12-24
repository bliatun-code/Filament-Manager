import test from "node:test";
import assert from "node:assert/strict";
import {
  assessRfidCaptureMatch,
  buildRfidCaptureSlotSummaries,
  buildRfidCaptureSlotLiveStatus,
  buildSelectedRfidCaptureSnapshot,
  decodeTrayExistBitsSlotPresence,
  filterRfidCaptureSlots,
  formatRfidCapturedFieldsStatus,
  formatRfidCapturePresetName,
  getRfidBindingState,
  isBambuRfidVendor,
  rfidBindingCopy,
  rfidCaptureMatchMeta,
  selectRfidCaptureSlot,
  supportsRfidCapture,
  type RfidCaptureSummary,
  type RfidCapturePrinterSlotLike,
} from "./inventory_rfid_capture";
import type { InventorySpool } from "./inventory_list_model";
import type { BambuLiveIntegrationSettings } from "./tauri_client";
import { buildRfidCaptureRefreshFieldsBySlot } from "./inventory_rfid_refresh";

function createSpool(overrides: Partial<InventorySpool> = {}): InventorySpool {
  return {
    id: "spool-1",
    masterId: "master-1",
    vendor: "Bambu",
    material: "PLA-CF",
    filamentName: "PLA-CF",
    colorName: "Blue",
    hexColor: "#2563EB",
    initialWeightGrams: 1000,
    status: "IN_STOCK",
    ownershipType: "OWNED",
    ...overrides,
  };
}

function createSummary(overrides: Partial<RfidCaptureSummary> = {}): RfidCaptureSummary {
  return {
    material: "pla cf",
    colorHex: "#2563EB",
    ...overrides,
  };
}

function createSlot(
  overrides: Partial<RfidCapturePrinterSlotLike> = {},
): RfidCapturePrinterSlotLike {
  return {
    printerId: "printer-a",
    amsId: "ams_1",
    slotId: "slot-a1",
    slotIndex: 1,
    liveObservedRfidTag: null,
    liveTrayUuid: null,
    liveChipId: null,
    liveTrayInfoIdx: null,
    liveTrayIdName: null,
    liveFilamentType: null,
    liveFilamentName: null,
    liveColorHex: null,
    liveTrayWeightG: null,
    liveRemainingPercent: null,
    liveLastIdentitySeenAt: null,
    livePrinterLastSeenAt: null,
    liveAmsExistBits: null,
    liveAmsReadDoneBits: null,
    liveAmsBambuBits: null,
    ...overrides,
  };
}

function liveIntegration(
  overrides: Partial<BambuLiveIntegrationSettings> = {},
): BambuLiveIntegrationSettings {
  return {
    enabled: true,
    observed_state: null,
    ...overrides,
  };
}

test("assessRfidCaptureMatch returns exact when normalized material and color match", () => {
  assert.equal(assessRfidCaptureMatch(createSpool(), createSummary()), "EXACT");
});

test("PLA-S captures distinguish a white support sample from the new shade and regular PLA", () => {
  const sample = createSpool({ material: "Support for PLA", hexColor: "#FFFFFF" });
  for (const material of ["PLA-S", "Sup.PLA", "Bambu Support for PLA"]) {
    const summary = createSummary({ material, colorHex: "#FFFFFF" });
    assert.equal(assessRfidCaptureMatch(sample, summary), "EXACT");
    assert.equal(assessRfidCaptureMatch({ ...sample, hexColor: "#F5F5F5" }, summary), "PARTIAL");
    for (const other of ["PLA", "PLA-Silk", "Support for PLA/PETG"]) {
      assert.equal(assessRfidCaptureMatch({ ...sample, material: other }, summary), "NONE");
    }
  }
});

test("assessRfidCaptureMatch allows near color matches as partial", () => {
  assert.equal(
    assessRfidCaptureMatch(createSpool(), createSummary({ colorHex: "#2563CC" })),
    "PARTIAL",
  );
});

test("assessRfidCaptureMatch checks all colors in composite swatches", () => {
  assert.equal(
    assessRfidCaptureMatch(
      createSpool({ hexColor: "multi(#720062,#3A913F)" }),
      createSummary({ colorHex: "#3A913F", material: "PLA-CF" }),
    ),
    "EXACT",
  );
  assert.equal(
    assessRfidCaptureMatch(
      createSpool({ hexColor: "gradient(#720062,#3A913F)" }),
      createSummary({ colorHex: "#3A9142", material: "PLA-CF" }),
    ),
    "PARTIAL",
  );
});

test("assessRfidCaptureMatch rejects missing material, material mismatches, and distant colors", () => {
  assert.equal(assessRfidCaptureMatch(null, createSummary()), "NONE");
  assert.equal(assessRfidCaptureMatch(createSpool(), createSummary({ material: null })), "NONE");
  assert.equal(assessRfidCaptureMatch(createSpool(), createSummary({ material: "PETG" })), "NONE");
  assert.equal(assessRfidCaptureMatch(createSpool(), createSummary({ colorHex: "#EF4444" })), "NONE");
});

test("rfidCaptureMatchMeta maps confidence to localized chip metadata", () => {
  const t = (key: string, fallback: string) => `${key}:${fallback}`;
  assert.deepEqual(rfidCaptureMatchMeta("NONE", t), null);
  const exact = rfidCaptureMatchMeta("EXACT", t);
  assert.equal(exact?.label, "inventory.rfidMatchExact:Sikker");
  assert.match(exact?.className ?? "", /emerald|green|success/);
});

test("formatRfidCapturePresetName presents BambuStudio profile names as readable parts", () => {
  const t = (_key: string, fallback: string) => fallback;

  assert.equal(
    formatRfidCapturePresetName("Bambu PLA Basic @BBL P1S 0.4 nozzle", t),
    "Bambu PLA Basic · P1S · 0.4 mm nozzle",
  );
  assert.equal(
    formatRfidCapturePresetName("Generic PLA @0.2 nozzle", t),
    "Generic PLA · 0.2 mm nozzle",
  );
  assert.equal(
    formatRfidCapturePresetName("Bambu Support For PLA/PETG @BBL X2D 0.4 nozzle", t),
    "Bambu Support For PLA/PETG · X2D · 0.4 mm nozzle",
  );
  assert.equal(
    formatRfidCapturePresetName("Generic PETG HF @BBL A2L 0.2 nozzle", t),
    "Generic PETG HF · A2L · 0.2 mm nozzle",
  );
  assert.equal(formatRfidCapturePresetName("Bambu PLA Basic @base", t), "Bambu PLA Basic");
  assert.equal(formatRfidCapturePresetName(null, t), null);
});

test("RFID binding state separates Bambu registration from unsupported vendors", () => {
  assert.equal(isBambuRfidVendor("Bambu"), true);
  assert.equal(isBambuRfidVendor("Bambu Lab"), true);
  assert.equal(isBambuRfidVendor("eSUN"), false);
  assert.equal(getRfidBindingState(null, null, "Bambu"), "BAMBU_UNREGISTERED");
  assert.equal(getRfidBindingState(null, null, "eSUN"), "UNSUPPORTED_VENDOR");
  assert.equal(getRfidBindingState("RFID-1", null, "Bambu"), "LINKED_UNSEEN");
  assert.equal(
    getRfidBindingState("RFID-1", "2026-06-05T01:00:00Z", "Bambu"),
    "LINKED_SEEN",
  );
});

test("rfidBindingCopy avoids freshness language for saved RFID identities", () => {
  const t = (key: string, fallback: string) => `${key}:${fallback}`;
  const linkedSeen = rfidBindingCopy("LINKED_SEEN", t);
  const linkedUnseen = rfidBindingCopy("LINKED_UNSEEN", t);

  assert.equal(
    rfidBindingCopy("BAMBU_UNREGISTERED", t).label,
    "inventory.rfidBambuUnregistered:RFID not registered yet",
  );
  assert.equal(
    rfidBindingCopy("UNSUPPORTED_VENDOR", t).label,
    "inventory.rfidUnsupportedVendor:AMS RFID not available",
  );
  assert.equal(
    linkedSeen.label,
    "inventory.rfidRegistered:RFID registered",
  );
  assert.equal(linkedSeen.hint, "");
  assert.equal(linkedUnseen.hint, "");
});

test("buildRfidCaptureSlotLiveStatus summarizes active identity sightings", () => {
  const status = buildRfidCaptureSlotLiveStatus(
    createSlot({
      liveIsActive: true,
      liveLoaded: true,
      liveLastIdentitySeenAt: "2026-06-30T12:00:00.000Z",
      livePrinterLastSeenAt: "2026-06-30T12:01:00.000Z",
    }),
    "en",
    (_key, fallback) => fallback,
  );

  assert.equal(status.stateLabel, "Active");
  assert.match(status.stateClassName ?? "", /emerald|green|success/);
  assert.match(status.observedText ?? "", /^RFID seen:/);
  assert.match(status.observedText ?? "", /06\/30/);
});

test("buildRfidCaptureSlotLiveStatus falls back to loaded live printer sightings", () => {
  const status = buildRfidCaptureSlotLiveStatus(
    createSlot({
      liveLoaded: true,
      liveLastIdentitySeenAt: null,
      livePrinterLastSeenAt: "2026-06-30T12:01:00.000Z",
    }),
    "en",
    (_key, fallback) => fallback,
  );

  assert.equal(status.stateLabel, "Loaded");
  assert.match(status.observedText ?? "", /^Live seen:/);
});

test("buildRfidCaptureSlotLiveStatus reports empty slots without timestamps", () => {
  const status = buildRfidCaptureSlotLiveStatus(
    createSlot({
      liveLoaded: false,
      liveLastIdentitySeenAt: null,
      livePrinterLastSeenAt: null,
    }),
    "en",
    (_key, fallback) => fallback,
  );

  assert.equal(status.stateLabel, "Empty");
  assert.equal(status.observedText, null);
});

test("formatRfidCapturedFieldsStatus keeps the field count stable while refreshing", () => {
  const t = (_key: string, fallback: string) => fallback;

  assert.equal(
    formatRfidCapturedFieldsStatus({ fieldCount: 13, loading: true, t }),
    "13 fields",
  );
  assert.equal(
    formatRfidCapturedFieldsStatus({ fieldCount: 0, loading: true, t }),
    "Loading...",
  );
  assert.equal(
    formatRfidCapturedFieldsStatus({ fieldCount: 0, loading: false, t }),
    "0 fields",
  );
});

test("filterRfidCaptureSlots prefers assigned-printer capture sources", () => {
  const slots = [
    createSlot({ printerId: "printer-a", slotId: "a-1" }),
    createSlot({ printerId: "printer-b", slotId: "b-1" }),
    createSlot({ printerId: "printer-b", slotId: "b-ext", amsId: "ams_1_ext" }),
  ];

  assert.deepEqual(
    filterRfidCaptureSlots(slots, {
      assignedSlot: slots[1],
      clientReadOnly: false,
      liveIntegrations: {
        "printer-a": liveIntegration(),
        "printer-b": liveIntegration(),
      },
    }).map((slot) => slot.slotId),
    ["b-1"],
  );
});

test("filterRfidCaptureSlots uses host-observed slot data in client read-only mode", () => {
  const hostSlot = createSlot({
    printerId: "printer-host",
    slotId: "host-1",
    liveObservedRfidTag: "RFID-1",
  });
  const emptySlot = createSlot({ printerId: "printer-host", slotId: "host-2" });

  assert.deepEqual(
    filterRfidCaptureSlots([emptySlot, hostSlot], {
      assignedSlot: null,
      clientReadOnly: true,
      liveIntegrations: {},
    }).map((slot) => slot.slotId),
    ["host-1"],
  );
});

test("selectRfidCaptureSlot honors explicit, assigned, and first-slot fallbacks", () => {
  const slots = [
    createSlot({ slotId: "slot-1" }),
    createSlot({ slotId: "slot-2" }),
  ];

  assert.equal(selectRfidCaptureSlot(slots, { selectedSlotId: "slot-2" })?.slotId, "slot-2");
  assert.equal(
    selectRfidCaptureSlot(slots, { selectedSlotId: null, assignedSlot: slots[1] })?.slotId,
    "slot-2",
  );
  assert.equal(selectRfidCaptureSlot(slots, { selectedSlotId: "missing" }), null);
  assert.equal(selectRfidCaptureSlot(slots, { selectedSlotId: null })?.slotId, "slot-1");
});

test("supportsRfidCapture requires an available runtime and matching source mode", () => {
  const hostSlot = createSlot({ liveTrayUuid: "tray-1" });

  assert.equal(
    supportsRfidCapture({
      tauriAvailable: false,
      captureSlotCount: 1,
      clientReadOnly: true,
      selectedSlot: hostSlot,
    }),
    false,
  );
  assert.equal(
    supportsRfidCapture({
      tauriAvailable: true,
      captureSlotCount: 1,
      clientReadOnly: true,
      selectedSlot: hostSlot,
    }),
    true,
  );
  assert.equal(
    supportsRfidCapture({
      tauriAvailable: true,
      captureSlotCount: 1,
      clientReadOnly: false,
      liveIntegration: liveIntegration({ enabled: false }),
    }),
    false,
  );
});

test("RFID capture snapshot and slot summaries merge live and cached identity fields", () => {
  const slot = createSlot({ slotId: "slot-1", slotIndex: 1 });
  const integration = liveIntegration({
    observed_state: {
      online: true,
      mqtt_connected: true,
      last_seen_at: "2026-05-15T12:00:00.000Z",
      ams_exist_bits: "1",
      ams_read_done_bits: "1",
      ams_bambu_bits: "1",
      trays: [
        {
          tray_index: 0,
          loaded: true,
          tray_uuid: "TRAY-LIVE",
          tray_info_idx: "GFSA00_04",
          tray_id_name: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
          filament_type: "PLA",
          filament_name: "Basic",
          color_hex: "#2563EB",
          tray_weight_g: 1000,
          remaining_percent: 72,
          remaining_grams: 720,
          last_identity_seen_at: "2026-05-15T12:00:00.000Z",
        },
      ],
    },
  });

  const snapshot = buildSelectedRfidCaptureSnapshot(slot, {
    clientReadOnly: false,
    liveIntegration: integration,
  });
  assert.equal(snapshot?.observedAt, "2026-05-15T12:00:00.000Z");
  assert.equal(
    snapshot?.fields.find((field) => field.path === "ams.tray_exist_bits")?.valueText,
    "1",
  );

  const summaries = buildRfidCaptureSlotSummaries([slot], {
    clientReadOnly: false,
    liveIntegrations: { "printer-a": integration },
    fieldsBySlotId: {},
  });

  assert.equal(summaries["slot-1"].rfidTag, "TRAY-LIVE");
  assert.equal(summaries["slot-1"].trayInfoIdx, "GFSA00_04");
  assert.equal(summaries["slot-1"].trayIdName, "Bambu PLA Basic @BBL P1S 0.4 nozzle");
  assert.equal(summaries["slot-1"].material, "PLA");
  assert.equal(summaries["slot-1"].colorHex, "#2563EB");
  assert.equal(summaries["slot-1"].trayExistBits, "1");
  assert.equal(summaries["slot-1"].trayPresentInAms, true);
});

test("host RFID capture treats AMS slot presence bits as useful diagnostic data", () => {
  const slot = createSlot({
    liveAmsExistBits: "0100",
    livePrinterLastSeenAt: "2026-06-06T04:50:45.000Z",
  });

  const slots = filterRfidCaptureSlots([slot], {
    clientReadOnly: true,
    liveIntegrations: {},
  });
  const snapshot = buildSelectedRfidCaptureSnapshot(slot, {
    clientReadOnly: true,
  });

  assert.equal(slots.length, 1);
  assert.equal(
    snapshot?.fields.find((field) => field.path === "ams.tray_exist_bits")?.valueText,
    "0100",
  );
});

test("RFID refresh fields fall back to observed tray snapshots without raw payload", () => {
  const slot = createSlot({ amsId: "printer-a_ams_1", slotId: "slot-1", slotIndex: 1 });
  const integration = liveIntegration({
    observed_state: {
      online: true,
      mqtt_connected: true,
      last_seen_at: "2026-05-15T12:00:00.000Z",
      ams_exist_bits: "1",
      ams_read_done_bits: "1",
      ams_bambu_bits: "1",
      trays: [
        {
          ams_index: 0,
          tray_index: 0,
          loaded: true,
          observed_rfid_tag: "TAG-LIVE",
          tray_uuid: "TRAY-LIVE",
          tray_info_idx: "GFSA00_04",
          tray_id_name: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
          filament_type: "PLA",
          filament_name: "Basic",
          color_hex: "#2563EB",
          tray_weight_g: 1000,
          remaining_percent: 72,
          remaining_grams: 720,
          last_identity_seen_at: "2026-05-15T12:00:00.000Z",
        },
      ],
    },
  });

  const [entry] = buildRfidCaptureRefreshFieldsBySlot([slot], integration, "fallback-at");

  assert.equal(entry?.slotId, "slot-1");
  assert.equal(entry?.captured.find((field) => field.path === "ams.tray_exist_bits")?.valueText, "1");
  assert.equal(
    entry?.captured.find((field) => field.path === "ams.ams[0].tray[0].tray_uuid")?.valueText,
    "TRAY-LIVE",
  );
  assert.equal(
    entry?.captured.find((field) => field.path === "ams.ams[0].tray[0].tray_uuid")?.lastSeenAt,
    "2026-05-15T12:00:00.000Z",
  );
  assert.equal(
    entry?.captured.find((field) => field.path === "ams.ams[0].tray[0].tray_weight")?.valueText,
    "1000",
  );
  assert.equal(
    entry?.captured.find((field) => field.path === "ams.ams[0].tray[0].remaining_grams")?.valueText,
    "720",
  );
});

test("RFID refresh fields prefer raw payload values over observed tray snapshots", () => {
  const slot = createSlot({ amsId: "printer-a_ams_1", slotId: "slot-1", slotIndex: 1 });
  const integration = liveIntegration({
    observed_state: {
      online: true,
      mqtt_connected: true,
      last_seen_at: "2026-05-15T12:00:00.000Z",
      ams_exist_bits: "1",
      trays: [
        {
          ams_index: 0,
          tray_index: 0,
          loaded: true,
          tray_uuid: "TRAY-SNAPSHOT",
          filament_type: "PLA",
        },
      ],
      raw_payload_json: {
        ams: {
          ams: [
            {
              tray: [
                {
                  tray_uuid: "TRAY-RAW",
                  tray_type: "PLA",
                },
              ],
            },
          ],
        },
      },
    },
  });

  const [entry] = buildRfidCaptureRefreshFieldsBySlot([slot], integration, "raw-at");
  const trayUuidFields =
    entry?.captured.filter((field) => field.path === "ams.ams[0].tray[0].tray_uuid") ?? [];

  assert.equal(trayUuidFields.length, 1);
  assert.equal(trayUuidFields[0]?.valueText, "TRAY-RAW");
  assert.equal(trayUuidFields[0]?.lastSeenAt, "raw-at");
  assert.equal(entry?.captured.find((field) => field.path === "ams.tray_exist_bits")?.valueText, "1");
});

test("decodeTrayExistBitsSlotPresence reads Bambu hex slot masks", () => {
  assert.equal(decodeTrayExistBitsSlotPresence("e", 1), false);
  assert.equal(decodeTrayExistBitsSlotPresence("e", 2), true);
  assert.equal(decodeTrayExistBitsSlotPresence("e", 3), true);
  assert.equal(decodeTrayExistBitsSlotPresence("0x3", 1), true);
  assert.equal(decodeTrayExistBitsSlotPresence("0x3", 2), true);
  assert.equal(decodeTrayExistBitsSlotPresence("0x3", 3), false);
  assert.equal(decodeTrayExistBitsSlotPresence("not-hex", 1), null);
  assert.equal(decodeTrayExistBitsSlotPresence(null, 1), null);
  assert.equal(decodeTrayExistBitsSlotPresence("1", 0), null);
  assert.equal(decodeTrayExistBitsSlotPresence("1", 129), null);
  assert.equal(decodeTrayExistBitsSlotPresence("f".repeat(33), 1), null);
});

test("a current unit mask overrides packed bits until the next global report", () => {
  const entry = createSlot({ amsId: "demo_ams_34", slotIndex: 7 });
  const integration = liveIntegration({
    observed_state: {
      online: true, mqtt_connected: true, trays: [],
      raw_payload_json: { ams: { tray_exist_bits: "0", ams: [{ id: "33", tray_exist_bits: "40" }] } },
    },
  });
  const [delta] = buildRfidCaptureRefreshFieldsBySlot([entry], integration, "2026-12-16T10:00:00Z");
  const summary = () => buildRfidCaptureSlotSummaries([entry], {
    clientReadOnly: false, liveIntegrations: {}, fieldsBySlotId: { [entry.slotId]: delta.captured },
  })[entry.slotId];
  assert.equal(summary().trayPresentInAms, true);
  const packed = delta.captured.find(f => f.path === "ams.tray_exist_bits");
  assert.ok(packed);
  packed.lastSeenAt = "2026-12-16T10:00:01Z";
  assert.equal(summary().trayPresentInAms, false);
});

test("RFID uses unit and tray IDs in sparse deltas and the same mask bits on a Client", () => {
  for (const [unit, slot, bit] of [[33, 7, 43], [32, 9, 36], [1, 4, 7]] as const) {
    const tag = "TAG-" + unit;
    const mask = (1n << BigInt(bit)).toString(16);
    const entry = createSlot({
      amsId: "demo_ams_" + (unit + 1), slotIndex: slot,
      liveTrayUuid: tag, liveChipId: "CHIP", liveAmsExistBits: mask,
    });
    const integration = liveIntegration({
      observed_state: {
        online: true, mqtt_connected: true, ams_exist_bits: mask,
        trays: [{ ams_index: unit, tray_index: slot - 1, loaded: true, tray_uuid: tag, chip_id: "CHIP" }],
        raw_payload_json: { ams: { tray_exist_bits: mask, ams: [
          { id: "0", chip_id: "OTHER", tray: [{ id: slot - 1, tray_uuid: "WRONG" }] },
          { id: String(unit), chip_id: "CHIP", tray: [{ id: String(slot - 1), tray_uuid: tag }] },
        ] } },
      },
    });
    const [delta] = buildRfidCaptureRefreshFieldsBySlot([entry], integration);
    assert.ok(delta.captured.some(f => f.valueText === tag));
    assert.ok(!delta.captured.some(f => f.valueText === "WRONG" || f.valueText === "OTHER"));
    for (const clientReadOnly of [true, false]) {
      const context = { clientReadOnly, liveIntegrations: { "printer-a": integration } };
      const summary = buildRfidCaptureSlotSummaries([entry], { ...context, fieldsBySlotId: {} })[entry.slotId];
      assert.equal(summary.rfidTag, tag);
      assert.equal(summary.chipId, "CHIP");
      assert.equal(summary.trayPresentInAms, true);
      const first = { ...entry, slotIndex: 1, slotId: "other", liveTrayUuid: null };
      const [other] = buildRfidCaptureRefreshFieldsBySlot([first], integration);
      assert.ok(!other.captured.some(f => f.label === "tray_uuid"));
      assert.equal(buildRfidCaptureSlotSummaries([first], {
        ...context, fieldsBySlotId: { other: other.captured },
      }).other.trayPresentInAms, false);
    }
  }
});
