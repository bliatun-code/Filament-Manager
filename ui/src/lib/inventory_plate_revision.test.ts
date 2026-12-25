import assert from "node:assert/strict";
import test from "node:test";
import { planKey, printCount, readJournal, recordPrint, saveChanges, type Change } from "./inventory_plate_plan";
import { startRound } from "./project_rounds";
import { inspectProject } from "./tauri_project_client";
import { alternativePlate, attachEstimates, replaceModel, previousPlates, rememberPlate, withEstimates } from "./inventory_plate_revision";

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
  assert.ok(startRound(key, 0, storage));
  const sourcePlate = { ...before.plates[0], grams: 112, seconds: 22000, layers: 312,
    revision: "3".repeat(64), exportKey: "4".repeat(64) };
  const after = { ...sliced, digest: "9".repeat(64), printer: "Bambu Lab P1S 0.4 nozzle", plates: [sourcePlate] };
  const original = readJournal(key, [1], storage);
  const refreshed = attachEstimates("scope", before, after, storage)!;
  assert.equal(refreshed?.printer, after.printer);
  assert.equal(refreshed.slicedDigest, after.digest);
  assert.equal(refreshed.digest, before.digest);
  assert.equal(refreshed.plates[0].exportKey, before.plates[0].exportKey);
  assert.equal(refreshed.plates[0].grams, 112);
  assert.equal(refreshed.plates[0].layers, 312);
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
