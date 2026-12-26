import assert from "node:assert/strict";
import test from "node:test";
import { planKey, printCount, readJournal, recordPrint, saveChanges, type Change } from "./inventory_plate_plan";
import { closedRounds, journalKey, previousRunIds, roundPlan, startRound } from "./project_rounds";
import { productionTargets, saveTargets, singleSet } from "./inventory_plate_targets";
import { productionReport, projectHistory } from "./project_history";
import { projectMaterialType } from "./project_filament";
import { preferredPrinter, printerChoice, savePrinter } from "./project_printer_choice";
import { inspectProject } from "./tauri_project_client";
import { alternativePlate, attachEstimates, modelRevision, replaceModel, previousPlates, rememberPlate, sliceForReprint, withEstimates } from "./inventory_plate_revision";

const done: Change = { stage: "completed", at: 100 };
const linked = (id: string): Change => ({ ...done, run: { id, printer: "P", finished: "2026-12-13T02:00:00Z", grams: 39.65 } });

test("each distinct successful run counts once across reprints, relinks and status changes", () => {
  const one = recordPrint([], linked("1"));
  const two = recordPrint(one, linked("2"));
  assert.equal(printCount(two).used, 79.3);
  assert.equal(printCount([...two, linked("2")]).used, 79.3);
  assert.equal(printCount(recordPrint(two, done, true)).used, null);
  const pending = recordPrint(two, { stage: "partial", at: 200 });
  assert.equal(printCount(recordPrint(pending, linked("1"))).count, 2);
  assert.equal(printCount(recordPrint(pending, done)).count, 2);
  assert.equal(printCount([linked("1"), linked("1"), linked("2")]).count, 2);
  assert.equal(printCount(recordPrint(two, done, true)).count, 3);
  assert.equal(printCount([done, done]).count, 1);
});

test("manual prints can either be reconciled with printer records or counted separately", () => {
  const manual = recordPrint([], done);
  const confirmed = recordPrint(manual, linked("1"));
  assert.equal(printCount(confirmed).manual, 0);
  assert.equal(printCount(confirmed).count, 1);
  assert.equal(printCount(confirmed.slice(0,-1)).manual, 1);
  assert.equal(printCount(recordPrint(manual, linked("1"), true)).count, 2);
  const copies = recordPrint(manual, done, true);
  assert.equal(printCount(recordPrint(recordPrint(copies, linked("1")), linked("2"))).count, 2);
});

