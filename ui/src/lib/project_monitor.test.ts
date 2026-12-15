import assert from "node:assert/strict";
import test from "node:test";
import { matchProject, projectUpdate } from "./project_monitor";
import type { SavedModel } from "./project_library";

const model: SavedModel = { scope: "library", saved: 1, archived: false, project: {
  filename: "Demo.3mf", digest: "a".repeat(64), printer: null,
  plates: [1, 2].map(index => ({ index, name: null, image: null, grams: 10, seconds: 600, materials: [] })),
} };
const job = { state: "printing" as const, jobName: "Demo_plate_2", jobDetails: {
  plate_index: 2, gcode_file: null, current_layer: 3, total_layers: 8, planned_weight_g: 10,
} };

test("only a unique, non-archived model can appear on the dashboard", () => {
  assert.equal(matchProject([model, { ...model, archived: true }], job), model);
  assert.equal(matchProject([model, { ...model }], job), null);
  assert.equal(matchProject([model], { ...job, state: "idle" }), null);
});

test("without stock, show progress but never guess a roll or change time", () => {
  const update = projectUpdate(model, "printer", job, Date.now() + 60000, null);
  assert.deepEqual(update?.status, { covered: 0, required: 2, next: null, rolls: [], change_at: null });
  assert.equal(update?.plate, 2);
});

test("preparing a specific plate is a candidate, not a finished copy or a reliable ETA", () => {
  const warm = { ...job, state: "preparing" as const, jobDetails: { ...job.jobDetails, current_layer: 0 } };
  const project = { ...model.project, plates: model.project.plates.map(p => ({
    ...p, materials: [{ id: 1, color: p.index === 1 ? "#ABCDEF" : "#654321", material: "PLA", grams: 10 }],
  })) };
  const stock = { printerId: "printer", colors: new Map([["#ABCDEF", { rolls: [{ id: "roll", material: "PLA", remainingGrams: 100 }] }]]),
    assigned: new Map(), reservations: new Map() };
  const finish = Date.now() + 600000;
  const preparing = projectUpdate({ ...model, project }, "printer", warm, finish, stock);
  assert.equal(preparing?.plate, 2);
  assert.equal(preparing?.status.covered, 0);
  assert.equal(preparing?.status.next, 1);
  assert.equal(preparing?.status.change_at, null);
  assert.equal(projectUpdate({ ...model, project }, "printer", job, finish, stock)?.status.change_at, finish);
  assert.equal(projectUpdate({ ...model, project }, "printer", { ...job, state: "idle" }, finish, stock), null);
});
