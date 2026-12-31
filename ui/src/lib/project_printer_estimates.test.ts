import assert from "node:assert/strict";
import test from "node:test";
import { planKey, readJournal, saveChanges, undoAutomaticPrint, type Change } from "./inventory_plate_plan";
import { attachEstimates, withEstimates } from "./inventory_plate_revision";
import { withLivePrinterEstimate, withoutPrinterEstimates, type PrinterEstimate } from "./project_printer_estimates";
import { journalKey, startRound } from "./project_rounds";
import type { SelectedProject } from "./tauri_project_client";

const scope = "library";
const model = "a".repeat(64);
const plate = {
  index: 1, exportKey: "b".repeat(64), parts: 1, grams: null, seconds: null, name: "One", image: "preview",
  materials: [{ id: 3, material: "PLA", color: "#123456", grams: null, diameterMm: 1.75 },
    { id: 1, material: "PLA", color: "#654321", grams: null }],
};
const project = { digest: model, filename: "Test - CS-" + model.slice(0, 12) + ".3mf", printer: "Bambu Lab A1", plates: [plate] };
const key = planKey(scope, model)!;
const estimate: PrinterEstimate = {
  model, index: 1, exportKey: plate.exportKey, profile: "Bambu Lab P3C", digest: "d".repeat(64),
  grams: 13.41, seconds: 530, layers: 122, materials: [{ id: 1, grams: 11.2 }, { id: 3, grams: 2.2 }],
};
function event(printerEstimate: PrinterEstimate = estimate, id = "job"): Change {
  return { stage: "completed", at: 100, run: { id, printer: "Workshop", printerId: "p",
    finished: "2026-01-01T00:00:00Z", grams: 13.8, seconds: 600, automatic: true, printerEstimate } };
}
function memory() {
  const store = new Map<string, string>();
  return { store, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
}

test("a receipt projects slicer estimates onto matching material IDs and Undo restores the original view", () => {
  const storage = memory();
  assert.ok(saveChanges(key, 1, [event()], storage));
  const view = withEstimates(scope, project, storage);
  assert.equal(view.printer, estimate.profile);
  assert.equal(view.modelPrinter, project.printer);
  assert.equal(view.slicedDigest, undefined);
  assert.equal(view.enriched, undefined);
  assert.deepEqual(view.plates[0], { ...plate, grams: 13.41, seconds: 530, layers: 122, materials: [
    { ...plate.materials[0], grams: 2.2 }, { ...plate.materials[1], grams: 11.2 },
  ] });
  assert.equal(withoutPrinterEstimates(view), project);
  assert.equal(project.plates[0].grams, null);
  assert.deepEqual([...storage.store.keys()], [key + ":1"]);
  const entries = readJournal(key, [1], storage)[1];
  assert.ok(saveChanges(key, 1, undoAutomaticPrint(entries, 0), storage));
  assert.equal(withEstimates(scope, view, storage), project);
  assert.equal(withEstimates(scope, project, storage), project);
});

test("estimates stay on their own plates and cannot combine different printer profiles", () => {
  const storage = memory();
  const second = { ...plate, index: 2, exportKey: "c".repeat(64) };
  const multiple = { ...project, plates: [plate, second] };
  const receipt = { ...estimate, index: 2, exportKey: second.exportKey, seconds: 150, layers: undefined };
  saveChanges(key, 1, [event()], storage);
  saveChanges(key, 2, [event(estimate, "other")], storage);
  assert.equal(withEstimates(scope, multiple, storage).plates[1], second);
  saveChanges(key, 2, [event(receipt, "other")], storage);
  const view = withEstimates(scope, multiple, storage);
  assert.deepEqual(view.plates.map(p => [p.seconds, p.layers]), [[530, 122], [150, null]]);
  saveChanges(key, 2, [event({ ...receipt, profile: "Bambu Lab P1S" }, "other")], storage);
  assert.equal(withEstimates(scope, multiple, storage), multiple);
  saveChanges(key, 1, [], storage);
  assert.equal(withEstimates(scope, view, storage).plates[0], plate);
  assert.equal(withEstimates(scope, view, storage).printer, "Bambu Lab P1S");
});

test("a new slice can add or remove support without changing the model, other plates or old receipts", () => {
  const storage = memory();
  const second = { ...plate, index: 2, exportKey: "c".repeat(64) };
  const model = { ...project, plates: [plate, second] };
  saveChanges(key, 1, [event()], storage);
  saveChanges(key, 2, [event({ ...estimate, index: 2, exportKey: second.exportKey }, "second")], storage);
  const previous = withEstimates(scope, model, storage);
  const support = { color: "#FFFFFF", material: "PLA-S", profileId: "GFS02" };
  const extra = { id: 4, grams: 1.45, support };
  const next = { ...estimate, digest: "c".repeat(64), grams: 14.86, materials: [extra, ...estimate.materials] };
  const preview = withLivePrinterEstimate(previous, next);
  assert.deepEqual(preview.plates[0].materials.at(-1), { id: 4, grams: 1.45, ...support });
  assert.equal(preview.plates[0].grams, 14.86);
  assert.equal(previous.plates[0].grams, estimate.grams);
  assert.equal(preview.plates[1], previous.plates[1]);
  assert.equal(withoutPrinterEstimates(preview), model);
  assert.equal(withoutPrinterEstimates(previous), model);
  assert.deepEqual(withLivePrinterEstimate(preview, estimate), previous);
  assert.equal(model.plates[0].materials.length, 2);
  saveChanges(key, 1, [event(), event(next, "another")], storage);
  assert.deepEqual(withEstimates(scope, model, storage), preview);
  for (const invalid of [
    { ...next, grams: 13.41 }, { ...next, profile: "Bambu Lab A1" },
    ...[undefined, { ...support, color: "white" }, { ...support, material: "PLA" },
      { ...support, profileId: "GFS05" }].map(value => ({ ...next, materials: [{ ...extra, support: value }, ...estimate.materials] })),
    { ...next, materials: [{ ...extra, id: 1 }, ...estimate.materials] },
    { ...next, materials: [extra, { ...extra, id: 5 }, ...estimate.materials], grams: 16.31 },
  ]) assert.equal(withLivePrinterEstimate(previous, invalid), previous);
});

test("only the current round and full current model digest qualify", () => {
  const storage = memory();
  const current = { ...project, digest: "f".repeat(64), modelDigest: model };
  const id = planKey(scope, current.digest)!;
  saveChanges(id, 1, [event()], storage);
  const view = withEstimates(scope, current, storage);
  assert.equal(view.plates[0].grams, 13.41);
  assert.equal(withEstimates("other", view, storage), current);
  const revised = { ...current, modelDigest: model.slice(0, 12) + "e".repeat(52) };
  assert.equal(withEstimates(scope, revised, storage), revised);
  assert.ok(startRound(id, 0, storage, view));
  assert.equal(withEstimates(scope, view, storage), current);
  saveChanges(journalKey(id, 1), 1, [event({ ...estimate, seconds: 405 })], storage);
  assert.equal(withEstimates(scope, view, storage).plates[0].seconds, 405);
  storage.setItem(id + ":rounds", "broken");
  assert.equal(withEstimates(scope, view, storage), current);
});

test("manual G-code data takes precedence and survives Undo of a printer receipt", () => {
  const storage = memory();
  saveChanges(key, 1, [event()], storage);
  const view = withEstimates(scope, project, storage);
  const slice = { ...project, digest: "e".repeat(64), filename: "Test.gcode.3mf", printer: estimate.profile,
    plates: [{ ...plate, grams: 20, seconds: 700, materials: plate.materials.map(m => ({ ...m, grams: 10 })) }] };
  const manual = attachEstimates(scope, view, slice, storage);
  assert.ok(manual);
  assert.equal(manual.modelPrinter, project.printer);
  assert.equal(manual.slicedDigest, slice.digest);
  assert.equal(manual.plates[0].grams, 20);
  assert.equal(withLivePrinterEstimate(manual, estimate), manual);
  assert.deepEqual(withEstimates(scope, view, storage), manual);
  saveChanges(key, 1, [], storage);
  assert.deepEqual(withEstimates(scope, project, storage), manual);
});

test("malformed evidence does not contribute estimates or erase production history", () => {
  const storage = memory();
  for (const patch of [
    { model: project.digest.slice(0, 12) }, { digest: "" }, { index: 2 }, { exportKey: "c".repeat(64) },
    { profile: "Workshop" }, { grams: 50 }, { seconds: 1.1 }, { layers: -1 }, { layers: null },
    { materials: [] }, { materials: [null, null] },
    { materials: [{ id: 3, grams: 11.2 }, { id: 3, grams: 2.2 }] },
    { materials: [{ id: 1, grams: 11.2 }, { id: 2, grams: 2.2 }] },
    { materials: [{ id: 1, grams: 0 }, { id: 3, grams: 13.41 }] },
  ]) {
    saveChanges(key, 1, [event({ ...estimate, ...patch } as PrinterEstimate)], storage);
    assert.equal(withEstimates(scope, project, storage), project);
    assert.equal(readJournal(key, [1], storage)[1].length, 1);
  }
  const manual = event();
  delete manual.run!.automatic;
  saveChanges(key, 1, [manual], storage);
  assert.equal(withEstimates(scope, project, storage), project);
  saveChanges(key, 1, [event()], storage);
  for (const untouched of [
    { ...project, filename: "Other.3mf" }, { ...project, enriched: true }, { ...project, slicedDigest: "b".repeat(64) },
    { ...project, plates: [{ ...plate, seconds: 10 }] }, { ...project, plates: [plate, plate] },
    { ...project, plates: [{ ...plate, materials: [plate.materials[0], plate.materials[0]] }] },
  ] satisfies SelectedProject[]) assert.equal(withEstimates(scope, untouched, storage), untouched);
  storage.setItem(key + ":1", "broken");
  assert.equal(withEstimates(scope, project, storage), project);
});
