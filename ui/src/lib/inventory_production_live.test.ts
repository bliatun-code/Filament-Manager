import assert from "node:assert/strict";
import test from "node:test";
import { readProductionLive } from "./inventory_production_live";
import type { PrinterSettingsSnapshot } from "./tauri_client";

const source = { client: true, printerSourceLive: true, clientHostBaseUrl: "https://example.test",
  clientLibraryId: "library", clientTargetGeneration: 7 };
const snapshot: PrinterSettingsSnapshot = {
  printers: [], printer_models: [], active_printer_id: "another",
  bambu_live_integrations: [
    { printer_id: "another", config: { enabled: false } },
    { printer_id: "brutus", config: { enabled: true, host: "private", tls_trust_state: "TRUSTED",
      observed_state: { online: true, mqtt_connected: true, trays: [], job_details: {
        plate_index: 2, current_layer: 16, total_layers: 275, gcode_file: "/private/plate_2.3mf",
      } } } },
  ],
};

test("live production reads only the selected Host printer and strips private fields", async () => {
  const config = await readProductionLive(source, "brutus", {
    local: async () => assert.fail("unexpected local read"),
    host: async (...args) => {
      assert.deepEqual(args, ["https://example.test", "library", 7]);
      return snapshot;
    },
  });
  assert.equal(config?.enabled, true);
  assert.equal(config?.host, undefined);
  assert.equal(config?.observed_state?.job_details?.plate_index, 2);
  assert.equal(config?.observed_state?.job_details?.gcode_file, "plate_2.3mf");
});

test("cached or incomplete client targets never use local settings or stale observations", async () => {
  const blocked = async () => assert.fail("no settings should be read");
  for (const change of [{ printerSourceLive: false }, { clientLibraryId: "" }, { clientTargetGeneration: null },
    { clientHostBaseUrl: null }]) {
    assert.equal(await readProductionLive({ ...source, ...change }, "brutus", { local: blocked, host: blocked }), null);
  }
  await assert.rejects(readProductionLive(source, "brutus", {
    local: blocked, host: async () => { throw new Error("offline"); },
  }), /offline/);
  assert.equal(await readProductionLive({ ...source, client: false }, "missing", {
    host: blocked, local: async () => snapshot,
  }), null);
});

test("a project requests history for the selected printer only from its paired host", async () => {
  const config = await readProductionLive(source, "brutus", {
    local: async () => assert.fail("unexpected local read"),
    host: async (...args) => {
      assert.deepEqual(args, ["https://example.test", "library", 7, "brutus"]);
      return { ...snapshot, project_runs: [] };
    },
  }, true);
  assert.deepEqual(config?.runs, []);
});
