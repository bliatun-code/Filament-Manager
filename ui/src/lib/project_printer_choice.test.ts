import { test } from "node:test";
import assert from "node:assert/strict";
import { preferredPrinter, printedOn, printerChoice, profileModel, savePrinter, withoutEstimates } from "./project_printer_choice";
import { journalKey } from "./project_rounds";

const machines = [
  { id: "b", name: "Borealis", model: "Bambu Lab P1S" },
  { id: "a", name: "Aurora", model: "Bambu Lab P3C" },
];
const project = { profile: "Bambu Lab P3C 0.4 nozzle", active: [] };

test("a unique Studio model suggests one printer and distinguishes related models", () => {
  const proposed = printerChoice(machines, project);
  assert.equal(proposed.suggested, true);
  assert.equal(proposed.selected?.id, "a");
  assert.equal(profileModel("Bambu Lab A1 mini 0,4 mm nozzle"), "A1 mini");
  assert.equal(profileModel("Bambu Lab H2D Pro 0.4 nozzle"), "H2D Pro");
  assert.equal(profileModel("X1C"), "X1 Carbon");
  assert.equal(profileModel("Bambu Lab P3C+"), undefined);
  assert.equal(printerChoice([...machines, { ...machines[1], id: "c" }], project).selected, undefined);
  assert.equal(printerChoice(machines, { ...project, profile: null }).selected, undefined);
  assert.equal(printerChoice([machines[0]], project).mismatch, true);
});

test("a deliberate choice follows printer ID through a rename, never into a new run or library", () => {
  const values = new Map<string,string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) };
  const key = journalKey("library:project", 0)!;
  assert.equal(savePrinter(key, "b", storage), true);
  const preferred = preferredPrinter(key, storage);
  const renamed = machines.map(p => ({ ...p, name: p.name + " II" }));
  const choice = printerChoice(renamed, { ...project, preferred });
  assert.equal(choice.selected?.name, "Borealis II");
  assert.equal(choice.mismatch, true);
  assert.equal(preferredPrinter(journalKey(key, 1)!, storage), undefined);
  assert.equal(preferredPrinter("other:project", storage), undefined);
  assert.equal(printerChoice([machines[1]], { ...project, preferred }).selected?.name, "Aurora");
  assert.equal(savePrinter(key, "", storage), false);
});

test("matching live execution, review and printed history win over a planning choice", () => {
  const aurora = { printerId: "a", printer: "Aurora" };
  const options = { ...project, preferred: "b" };
  const history = printedOn([{ run: aurora }, { run: { printer: "Old" , failed: true } }, {}, { run: aurora }]);
  assert.deepEqual(history, [aurora]);
  const actual = printerChoice(machines, { ...options, active: [aurora], completed: [] });
  assert.equal(actual.mode, "printing");
  assert.equal(actual.selected?.id, "a");
  assert.equal(printerChoice(machines, { ...options, review: "a" }).selected?.id, "a");
  const past = printerChoice(machines, { ...options, completed: history });
  assert.equal(past.mode, "printed");
  assert.equal(past.selected?.id, "a");
  for (const completed of [[], [...history, { printer: "Borealis" }], [{ printer: "Aurora" }]]) {
    assert.equal(printerChoice(machines, { ...options, completed }).selected, undefined);
  }
});

test("a mismatch withholds mass and time without mutating the slice", () => {
  const plate = { index: 1, image: null, name: null, seconds: 60, layers: 210, grams: 25, materials: [{ id: 2, material: "PLA", color: null, grams: 25 }] };
  const planned = withoutEstimates([plate])[0];
  assert.equal(planned.grams, null);
  assert.equal(planned.materials[0].grams, null);
  assert.equal(planned.seconds, null);
  assert.equal(planned.layers, null);
  assert.equal(plate.layers, 210);
  assert.equal(plate.materials[0].grams, 25);
});
