import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSettingsBambuLiveAmsWeightLabel,
  buildSettingsBambuLiveDiagnosticTrayCard,
  buildSettingsBambuLiveDiagnosticTrayCards,
  buildSettingsBambuLiveDiagnosticMetricCards,
  buildSettingsBambuLiveDiagnosticGroups,
  buildSettingsBambuLiveFallbackSummaryParts,
  buildSettingsBambuLiveDiagnosticsModel,
  buildSettingsBambuLiveInventoryCandidateCards,
  buildSettingsBambuLiveInventoryMatchDescription,
  buildSettingsBambuLiveInventoryMatchPresentation,
  buildSettingsBambuLiveNozzleRangeLabel,
  buildSettingsBambuLiveObservedRfid,
  buildSettingsBambuLiveObservedSummaryParts,
  buildSettingsBambuLiveStatusNote,
  parseSettingsBambuLivePresetName,
  buildSettingsBambuLivePresetSignalLabel,
  buildSettingsBambuLiveSignalQualityBuckets,
  buildSettingsBambuLiveTrayLabels,
  buildSettingsBambuLiveTrayReviewState,
  buildSettingsBambuLiveTrayDisplayText,
  createSettingsBambuLiveCaptureSession,
  resolveSettingsBambuLiveCapturedTraySnapshot,
} from "./settings_bambu_live_diagnostics_model";
import {
  diagnosticTraySnapshotKey,
  updateDiagnosticCaptureSessionFromPayload,
  type DiagnosticCaptureField,
  type DiagnosticTraySnapshot,
} from "../lib/diagnostic_capture";
import type {
  BambuLiveIntegrationSettings,
  BambuLiveObservedTray,
  MasterCatalogRow,
  SpoolWithMasterRow,
} from "../lib/tauri_client";
import {
  normalizeSpoolWithMasterRow,
  type NormalizedSpoolWithMasterRow,
} from "../lib/spool_row_normalization";

const t = (_key: string, fallback: string) => fallback;
const formatDateTime = (value: string) => `formatted:${value}`;

function createLiveConfig(): BambuLiveIntegrationSettings {
  return {
    enabled: true,
    host: "192.168.1.41",
    printer_serial: "SERIAL-123",
    observed_state: {
      mqtt_connected: true,
      online: true,
      last_seen_at: "2026-05-15T10:00:00Z",
      progress_percent: 42,
      remaining_minutes: 18,
      active_tray_index: 1,
      ams_humidity_index: 3,
      job_state_code: 4,
      ams_status_code: 769,
      ams_status_main: 3,
      ams_status_sub: 1,
      trays: [
        {
          tray_index: 1,
          loaded: true,
          filament_type: "PLA",
          filament_name: "PLA Basic",
          color_hex: "#FFAA00",
          remaining_percent: 77,
          match_status: "rfid_mismatch",
          match_note: "rfid_mismatch",
        },
      ],
      raw_payload_json: {
        mc_percent: 42,
        mc_remaining_time: 18,
        ams: {
          humidity: "3",
          ams: [
            {
              tray: [
                {
                  id: "1",
                  tray_uuid: "ABC123",
                  tray_info_idx: "GFSA00_04",
                  tray_id_name: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
                  tray_color: "FFAA00FF",
                  tray_type: "PLA",
                  tray_weight: 1000,
                  remain: 77,
                },
              ],
            },
          ],
        },
      },
    },
  };
}

function createUpdatedPayload() {
  return {
    mc_percent: 43,
    mc_remaining_time: 17,
    ams: {
      humidity: "3",
      ams: [
        {
          tray: [
            {
              id: "1",
              tray_uuid: "ABC123",
              tray_info_idx: "GFSA00_04",
              tray_id_name: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
              tray_color: "FFAA00FF",
              tray_type: "PLA",
              remain: 76,
            },
          ],
        },
      ],
    },
  };
}

function createSpoolRow(
  overrides: {
    master?: Partial<SpoolWithMasterRow["master"]>;
    spool?: Partial<SpoolWithMasterRow["spool"]>;
  } = {},
): NormalizedSpoolWithMasterRow {
  return normalizeSpoolWithMasterRow({
    spool: {
      id: "spool-1",
      master_id: "master-1",
      rfid_tag: "ABC123",
      status: "IN_USE",
      ...overrides.spool,
    },
    master: {
      id: "master-1",
      material: "PLA",
      filament_name: "PLA Basic",
      color_name: "Orange",
      hex_color: "#FFAA00",
      default_weight: 1000,
      vendor: "Bambu",
      ...overrides.master,
    },
  });
}

function createCatalogRow(overrides: Partial<MasterCatalogRow> = {}): MasterCatalogRow {
  return {
    id: "catalog-pla-basic-orange",
    material: "PLA",
    filament_name: "PLA Basic",
    color_name: "Orange",
    hex_color: "#FFAA00",
    product_url: null,
    default_weight: 1000,
    vendor: "Bambu",
    is_discontinued: false,
    discontinued_at: null,
    ...overrides,
  };
}

function createDiagnosticField(
  overrides: Partial<DiagnosticCaptureField>,
): DiagnosticCaptureField {
  return {
    avgChangeIntervalMs: null,
    avgReceiveIntervalMs: null,
    changeCount: 1,
    firstSeenAt: "2026-05-15T10:00:00Z",
    lastChangedAt: "2026-05-15T10:00:00Z",
    lastSeenAt: "2026-05-15T10:00:00Z",
    path: "ams.ams[0].tray[0].tray_uuid",
    receiveCount: 1,
    recentValues: [],
    valueText: "ABC123",
    ...overrides,
  };
}

function createDiagnosticTraySnapshot(
  overrides: Partial<DiagnosticTraySnapshot>,
): DiagnosticTraySnapshot {
  return {
    amsIndex: null,
    trayIndex: 1,
    loaded: true,
    ...overrides,
  };
}

function createObservedTray(overrides: Partial<BambuLiveObservedTray>): BambuLiveObservedTray {
  return {
    tray_index: 1,
    loaded: true,
    filament_type: "PLA",
    filament_name: "PLA Basic",
    color_hex: "#FFAA00",
    remaining_percent: 77,
    match_status: null,
    match_note: null,
    ...overrides,
  };
}

test("buildSettingsBambuLiveDiagnosticsModel centralizes chart, tray and summary state", () => {
  const liveConfig = createLiveConfig();
  const diagnosticSession = updateDiagnosticCaptureSessionFromPayload({
    session: createSettingsBambuLiveCaptureSession(liveConfig),
    rawPayload: createUpdatedPayload(),
    observedAt: "2026-05-15T10:01:00Z",
  });
  const model = buildSettingsBambuLiveDiagnosticsModel({
    catalogRows: [],
    diagnosticFilter: "all",
    diagnosticSession,
    diagnosticSort: "path",
    formatDateTime,
    liveConfig,
    selectedChartFieldPath: "mc_percent",
    spoolRows: [createSpoolRow()],
    t,
  });

  assert.equal(model.observedState?.mqtt_connected, true);
  assert.equal(model.selectedDiagnosticChartField, "mc_percent");
  assert.ok(model.diagnosticChartFields.some((field) => field.path === "mc_percent"));
  assert.ok(model.diagnosticChartPoints.length > 0);
  assert.equal(model.diagnosticTrayCards.length, 1);
  assert.equal(model.diagnosticTrayCards[0].slotLabel, "Slot 2");
  assert.equal(model.diagnosticTrayCards[0].matchKind, "rfid_exact");
  assert.equal(model.diagnosticTrayCards[0].matchLabel, "PLA Basic · Orange");
  assert.equal(model.diagnosticTrayCards[0].observedRfidLabel, "Observed RFID/AMS identity: ABC123");
  assert.equal(
    model.diagnosticTrayCards[0].amsWeightLabel,
    "AMS estimate: 760 g / 1,000 g · 76%",
  );
  assert.deepEqual(model.observedSummaryParts, [
    "42%",
    "18 min",
    "Tray 1",
    "AMS humidity 3",
    "Job state: Unknown",
    "AMS status 3/1",
  ]);
  assert.deepEqual(model.fallbackSummaryParts, [
    "43%",
    "17 min",
    "Tray 1",
    "AMS humidity 3",
    "Job state: Unknown",
    "AMS status 3/1",
  ]);
  assert.deepEqual(
    model.diagnosticMetricCards.map((metric) => metric.label),
    [
      "Capture started",
      "Last captured",
      "Seeded from live state",
      "Changed fields",
      "Identity signals",
    ],
  );
  assert.match(model.diagnosticMetricCards[0].value, /^formatted:/);
  assert.equal(
    model.diagnosticMetricCards.find((metric) => metric.key === "identitySignals")?.value,
    "1",
  );
  assert.equal(model.reviewTrayCount, 1);
  assert.ok(model.diagnosticGroups.some((group) => group.key === "ams"));
  assert.ok(model.signalQualityBuckets.every((bucket) => bucket.label && bucket.description));
});

