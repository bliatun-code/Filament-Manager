import assert from "node:assert/strict";
import test from "node:test";
import { autoMatchPlate } from "./project_auto_match";
import { projectAttempts } from "./inventory_plate_plan";
import type { ProjectRun } from "./tauri_printer_client";
import type { SelectedProject } from "./tauri_project_client";

const materials = [
  { id: 1, color: "#FFFFFF", material: "PLA", grams: 2.22 },
  { id: 4, color: "#3f8e43ff", material: "PLA", grams: 9.54 },
];
const plate = { index: 2, grams: 11.75, name: "Forest", image: null, seconds: 2138, materials };
const project: SelectedProject = {
  filename: "Hills .3mf", printer: null,
  plates: [{ ...plate, index: 1, name: "Sunset", grams: 11.41 }, plate],
};
const run: ProjectRun = {
  id: "session", success: true, finished: "2026-12-10T11:30:00Z", plate: 2,
  name: "Hills _Forest", file: "Hills _Forest.gcode.3mf",
  planned_grams: 11.75, grams: 11.75, colors: ["#3F8E43", "#ffffff"],
};

test("a completed named or numbered plate matches the exact sliced total and unordered colours", () => {
  assert.equal(autoMatchPlate(project, run), 2);
  assert.equal(autoMatchPlate(project, { ...run, name: "HILLS _plate_2" }), 2);
  // The file reports two independently rounded filament amounts. Their sum
  // and measured consumption need not equal the plate's sliced total.
  assert.equal(autoMatchPlate(project, { ...run, grams: 12, estimated: false, planned_grams: 11.7501 }), 2);
  const duplicate = { ...materials[0], id: 5 };
  const unused = { ...materials[0], id: 6, color: "#D80000", grams: 0 };
  assert.equal(autoMatchPlate({ ...project, plates: [{ ...plate, materials: [...materials, duplicate, unused] }] }, run), 2);
});

test("a weak manual suggestion, missing estimate or measured grams alone never count automatically", () => {
  for (const planned_grams of [undefined, null]) {
    const weak = { ...run, planned_grams };
    assert.equal(projectAttempts(project, [weak]).get(2)?.length, 1);
    assert.equal(autoMatchPlate(project, weak), undefined);
  }
  for (const grams of [null, 0, -5, NaN, Infinity, 11.76]) {
    assert.equal(autoMatchPlate({ ...project, plates: [{ ...plate, grams }] }, run), undefined);
    assert.equal(autoMatchPlate(project, { ...run, planned_grams: grams }), undefined);
  }
});

test("reject conflicting and ambiguous names, missing plate IDs and invalid executions", () => {
  const cases: Partial<ProjectRun>[] = [
    { name: null, file: null }, { name: "Hills _Sunset" }, { file: "Other.3mf" },
    { file: "Hills _plate_1.gcode" }, { plate: 1 }, { plate: null }, { plate: 0 },
    { success: false }, { id: " " }, { finished: "invalid" }, { seconds: -1 }, { grams: NaN },
  ];
  for (const change of cases) assert.equal(autoMatchPlate(project, { ...run, ...change }), undefined);
  const duplicateNames = { ...project, plates: [{ ...plate, index: 1 }, plate] };
  assert.equal(autoMatchPlate(duplicateNames, run), undefined);
  assert.equal(autoMatchPlate(duplicateNames, { ...run, file: "Hills _plate_2.gcode" }), 2);
  assert.equal(autoMatchPlate({ ...project, plates: [plate, plate] }, run), undefined);
  const malformed = { ...project, plates: [null, plate] } as unknown as SelectedProject;
  assert.equal(autoMatchPlate(malformed, run), undefined);
});

test("wrong, partial or invalid colours require review even when the material total matches", () => {
  for (const colors of [["#FF0000", "#FFFFFF"], ["#3F8E43"], [...run.colors!, "#000000"], ["green"]]) {
    assert.equal(autoMatchPlate(project, { ...run, colors }), undefined);
  }
  const unknown = { ...plate, materials: [materials[0], { ...materials[1], color: null }] };
  assert.equal(autoMatchPlate({ ...project, plates: [unknown] }, run), undefined);
});

test("without spool colours require a specific plate suffix or both project identifiers", () => {
  assert.equal(autoMatchPlate(project, { ...run, colors: [], name: null }), 2);
  const plain = { ...project, filename: "Hills.3mf" };
  const job = { ...run, name: "Hills", file: "Hills.gcode.3mf", colors: undefined };
  assert.equal(autoMatchPlate(plain, job), 2);
  assert.equal(autoMatchPlate(plain, { ...job, file: null }), undefined);
  assert.equal(autoMatchPlate(plain, { ...job, file: null, colors: run.colors }), 2);
});

test("firmware calibration and generic process names stay manual", () => {
  for (const name of ["auto_cali", "Untitled", "plate_1", "0.2mm layer, 2 walls, 15% infill"]) {
    const filename = name + ".3mf";
    assert.equal(autoMatchPlate({ ...project, filename }, { ...run, name, file: filename }), undefined);
  }
});
