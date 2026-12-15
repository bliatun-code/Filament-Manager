import assert from "node:assert/strict";
import test from "node:test";
import { possiblePlate } from "./inventory_project_match";

const plate = { index: 2, grams: null, seconds: null, materials: [], name: null, image: null };
const project = { filename: "Demo(2).3mf", printer: null, plates: [plate] };
const details = { plate_index: 2, gcode_file: "Demo(2)_plate_2.3mf", current_layer: 16, total_layers: 275, planned_weight_g: 33.02 };
const live = { state: "printing" as const, jobName: "Demo(2)_plate_2", jobDetails: details };

test("match the reported plate id even without a sliced weight or sequential plate ids", () => {
  assert.equal(possiblePlate(project, live), 2);
  assert.equal(possiblePlate(project, { ...live, state: "paused", jobName: null }), 2);
  assert.equal(possiblePlate(project, { ...live, state: "idle" }), null);
  assert.equal(possiblePlate(project, { ...live, jobDetails: null }), null);
  assert.equal(possiblePlate(project, null), null);
});

test("reject conflicting file, plate, duplicate suffix and sliced weight", () => {
  assert.equal(possiblePlate(project, { ...live, jobName: "Demo_plate_2" }), null);
  assert.equal(possiblePlate(project, { ...live, jobDetails: { ...details, gcode_file: "Demo(2)_plate_1.3mf" } }), null);
  assert.equal(possiblePlate(project, { ...live, jobDetails: { ...details, plate_index: 1 } }), null);
  const benchy = { ...project, filename: "Benchy.gcode.3mf", plates: [{ ...plate, index: 1, grams: 11.39 }] };
  const run = { ...live, jobName: "Benchy", jobDetails: { ...details, gcode_file: null, plate_index: 1, planned_weight_g: 11.39 } };
  assert.equal(possiblePlate(benchy, run), 1);
  assert.equal(possiblePlate(benchy, { ...run, jobDetails: { ...run.jobDetails, planned_weight_g: 8.22 } }), null);
});

test("preheat requires a matching plate-specific identifier and rejects mixed previous-job metadata", () => {
  const warm = { ...live, state: "preparing" as const, jobDetails: { ...details, current_layer: 0 } };
  assert.equal(possiblePlate(project, warm), 2);
  assert.equal(possiblePlate(project, { ...warm, jobName: "Demo(2)", jobDetails: { ...details, gcode_file: null } }), null);
  assert.equal(possiblePlate(project, { ...warm, jobName: "Demo(2)_plate_1" }), null);
});