function memory() {
  const store = new Map<string, string>();
  return { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
}
const plate = { index: 1, name: null, grams: null, seconds: null, materials: [], image: null, revision: "a".repeat(64), exportKey: "e".repeat(64) };
const model = { digest: "b".repeat(64), filename: "Test.3mf", printer: "P1S", plates: [plate] };
const revised = { ...model, digest: "c".repeat(64) };
const sliced = { ...model, digest: "d".repeat(64), filename: "Test.gcode.3mf", plates: [{ ...plate, grams: 39.65, seconds: 8513 }] };

test("revision review requires the original scope and matching plate, never writes the destination", () => {
  const storage = memory();
  const history = [linked("1"), linked("2")];
  saveChanges(planKey("scope", model.digest), 1, history, storage);
  rememberPlate("scope", model, plate, storage);
  assert.deepEqual(previousPlates("scope", revised, storage).get(1), history);
  assert.equal(previousPlates("other", revised, storage).size, 0);
  assert.equal(previousPlates("scope", model, storage).size, 0);
  assert.equal(previousPlates("scope", { ...revised, plates: [{ ...plate, revision: null }] }, storage).get(1), "changed");
  assert.equal(storage.getItem(planKey("scope", revised.digest) + ":1"), null);
});

test("attach complete matching estimates only, retaining the original identity and journal", () => {
  const storage = memory();
  assert.equal(attachEstimates("scope", model, { ...sliced, plates: [] }, storage), null);
  const wrong = { ...sliced, plates: [{ ...sliced.plates[0], exportKey: "f".repeat(64) }] };
  assert.equal(attachEstimates("scope", model, wrong, storage), null);
  assert.equal(attachEstimates("scope", model, sliced, storage)?.digest, model.digest);
  assert.equal(withEstimates("scope", model, storage).plates[0].grams, 39.65);
  assert.equal(withEstimates("scope", revised, storage).plates[0].grams, null);
  assert.equal(withEstimates("other", model, storage).plates[0].grams, null);
});

const colors = ["#FFFFFF", "#000000", "#C12E1F", "#FF6A13"];
const painted = { ...model, plates: [{ ...plate,
  materials: colors.map((color, i) => ({ id: i + 1, color, material: "PLA", grams: null })) }] };
const exported = { ...sliced, plates: [{ ...sliced.plates[0], grams: 104.82, seconds: 26875,
  materials: painted.plates[0].materials.map((m, i) => ({ ...m, grams: [42.15, 16.88, 36.64, 9.14][i] })) }] };

test("matching G-code persists the sliced palette and keeps rounded line weights separate from the plate total", () => {
  const storage = memory();
  const result = attachEstimates("scope", painted, exported, storage);
  assert.deepEqual(result?.plates[0].materials, exported.plates[0].materials);
  assert.equal(result?.plates[0].grams, 104.82);
  assert.deepEqual(withEstimates("scope", painted, storage), result);
  assert.equal(withEstimates("other", painted, storage), painted);
  assert.equal(painted.plates[0].materials[0].grams, null);
});

test("old totals remain readable and invalid or mismatched material updates cannot replace them", () => {
  const storage = memory();
  const key = planKey("scope", painted.digest) + ":estimates";
  const raw = JSON.stringify({ version: 1, value: [{ index: 1, exportKey: plate.exportKey, grams: 52, seconds: 100 }] });
  storage.setItem(key, raw);
  assert.equal(withEstimates("scope", painted, storage).plates[0].grams, 52);
  assert.deepEqual(withEstimates("scope", painted, storage).plates[0].materials, painted.plates[0].materials);
  const first = exported.plates[0].materials[0];
  for (const patch of [{ exportKey: "5".repeat(64) }, { materials: [first, first] }, { materials: [{ ...first, grams: -1 }] }]) {
    assert.equal(attachEstimates("scope", painted, { ...exported, plates: [{ ...exported.plates[0], ...patch }] }, storage), null);
    assert.equal(storage.getItem(key), raw);
  }
});

test("a different part count cannot be attached or adopted even with the same file stem", () => {
  const storage = memory();
  const base = { ...painted, plates: [{ ...painted.plates[0], parts: 1 }] };
  const many = { ...exported, plates: [{ ...exported.plates[0], image: "image", parts: 7 }] };
  assert.equal(attachEstimates("scope", base, many, storage), null);
  assert.equal(alternativePlate("scope", base, { ...many, plates: [{ ...many.plates[0], exportKey: "1".repeat(64) }] }, storage), null);
  assert.equal(withEstimates("scope", base, storage), base);
});

test("sliced support on palette entry 5 stays distinct from the model's white PLA after reopening", () => {
  const storage = memory();
  const support = { ...painted.plates[0].materials[0], id: 5, profileId: "GFS02", grams: 0.72 };
  const slice = { ...exported, plates: [{ ...exported.plates[0], grams: 19.02, materials: [
    ...exported.plates[0].materials.map((m, i) => ({ ...m, grams: [10.02, 4.24, 3.37, 0.67][i] })), support,
  ] }] };
  assert.ok(attachEstimates("scope", painted, slice, storage));
  const loaded = withEstimates("scope", painted, storage);
  assert.deepEqual(loaded.plates[0].materials[4], support);
  assert.equal(loaded.plates[0].materials[0].grams, 10.02);
  support.profileId = "GFS05";
  assert.equal(attachEstimates("scope", loaded, slice, storage), null);
  assert.deepEqual(withEstimates("scope", painted, storage), loaded);
});

test("updating the same 3MF restores support details from the matching palette over legacy PLA estimates", () => {
  for (const [label, profileId] of [["PLA-S", "GFS02"], ["Support for PLA/PETG", "GFS05"], ["PLA-S", undefined]] as const) {
    const storage = memory();
    const white = { id: 1, color: "#FFFFFF", material: "PLA", grams: null };
    const legacy = { ...white, id: 5 };
    const initial = { ...model, plates: [{ ...plate, materials: [white, legacy] }] };
    const oldSlice = { ...sliced, plates: [{ ...sliced.plates[0], materials: [
      { ...white, grams: 38.93 }, { ...legacy, grams: 0.72 },
    ] }] };
    const saved = attachEstimates("scope", initial, oldSlice, storage)!;
    const refreshed = { ...model, plates: [{ ...plate, materials: [
      { ...legacy, material: label, profileId }, white,
    ] }] };
    const updated = replaceModel("scope", saved, refreshed, storage)!;
    const [ordinary, support] = withEstimates("scope", updated, storage).plates[0].materials;
    assert.equal(projectMaterialType(ordinary), "PLA");
    assert.equal(ordinary.grams, 38.93);
    assert.equal(projectMaterialType(support), label.toUpperCase());
    assert.equal(support.material, label);
    assert.equal(support.profileId, profileId);
    assert.equal(support.grams, 0.72);
    const other = { ...refreshed, plates: [{ ...refreshed.plates[0], exportKey: "f".repeat(64) }] };
    assert.equal(replaceModel("scope", saved, other, storage)?.plates[0].grams, null);
  }
});

test("TPU diameter and profile survive attached estimates and constrain alternative exports", () => {
  const storage = memory();
  const material = { id: 1, color: "#000000", material: "TPU", diameterMm: 2.85, profileId: "GFU06", grams: null };
  const base = { ...model, plates: [{ ...plate, parts: 1, materials: [material] }] };
  const code = { ...sliced, plates: [{ ...sliced.plates[0], parts: 1, image: "image",
    materials: [{ ...material, grams: 39.65 }] }] };
  assert.ok(attachEstimates("scope", base, code, storage));
  assert.deepEqual(withEstimates("scope", base, storage).plates[0].materials, code.plates[0].materials);
  const alternate = { ...code, plates: [{ ...code.plates[0], exportKey: "1".repeat(64) }] };
  assert.ok(alternativePlate("scope", base, alternate, storage));
  const ordinary = { ...code.plates[0].materials[0], diameterMm: 1.75, profileId: "GFU00" };
  assert.equal(alternativePlate("scope", base, { ...code, plates: [{ ...alternate.plates[0], materials: [ordinary] }] }, storage), null);
  const legacy = { id: 1, color: "#000000FF", material: "TPU", grams: 39.65 };
  const exportWith = (fields: Partial<typeof ordinary>) => ({ ...code, plates: [{ ...code.plates[0], materials: [{ ...legacy, ...fields }] }] });
  assert.ok(attachEstimates("scope", base, exportWith({}), storage));
  for (const patch of [ordinary, { diameterMm: 1.75 }, { profileId: "GFU02" }, { profileId: "not a preset" }, { color: "#FFFFFF" }]) {
    assert.equal(attachEstimates("scope", base, exportWith(patch), storage), null);
  }
  assert.deepEqual(withEstimates("scope", base, storage).plates[0].materials, [{ ...material, ...legacy }]);
});

test("profile changes need explicit review of an unstarted plate and preserve the project key", () => {
  const storage = memory();
  const base = { ...painted, plates: [{ ...painted.plates[0], parts: 1 }] };
  const next = { ...exported, printer: "P1S", plates: [{ ...exported.plates[0], parts: 1, image: "image", exportKey: "1".repeat(64) }] };
  assert.equal(attachEstimates("scope", base, next, storage), null);
  const plan = alternativePlate("scope", base, next, storage);
  assert.equal(plan?.digest, base.digest);
  assert.equal(plan?.slicedDigest, next.digest);
  assert.deepEqual(plan?.plates, next.plates);
  assert.equal(alternativePlate("scope", base, { ...next, filename: "Other.gcode.3mf" }, storage), null);
  assert.equal(alternativePlate("scope", base, { ...next, plates: [{ ...next.plates[0], materials: [] }] }, storage), null);
  assert.ok(saveChanges(planKey("scope", base.digest), 1, [done], storage));
  assert.equal(alternativePlate("scope", base, next, storage), null);
});

test("a profile-only re-slice updates upcoming estimates without rewriting a completed run", () => {
  const storage = memory();
  const before = { ...exported, filename: "Test.3mf", printer: "Bambu Lab P3C 0.4 nozzle",
    plates: [{ ...exported.plates[0], parts: 2, layoutKey: "7".repeat(64), shapeKey: "8".repeat(64) }] };
  const key = planKey("scope", before.digest)!;
  assert.ok(saveChanges(key, 1, [linked("printed")], storage));
  const sourcePlate = { ...before.plates[0], grams: 112, seconds: 22000, layers: 312,
    revision: "3".repeat(64), exportKey: "4".repeat(64) };
  const after = { ...sliced, digest: "9".repeat(64), printer: "Bambu Lab P1S 0.4 nozzle", plates: [sourcePlate] };
  const original = readJournal(key, [1], storage);
  assert.ok(sliceForReprint("scope", before, after, storage));
  assert.equal(sliceForReprint("other", before, after, storage), false);
  assert.equal(sliceForReprint("scope", before, { ...after, plates: [{ ...sourcePlate, parts: 5 }] }, storage), false);
  assert.equal(attachEstimates("scope", before, after, storage), null);
  assert.equal(storage.getItem(key + ":estimates"), null);
  assert.ok(startRound(key, 0, storage, before));
  assert.equal(sliceForReprint("scope", before, after, storage), false);
  const refreshed = attachEstimates("scope", before, after, storage)!;
  assert.equal(refreshed?.printer, after.printer);
  assert.equal(refreshed.slicedDigest, after.digest);
  assert.equal(refreshed.digest, before.digest);
  assert.equal(refreshed.plates[0].exportKey, before.plates[0].exportKey);
  assert.equal(refreshed.plates[0].grams, 112);
  assert.equal(refreshed.plates[0].layers, 312);
  const first = roundPlan(refreshed, key, 0, singleSet, storage);
  assert.equal(first.targetGrams, 104.82);
  assert.equal(first.savedProfile, before.printer);
  assert.deepEqual(withEstimates("scope", before, storage), refreshed);
  assert.deepEqual(readJournal(key, [1], storage), original);
  assert.equal(printCount(original[1]).used, 39.65);
  assert.equal(replaceModel("scope", before, { ...after, filename: "Test.3mf" }, storage)?.digest, before.digest);
  for (const patch of [{ parts: 3 }, { index: 2 }, { layoutKey: null }, { layoutKey: "1".repeat(64) },
    { shapeKey: "2".repeat(64) }, { exportKey: null }, { materials: [{ ...sourcePlate.materials[0], color: "#eeeeee" }] }]) {
    assert.equal(attachEstimates("scope", before, { ...after, plates: [{ ...sourcePlate, ...patch }] }, storage), null);
  }
  assert.equal(attachEstimates("scope", before, { ...after, printer: before.printer }, storage), null);
  assert.deepEqual(withEstimates("scope", before, storage), refreshed);
  assert.deepEqual(readJournal(key, [1], storage), original);
});

test("legacy re-slices pass the original profile to offline inspection and preserve the archive bytes", async t => {
  const headers: (HeadersInit | undefined)[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI__: {
    invoke(command: string, payload: Uint8Array, options?: { headers: HeadersInit }) {
      assert.equal(command, "inspect_bambu_project");
      assert.deepEqual([...payload], [1, 2, 3]);
      headers.push(options?.headers);
      return sliced;
    },
  } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const file = new File([new Uint8Array([1, 2, 3])], sliced.filename);
  const old = { ...model, modelPrinter: "Nordlys blå 0.4 mm" };
  await inspectProject(file, old);
  await inspectProject(file, { ...old, plates: [{ ...plate, layoutKey: "d".repeat(64) }] });
  await inspectProject(file);
  assert.deepEqual(headers, [{ "x-project-profile": Buffer.from(old.modelPrinter).toString("base64") }, undefined, undefined]);
});

test("older exports can verify a profile switch only against the exact original key", () => {
  const storage = memory();
  const before = { ...painted, plates: [{ ...painted.plates[0], parts: 1 }] };
  const changed = { ...exported.plates[0], parts: 1, exportKey: "7".repeat(64), previousExportKey: plate.exportKey, previousRevision: plate.revision };
  const next = { ...exported, printer: "P3C", plates: [changed] };
  assert.equal(attachEstimates("scope", before, { ...next, plates: [{ ...changed, previousExportKey: "8".repeat(64) }] }, storage), null);
  const result = attachEstimates("scope", before, next, storage);
  assert.equal(result?.printer, "P3C");
  assert.equal(result?.modelPrinter, "P1S");
  assert.deepEqual(withEstimates("scope", before, storage), result);
  const fromSlice = { ...before, filename: next.filename, plates: [{ ...changed, exportKey: plate.exportKey }] };
  const switched = attachEstimates("scope", fromSlice, next, storage)!;
  assert.equal(attachEstimates("scope", switched, fromSlice, storage)?.printer, "P1S");
});

test("update the model before attaching a different layout and never rewrite completed geometry", () => {
  const storage = memory();
  const original = { ...model, plates: [{ ...plate, parts: 1 }] };
  const next = { ...revised, plates: [{ ...plate, parts: 7, exportKey: "f".repeat(64) }] };
  const code = { ...exported, plates: [{ ...exported.plates[0], parts: 7, exportKey: next.plates[0].exportKey }] };
  assert.equal(replaceModel("scope", original, code, storage), null);
  assert.ok(attachEstimates("scope", original, sliced, storage));
  const updated = replaceModel("scope", original, next, storage)!;
  assert.equal(updated.digest, original.digest);
  assert.equal(updated.modelDigest, next.digest);
  assert.equal(updated.plates[0].grams, null);
  assert.equal(attachEstimates("scope", updated, code, storage)?.plates[0].grams, 104.82);
  assert.equal(replaceModel("scope", updated, next, storage)?.plates[0].materials.length, 4);
  assert.ok(saveChanges(planKey("scope", original.digest), 1, [done], storage));
  assert.equal(replaceModel("scope", updated, original, storage), null);
});

test("a verified export keeps its own printer profile without overwriting the design or stale plate revisions", () => {
  const storage = memory();
  const source = { ...sliced, printer: "Bambu Lab P3C 0.4 nozzle", plates: [{ ...sliced.plates[0], layers: 625 }] };
  const attached = attachEstimates("lib", model, source, storage);
  assert.equal(attached?.slicedDigest, source.digest);
  assert.equal(attached?.printer, source.printer);
  assert.equal(attached?.plates[0].layers, 625);
  assert.equal(model.printer, "P1S");
  assert.deepEqual(withEstimates("lib", model, storage), attached);
  const changed = { ...model, plates: [{ ...plate, exportKey: "f".repeat(64) }] };
  assert.equal(withEstimates("lib", changed, storage), changed);
  assert.equal(withEstimates("other", model, storage), model);
});

const failure: Change = { stage: "planned", at: 200, run: {
  id: "failed-job", printer: "First", printerId: "p1", failed: true, finished: "2026-12-16T03:49:36Z",
  grams: 99.579, estimated: true, seconds: 25497, cost: { NOK: 24 },
} };
const seven = { ...model, plates: [{ ...plate, parts: 7 }] };
const three = { ...revised, printer: "Bambu Lab P3C 0.4 nozzle",
  plates: [{ ...plate, parts: 3, revision: "1".repeat(64), exportKey: "2".repeat(64) }] };

test("a failed P1S attempt stays on the original printer when a revised model is sliced for P3C", () => {
  const storage = memory();
  const key = planKey("scope", seven.digest)!;
  const oldCode = { ...sliced, plates: [{ ...sliced.plates[0], parts: 7, grams: 104.82 }] };
  const before = attachEstimates("scope", seven, oldCode, storage)!;
  assert.ok(saveChanges(key, 1, [failure], storage));
  assert.ok(savePrinter(key, "p3", storage));
  const code = { ...sliced, digest: "9".repeat(64), printer: three.printer,
    plates: [{ ...three.plates[0], seconds: 5146, grams: 19.02, layers: 160 }] };
  assert.equal(attachEstimates("scope", before, code, storage), null);
  const updated = replaceModel("scope", before, three, storage);
  assert.ok(updated);
  assert.equal(updated.digest, seven.digest);
  assert.equal(updated.modelDigest, three.digest);
  assert.equal(updated.printer, three.printer);
  assert.equal(updated.plates[0].grams, null);
  assert.equal(updated.slicedDigest, undefined);
  assert.equal(attachEstimates("scope", updated, oldCode, storage), null);
  assert.ok(attachEstimates("scope", updated, code, storage));
  const reopened = withEstimates("scope", updated, storage);
  assert.equal(reopened.slicedDigest, code.digest);
  assert.equal(reopened.plates[0].parts, 3);
  const choice = printerChoice([{ id: "p1", name: "First", model: "P1S" }, { id: "p3", name: "Next", model: "P3C" }],
    { preferred: preferredPrinter(key, storage), profile: reopened.printer, active: [] });
  assert.equal(choice.selected?.id, "p3");
  assert.equal(choice.mismatch, false);
  const journal = readJournal(key, [1], storage);
  assert.deepEqual(journal[1], [failure]);
  const plan = productionTargets(reopened.plates, journal, null, singleSet);
  assert.deepEqual([plan.jobs, plan.outstanding, plan.grams, plan.seconds], [0, 1, 19.02, 5146]);
  const history = projectHistory(plan);
  assert.deepEqual(history.prints.map(p => p.run), [failure.run]);
  assert.equal(history.grams, 99.579);
});

test("a failed link never permits dropping plates or rewriting completed, partial or rejected production", () => {
  const storage = memory();
  const key = planKey("scope", seven.digest)!;
  for (const event of [done, linked("ok"), { ...done, defect: "other" as const }, { ...done, stage: "partial" as const }]) {
    assert.ok(saveChanges(key, 1, [event, failure], storage));
    assert.equal(replaceModel("scope", seven, three, storage), null);
  }
  assert.ok(saveChanges(key, 1, [failure], storage));
  const moved = { ...three.plates[0], index: 2 };
  assert.equal(replaceModel("scope", seven, { ...three, plates: [moved] }, storage), null);
  assert.equal(replaceModel("scope", { ...seven, plates: [...seven.plates, moved] }, three, storage), null);
  assert.ok(startRound(key, 0, storage));
  assert.equal(replaceModel("scope", seven, { ...three, plates: [moved] }, storage), null);
  assert.ok(replaceModel("scope", seven, three, storage));
  assert.deepEqual(readJournal(key, [1], storage)[1], [failure]);
});

test("an identical layout on a different machine starts a new run only after the target is met", () => {
  const storage = memory();
  const key = planKey("scope", seven.digest)!;
  const switched = { ...seven, digest: three.digest, printer: three.printer };
  assert.ok(saveChanges(key, 1, [linked("ok")], storage));
  assert.equal(modelRevision("scope", seven, switched, storage), "newRun");
  assert.equal(replaceModel("scope", seven, switched, storage), null);
  assert.ok(saveTargets(key, { sets: 2, perSet: {} }, storage));
  assert.equal(modelRevision("scope", seven, switched, storage), "ready");
  assert.ok(saveChanges(key, 1, [linked("ok"), linked("ok2")], storage));
  assert.equal(modelRevision("scope", seven, switched, storage), "newRun");
  assert.ok(startRound(key, 0, storage, seven));
  assert.equal(modelRevision("scope", seven, switched, storage), "ready");
});

test("a successful P1S run keeps its own plan when reprinted with a new P3C layout and slice", () => {
  const storage = memory();
  const key = planKey("scope", seven.digest)!;
  const first = attachEstimates("scope", seven, { ...sliced,
    plates: [{ ...sliced.plates[0], parts: 7, grams: 104.82, layers: 180 }] }, storage)!;
  const success: Change = { ...done, run: { ...failure.run!, failed: false, id: "success", grams: 104 } };
  assert.ok(saveChanges(key, 1, [failure, success], storage));
  assert.ok(savePrinter(key, "p1", storage));
  assert.equal(replaceModel("scope", first, three, storage), null);
  assert.ok(startRound(key, 0, storage, first));
  const secondKey = journalKey(key, 1)!;
  assert.ok(savePrinter(secondKey, "p3", storage));
  const newer = replaceModel("scope", first, three, storage);
  assert.ok(newer);
  assert.equal(newer.slicedDigest, undefined);
  assert.ok(attachEstimates("scope", newer, { ...sliced, digest: "9".repeat(64), printer: three.printer,
    plates: [{ ...three.plates[0], grams: 19.02, seconds: 5146, layers: 160 }] }, storage));
  const reopened = withEstimates("scope", newer, storage);
  assert.equal(reopened.printer, three.printer);
  assert.equal(reopened.plates[0].grams, 19.02);
  assert.equal(preferredPrinter(key, storage), "p1");
  assert.equal(preferredPrinter(secondKey, storage), "p3");
  assert.deepEqual(previousRunIds(key, [1], 1, storage), new Set(["success", "failed-job"]));
  assert.deepEqual(readJournal(secondKey, [1], storage)[1], []);
  const goal = closedRounds(key, storage)[0].goal;
  const saved = roundPlan(reopened, key, 0, goal, storage);
  assert.equal(saved.project.printer, seven.printer);
  assert.equal(saved.project.plates[0].parts, 7);
  assert.equal(saved.project.plates[0].layers, 180);
  assert.equal(saved.targetGrams, 104.82);
  const report = productionReport(projectHistory(saved), saved.project.plates, saved.readySets);
  assert.equal(report.total.grams, 104 + 99.579);
  assert.equal(report.total.plannedGrams, 104.82);
  assert.equal(report.total.plannedSeconds, 8513);
  assert.equal(report.total.costs.get("NOK"), 48);
  assert.equal(report.total.completed, 1);
  assert.ok(saveChanges(secondKey, 1, [done], storage));
  assert.equal(replaceModel("scope", reopened, seven, storage), null);
  assert.ok(startRound(key, 1, storage, reopened));
  const again = replaceModel("scope", reopened, seven, storage);
  assert.ok(again);
  assert.equal(roundPlan(again, key, 1, goal, storage).targetGrams, 19.02);
  assert.equal(roundPlan(again, key, 0, goal, storage).targetGrams, 104.82);
});
