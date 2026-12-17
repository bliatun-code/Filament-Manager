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

const named = { ...project, filename: "Paper_Roll.3mf", plates: [
  { ...plate, index: 1, grams: 21.57, name: "Roll clip" },
  { ...plate, index: 2, grams: 21.57, name: "Clasp" },
] };
const clip = { state: "printing" as const, jobName: "Paper_Roll_Roll clip", jobDetails: {
  ...details, plate_index: 1, gcode_file: "Paper_Roll_Roll clip.gcode.3mf", planned_weight_g: 21.57,
} };

test("a Studio plate label must agree with the job, file, plate number and sliced weight", () => {
  assert.equal(possiblePlate(named, clip), 1);
  assert.equal(possiblePlate(named, { ...clip, state: "preparing" }), 1);
  assert.equal(possiblePlate(named, { ...clip, state: "paused", jobName: "Paper_Roll_plate_1" }), 1);
  assert.equal(possiblePlate(named, { ...clip, jobName: "Paper_Roll_Roll" }), null);
  assert.equal(possiblePlate(named, { ...clip, jobName: "Paper_Roll_Roll clip (2)" }), null);
  for (const change of [{ gcode_file: "Paper_Roll_Clasp.3mf" }, { gcode_file: "Paper_Roll_plate_2.gcode" },
    { plate_index: 2 }, { plate_index: null }, { planned_weight_g: 21.58 }]) {
    assert.equal(possiblePlate(named, { ...clip, jobDetails: { ...clip.jobDetails, ...change } }), null);
  }
});

test("an ambiguous preheat label or a numeric suffix naming a different plate cannot claim a live job", () => {
  const duplicate = { ...named, plates: named.plates.map(p => ({ ...p, name: "Roll clip" })) };
  assert.equal(possiblePlate(duplicate, { ...clip, state: "preparing" }), null);
  assert.equal(possiblePlate(duplicate, { ...clip, state: "preparing", jobName: "Paper_Roll_plate_1" }), 1);
  const misleading = { ...named, plates: [{ ...named.plates[0], name: "plate_2" }] };
  assert.equal(possiblePlate(misleading, { ...clip, jobName: "Paper_Roll_plate_2",
    jobDetails: { ...clip.jobDetails, gcode_file: null } }), null);
});
