import assert from "node:assert/strict";
import test from "node:test";
import { matchProject, projectUpdate } from "./project_monitor";
import { attachEstimates } from "./inventory_plate_revision";
import { paletteStorageKey } from "./inventory_palette_library";
import { bindProjectPreferences } from "./project_preferences";
import { completedRun } from "./project_completion";
import { productionTargets, singleSet } from "./inventory_plate_targets";
import { possiblePlate } from "./inventory_project_match";
import { projectMaterials, type MaterialStock } from "./project_materials";
import { autoMatchPlate } from "./project_auto_match";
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

test("the active plate is not queued for a black roll on a second printer when the verified job is projected", () => {
  const plate = { ...model.project.plates[0], grams: 106.55,
    materials: [{ id: 1, material: "PLA", color: "#000000", grams: 106.55 }] };
  const project = { ...model.project, plates: [plate] };
  const stock: MaterialStock = {
    printerId: "p1", reservations: new Map(),
    colors: new Map([
      ["#000000", { rolls: [{ id: "matte", material: "PLA", remainingGrams: 330 }] }],
      ["#272729", { rolls: [{ id: "black", material: "PLA", remainingGrams: 188 }] }],
    ]),
    assigned: new Map([["matte", { printerId: "p2", slotId: "A5" }], ["black", { printerId: "p1", slotId: "A1" }]]),
  };
  const current = { state: "printing" as const, jobName: "Demo", jobDetails: {
    gcode_file: "Demo.3mf", plate_index: 1, current_layer: 432, total_layers: 550, planned_weight_g: plate.grams,
  } };
  const active = possiblePlate(project, current);
  assert.equal(active, 1);
  const plan = productionTargets(project.plates, {}, active, singleSet);
  assert.deepEqual(projectMaterials(project.plates, plan, stock).totals, []);
  const update = projectUpdate({ ...model, project }, "p1", current, null, stock);
  assert.equal(update?.status.phase, "printing");
  assert.equal(update?.status.next, null);
  assert.deepEqual(update?.status.rolls, []);
  // A successful print with a different physical swatch still requires review.
  const run = { id: "done", name: "Demo", file: "Demo.3mf", plate: 1, finished: "2026-01-03T13:00:00Z",
    success: true, planned_grams: plate.grams, grams: plate.grams };
  assert.equal(autoMatchPlate(project, { ...run, colors: ["#272729"] }), undefined);
  assert.equal(autoMatchPlate(project, { ...run, colors: ["#000000"] }), 1);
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
  assert.deepEqual(update?.status, { phase: "printing", hold: "review", covered: 0, required: 2, next: null, rolls: [], change_at: null });
  assert.equal(update?.plate, 2);
});

test("the dashboard uses the selected printer's feed for an assigned generic TPU roll", () => {
  const color = "#000000";
  const next = { ...model.project.plates[0], materials: [{ id: 1, color, material: "TPU", grams: 10 }] };
  const project = { ...model.project, plates: [next, model.project.plates[1]] };
  const now = new Date().toISOString();
  const roll = { id: "generic", material: "TPU", remainingGrams: 100 };
  const status = (printerModel: string, amsId: string) => projectUpdate({ ...model, project }, "p", job, null, {
    printerId: "p", printerModel, reservations: new Map(), colors: new Map([[color, { rolls: [roll] }]]),
    assigned: new Map([[roll.id, { printerId: "p", slotId: "slot", amsId, spoolId: roll.id, liveUntaggedMatch: true,
      liveLoaded: true, liveMqttConnected: true, livePrinterLastSeenAt: now, liveLastMetadataSeenAt: now,
      liveMatchedInventorySpoolId: roll.id, liveFilamentType: "TPU", liveTrayInfoIdx: "GFU99", liveColorHex: color }]]),
  })!.status;
  for (const [model, unit] of [["Bambu Lab P3C", "p_ams_34"], ["Bambu Lab H3C", "p_ams_33"], ["Bambu Lab P1S", "p_ext"]]) {
    const result = status(model, unit);
    assert.equal(result.next, 1);
    assert.equal(result.rolls[0].load, false);
    assert.equal(result.hold, null);
  }
  assert.equal(status("Bambu Lab P1S", "p_ams_1").hold, "review");
});

test("four loaded colors shared across three plates wait without a reminder or a review prompt", () => {
  const colors = ["#000000", "#FFFFFF", "#3F8E43", "#C12E1F"];
  const amounts = [[53.61, 16.34, 11.76, 3.27], [61.78, 18.51, 12.64, 4.03], [20.93, 5.92, 4.35, 0.75]];
  const plates = amounts.map((grams, i) => ({ ...model.project.plates[0], index: i + 1, grams: [84.98, 96.96, 31.96][i],
    materials: colors.map((color, id) => ({ id: id + 1, color, material: "PLA", grams: grams[id] })) }));
  const active = { ...job, jobName: "Demo_plate_1", jobDetails: { ...job.jobDetails, planned_weight_g: 84.98, plate_index: 1 } };
  const stock = {
    printerId: "p", reservations: new Map(),
    colors: new Map(colors.map((color, i) => [color, { rolls: [{ id: color, material: "PLA", remainingGrams: [500, 270, 910, 760][i] }] }])),
    assigned: new Map(colors.map(color => [color, { printerId: "p", slotId: color, liveExactMatch: true, liveLoaded: true,
      liveMqttConnected: true, livePrinterLastSeenAt: new Date().toISOString(), liveMatchedInventorySpoolId: color }])),
  };
  const status = () => projectUpdate({ ...model, project: { ...model.project, plates } }, "p", active, Date.now() + 600000, stock)?.status;
  assert.deepEqual(status(), { phase: "printing", hold: "current_print", covered: 0, required: 3, next: null, rolls: [], change_at: null });
  // A single conflicting line on one plate must win over a passive wait on another.
  plates[2].materials[0].color = "#010101";
  assert.equal(status()?.hold, "review");
  plates.splice(1);
  assert.equal(status()?.hold, null);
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
  assert.equal(preparing?.status.phase, "preparing");
  assert.equal(preparing?.status.hold, null);
  assert.equal(preparing?.status.covered, 0);
  assert.equal(preparing?.status.next, 1);
  assert.equal(preparing?.status.change_at, null);
  assert.equal(projectUpdate({ ...model, project }, "printer", job, finish, stock)?.status.change_at, finish);
  const paused = projectUpdate({ ...model, project }, "printer", { ...job, state: "paused" }, finish, stock);
  assert.equal(paused?.status.phase, "paused");
  assert.equal(paused?.status.change_at, null);
  assert.equal(projectUpdate({ ...model, project }, "printer", { ...job, state: "idle" }, finish, stock), null);
});
