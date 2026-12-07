import assert from "node:assert/strict";
import test from "node:test";
import { dashboardPlateIdentity } from "./dashboard_plate_identity";
import { sanitizeDashboardBambuLiveIntegrations } from "./dashboard_overview_data";
import type { BambuLiveIntegrationSettings, BambuLiveObservedState } from "./tauri_printer_client";

const older = "2026-12-01T12:30:00Z";
const newer = "2026-12-02T12:30:00Z";
const newest = "2026-12-03T12:30:00Z";
type State = ReturnType<typeof dashboardPlateIdentity>;
const running = { gcode_state: "RUNNING", subtask_name: "Cube", job_details: { gcode_file: "Cube.3mf", plate_index: 1, planned_weight_g: 2 } };
function next(previous: State | null, observation: Partial<BambuLiveObservedState>, last = older, identity?: BambuLiveIntegrationSettings["media_identity"]) {
  const [entry] = sanitizeDashboardBambuLiveIntegrations([{ printer_id: "fixture-printer", config: {
    enabled: true, media_available: true, media_identity: identity,
    observed_state: { online: true, mqtt_connected: true, trays: [], ...observation },
  } }]);
  return dashboardPlateIdentity(previous, entry.config, last);
}

test("sparse printer reports preserve the job and plan availability can restart a fetch after a long gap", () => {
  const first = next(null, running);
  const temperature = next(first, { nozzle_temp_c: 205 });
  const layer = next(temperature, { job_details: { current_layer: 3, total_layers: 100 } });
  assert.equal(layer.jobKey, first.jobKey);
  assert.equal(layer.refreshKey, first.refreshKey);
  const plan = next(layer, running);
  assert.equal(plan.jobKey, first.jobKey);
  assert.equal(plan.refreshKey, first.refreshKey + 1);
  for (const phase of ["PAUSE", "PAUSED", "RUNNING"]) {
    const telemetry = next(plan, { ...running, gcode_state: phase, progress_percent: 40, job_details: { ...running.job_details, planned_weight_g: 3 } });
    assert.equal(telemetry.jobKey, plan.jobKey);
    assert.equal(telemetry.refreshKey, plan.refreshKey);
  }
});

test("new positive execution, file, plate and name evidence clears the previous model", () => {
  const identity = { connection: "connection", started: "first", task: "job", archive: "digest" };
  const first = next(null, running, older, identity);
  for (const change of [{ subtask_name: "Wheel" }, { job_details: { gcode_file: "wheel.3mf" } }, { job_details: { plate_index: 2 } }]) {
    assert.equal(next(first, change).jobKey, first.jobKey + 1);
  }
  for (const change of [{ started: "second" }, { archive: "changed" }, { task: "new task" }]) {
    assert.equal(next(first, running, older, { ...identity, ...change }).jobKey, first.jobKey + 1);
  }
  const partial = next(null, { gcode_state: "RUNNING", subtask_name: "Cube" });
  const learned = next(partial, running, older, identity);
  assert.equal(learned.jobKey, partial.jobKey);
  assert.ok(learned.refreshKey > partial.refreshKey);
});

test("a captured completion keeps the model through its ledger update while missed jobs and reprints invalidate it", () => {
  const active = next(null, running);
  const finished = next(active, { gcode_state: "FINISH" });
  const idle = next(finished, { gcode_state: "IDLE" });
  const recorded = next(idle, { gcode_state: "IDLE" }, newer);
  assert.equal(recorded.jobKey, active.jobKey);
  assert.ok(recorded.refreshKey > idle.refreshKey);
  assert.equal(next(recorded, { gcode_state: "IDLE" }, newest).jobKey, recorded.jobKey + 1);
  assert.equal(next(recorded, running, newer).jobKey, recorded.jobKey + 1);
  assert.equal(next(next(null, { gcode_state: "IDLE" }), {}, newer).jobKey, 1);
  assert.equal(next(next(null, { gcode_state: "FINISH" }), { gcode_state: "IDLE" }, newer).jobKey, 0);
});

test("the Dashboard whitelist forwards only the allowed opaque media tokens", () => {
  const identity = { connection: "scoped", started: "one", task: "two", archive: "three", pin: "private", serial: "private" };
  const project = (media_available: boolean) => sanitizeDashboardBambuLiveIntegrations([{
    printer_id: "fixture-printer", config: { enabled: true, media_available, media_identity: identity },
  }])[0].config;
  assert.deepEqual(project(true).media_identity, { connection: "scoped", started: "one", task: "two", archive: "three" });
  assert.equal(project(false).media_identity, undefined);
});
