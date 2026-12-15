import assert from "node:assert/strict";
import test from "node:test";
import { projectSchedule, readTiming, saveTiming, type ProjectQueue } from "./project_schedule";

const at = (text: string) => new Date(text).getTime();
const quiet = { from: "22:00", to: "06:00" };
const plate = (index: number, seconds: number | null) => ({ index, name: null, image: null, materials: [], grams: null, seconds });
const plates = [plate(3, 1231), plate(4, 921)];
const roll = (id: string, offset = 0, copies = 1, loaded = false) => ({ id, offset, copies, loaded, color: "#123456" });
const order: ProjectQueue = { next: 4, jobs: [
  { index: 4, count: 1, rolls: [roll("tan",0,1,true)] },
  { index: 3, count: 1, rolls: [roll("black")] },
], held: [{ index: 1, count: 5, reason: "waiting" }] };

test("queue follows selected order from live finish with one gap per swap, no delay after the final copy", () => {
  const result = projectSchedule(order, plates, at("2026-12-13T21:38"), 5, true, null)!;
  assert.equal(result.total, 2);
  assert.deepEqual(result.entries.map(e => e.index), [4,3]);
  assert.equal(result.entries[0].start, at("2026-12-13T21:43"));
  assert.equal(result.entries[1].change, at("2026-12-13T21:58:21"));
  assert.equal(result.finish, at("2026-12-13T22:23:52"));
  assert.deepEqual(result.entries.map(e => e.loads.map(r => r.id)), [[],["black"]]);
});

test("overnight window postpones manual work including a gap crossing 22:00, never interrupts a print", () => {
  const result = projectSchedule(order, plates, at("2026-12-13T21:38"), 5, true, quiet)!;
  assert.equal(result.entries[1].change, at("2026-12-14T06:00"));
  assert.equal(result.finish, at("2026-12-14T06:25:31"));
  const idle = projectSchedule(order, plates, at("2026-12-13T21:55"), 5, false, quiet)!;
  assert.equal(idle.entries[0].start, at("2026-12-13T21:55"));
  assert.equal(idle.entries[0].end, at("2026-12-13T22:10:21"));
  assert.ok(idle.entries[1].deferred);
  const away = projectSchedule(order, plates, at("2026-12-13T10:00"), 0, false, { from:"09:00", to:"15:30" })!;
  assert.equal(away.entries[0].start, at("2026-12-13T15:30"));
});

test("copies share spools until a replacement is needed, including multicolor jobs", () => {
  const copies = { ...order, jobs: [{index:4,count:3,rolls:[roll("a",0,2),roll("b",2),roll("c",0,3)]},
    {index:3,count:1,rolls:[roll("c")]}] };
  const result = projectSchedule(copies, plates, at("2026-12-13T10:00"), 1, false, null)!;
  assert.deepEqual(result.entries.map(e => e.loads.map(r => r.id)), [["a","c"],[],["b"],[]]);
  assert.deepEqual(result.entries.map(e => e.swap), [false,true,true,true]);
});

test("invalid inputs, missing times and huge quantities do not create misleading finishes or huge lists", () => {
  const base = at("2026-12-13T10:00");
  assert.equal(projectSchedule(order, plates, base, -1, true, null), null);
  assert.equal(projectSchedule(order, plates, base, 960, true, quiet), null);
  assert.equal(projectSchedule(order, plates, base, 0, false, {from:"08:00",to:"08:00"}), null);
  const missing = projectSchedule(order, [plate(4,60),plate(3,null)], base, 0, false, null)!;
  assert.equal(missing.missing, 3);
  assert.equal(missing.finish, null);
  assert.equal(missing.entries.length, 1);
  const huge = { ...order, jobs: [{index:4,count:9999 * 9999,rolls:[]}] };
  const result = projectSchedule(huge, plates, base, 1, false, null)!;
  assert.equal(result.entries.length, 12);
  assert.equal(result.finish, base + 9999 * 9999 * 981000 - 60000);
});

test("local quiet hours cover both Oslo clock changes", () => {
  const prev = process.env.TZ;
  try {
    process.env.TZ = "Europe/Oslo";
    for (const day of ["2026-03-29","2026-10-25"]) {
      const result = projectSchedule(order, plates, at(day+"T01:30"), 5, true, quiet)!;
      assert.equal(result.entries[0].change, at(day+"T06:00"));
    }
  } finally {
    if (prev == null) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

test("recurring settings stay local to the project and cannot be overwritten by incomplete edits", () => {
  const data = new Map<string, string>();
  const storage = { getItem:(key:string) => data.get(key) ?? null, setItem:(key:string,value:string) => { data.set(key,value); } };
  const prefs = { ...quiet, gap:"8", avoid:true };
  assert.equal(saveTiming("one", prefs, storage), true);
  assert.equal(saveTiming("one", { ...prefs, from:"" }, storage), null);
  assert.deepEqual(readTiming("one", storage), prefs);
  assert.equal(readTiming("two", storage).avoid, false);
});