test("buildSettingsBambuLiveDiagnosticsModel passes catalog fallback into tray cards", () => {
  const liveConfig = createLiveConfig();
  if (liveConfig.observed_state) {
    liveConfig.observed_state.trays = [
      createObservedTray({
        color_hex: "#000000",
        filament_name: "PLA Matte",
        filament_type: "PLA",
        observed_rfid_tag: null,
        tray_uuid: "UNKNOWN-BAMBU-RFID",
      }),
    ];
  }
  const model = buildSettingsBambuLiveDiagnosticsModel({
    catalogRows: [
      createCatalogRow({
        id: "bambu-matte-black",
        color_name: "Black",
        filament_name: "PLA Matte",
        hex_color: "#000000",
      }),
    ],
    diagnosticFilter: "all",
    diagnosticSession: null,
    diagnosticSort: "path",
    formatDateTime,
    liveConfig,
    selectedChartFieldPath: null,
    spoolRows: [],
    t,
  });

  assert.equal(model.diagnosticTrayCards[0].matchKind, "catalog_single");
  assert.equal(model.diagnosticTrayCards[0].matchLabel, "PLA Matte · Black");
  assert.deepEqual(
    model.diagnosticTrayCards[0].candidates.map((candidate) => candidate.key),
    ["bambu-matte-black"],
  );
});

test("buildSettingsBambuLiveDiagnosticsModel falls back to first chart field and empty state safely", () => {
  const emptyModel = buildSettingsBambuLiveDiagnosticsModel({
    diagnosticFilter: "changed",
    diagnosticSession: null,
    diagnosticSort: "change_count",
    formatDateTime,
    liveConfig: null,
    selectedChartFieldPath: "missing",
    spoolRows: [],
    t,
  });

  assert.equal(emptyModel.observedState, null);
  assert.equal(emptyModel.selectedDiagnosticChartField, null);
  assert.deepEqual(emptyModel.observedSummaryParts, []);
  assert.deepEqual(emptyModel.fallbackSummaryParts, []);
  assert.deepEqual(emptyModel.diagnosticTrayCards, []);
  assert.equal(emptyModel.diagnosticMetricCards.length, 5);
  assert.equal(emptyModel.diagnosticMetricCards[0].value, "—");
  assert.equal(emptyModel.diagnosticMetricCards[3].value, "0");
  assert.equal(emptyModel.reviewTrayCount, 0);
  assert.deepEqual(emptyModel.diagnosticGroups, []);

  const liveConfig = createLiveConfig();
  const diagnosticSession = updateDiagnosticCaptureSessionFromPayload({
    session: createSettingsBambuLiveCaptureSession(liveConfig),
    rawPayload: {
      mc_percent: 44,
      mc_remaining_time: 16,
    },
    observedAt: "2026-05-15T10:02:00Z",
  });
  const populatedModel = buildSettingsBambuLiveDiagnosticsModel({
    diagnosticFilter: "all",
    diagnosticSession,
    diagnosticSort: "path",
    formatDateTime,
    liveConfig,
    selectedChartFieldPath: "missing",
    spoolRows: [],
    t,
  });

  assert.equal(populatedModel.selectedDiagnosticChartField, populatedModel.diagnosticChartFields[0].path);
});

test("Bambu live summary builders keep display order and omit missing values", () => {
  const liveConfig = createLiveConfig();

  assert.deepEqual(
    buildSettingsBambuLiveObservedSummaryParts(liveConfig.observed_state ?? null, t),
    ["42%", "18 min", "Tray 1", "AMS humidity 3", "Job state: Unknown", "AMS status 3/1"],
  );
  assert.deepEqual(
    buildSettingsBambuLiveObservedSummaryParts(
      liveConfig.observed_state ?? null,
      t,
      "nb",
    ),
    ["42\u00a0%", "18 min", "Tray 1", "AMS humidity 3", "Job state: Unknown", "AMS status 3/1"],
  );
  assert.deepEqual(buildSettingsBambuLiveObservedSummaryParts(null, t), []);
  const rack = { ...liveConfig.observed_state!, ams_humidity_percent: 31 };
  assert.ok(buildSettingsBambuLiveObservedSummaryParts(rack, t, "nb").includes("AMS humidity 31\u00a0%"));

  const indexedLiveConfig = createLiveConfig();
  if (indexedLiveConfig.observed_state) {
    indexedLiveConfig.observed_state.active_ams_index = 1;
    indexedLiveConfig.observed_state.active_tray_index = 0;
  }
  assert.deepEqual(
    buildSettingsBambuLiveObservedSummaryParts(indexedLiveConfig.observed_state ?? null, t),
    ["42%", "18 min", "AMS 2 · Slot 1", "AMS humidity 3", "Job state: Unknown", "AMS status 3/1"],
  );

  const diagnosticSession = updateDiagnosticCaptureSessionFromPayload({
    session: null,
    rawPayload: {
      ams: { humidity: "2" },
      _bfm_ams_status: {
        ams_status_code: 769,
        ams_status_main: 3,
        ams_status_sub: 1,
      },
      job: {
        job_state: 4,
      },
      mc_percent: 55,
    },
    observedAt: "2026-05-15T10:03:00Z",
  });

  assert.deepEqual(
    buildSettingsBambuLiveFallbackSummaryParts(diagnosticSession?.fields ?? [], t),
    ["55%", "Job state: Unknown", "AMS status 3/1"],
  );

  const rawStatusSession = updateDiagnosticCaptureSessionFromPayload({
    session: null,
    rawPayload: {
      ams: {
        ams_status: 769,
      },
      job_state: 2,
    },
    observedAt: "2026-05-15T10:03:10Z",
  });
  assert.deepEqual(
    buildSettingsBambuLiveFallbackSummaryParts(rawStatusSession?.fields ?? [], t),
    ["Job state: Unknown", "AMS status 3/1"],
  );

  const indexedTraySession = updateDiagnosticCaptureSessionFromPayload({
    session: null,
    rawPayload: {
      ams: {
        tray_now: 4,
      },
    },
    observedAt: "2026-05-15T10:03:30Z",
  });
  assert.deepEqual(
    buildSettingsBambuLiveFallbackSummaryParts(indexedTraySession?.fields ?? [], t),
    ["AMS 2 · Slot 1"],
  );

  const externalLiveConfig = createLiveConfig();
  if (externalLiveConfig.observed_state) {
    externalLiveConfig.observed_state.active_tray_index = 255;
  }
  assert.deepEqual(
    buildSettingsBambuLiveObservedSummaryParts(externalLiveConfig.observed_state ?? null, t),
    ["42%", "18 min", "No active tray", "AMS humidity 3", "Job state: Unknown", "AMS status 3/1"],
  );

  const externalTraySession = updateDiagnosticCaptureSessionFromPayload({
    session: null,
    rawPayload: {
      tray_now: 254,
      _bfm_job: { active_ams_index: 1, active_tray_index: 3 },
    },
    observedAt: "2026-05-15T10:04:00Z",
  });
  assert.deepEqual(
    buildSettingsBambuLiveFallbackSummaryParts(externalTraySession?.fields ?? [], t),
    ["External tray"],
  );
});

