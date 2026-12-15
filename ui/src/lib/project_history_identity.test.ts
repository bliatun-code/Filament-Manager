import test from "node:test";
import assert from "node:assert/strict";
import { historyModel, unplannedRuns } from "./project_capture";
import { calibrationTask, historyDesign, historyGroups, historyTitle } from "./project_history_identity";
import { projectSummary } from "./project_library";
import { planKey, saveChanges } from "./inventory_plate_plan";
import { saveProjectName } from "./project_name";

const run = {
  id: "historic", plate: 1, name: "0.2mm layer, 2 walls, 15% infill", file: null,
  finished: "2026-06-30T21:53:00Z", grams: 42, success: true,
  filaments: ["Bambu PLA PLA Basic Mistletoe Green (10502)"],
};

test("recognize calibration tasks in either field without hiding user test models", async () => {
  const auto = "auto_cali_for_user_param.gcode";
  assert.equal(calibrationTask(auto.toUpperCase()), true);
  assert.equal(calibrationTask("my_auto_cali_for_user_param.3mf"), false);
  assert.equal(await historyModel({ ...run, file: auto }, "Brutus"), null);
  const manual = { ...run, name: "Calibration tower" };
  assert.deepEqual(unplannedRuns([], [{ ...run, name: auto }, manual]), [manual]);
});

test("derive a searchable title from the original execution and preserve manual names and filenames", async () => {
  const storage = new Map<string,string>();
  const prefs = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } };
  const { project, event } = (await historyModel(run, "Brutus"))!;
  const row = { scope: "scope", saved: 0, project, archived: false };
  const key = planKey(row.scope, project.digest);
  assert.ok(saveChanges(key, 1, [event], prefs));
  const title = projectSummary(row, prefs).displayName;
  assert.match(title, /^PLA Basic Mistletoe Green · 2026-\d\d-\d\d \d\d:\d\d$/);
  assert.ok(saveProjectName(key, "My tree", prefs));
  assert.equal(projectSummary(row, prefs).displayName, "My tree");
  assert.ok(saveProjectName(key, "", prefs));
  assert.equal(projectSummary(row, prefs).displayName, title);
  assert.equal(project.filename, run.name);
  assert.equal(historyDesign({ ...project, filename: "plate_1.gcode", historyName: "Snow_man_plate_1" }), "Snow man");
  assert.equal(historyDesign({ ...project, filename: "Hook - " + run.name }), "Hook");
  assert.equal(historyDesign({ ...project, filename: "drill+press+-+adapter.stl" }), "drill press - adapter");
  assert.match(historyTitle(project, undefined, 0), /^Brutus · /);
});

test("only group descriptive, matching passive cards and keep every execution individually accessible", async () => {
  const { project } = (await historyModel({ ...run, name: "Wall_hooks" }, "Brutus"))!;
  const one = { project, round: 0, displayName: "Wall hooks", status: "completed" };
  const two = { ...one, project: { ...project, historyRun: "two" } };
  const rest = [
    { ...one, round: 1 }, { ...one, status: "archived" }, { ...one, displayName: "My shelf" },
    { ...one, project: { ...project, historyRun: undefined } },
    { ...one, project: { ...project, printer: "Other" } },
    { ...one, project: { ...project, plates: [{ ...project.plates[0], index: 2 }] } },
  ];
  const result = historyGroups([one, ...rest, two]);
  assert.deepEqual(result.repeated.map(([, items]) => items), [[one, two]]);
  assert.deepEqual(result.singles, rest);
  for (const name of [run.name, "AMS Multi-Color - " + run.name, "ASA, mouse ears, " + run.name, "With supports"]) {
    const generic = { ...one, project: { ...project, filename: name, historyName: name } };
    assert.equal(historyGroups([generic, { ...generic }]).repeated.length, 0);
  }
});
