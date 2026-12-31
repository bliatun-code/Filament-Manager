import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeDashboardBambuLiveIntegrations } from "./dashboard_overview_data";
import { readProductionLive } from "./inventory_production_live";
import { buildPrinterLiveTelemetry } from "./printer_live_telemetry";
import type { BambuLiveIntegrationSettings, BambuLiveObservedState } from "./tauri_printer_client";

const now = new Date().toISOString();
const old = new Date(Date.now() - 10 * 60_000).toISOString();
const ams = { kind: "ams", ams_index: 33, tray_index: 4 } as const;
const tray = { ams_index: 33, tray_index: 4, loaded: true, color_hex: "#123456", last_metadata_seen_at: now };
const filaments = [
  { filament_id: 1, color: "#9d432c", used_g: 60.1 },
  { filament_id: 2, color: "#FFFFFFFF", used_g: 23.59 },
  { filament_id: 3, color: "#C12E1F", used_g: 8.89 },
];
const plate = { plate_index: 1, file_name: "gingerbread.gcode.3mf", filaments };
const mapping = { source: "mapping" as const, slots: [ams, ams, ams], observed_at: old };
const job = { plate_index: 1, gcode_file: plate.file_name, print_plate: plate, tray_mapping: mapping };
const expected = { colors: ["#9D432C", "#FFFFFF", "#C12E1F"], ams: 34, slot: 5 };

function config(patch: Partial<BambuLiveObservedState> = {}): BambuLiveIntegrationSettings {
  return { enabled: true, tls_trust_state: "TRUSTED", observed_state: {
    online: true, mqtt_connected: true, gcode_state: "RUNNING", job_activity_at: now, last_seen_at: now,
    trays: [tray], job_details: job, ...patch,
  } };
}

const telemetry = (live: BambuLiveIntegrationSettings | null) => buildPrinterLiveTelemetry(live, key => key);

test("three planned colors mapped to the same P3C tray, even if the mapping was sent only at start", () => {
  for (const gcode_state of ["RUNNING", "PAUSE", "PAUSED", "PREPARING", "PREPARE", "SLICING"]) {
    const data = telemetry(config({ gcode_state }));
    assert.deepEqual(data?.colorConflict, { ...expected, liveColor: "#123456" });
    assert.deepEqual(data?.jobDetails, { plate_index: 1, gcode_file: plate.file_name, current_layer: null, total_layers: null });
  }
});

test("one-based filament IDs select the mapping, including gaps, different units and different slots", () => {
  const data = telemetry(config({ job_details: {
    ...job, print_plate: { ...plate, filaments: [filaments[2], filaments[0]] },
    tray_mapping: { source: "ams_mapping", slots: [ams, { ...ams, tray_index: 5 }, ams] },
  } }));
  assert.deepEqual(data?.colorConflict?.colors, ["#C12E1F", "#9D432C"]);
  const pair = { ...plate, filaments: filaments.slice(0, 2) };
  for (const other of [
    { ...ams, ams_index: 32 }, { ...ams, tray_index: 5 }, { ...ams, kind: "unused" as const },
  ]) {
    assert.equal(telemetry(config({ job_details: { ...job, print_plate: pair,
      tray_mapping: { ...mapping, slots: [ams, other] } } }))?.colorConflict, undefined);
  }
  for (const target of [
    { ...ams, kind: "external" as const }, { ...ams, kind: "unknown" as const }, { ...ams, tray_index: 7 },
    { ...ams, tray_index: -1 }, { ...ams, tray_index: 1.5 }, { ...ams, ams_index: null }, { ...ams, ams_index: 255 },
  ]) {
    assert.equal(telemetry(config({ job_details: { ...job,
      tray_mapping: { ...mapping, slots: [target, target] } } }))?.colorConflict, undefined);
  }
});

test("only distinct valid RGBs with real positive usage on the same confirmed plate count", () => {
  for (const change of [
    { used_g: 0 }, { used_g: -1 }, { used_g: Infinity }, { color: "#9D432CFF" },
    { color: null }, { color: "url(https://example.test)" }, { filament_id: 1 }, { filament_id: 7 },
  ]) {
    const pair = { ...plate, filaments: [filaments[0], { ...filaments[1], ...change }] };
    assert.equal(telemetry(config({ job_details: { ...job, print_plate: pair } }))?.colorConflict, undefined);
  }
  for (const change of [
    { print_plate: null }, { plate_index: 2 }, { plate_index: null }, { gcode_file: "other.3mf" },
    { gcode_file: null }, { tray_mapping: null }, { tray_mapping: { ...mapping, slots: [] } },
  ]) {
    assert.equal(telemetry(config({ job_details: { ...job, ...change } }))?.colorConflict, undefined);
  }
});

test("old or missing job activity, an inferred state and an untrusted or dead link never warn", () => {
  for (const change of [
    { online: false }, { mqtt_connected: false }, { last_seen_at: old }, { job_activity_at: old },
    { job_activity_at: undefined }, { job_activity_at: null }, { gcode_state: "FINISH" },
    { gcode_state: "FAILED" }, { gcode_state: "CANCELLED" }, { gcode_state: "IDLE" }, { gcode_state: "UNKNOWN" },
  ]) {
    assert.equal(telemetry(config({ nozzle_temp_c: 240, progress_percent: 78, ...change }))?.colorConflict, undefined);
  }
  assert.equal(telemetry({ ...config(), tls_trust_state: "CHANGED" })?.colorConflict, undefined);
  assert.equal(telemetry({ ...config(), enabled: false })?.colorConflict, undefined);
});

test("a warning can stand alone when the physical color is stale, ambiguous or missing", () => {
  for (const trays of [[], [tray, tray], [{ ...tray, ams_index: 32 }], [{ ...tray, tray_index: 0 }],
    [{ ...tray, loaded: false }], [{ ...tray, last_metadata_seen_at: old }], [{ ...tray, color_hex: "bad" }]]) {
    assert.deepEqual(telemetry(config({ trays }))?.colorConflict, expected);
  }
});

test("live local dashboard and selected production printer keep the warning without caching raw job data", async () => {
  const entry = { printer_id: "p", config: config() };
  const [live] = sanitizeDashboardBambuLiveIntegrations([entry], "local-live");
  const local = await readProductionLive({ client: false, printerSourceLive: true }, "p", {
    local: async () => ({
      printers: [], printer_models: [], active_printer_id: "other",
      bambu_live_integrations: [{ printer_id: "other", config: { enabled: false } }, entry],
    }),
    host: async () => assert.fail("unexpected Host call"),
  });
  for (const value of [local, live.config]) {
    assert.deepEqual(telemetry(value)?.colorConflict, { ...expected, liveColor: "#123456" });
    assert.doesNotMatch(JSON.stringify(value), /print_plate|filaments|tray_mapping|#123456/);
    assert.deepEqual(value?.observed_state?.trays, []);
  }
  for (const source of [entry, live]) {
    const [snapshot] = sanitizeDashboardBambuLiveIntegrations([source]);
    assert.equal(telemetry(snapshot.config)?.colorConflict, undefined);
  }
  assert.equal(telemetry(JSON.parse(JSON.stringify(live.config)))?.colorConflict, undefined);
});