test("Bambu live diagnostic metric cards format dates and counters", () => {
  const metricCards = buildSettingsBambuLiveDiagnosticMetricCards({
    captureSessionLastSeenAt: "2026-05-15T10:02:00Z",
    captureSessionSeededAt: "2026-05-15T10:00:00Z",
    captureSessionStartedAt: "2026-05-15T09:59:00Z",
    changedFieldCount: 4,
    formatDateTime,
    identityFieldCount: 2,
    t,
  });

  assert.deepEqual(
    metricCards.map((metric) => metric.key),
    ["started", "lastSeen", "seededFrom", "changedFields", "identitySignals"],
  );
  assert.deepEqual(
    metricCards.map((metric) => metric.value),
    [
      "formatted:2026-05-15T09:59:00Z",
      "formatted:2026-05-15T10:02:00Z",
      "formatted:2026-05-15T10:00:00Z",
      "4",
      "2",
    ],
  );

  const emptyMetricCards = buildSettingsBambuLiveDiagnosticMetricCards({
    captureSessionLastSeenAt: null,
    captureSessionSeededAt: null,
    captureSessionStartedAt: null,
    changedFieldCount: 0,
    formatDateTime,
    identityFieldCount: 0,
    t,
  });

  assert.deepEqual(
    emptyMetricCards.map((metric) => metric.value),
    ["—", "—", "—", "0", "0"],
  );
});

test("Bambu live signal quality buckets keep localized labels and descriptions", () => {
  const buckets = buildSettingsBambuLiveSignalQualityBuckets(
    [
      createDiagnosticField({ path: "ams.ams[0].tray[0].tray_uuid" }),
      createDiagnosticField({ path: "ams.ams[0].tray[0].nozzle_temp_max", valueText: "240" }),
      createDiagnosticField({
        changeCount: 2,
        path: "ams.tray_reading_bits",
        valueText: "1000",
      }),
      createDiagnosticField({
        avgReceiveIntervalMs: 4000,
        changeCount: 3,
        path: "mc_percent",
        receiveCount: 3,
        valueText: "55",
      }),
    ],
    t,
  );

  assert.deepEqual(
    buckets.map((bucket) => bucket.label),
    ["Stable AMS metadata", "Event-driven AMS signals", "Continuous telemetry"],
  );
  assert.deepEqual(
    buckets.map((bucket) => bucket.description),
    [
      "RFID, filament settings, material and tray metadata observed from AMS.",
      "AMS read and sync status fields that tend to appear around events.",
      "Fields that look like normal status/telemetry updates during operation.",
    ],
  );
  assert.deepEqual(
    buckets.map((bucket) => bucket.fields.length),
    [2, 1, 1],
  );
});

test("Bambu live diagnostic groups apply filters, sorting and labels together", () => {
  const { diagnosticGroups, sortedDiagnosticFields } = buildSettingsBambuLiveDiagnosticGroups({
    diagnosticFields: [
      createDiagnosticField({
        changeCount: 3,
        lastSeenAt: "2026-05-15T10:03:00Z",
        path: "mc_percent",
        valueText: "44",
      }),
      createDiagnosticField({
        changeCount: 1,
        lastSeenAt: "2026-05-15T10:01:00Z",
        path: "ams.ams[0].humidity",
        valueText: "3",
      }),
      createDiagnosticField({
        changeCount: 2,
        lastSeenAt: "2026-05-15T10:02:00Z",
        path: "ams.ams[0].tray[0].tray_uuid",
        valueText: "ABC123",
      }),
    ],
    diagnosticFilter: "changed",
    diagnosticSort: "last_seen_desc",
    t,
  });

  assert.deepEqual(
    sortedDiagnosticFields.map((field) => field.path),
    ["mc_percent", "ams.ams[0].tray[0].tray_uuid"],
  );
  assert.deepEqual(
    diagnosticGroups.map((group) => group.label),
    ["Print & status", "Tray & chip"],
  );
});

test("Bambu live inventory match descriptions stay explicit for each match state", () => {
  assert.equal(
    buildSettingsBambuLiveInventoryMatchDescription({
      matchKind: "rfid_exact",
      observedRfid: "ABC123",
      t,
    }),
    "Exact RFID/AMS identity match against inventory.",
  );
  assert.equal(
    buildSettingsBambuLiveInventoryMatchDescription({
      matchKind: "metadata_single",
      observedRfid: null,
      t,
    }),
    "Single likely inventory match from material and live color.",
  );
  assert.equal(
    buildSettingsBambuLiveInventoryMatchDescription({
      matchKind: "metadata_multiple",
      observedRfid: null,
      t,
    }),
    "Multiple inventory rolls could match this filament.",
  );
  assert.equal(
    buildSettingsBambuLiveInventoryMatchDescription({
      matchKind: "catalog_single",
      observedRfid: "ABC123",
      t,
    }),
    "Single likely Bambu catalog match from material and live color.",
  );
  assert.equal(
    buildSettingsBambuLiveInventoryMatchDescription({
      matchKind: "catalog_multiple",
      observedRfid: "ABC123",
      t,
    }),
    "Multiple Bambu catalog entries could match this filament.",
  );
  assert.equal(
    buildSettingsBambuLiveInventoryMatchDescription({
      matchKind: "none",
      observedRfid: "ABC123",
      t,
    }),
    "Observed RFID/AMS identity did not match anything in inventory.",
  );
  assert.equal(
    buildSettingsBambuLiveInventoryMatchDescription({
      matchKind: "none",
      observedRfid: null,
      t,
    }),
    "No clear inventory match yet.",
  );
});

test("Bambu live inventory candidate cards format at most three candidates", () => {
  const candidates = buildSettingsBambuLiveInventoryCandidateCards({
    candidates: [
      createSpoolRow(),
      createSpoolRow({
        master: {
          id: "master-2",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          hex_color: "#111111",
          default_weight: 1000,
          vendor: "Bambu",
        },
        spool: {
          id: "spool-2",
          master_id: "master-2",
          rfid_tag: "",
          status: "IN_STOCK",
          ownership_type: "BORROWED_IN",
          owner_name: "Ada",
        },
      }),
      createSpoolRow({
        master: {
          id: "master-3",
          material: "PETG",
          filament_name: "PETG Basic",
          color_name: "Blue",
          hex_color: "#0066FF",
          default_weight: 1000,
          vendor: "eSUN",
        },
        spool: {
          id: "spool-3",
          master_id: "master-3",
          rfid_tag: "XYZ789",
          status: "IN_STOCK",
        },
      }),
      createSpoolRow({
        master: {
          id: "master-4",
          material: "ABS",
          filament_name: "ABS Basic",
          color_name: "Grey",
          hex_color: "#777777",
          default_weight: 1000,
          vendor: "Bambu",
        },
        spool: {
          id: "spool-4",
          master_id: "master-4",
          rfid_tag: "IGNORED",
          status: "IN_STOCK",
        },
      }),
    ],
    t,
  });

  assert.deepEqual(
    candidates.map((candidate) => candidate.key),
    ["spool-1", "spool-2", "spool-3"],
  );
  assert.deepEqual(
    candidates.map((candidate) => candidate.title),
    ["PLA Basic · Orange", "PLA Matte · Black", "PETG Basic · Blue"],
  );
  assert.deepEqual(
    candidates.map((candidate) => candidate.subtitle),
    [
      "RFID saved · spool-1",
      "No RFID saved · Borrowed in · Ada · spool-2",
      "RFID saved · spool-3",
    ],
  );
  assert.ok(candidates.every((candidate) => candidate.swatchColor));
});

