import assert from "node:assert/strict";
import test from "node:test";
import { productionTargets, readTargets, saveTargets, singleSet } from "./inventory_plate_targets";
import { type Change, type Journal, recordPrint } from "./inventory_plate_plan";

const plates = [39.65, 33.02, 4.96, 2.32].map((grams, i) => ({
  index: i + 1, name: null, image: null, grams, seconds: [8513, 7314, 1231, 921][i], materials: [],
}));
const copies = (count: number): Change[] => Array.from({ length: count }, (_, at) => ({ stage: "completed", copy: true, at }));
const goal = { sets: 10, perSet: {} };
const journal = { 1: copies(10), 2: copies(8), 3: copies(6), 4: copies(6) };

test("the initial production estimate includes the active plate and follows the copy target", () => {
  const plate = { ...plates[0], grams: 21.57 };
  const active = productionTargets([plate], {}, 1, singleSet);
  assert.equal(active.targetGrams, 21.57);
  assert.equal(active.grams, 0);
  const three = productionTargets([plate], {}, 1, { sets: 1, perSet: { 1: 3 } });
  assert.equal(three.targetGrams?.toFixed(2), "64.71");
  assert.equal(three.grams?.toFixed(2), "43.14");
  const unknown = productionTargets([{ ...plate, grams: null }, plates[1]], {}, 1, singleSet);
  assert.equal(unknown.targetGrams, null);
  assert.equal(unknown.grams, 33.02);
});

test("complete sets use the limiting plate and current work is not counted as a success", () => {
  const plan = productionTargets(plates, journal, 2, goal);
  assert.equal(plan.readySets, 6);
  assert.equal(plan.jobs, 30);
  assert.equal(plan.outstanding, 10);
  assert.equal(plan.future, 9);
  assert.equal(plan.grams?.toFixed(2), "62.14");
  assert.equal(plan.seconds, 15922);
  assert.equal(plan.next, 3);
  assert.deepEqual(plan.remaining, [2, 3, 4]);
  const offline = productionTargets(plates, journal, null, goal);
  assert.equal(offline.grams?.toFixed(2), "95.16");
  assert.equal(offline.future, 10);
});

test("multiple runs per set, surplus and changed goals keep the real counts", () => {
  const plan = productionTargets(plates, journal, 1, { sets: 6, perSet: { 3: 2 } });
  assert.equal(plan.readySets, 3);
  assert.equal(plan.rows.get(3)?.target, 12);
  assert.equal(plan.next, 3);
  assert.equal(plan.future, 6);
  assert.equal(plan.rows.get(1)?.count, 10);
  assert.equal(plan.rows.get(1)?.missing, 0);
  const done = productionTargets(plates, journal, null, { sets: 6, perSet: {} });
  assert.equal(done.next, undefined);
  assert.equal(done.future, 0);
  assert.equal(done.grams, 0);
});

test("waiting and partial runs are outstanding but skipped for next plate, including repeated active plate", () => {
  const events: Journal = { ...journal, 3: [...journal[3], { stage: "waiting", at: 21 }],
    4: [...journal[4], { stage: "partial", at: 23 }] };
  const plan = productionTargets(plates, events, 2, goal);
  assert.equal(plan.next, 2);
  assert.equal(plan.outstanding, 10);
  events[2] = recordPrint(events[2], { stage: "completed", at: 29 }, true);
  assert.equal(productionTargets(plates, events, 2, goal).next, undefined);
});

test("missing estimates never produce a partial total, but finished plates need no estimate", () => {
  const mixed = [{ ...plates[0], grams: null }, { ...plates[1], seconds: null }];
  assert.equal(productionTargets(mixed, {}, null, singleSet).grams, null);
  assert.equal(productionTargets(mixed, { 1: copies(1) }, null, singleSet).grams, 33.02);
  assert.equal(productionTargets(mixed, { 1: copies(1) }, null, singleSet).seconds, null);
  assert.equal(productionTargets(mixed, {}, 1, singleSet).grams, 33.02);
  assert.equal(productionTargets([], {}, null, goal).readySets, 0);
});

test("targets are scoped to one file and reject invalid values or unavailable storage", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) };
  const target = { sets: 10, perSet: { 7: 2 } };
  assert.equal(saveTargets("A", target, storage), true);
  for (const bad of [0, -1, 1.5, NaN, Infinity, 10000]) {
    assert.equal(saveTargets("A", { sets: bad, perSet: {} }, storage), false);
    assert.equal(saveTargets("A", { sets: 1, perSet: { 7: bad } }, storage), false);
  }
  assert.deepEqual(readTargets("A", storage), target);
  assert.deepEqual(readTargets("B", storage), singleSet);
  assert.equal(saveTargets(null, target, storage), false);
  assert.equal(saveTargets("A", target, { ...storage, setItem: () => { throw Error("quota"); } }), false);
});
