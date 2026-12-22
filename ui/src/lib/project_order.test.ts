import assert from "node:assert/strict";
import test from "node:test";
import { productionTargets, singleSet } from "./inventory_plate_targets";
import { projectMaterials, type MaterialStock } from "./project_materials";
import { plateOrder, readOrder, saveOrder } from "./project_order";

const red = "#A10000";
const black = "#000000";
const white = "#FFFFFF";
const stock: MaterialStock = {
  colors: new Map([red, black, white].map(color => [color, { rolls: [{ id: color, material: "PLA", remainingGrams: 50 }] }])),
  printerId: "A",
  assigned: new Map([[black, { printerId: "A", slotId: "AMS-2", liveExactMatch: true, liveLoaded: true,
    liveMqttConnected: true, livePrinterLastSeenAt: new Date().toISOString(), liveMatchedInventorySpoolId: black }]]),
  reservations: new Map(),
};
function plate(index: number, ...colors: string[]) {
  return { index, image: null, name: null, seconds: 100, grams: 20 * colors.length,
    materials: colors.map((color, id) => ({ id, color, material: "PLA", grams: 20 })) };
}

test("loaded rolls precede lower numbered plates and repeated material stays together", () => {
  const plates = [plate(1, red), plate(2, white), plate(3, red), plate(4, black)];
  const plan = productionTargets(plates, {}, null, singleSet);
  const supply = projectMaterials(plates, plan, stock);
  assert.deepEqual(plateOrder(plan, supply, []).jobs.map(j => j.index), [4,1,3,2]);
  assert.deepEqual(plateOrder(plan, supply, [2,4,3,1]).jobs.map(j => j.index), [2,4,3,1]);
});

test("competing jobs can be reprioritized and a blocked color does not consume another roll", () => {
  const plates = [plate(1, red), plate(2, red, black), plate(3, black)];
  const plan = productionTargets(plates, {}, null, {sets: 1, perSet: {1: 2, 3: 2}});
  const supply = projectMaterials(plates, plan, stock);
  const order = plateOrder(plan, supply, [1,2,3]);
  assert.deepEqual(order.jobs.map(j => j.count), [2,0,2]);
  assert.deepEqual(order.held, [{index: 2, count: 1, reason: "review"}]);
  assert.deepEqual(plateOrder(plan, supply, [2,1,3]).jobs.map(j => j.count), [1,1,1]);
});

test("manual waits, partial, active, finished, unavailable and unknown jobs stay outside the proposal", () => {
  const plates = [plate(1, red), plate(2, white), plate(3, black), plate(4, red), plate(5), plate(6, "#223344")];
  const plan = productionTargets(plates, { 1: [{stage:"waiting",at:1}], 2: [{stage:"partial",at:2}],
    4: [{stage:"completed",at:3}] }, 3, singleSet);
  const order = plateOrder(plan, projectMaterials(plates, plan, stock), [3,2,1]);
  assert.equal(order.next, undefined);
  assert.deepEqual(order.held.map(row => row.reason), ["waiting", "partial", "review", "missing"]);
});

test("a shared roll blocks scheduling only until completion, with explicit decisions kept separate", () => {
  const plates = [plate(1, black), plate(2, black), plate(3, red)];
  const order = (finished: boolean) => {
    const plan = productionTargets(plates, finished ? { 1: [{ stage: "completed", at: 1 }] } : {}, finished ? null : 1, singleSet);
    return plateOrder(plan, projectMaterials(plates, plan, stock), []);
  };
  assert.deepEqual(order(false).held, [{ index: 2, count: 1, reason: "inUse" }]);
  assert.equal(order(false).next, 3);
  assert.equal(order(true).next, 2);
  assert.deepEqual(order(true).held, []);
  const manual = productionTargets(plates, { 2: [{ stage: "waiting", at: 1 }] }, 1, singleSet);
  assert.deepEqual(plateOrder(manual, projectMaterials(plates, manual, stock), []).held,
    [{ index: 2, count: 1, reason: "waiting" }]);
});

test("large production goals use whole copies on each roll after reservations", () => {
  const plates = [plate(1, red)];
  const plan = productionTargets(plates, {}, null, { sets: 9999, perSet: {1: 9999} });
  const colors = new Map([[red, {rolls: [red, "other"].map(id => ({ id, remainingGrams: 50, material:"PLA" }))}]]);
  const supply = projectMaterials(plates, plan, { ...stock, colors, reservations: new Map([[red, 11]]) });
  const order = plateOrder(plan, supply, []);
  assert.equal(order.jobs[0].count, 3);
  assert.equal(order.held[0].count, 9999 * 9999 - 3);
});

test("local order is scoped, validated and resettable", () => {
  const data = new Map<string,string>();
  const storage = {getItem:(k:string) => data.get(k) ?? null, setItem:(k:string,v:string) => { data.set(k,v); }};
  assert.ok(saveOrder("scope:A", [4,2], storage));
  assert.equal(saveOrder("scope:A", [1,1], storage), false);
  assert.deepEqual(readOrder("scope:A", storage), [4,2]);
  assert.deepEqual(readOrder("scope:B", storage), []);
  assert.ok(saveOrder("scope:A", [], storage));
  assert.deepEqual(readOrder("scope:A", storage), []);
});