test("Bambu live observed RFID trims valid values and suppresses empty or zero-only values", () => {
  assert.equal(
    buildSettingsBambuLiveObservedRfid(
      createDiagnosticTraySnapshot({ trayUuid: "CAPTURE123" }),
      createObservedTray({ tray_uuid: " LIVE123 " }),
    ),
    "LIVE123",
  );
  assert.equal(
    buildSettingsBambuLiveObservedRfid(
      createDiagnosticTraySnapshot({ trayUuid: "CAPTURE123" }),
      createObservedTray({ tray_uuid: "000000" }),
    ),
    "CAPTURE123",
  );
  assert.equal(
    buildSettingsBambuLiveObservedRfid(
      createDiagnosticTraySnapshot({ trayUuid: "CAPTURE123" }),
      createObservedTray({ tray_uuid: "000000", observed_rfid_tag: " TAGUID123 " }),
    ),
    "TAGUID123",
  );
  assert.equal(
    buildSettingsBambuLiveObservedRfid(
      createDiagnosticTraySnapshot({ tagUid: " CAPTURE-TAG " }),
      createObservedTray({ tray_uuid: "000000", observed_rfid_tag: "000000" }),
    ),
    "CAPTURE-TAG",
  );
  assert.equal(
    buildSettingsBambuLiveObservedRfid(createDiagnosticTraySnapshot({ trayUuid: " ABC123 " })),
    "ABC123",
  );
  assert.equal(
    buildSettingsBambuLiveObservedRfid(createDiagnosticTraySnapshot({ trayUuid: "000000" })),
    null,
  );
  assert.equal(
    buildSettingsBambuLiveObservedRfid(createDiagnosticTraySnapshot({ trayUuid: "   " })),
    null,
  );
  assert.equal(buildSettingsBambuLiveObservedRfid(null), null);
});

test("Bambu live preset signal label prefers live state and falls back to capture snapshot", () => {
  assert.deepEqual(
    parseSettingsBambuLivePresetName("Bambu PLA Basic @BBL P1S 0.4 nozzle"),
    {
      filamentProfile: "Bambu PLA Basic",
      nozzleDiameterMm: "0.4",
      printerProfile: "P1S",
      rawName: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
    },
  );
  assert.deepEqual(parseSettingsBambuLivePresetName("Custom preset"), {
    filamentProfile: "Custom preset",
    nozzleDiameterMm: null,
    printerProfile: null,
    rawName: "Custom preset",
  });
  assert.deepEqual(parseSettingsBambuLivePresetName("Generic PLA @0.2 nozzle"), {
    filamentProfile: "Generic PLA",
    nozzleDiameterMm: "0.2",
    printerProfile: null,
    rawName: "Generic PLA @0.2 nozzle",
  });

  assert.equal(
    buildSettingsBambuLivePresetSignalLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        trayIdName: "Capture preset",
        trayInfoIdx: "CAPTURE_PRESET",
      }),
      t,
      tray: createObservedTray({
        tray_id_name: "Live preset",
        tray_info_idx: "LIVE_PRESET",
      }),
    }),
    "Filament settings preset: LIVE_PRESET · Live preset",
  );

  assert.equal(
    buildSettingsBambuLivePresetSignalLabel({
      capturedTraySnapshot: null,
      t,
      tray: createObservedTray({
        tray_id_name: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
        tray_info_idx: "GFSA00_04",
      }),
    }),
    "Filament settings preset: GFSA00_04 · Bambu PLA Basic · P1S · 0.4 mm nozzle",
  );

  assert.equal(
    buildSettingsBambuLivePresetSignalLabel({
      capturedTraySnapshot: null,
      t,
      tray: createObservedTray({
        tray_id_name: "Generic PLA @0.2 nozzle",
        tray_info_idx: "GENERIC_PLA_02",
      }),
    }),
    "Filament settings preset: GENERIC_PLA_02 · Generic PLA · 0.2 mm nozzle",
  );

  assert.equal(
    buildSettingsBambuLivePresetSignalLabel({
      capturedTraySnapshot: null,
      t,
      tray: createObservedTray({
        tray_id_name: "Bambu Support For PLA/PETG @BBL X2D 0.4 nozzle",
        tray_info_idx: "GFSPETG_04",
      }),
    }),
    "Filament settings preset: GFSPETG_04 · Bambu Support For PLA/PETG · X2D · 0.4 mm nozzle",
  );

  assert.equal(
    buildSettingsBambuLivePresetSignalLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        trayIdName: "Capture preset",
        trayInfoIdx: "CAPTURE_PRESET",
      }),
      t,
      tray: createObservedTray({ tray_id_name: null, tray_info_idx: null }),
    }),
    "Filament settings preset: CAPTURE_PRESET · Capture preset",
  );

  assert.equal(
    buildSettingsBambuLivePresetSignalLabel({
      capturedTraySnapshot: null,
      t,
      tray: createObservedTray({ tray_id_name: null, tray_info_idx: null }),
    }),
    null,
  );
});

test("Bambu live nozzle range label formats captured filament settings", () => {
  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        nozzleTempMaxC: 240,
        nozzleTempMinC: 190,
      }),
      t,
    }),
    "Nozzle range: 190-240 C",
  );

  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: null,
      t,
      tray: createObservedTray({
        nozzle_temp_max_c: 245,
        nozzle_temp_min_c: 200,
      }),
    }),
    "Nozzle range: 200-245 C",
  );

  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        nozzleTempMaxC: 240,
        nozzleTempMinC: 190,
      }),
      t,
      tray: createObservedTray({
        nozzle_temp_max_c: 245,
        nozzle_temp_min_c: 200,
      }),
    }),
    "Nozzle range: 200-245 C",
  );

  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({ nozzleTempMinC: 215.5 }),
      t,
    }),
    "Nozzle range: min 215.5 C",
  );

  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({ nozzleTempMaxC: 230 }),
      t,
    }),
    "Nozzle range: max 230 C",
  );

  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        nozzleTempMaxC: 240,
        nozzleTempMinC: 190,
      }),
      t,
      tray: createObservedTray({
        nozzle_temp_max_c: 999,
        nozzle_temp_min_c: 0,
      }),
    }),
    "Nozzle range: 190-240 C",
  );

  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        nozzleTempMaxC: 999,
        nozzleTempMinC: 0,
      }),
      t,
    }),
    null,
  );

  assert.equal(
    buildSettingsBambuLiveNozzleRangeLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({}),
      t,
    }),
    null,
  );
});

test("Bambu live tray display text prefers names, material, and empty fallbacks", () => {
  assert.deepEqual(
    buildSettingsBambuLiveTrayDisplayText({
      t,
      tray: createObservedTray({ filament_name: "PLA Basic", filament_type: "PLA", remaining_percent: 77 }),
    }),
    { detailText: "PLA · 77%", statusText: "PLA Basic" },
  );
  assert.deepEqual(
    buildSettingsBambuLiveTrayDisplayText({
      t,
      tray: createObservedTray({ filament_name: null, filament_type: "PETG", remaining_percent: null }),
    }),
    { detailText: "PETG", statusText: "PETG" },
  );
  assert.deepEqual(
    buildSettingsBambuLiveTrayDisplayText({
      t,
      tray: createObservedTray({ filament_name: null, filament_type: null, remaining_percent: null }),
    }),
    { detailText: "—", statusText: "Loaded" },
  );
  assert.deepEqual(
    buildSettingsBambuLiveTrayDisplayText({
      t,
      tray: createObservedTray({ loaded: false, filament_name: "PLA Basic" }),
    }),
    { detailText: "PLA · 77%", statusText: "Empty / unknown" },
  );
  assert.deepEqual(
    buildSettingsBambuLiveTrayDisplayText({
      t,
      tray: createObservedTray({ remaining_percent: 105 }),
    }),
    { detailText: "PLA", statusText: "PLA Basic" },
  );
});

test("Bambu live AMS weight label formats live and captured estimates", () => {
  assert.equal(
    buildSettingsBambuLiveAmsWeightLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        remainingPercent: 77,
        trayWeightG: 1000,
      }),
      t,
      tray: createObservedTray({ remaining_percent: null }),
    }),
    "AMS estimate: 770 g / 1,000 g · 77%",
  );

  assert.equal(
    buildSettingsBambuLiveAmsWeightLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        remainingPercent: 77,
        trayWeightG: 1000,
      }),
      t,
      tray: createObservedTray({
        remaining_grams: 735,
        remaining_percent: 74,
        tray_weight_g: 1000,
      }),
    }),
    "AMS estimate: 735 g / 1,000 g · 74%",
  );

  assert.equal(
    buildSettingsBambuLiveAmsWeightLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({ trayWeightG: 1000 }),
      t,
      tray: createObservedTray({ remaining_percent: null }),
    }),
    "AMS spool basis: 1,000 g",
  );

  assert.equal(
    buildSettingsBambuLiveAmsWeightLabel({
      capturedTraySnapshot: null,
      t,
      tray: createObservedTray({ remaining_percent: null }),
    }),
    null,
  );
});

