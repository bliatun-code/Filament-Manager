import assert from "node:assert/strict";
import test from "node:test";
import { compareProjectRuns, planKey, plateProgress, projectAttempts, readJournal, saveChanges, type Change, type Journal } from "./inventory_plate_plan";
import { paletteStorageKey } from "./inventory_palette_library";

test("deferred and partial plates remain outstanding, reprints do not double count", () => {
  const indices = [1,2,3,4,5,6,7,8,9];
  const done = { stage: "completed", at: 100 } as const;
  const journal: Journal = { 1: [done, done], 7: [{ stage: "waiting", at: 200 }], 9: [{ stage: "partial", at: 300 }] };
  const progress = plateProgress(indices, journal, 6);
  assert.equal(progress.next, 8);
  assert.deepEqual(progress.remaining, [2,3,4,5,6,7,8,9]);
  assert.equal(plateProgress([1,2,3], { 1: [done] }, 2).next, 3);
  assert.equal(plateProgress([1], { 1: [done] }, null).next, undefined);
});

test("file revision, host, library and generation isolate local plate history", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
  const scope = (library = "a", host = "x", generation = 2, digest = "a") =>
    planKey(paletteStorageKey(library, true, host, generation), digest.repeat(64));
  const value: Change[] = [{ stage: "completed", at: 10, run: { id: "old", printer: "P", grams: 10, finished: "2026-12-01T00:00:00Z" } },
    { stage: "planned", at: 20 }];
  assert.equal(saveChanges(scope(), 7, value, storage), true);
  assert.deepEqual(readJournal(scope(), [7], storage)[7], value);
  for (const other of [scope("b"), scope("a","y"), scope("a","x",3), scope("a","x",2,"f")]) {
    assert.deepEqual(readJournal(other, [7], storage)[7], []);
  }
  assert.equal(saveChanges(null, 7, value, storage), false);
  assert.equal(saveChanges(scope(), 7, value, { ...storage, setItem: () => { throw Error("quota"); } }), false);
});

test("history distinguishes failed attempts, conflicts, duplicate sessions and reprints", () => {
  const project = { filename: "Model.3mf", printer: null, plates: [{ index: 3, materials: [], grams: 8.22, image: null, seconds: null, name: null }] };
  const run = { id: "a", name: "Model_plate_3", file: "Model_plate_3.3mf", plate: 3, grams: 8.22, success: true, finished: "2026-12-01T00:00:00Z" };
  const attempts = projectAttempts(project, [run, run, { ...run, id:"b", plate: null, success:false, grams:1.1 },
    { ...run, id:"c", file:"Model_plate_4.3mf" }, { ...run, id:"d", planned_grams:11.39 },
    { ...run, id:"e", name:"Model(2)_plate_3" }, { ...run, id:"f" }]);
  assert.deepEqual(attempts.get(3)?.map(item => [item.id,item.success]), [["a",true],["b",false],["f",true]]);
});

test("only a successful, unambiguous plate with two different sliced estimates warrants manual review", () => {
  const plate = { index: 1, materials: [], grams: 21.57, image: null, seconds: null, name: "Roll clip" };
  const project = { filename: "Paper.3mf", printer: null, plates: [plate] };
  const run = { id: "job", name: "Paper_Roll clip", file: "Paper_Roll clip.gcode.3mf", plate: 1,
    grams: 18.9, planned_grams: 32.2, success: true, finished: "2026-12-01T00:00:00Z" };
  const { attempts, differences } = compareProjectRuns(project, [run, run]);
  assert.equal(attempts.size, 0);
  assert.deepEqual(differences.map(({ index, planned, reported, run }) => [index, planned, reported, run.id]),
    [[1, 21.57, 32.2, "job"]]);
  for (const change of [{ success: false }, { plate: 2 }, { name: "Paper_Clasp" }, { file: "Other.3mf" },
    { finished: "invalid" }, { grams: -1 }, { planned_grams: NaN }, { planned_grams: 0 }]) {
    const result = compareProjectRuns(project, [{ ...run, ...change }]);
    assert.equal(result.differences.length + result.attempts.size, 0);
  }
  for (const planned_grams of [null, 21.57, 21.5701]) {
    const result = compareProjectRuns(project, [{ ...run, planned_grams }]);
    assert.equal(result.differences.length, 0);
    assert.equal(result.attempts.get(1)?.length, 1, "actual consumption is not a sliced estimate");
  }
  const duplicate = { ...project, plates: [plate, { ...plate, index: 2, grams: 32.2 }] };
  assert.deepEqual(compareProjectRuns(duplicate, [{ ...run, plate: null }]), { attempts: new Map(), differences: [] });
});

test("failed links preserve their stage and spool costs across local saves", () => {
  const data = new Map<string,string>();
  const storage = { getItem: (key:string) => data.get(key) ?? null, setItem: (key:string, v:string) => data.set(key,v) };
  const attempts: Change[] = [{ stage:"partial", at:100, run: { id:"failed", failed:true, finished:"2026-12-13T03:21:00Z",
    printer:"P1S", grams:2.4, cost:{ NOK:0.49 }, seconds:190, estimated:true } }];
  assert.equal(saveChanges("local", 2, attempts, storage), true);
  assert.deepEqual(readJournal("local", [2], storage)[2], attempts);
  for (const bad of [{seconds:-100}, {cost:{NOK:-4}}, {cost:{"invalid":3}}, {estimated:"yes"}, {failed:false}]) {
    const invalid = [{ ...attempts[0], run:{ ...attempts[0].run!, ...bad } }] as Change[];
    assert.equal(saveChanges("local", 2, invalid, storage), false);
  }
  assert.deepEqual(readJournal("local", [2], storage)[2], attempts);
});
