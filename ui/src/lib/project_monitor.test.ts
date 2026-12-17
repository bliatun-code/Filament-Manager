import assert from "node:assert/strict";
import test from "node:test";
import { matchProject, projectUpdate } from "./project_monitor";
import { attachEstimates } from "./inventory_plate_revision";
import { paletteStorageKey } from "./inventory_palette_library";
import { bindProjectPreferences } from "./project_preferences";
import { completedRun } from "./project_completion";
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

test("live and completed matches use each revision's attached G-code before checking uniqueness", () => {
  const scope = paletteStorageKey("clips", true, "https://host.test", 5)!;
  const values = new Map<string, string>();
  bindProjectPreferences(scope, { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) });
  const versions = ["a", "b"].map(letter => ({ ...model, scope, project: {
    ...model.project, digest: letter.repeat(64),
    plates: [{ ...model.project.plates[1], name: "Roll clip", grams: null, seconds: null, exportKey: letter.repeat(64) }],
  } }));
  const live = { ...job, jobName: "Demo_Roll clip", jobDetails: { ...job.jobDetails, planned_weight_g: 21.57 } };
  const attach = (row: SavedModel, grams: number) => assert.ok(attachEstimates(scope, row.project, {
    ...row.project, filename: "Demo.gcode.3mf", digest: "c".repeat(64),
    plates: [{ ...row.project.plates[0], grams, seconds: 1800 }],
  }));
  assert.equal(matchProject(versions, live), null);
  attach(versions[0], 21.57);
  assert.equal(matchProject(versions, live), null, "an unknown estimate cannot rule out another version");
  attach(versions[1], 120);
  assert.equal(matchProject(versions, live), versions[0]);
  assert.equal(matchProject(versions.slice().reverse(), live), versions[0]);
  assert.equal(projectUpdate(versions[0], "p", live, null, null)?.plate, 2);
  assert.equal(projectUpdate(versions[1], "p", live, null, null), null);
  for (const planned_weight_g of [null, 40]) {
    assert.equal(matchProject(versions, { ...live, jobDetails: { ...job.jobDetails, planned_weight_g } }), null);
  }
  assert.equal(matchProject(versions, { ...live, jobName: "Other_Roll clip" }), null);
  const now = Date.now();
  const run = { id: "job", plate: 2, file: null, name: live.jobName, finished: new Date(now).toISOString(),
    success: true, planned_grams: 21.57, grams: 19 };
  assert.equal(completedRun(versions[0], 2, now - 1000, [run], now), run);
  assert.equal(completedRun(versions[1], 2, now - 1000, [run], now), undefined);
  attach(versions[1], 21.57);
  assert.equal(matchProject(versions, live), null, "a refreshed export can make both versions plausible");
  assert.equal(versions[0].project.plates[0].grams, null);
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