test("integrated AMS labels use the actual sample capacity and do not infer 60 g from 24%", () => {
  const tray = createObservedTray({
    ams_index: 33, tray_index: 3, tray_weight_g: 250, remaining_grams: 247, remaining_percent: 24,
  });
  assert.equal(buildSettingsBambuLiveAmsWeightLabel({ capturedTraySnapshot:null, t, tray }),
    "AMS estimate: 247 g / 250 g · 98.8%");
  assert.equal(buildSettingsBambuLiveAmsWeightLabel({
    capturedTraySnapshot:null, t, tray: { ...tray, remaining_grams: null },
  }), "AMS spool basis: 250 g");
});

test("Bambu live AMS weight label ignores implausible live estimates", () => {
  assert.equal(
    buildSettingsBambuLiveAmsWeightLabel({
      capturedTraySnapshot: createDiagnosticTraySnapshot({
        remainingPercent: 77,
        trayWeightG: 1000,
      }),
      t,
      tray: createObservedTray({
        remaining_grams: -20,
        remaining_percent: 105,
        tray_weight_g: -1000,
      }),
    }),
    "AMS estimate: 770 g / 1,000 g · 77%",
  );

  assert.equal(
    buildSettingsBambuLiveAmsWeightLabel({
      capturedTraySnapshot: null,
      t,
      tray: createObservedTray({
        remaining_grams: -20,
        remaining_percent: 105,
        tray_weight_g: -1000,
      }),
    }),
    null,
  );
});

test("Bambu live inventory match presentation prefers inventory label and swatch", () => {
  assert.deepEqual(
    buildSettingsBambuLiveInventoryMatchPresentation({
      capturedTraySnapshot: createDiagnosticTraySnapshot({ colorHex: "#00AAFF" }),
      primaryInventoryMatch: createSpoolRow(),
      t,
      tray: createObservedTray({ color_hex: "#111111" }),
    }),
    {
      matchLabel: "PLA Basic · Orange",
      matchSwatchColor: "#FFAA00",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveInventoryMatchPresentation({
      capturedTraySnapshot: createDiagnosticTraySnapshot({ colorHex: "#00AAFF" }),
      primaryCatalogMatch: createCatalogRow({
        color_name: "Black",
        filament_name: "PLA Matte",
        hex_color: "#000000",
      }),
      primaryInventoryMatch: null,
      t,
      tray: createObservedTray({ color_hex: null }),
    }),
    {
      matchLabel: "PLA Matte · Black",
      matchSwatchColor: "#000000",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveInventoryMatchPresentation({
      capturedTraySnapshot: createDiagnosticTraySnapshot({ colorHex: "#00AAFF" }),
      primaryCatalogMatch: null,
      primaryInventoryMatch: null,
      t,
      tray: createObservedTray({ color_hex: null }),
    }),
    {
      matchLabel: "No clear inventory match",
      matchSwatchColor: "#00AAFF",
    },
  );
});

test("Bambu live tray review state suppresses review while reading AMS", () => {
  assert.deepEqual(
    buildSettingsBambuLiveTrayReviewState({
      amsReadInProgress: false,
      t,
      tray: createObservedTray({
        tray_uuid: "REAL-TAG",
        match_note: "rfid_mismatch",
        match_status: "rfid_mismatch",
      }),
    }),
    {
      hasReview: true,
      matchNote: "rfid_mismatch",
      reviewTitle: "rfid_mismatch",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveTrayReviewState({
      amsReadInProgress: true,
      t,
      tray: createObservedTray({
        tray_uuid: "REAL-TAG",
        match_note: "rfid_mismatch",
        match_status: "rfid_mismatch",
      }),
    }),
    {
      hasReview: false,
      matchNote: null,
      reviewTitle: "rfid_mismatch",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveTrayReviewState({
      amsReadInProgress: false,
      t,
      tray: createObservedTray({
        match_note: "exact",
        match_status: "clear_match",
      }),
    }),
    {
      hasReview: false,
      matchNote: "exact",
      reviewTitle: "exact",
    },
  );
});

test("Bambu live tray labels keep stable ids and optional RFID text", () => {
  for (const [ams_index, tray_index, label] of [[33, 6, "AMS 3P · Slot 7"], [32, 8, "AMS 3H · Slot 9"]] as const) {
    const labels = buildSettingsBambuLiveTrayLabels({
      observedRfid: null, t, tray: createObservedTray({ ams_index, tray_index }),
    });
    assert.equal(labels.slotLabel, label);
  }
  assert.deepEqual(
    buildSettingsBambuLiveTrayLabels({
      observedRfid: "ABC123",
      t,
      tray: createObservedTray({ tray_index: 2 }),
    }),
    {
      key: "live-tray-legacy-2",
      mqttTrayLabel: "MQTT tray 2",
      observedRfidLabel: "Observed RFID/AMS identity: ABC123",
      slotLabel: "Slot 3",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveTrayLabels({
      observedRfid: null,
      t,
      tray: createObservedTray({ tray_index: 0 }),
    }),
    {
      key: "live-tray-legacy-0",
      mqttTrayLabel: "MQTT tray 0",
      observedRfidLabel: null,
      slotLabel: "Slot 1",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveTrayLabels({
      observedRfid: null,
      t,
      tray: createObservedTray({ tray_index: 255 }),
    }),
    {
      key: "live-tray-legacy-255", // gitleaks:allow -- deterministic UI identity, not a credential
      mqttTrayLabel: "MQTT external tray",
      observedRfidLabel: null,
      slotLabel: "External slot",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveTrayLabels({
      observedRfid: null,
      t,
      tray: createObservedTray({ tray_index: 254 }),
    }),
    {
      key: "live-tray-legacy-254", // gitleaks:allow -- deterministic UI identity, not a credential
      mqttTrayLabel: "MQTT secondary external tray",
      observedRfidLabel: null,
      slotLabel: "Secondary external slot",
    },
  );

  assert.deepEqual(
    buildSettingsBambuLiveTrayLabels({
      observedRfid: null,
      t,
      tray: createObservedTray({ ams_index: 1, tray_index: 0 }),
    }),
    {
      key: "live-tray-ams-1-0",
      mqttTrayLabel: "MQTT tray 0",
      observedRfidLabel: null,
      slotLabel: "AMS 2 · Slot 1",
    },
  );
});

test("Bambu live captured tray snapshot never substitutes a neighbouring MQTT tray", () => {
  const exactSnapshot = createDiagnosticTraySnapshot({ trayIndex: 1, trayUuid: "EXACT" });
  const fallbackSnapshot = createDiagnosticTraySnapshot({ trayIndex: 0, trayUuid: "FALLBACK" });
  const captureTrayByKey = new Map([
    [diagnosticTraySnapshotKey(null, 0), fallbackSnapshot],
    [diagnosticTraySnapshotKey(null, 1), exactSnapshot],
  ]);

  assert.equal(
    resolveSettingsBambuLiveCapturedTraySnapshot({
      captureTrayByKey,
      tray: createObservedTray({ tray_index: 1 }),
    }),
    exactSnapshot,
  );

  assert.equal(
    resolveSettingsBambuLiveCapturedTraySnapshot({
      captureTrayByKey: new Map([[diagnosticTraySnapshotKey(null, 0), fallbackSnapshot]]),
      tray: createObservedTray({ tray_index: 1 }),
    }),
    null,
  );

  assert.equal(
    resolveSettingsBambuLiveCapturedTraySnapshot({
      captureTrayByKey: new Map(),
      tray: createObservedTray({ tray_index: 0 }),
    }),
    null,
  );
});

test("Bambu live captured tray snapshot limits legacy coordinates to the first AMS", () => {
  const legacySnapshot = createDiagnosticTraySnapshot({
    amsIndex: null,
    trayIndex: 0,
    trayUuid: "LEGACY-SLOT1",
  });
  const ams1Snapshot = createDiagnosticTraySnapshot({
    amsIndex: 0,
    trayIndex: 0,
    trayUuid: "AMS1-SLOT1",
  });
  const ams2Snapshot = createDiagnosticTraySnapshot({
    amsIndex: 1,
    trayIndex: 0,
    trayUuid: "AMS2-SLOT1",
  });

  assert.equal(
    resolveSettingsBambuLiveCapturedTraySnapshot({
      captureTrayByKey: new Map([
        [diagnosticTraySnapshotKey(null, 0), legacySnapshot],
        [diagnosticTraySnapshotKey(0, 0), ams1Snapshot],
        [diagnosticTraySnapshotKey(1, 0), ams2Snapshot],
      ]),
      tray: createObservedTray({ ams_index: 1, tray_index: 0 }),
    }),
    ams2Snapshot,
  );

  assert.equal(
    resolveSettingsBambuLiveCapturedTraySnapshot({
      captureTrayByKey: new Map([
        [diagnosticTraySnapshotKey(null, 0), legacySnapshot],
        [diagnosticTraySnapshotKey(0, 0), ams1Snapshot],
      ]),
      tray: createObservedTray({ ams_index: 1, tray_index: 0 }),
    }),
    null,
  );
  assert.equal(
    resolveSettingsBambuLiveCapturedTraySnapshot({
      captureTrayByKey: new Map([[diagnosticTraySnapshotKey(null, 0), legacySnapshot]]),
      tray: createObservedTray({ ams_index: 0, tray_index: 0 }),
    }),
    legacySnapshot,
  );
});

test("a cleared tray cannot regain an inventory match from its previous capture or cached material", () => {
  const [card] = buildSettingsBambuLiveDiagnosticTrayCards({
    amsReadInProgress: false,
    captureTrayByKey: new Map([[diagnosticTraySnapshotKey(0, 1), createDiagnosticTraySnapshot({
      amsIndex: 0, trayIndex: 1, trayUuid: "ABC123", remainingGrams: 100,
    })]]),
    displayTrays: [createObservedTray({
      ams_index: 0,
      tray_index: 1,
      loaded: false,
      remaining_percent: null,
      match_status: "unknown_from_printer",
      match_note: "Showing last known good RFID/AMS identity until a stronger update arrives.",
    })],
    spoolRows: [createSpoolRow(), createSpoolRow({
      spool: { id: "other-roll", rfid_tag: null }, master: { vendor: "eSUN" },
    })],
    t,
  });
  assert.equal(card.statusText, "Empty / unknown");
  assert.equal(card.observedRfidLabel, null);
  assert.equal(card.matchKind, "none");
  assert.equal(card.matchNote, null);
  assert.equal(card.amsWeightLabel, null);
});

test("a cleared Studio profile hides the old capture while the AMS presence bit is set", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false, t, spoolRows: [createSpoolRow()],
    capturedTraySnapshot: createDiagnosticTraySnapshot({trayUuid: "ABC123", remainingGrams: 645, colorHex: "#E29072"}),
    tray: createObservedTray({loaded: true, match_status: "profile_cleared", filament_type: null,
      filament_name: null, color_hex: null, remaining_percent: null}),
  });
  assert.equal(card.statusText, "Empty / unknown");
  assert.equal(card.matchKind, "none");
  assert.equal(card.observedRfidLabel, null);
  assert.equal(card.amsWeightLabel, null);
  assert.equal(card.hasReview, false);
});

test("a newly loaded tray cannot take its RFID or weight from a capture of the previous roll", () => {
  const captured = createDiagnosticTraySnapshot({ trayUuid: "ABC123", remainingGrams: 10 });
  const reloaded = createObservedTray({ remaining_percent: null });
  for (const [capturedTraySnapshot, tray] of [
    [{ ...captured, trayPresentInAms: false }, reloaded],
    [captured, { ...reloaded, last_empty_seen_at: "2026-05-15T10:01:00Z" }],
  ] as const) {
    const card = buildSettingsBambuLiveDiagnosticTrayCard({
      amsReadInProgress: false, capturedTraySnapshot, spoolRows: [createSpoolRow()], t, tray,
    });
    assert.equal(card.observedRfidLabel, null);
    assert.equal(card.amsWeightLabel, null);
    assert.equal(card.matchKind, "none");
  }
});

test("a new tray read can confirm the capture by tag UID when the printer omits the UUID", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: createDiagnosticTraySnapshot({ trayUuid: "DISTINCT-UUID", tagUid: "abc123", remainingGrams: 930 }),
    spoolRows: [createSpoolRow()],
    t,
    tray: createObservedTray({ observed_rfid_tag: "ABC123", remaining_percent: null, last_empty_seen_at: "2026-05-15T10:01:00Z" }),
  });
  assert.equal(card.observedRfidLabel, "Observed RFID/AMS identity: ABC123");
  assert.equal(card.matchKind, "rfid_exact");
  assert.match(card.amsWeightLabel ?? "", /930 g/);
});

test("Bambu live diagnostic tray card composes RFID match and metadata candidates", () => {
  const exactCard = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: createDiagnosticTraySnapshot({
      colorHex: "#00AAFF",
      nozzleTempMaxC: 240,
      nozzleTempMinC: 190,
      trayWeightG: 1000,
      trayIdName: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
      trayInfoIdx: "GFSA00_04",
      trayUuid: "ABC123",
    }),
    spoolRows: [createSpoolRow()],
    t,
    tray: createObservedTray({
      color_hex: null,
      match_note: "rfid_mismatch",
      match_status: "rfid_mismatch",
      tray_index: 1,
    }),
  });

  assert.equal(exactCard.key, "live-tray-legacy-1");
  assert.equal(exactCard.matchKind, "rfid_exact");
  assert.equal(exactCard.matchLabel, "PLA Basic · Orange");
  assert.equal(exactCard.matchSwatchColor, "#FFAA00");
  assert.equal(exactCard.observedRfidLabel, "Observed RFID/AMS identity: ABC123");
  assert.equal(
    exactCard.presetSignalLabel,
    "Filament settings preset: GFSA00_04 · Bambu PLA Basic · P1S · 0.4 mm nozzle",
  );
  assert.equal(exactCard.amsWeightLabel, "AMS estimate: 770 g / 1,000 g · 77%");
  assert.equal(exactCard.nozzleRangeLabel, "Nozzle range: 190-240 C");
  assert.equal(exactCard.hasReview, true);
  assert.equal(exactCard.matchNote, "rfid_mismatch");

  const metadataRows = [
    createSpoolRow({
      spool: { id: "spool-1", master_id: "master-1", rfid_tag: null, status: "IN_STOCK" },
      master: { vendor: "eSUN" },
    }),
    createSpoolRow({
      spool: { id: "spool-2", master_id: "master-1", rfid_tag: null, status: "IN_STOCK" },
      master: { vendor: "eSUN" },
    }),
    createSpoolRow({
      spool: { id: "spool-3", master_id: "master-1", rfid_tag: null, status: "IN_STOCK" },
      master: { vendor: "eSUN" },
    }),
    createSpoolRow({
      spool: { id: "spool-4", master_id: "master-1", rfid_tag: null, status: "IN_STOCK" },
      master: { vendor: "eSUN" },
    }),
  ];
  const metadataCard = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: null,
    spoolRows: metadataRows,
    t,
    tray: createObservedTray({ tray_index: 2 }),
  });

  assert.equal(metadataCard.matchKind, "metadata_multiple");
  assert.equal(metadataCard.candidateCountText, "4 candidates");
  assert.equal(metadataCard.hasMoreCandidates, true);
  assert.equal(metadataCard.candidates.length, 3);
  assert.deepEqual(
    metadataCard.candidates.map((candidate) => candidate.key),
    ["spool-1", "spool-2", "spool-3"],
  );
});

test("Bambu live diagnostic tray card uses Bambu-only metadata suggestions for unknown RFID", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: null,
    spoolRows: [
      createSpoolRow({
        spool: {
          id: "bambu-black",
          master_id: "master-bambu",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-bambu",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          hex_color: "#000000",
          default_weight: 1000,
          vendor: "Bambu",
        },
      }),
      createSpoolRow({
        spool: {
          id: "esun-black",
          master_id: "master-esun",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-esun",
          material: "PLA",
          filament_name: "PLA+HS",
          color_name: "Black",
          hex_color: "#000000",
          default_weight: 1000,
          vendor: "eSUN",
        },
      }),
    ],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: "PLA Matte",
      filament_type: "PLA",
      observed_rfid_tag: null,
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "metadata_single");
  assert.equal(card.showCandidateCards, true);
  assert.deepEqual(card.candidates.map((candidate) => candidate.key), ["bambu-black"]);
  assert.equal(card.matchLabel, "PLA Matte · Black");
});

test("Bambu live diagnostic tray card infers unknown RFID material from filament name", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: null,
    spoolRows: [
      createSpoolRow({
        spool: {
          id: "bambu-black",
          master_id: "master-bambu",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-bambu",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          hex_color: "#000000",
          default_weight: 1000,
          vendor: "Bambu",
        },
      }),
    ],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: "PLA Matte",
      filament_type: null,
      observed_rfid_tag: null,
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "metadata_single");
  assert.equal(card.showCandidateCards, true);
  assert.deepEqual(card.candidates.map((candidate) => candidate.key), ["bambu-black"]);
  assert.equal(card.matchLabel, "PLA Matte · Black");
});

test("Bambu live diagnostic tray card infers unknown RFID material from tray preset name", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: null,
    spoolRows: [
      createSpoolRow({
        spool: {
          id: "bambu-black",
          master_id: "master-bambu",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-bambu",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          hex_color: "#000000",
          default_weight: 1000,
          vendor: "Bambu",
        },
      }),
    ],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: null,
      filament_type: null,
      observed_rfid_tag: null,
      tray_id_name: "Bambu PLA Matte @BBL P1S 0.4 nozzle",
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "metadata_single");
  assert.equal(card.showCandidateCards, true);
  assert.deepEqual(card.candidates.map((candidate) => candidate.key), ["bambu-black"]);
  assert.equal(card.matchLabel, "PLA Matte · Black");
});

test("Bambu live diagnostic tray card falls back to catalog when saved-RFID metadata is skipped", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    catalogRows: [
      createCatalogRow({
        id: "bambu-matte-black",
        color_name: "Black",
        filament_name: "PLA Matte",
        hex_color: "#000000",
      }),
    ],
    capturedTraySnapshot: null,
    spoolRows: [
      createSpoolRow({
        spool: {
          id: "already-bound",
          master_id: "master-bambu",
          rfid_tag: "OLD-BAMBU-RFID",
          status: "IN_STOCK",
        },
        master: {
          id: "master-bambu",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          hex_color: "#000000",
          default_weight: 1000,
          vendor: "Bambu",
        },
      }),
    ],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: "PLA Matte",
      filament_type: "PLA",
      observed_rfid_tag: null,
      tray_index: 0,
      tray_uuid: "NEW-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "catalog_single");
  assert.equal(card.showCandidateCards, true);
  assert.equal(card.matchLabel, "PLA Matte · Black");
  assert.deepEqual(card.candidates.map((candidate) => candidate.key), ["bambu-matte-black"]);
  assert.equal(
    card.matchDescription,
    "Single likely Bambu catalog match from material and live color.",
  );
});

test("Bambu live diagnostic tray card falls back to Bambu catalog when inventory has no candidates", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    catalogRows: [
      createCatalogRow({
        id: "bambu-matte-black",
        color_name: "Black",
        filament_name: "PLA Matte",
        hex_color: "#000000",
      }),
    ],
    capturedTraySnapshot: null,
    spoolRows: [],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: "PLA Matte",
      filament_type: "PLA",
      observed_rfid_tag: null,
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "catalog_single");
  assert.equal(card.showCandidateCards, true);
  assert.equal(card.matchLabel, "PLA Matte · Black");
  assert.equal(card.matchSwatchColor, "#000000");
  assert.equal(
    card.matchDescription,
    "Single likely Bambu catalog match from material and live color.",
  );
  assert.deepEqual(card.candidates, [
    {
      key: "bambu-matte-black",
      subtitle: "Bambu catalog · bambu-matte-black",
      swatchColor: "#000000",
      title: "PLA Matte · Black",
    },
  ]);
});

test("Bambu live diagnostic tray card falls back to Bambu catalog from tray preset name", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    catalogRows: [
      createCatalogRow({
        id: "bambu-matte-black",
        color_name: "Black",
        filament_name: "PLA Matte",
        hex_color: "#000000",
      }),
    ],
    capturedTraySnapshot: null,
    spoolRows: [],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: null,
      filament_type: null,
      observed_rfid_tag: null,
      tray_id_name: "Bambu PLA Matte @BBL P1S 0.4 nozzle",
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "catalog_single");
  assert.equal(card.showCandidateCards, true);
  assert.equal(card.matchLabel, "PLA Matte · Black");
  assert.deepEqual(card.candidates.map((candidate) => candidate.key), [
    "bambu-matte-black",
  ]);
});

test("Bambu live diagnostic tray card avoids unknown RFID suggestions from color alone", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    catalogRows: [
      createCatalogRow({
        id: "bambu-matte-black",
        color_name: "Black",
        filament_name: "PLA Matte",
        hex_color: "#000000",
      }),
    ],
    capturedTraySnapshot: null,
    spoolRows: [
      createSpoolRow({
        spool: {
          id: "bambu-black",
          master_id: "master-bambu",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-bambu",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          hex_color: "#000000",
          default_weight: 1000,
          vendor: "Bambu",
        },
      }),
    ],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: null,
      filament_type: null,
      observed_rfid_tag: null,
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "none");
  assert.equal(card.showCandidateCards, false);
  assert.deepEqual(card.candidates, []);
  assert.equal(
    card.matchDescription,
    "Observed RFID/AMS identity did not match anything in inventory.",
  );
});

test("Bambu live diagnostic tray card exposes multiple catalog candidates after inventory miss", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    catalogRows: [
      createCatalogRow({
        id: "bambu-matte-black",
        color_name: "Black",
        filament_name: "PLA Matte",
        hex_color: "#000000",
      }),
      createCatalogRow({
        id: "bambu-matte-black-history",
        color_name: "Black",
        discontinued_at: "2025-01-01T00:00:00Z",
        filament_name: "PLA Matte",
        hex_color: "#000000",
        is_discontinued: true,
      }),
    ],
    capturedTraySnapshot: null,
    spoolRows: [],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: "PLA Matte",
      filament_type: "PLA",
      observed_rfid_tag: null,
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "catalog_multiple");
  assert.equal(card.candidateCountText, "2 catalog entries");
  assert.equal(card.showCandidateCards, true);
  assert.deepEqual(
    card.candidates.map((candidate) => candidate.subtitle),
    [
      "Bambu catalog · bambu-matte-black",
      "Discontinued · bambu-matte-black-history",
    ],
  );
});

test("Bambu live diagnostic tray card matches composite swatches for unknown RFID", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: null,
    spoolRows: [
      createSpoolRow({
        spool: {
          id: "multi-swatch-bambu",
          master_id: "master-bambu",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-bambu",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black/White",
          hex_color: "#FFFFFF;#000000",
          default_weight: 1000,
          vendor: "Bambu",
        },
      }),
    ],
    t,
    tray: createObservedTray({
      color_hex: "#000000",
      filament_name: "PLA Matte",
      filament_type: "PLA",
      observed_rfid_tag: null,
      tray_index: 0,
      tray_uuid: "UNREGISTERED-BAMBU-RFID",
    }),
  });

  assert.equal(card.matchKind, "metadata_single");
  assert.equal(card.matchLabel, "PLA Matte · Black/White");
  assert.deepEqual(card.candidates.map((candidate) => candidate.key), [
    "multi-swatch-bambu",
  ]);
});

test("Bambu live diagnostic tray card uses live material and color candidates instead of preset name", () => {
  const card = buildSettingsBambuLiveDiagnosticTrayCard({
    amsReadInProgress: false,
    capturedTraySnapshot: null,
    printerSlots: [
      {
        slot_id: "slot-3",
        ams_id: "printer_ams_1",
        slot_index: 3,
        spool_id: "assigned-black",
      },
    ],
    spoolRows: [
      createSpoolRow({
        spool: {
          id: "bambu-charcoal",
          master_id: "master-bambu",
          rfid_tag: "RFID-BAMBU",
          status: "IN_STOCK",
        },
        master: {
          id: "master-bambu",
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Matte Charcoal",
          hex_color: "#000000",
          default_weight: 1000,
          vendor: "Bambu",
        },
      }),
      createSpoolRow({
        spool: {
          id: "assigned-black",
          master_id: "master-esun",
          rfid_tag: null,
          status: "ASSIGNED",
        },
        master: {
          id: "master-esun",
          material: "PLA",
          filament_name: "PLA+HS",
          color_name: "Black",
          hex_color: "#121212",
          default_weight: 1000,
          vendor: "eSUN",
        },
      }),
      createSpoolRow({
        spool: {
          id: "stock-black",
          master_id: "master-esun",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-esun",
          material: "PLA",
          filament_name: "PLA+HS",
          color_name: "Black",
          hex_color: "#121212",
          default_weight: 1000,
          vendor: "eSUN",
        },
      }),
      createSpoolRow({
        spool: {
          id: "dark-purple",
          master_id: "master-purple",
          rfid_tag: null,
          status: "IN_STOCK",
        },
        master: {
          id: "master-purple",
          material: "PLA",
          filament_name: "PLA-Twinkling",
          color_name: "Purple",
          hex_color: "#33152F",
          default_weight: 1000,
          vendor: "eSUN",
        },
      }),
    ],
    t,
    tray: createObservedTray({
      ams_index: 0,
      tray_index: 2,
      filament_type: "PLA",
      filament_name: "PLA Matte",
      color_hex: "#000000",
      observed_rfid_tag: null,
      tray_uuid: null,
    }),
  });

  assert.equal(card.matchKind, "metadata_multiple");
  assert.deepEqual(
    card.candidates.map((candidate) => candidate.key),
    ["assigned-black", "stock-black"],
  );
  assert.equal(card.matchLabel, "PLA+HS · Black");
});

test("buildSettingsBambuLiveStatusNote distinguishes stale poll from missing diagnostics", () => {
  const staleState = createLiveConfig().observed_state!;
  staleState.raw_status_note = "Connected, but no live MQTT status arrived during this poll.";
  assert.equal(
    buildSettingsBambuLiveStatusNote({
      fallbackSummaryParts: [],
      observedState: staleState,
      observedSummaryParts: ["42%"],
      t,
    }),
    "No new MQTT burst arrived in this poll. Showing the last known live state and captured diagnostics.",
  );

  assert.equal(
    buildSettingsBambuLiveStatusNote({
      fallbackSummaryParts: [],
      observedState: {
        mqtt_connected: true,
        online: true,
        raw_status_note: "Connected, but no live MQTT status arrived during this poll.",
        trays: [],
      },
      observedSummaryParts: [],
      t,
    }),
    "Connected, but no live MQTT status arrived during this poll.",
  );
});

test("buildSettingsBambuLiveStatusNote suppresses stale connection errors after MQTT reconnects", () => {
  assert.equal(
    buildSettingsBambuLiveStatusNote({
      fallbackSummaryParts: [],
      observedState: {
        mqtt_connected: true,
        online: true,
        raw_status_note: "failed to connect to printer MQTT: No route to host (os error 65)",
        trays: [],
      },
      observedSummaryParts: ["63%"],
      t,
    }),
    null,
  );
});

test("Bambu live diagnostic tray cards resolve snapshots per display tray", () => {
  const trayCards = buildSettingsBambuLiveDiagnosticTrayCards({
    amsReadInProgress: false,
    captureTrayByKey: new Map([
      [
        diagnosticTraySnapshotKey(null, 0),
        createDiagnosticTraySnapshot({ trayIndex: 0, trayUuid: "ABC123" }),
      ],
      [
        diagnosticTraySnapshotKey(null, 1),
        createDiagnosticTraySnapshot({ trayIndex: 1, trayUuid: "XYZ789" }),
      ],
    ]),
    displayTrays: [
      createObservedTray({ tray_index: 0 }),
      createObservedTray({ filament_name: "PETG Basic", tray_index: 1 }),
    ],
    spoolRows: [
      createSpoolRow(),
      createSpoolRow({
        master: {
          id: "master-2",
          material: "PETG",
          filament_name: "PETG Basic",
          color_name: "Blue",
          hex_color: "#0066FF",
          default_weight: 1000,
          vendor: "eSUN",
        },
        spool: {
          id: "spool-2",
          master_id: "master-2",
          rfid_tag: "XYZ789",
          status: "IN_STOCK",
        },
      }),
    ],
    t,
  });

  assert.deepEqual(
    trayCards.map((card) => card.observedRfidLabel),
    ["Observed RFID/AMS identity: ABC123", "Observed RFID/AMS identity: XYZ789"],
  );
  assert.deepEqual(
    trayCards.map((card) => card.matchLabel),
    ["PLA Basic · Orange", "PETG Basic · Blue"],
  );
});


test("printer job summaries use reported states and keep unknown numeric codes in diagnostics", () => {
  for (const [gcode_state,label] of [["RUNNING","Printing"],["PAUSE","Paused"],["PREPARE","Preparing"],["FINISH","Completed"],["FAILED","Failed"],["IDLE","Idle"],["NEW_STATE","Unknown"]]) {
    const summary = buildSettingsBambuLiveObservedSummaryParts({online:true,mqtt_connected:true,trays:[],gcode_state,job_state_code:12345},t);
    assert.deepEqual(summary,[`Job state: ${label}`]);
  }
});

test("A4 distinguishes the assigned charcoal roll from the Host's untagged Mint Green candidate", () => {
  const mint = createSpoolRow({
    spool: { id: "spool-mint01", master_id: "mint", rfid_tag: null, status: "IN_STOCK" },
    master: { vendor: "eSUN", filament_name: "eSUN PLA-Matte", color_name: "Mint Green", hex_color: "#69C296" },
  });
  const oldNote = "Last known RFID/AMS identity does not map cleanly to the currently configured spool.";
  const configured = {
    slot_id: "p_ams_1_slot_4", ams_id: "p_ams_1", slot_index: 4,
    spool_id: "spool-coal01", spool_color_name: "Matte Charcoal", spool_filament_name: "Bambu PLA Matte",
  };
  const input = {
    amsReadInProgress: false, printerSlots: [configured], spoolRows: [mint], t,
    capturedTraySnapshot: createDiagnosticTraySnapshot({ trayUuid: "PREVIOUS-RFID", remainingGrams: 450 }),
    tray: createObservedTray({ ams_index: 0, tray_index: 3, filament_name: null, filament_type: "PLA",
      color_hex: "#0EE2A0", tray_info_idx: "P0000a01", candidate_spool_ids: [mint.spool.id],
      tray_uuid: "0000000000000000", observed_rfid_tag: "00000000", remaining_percent: null,
      match_status: "no_clear_match", match_note: oldNote }),
  };
  const card = buildSettingsBambuLiveDiagnosticTrayCard(input);
  assert.deepEqual(card.assignment, { label: "Slot assignment", value: "Bambu PLA Matte · Matte Charcoal · #coal01" });
  assert.equal(card.suggestionLabel, "Suggested rolls");
  assert.equal(card.matchLabel, "eSUN PLA-Matte · Mint Green · #mint01");
  assert.equal(card.candidates[0].key, mint.spool.id);
  assert.equal(card.matchKind, "metadata_single");
  assert.equal(card.hasReview, true);
  assert.equal(card.observedRfidLabel, null);
  assert.equal(card.amsWeightLabel, null);
  assert.equal(card.matchNote, null);
  assert.equal(card.reviewTitle, "Needs attention");

  const tagged = buildSettingsBambuLiveDiagnosticTrayCard({
    ...input, capturedTraySnapshot: null,
    tray: { ...input.tray, tray_uuid: null, observed_rfid_tag: "LIVE-TAG", match_note: oldNote },
  });
  assert.equal(tagged.observedRfidLabel, "Observed RFID/AMS identity: LIVE-TAG");
  assert.equal(tagged.matchNote, oldNote);
  assert.equal(tagged.hasReview, true);
});
