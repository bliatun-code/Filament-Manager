import assert from "node:assert/strict";
import test from "node:test";
import { projectMaterials, type MaterialStock } from "./project_materials";
import { projectMaterialType } from "./project_filament";
import { productionTargets, singleSet } from "./inventory_plate_targets";
import type { ProjectPreview } from "./tauri_project_client";

const red = "#C12E1F";
const material = { color: red, material: "PLA", grams: 20, id: 1 };
const plate = { index: 1, materials: [material], grams: 20, seconds: 600, name: null, image: null };
const slot = { printerId: "P", slotId: "A1", liveLoaded: true, liveMqttConnected: true, liveExactMatch: true,
  livePrinterLastSeenAt: new Date().toISOString(), liveMatchedInventorySpoolId: "one" };
const roll = { id: "one", material: "pla", remainingGrams: 30 };
const stock: MaterialStock = { colors: new Map([[red, { rolls: [roll] }]]), assigned: new Map([["one", slot]]),
  printerId: "P", reservations: new Map() };
function check(overrides: Partial<MaterialStock> = {}, input: ProjectPreview["plates"][number] = plate) {
  const plan = productionTargets([input], {}, null, singleSet);
  return projectMaterials([input], plan, { ...stock, ...overrides }).byPlate.get(1)!;
}

test("white PLA and PLA-S use separate RFID rolls, regardless of palette position", () => {
  const white = "#FFFFFF";
  const basic = { ...roll, id: "basic", remainingGrams: 134 };
  const support = { id: "support", material: "Support for PLA", remainingGrams: 231 };
  const input = { ...plate, grams: 10.74, materials: [
    { id: 1, material: "PLA", color: white, grams: 10.02 },
    { id: 5, material: "PLA-S", color: white, grams: 0.72 },
  ] };
  const loaded = { ...slot, slotId: "A4", liveMatchedInventorySpoolId: support.id,
    liveFilamentType: "PLA-S", liveTrayInfoIdx: "GFS02", liveColorHex: white };
  const assess = (product: typeof support, changes: Partial<typeof loaded> = {}, reserved = 0) => {
    const assigned = new Map([
      [support.id, { ...loaded, ...changes }],
      [basic.id, { ...slot, liveFilamentType: "PLA", liveTrayInfoIdx: "GFA00", liveMatchedInventorySpoolId: basic.id, liveColorHex: white }],
    ]);
    const plan = productionTargets([input], {}, null, singleSet);
    return projectMaterials([input], plan, { ...stock, assigned, colors: new Map([[white, { rolls: [product, basic] }]]),
      reservations: new Map([[support.id, reserved]]) });
  };
  for (const material of ["Support for PLA", "Bambu Support for PLA (New Version)", "Sup.PLA", "PLA-S"]) {
    const result = assess({ ...support, material });
    assert.equal(result.byPlate.get(1)?.state, "ready");
    assert.deepEqual(result.totals.map(line => [line.amount, line.choice?.slot?.slotId, line.shortage]),
      [[1002, "A1", 0], [72, "A4", 0]]);
  }
  for (const material of ["PLA", "PLA-Silk", "Support for PLA/PETG", "PVA"]) {
    assert.equal(assess({ ...support, material }).totals[1].shortage, 72);
  }
  assert.equal(assess(support, {}, 230.5).totals[1].shortage, 22);
  for (const change of [{ liveColorHex: "#FF0000" }, { liveExactMatch: false }, { liveMqttConnected: false },
    { liveFilamentType: "PLA", liveTrayInfoIdx: "GFA00" }, { liveTrayInfoIdx: "GFS05" }]) {
    assert.equal(assess(support, change).byPlate.get(1)?.state, "review");
  }
});

test("a generic PLA field needs explicit support evidence and conflicting presets cannot identify a roll", () => {
  assert.equal(projectMaterialType({ material: "PLA", filamentName: "Bambu Support for PLA" }), "PLA-S");
  assert.equal(projectMaterialType({ material: "PLA", profileId: "GFS02" }), "PLA-S");
  assert.equal(projectMaterialType({ material: "PLA", filamentName: "PLA-Silk" }), "PLA");
  assert.equal(projectMaterialType({ material: "PLA-S", profileId: "GFA00" }), "");
  assert.equal(projectMaterialType({ material: "PLA-S", filamentName: "Support for PLA/PETG" }), "");
  assert.notEqual(projectMaterialType({ material: "PLA", profileId: "GFS05" }), "PLA-S");
  assert.notEqual(projectMaterialType({ material: "PETG", filamentName: "Support for PLA" }), "PLA-S");
});

test("ready requires enough free filament and fresh exact identity on the selected printer", () => {
  assert.equal(check().state, "ready");
  assert.equal(check({ printerId: "other" }).state, "load");
  assert.equal(check({ assigned: new Map() }).state, "load");
  assert.equal(check({ printerId: undefined }).state, "review");
  for (const change of [{liveLoaded:false}, {liveMqttConnected:false}, {liveExactMatch:false},
    {liveMatchedInventorySpoolId:"two"}, {livePrinterLastSeenAt:"2000-01-01T00:00:00Z"},
    {liveColorHex:"000000FF"}, {liveFilamentType:"PETG"}]) {
    assert.equal(check({ assigned: new Map([["one", { ...slot, ...change }]]) }).state, "review");
  }
  assert.equal(check({ reservations: new Map([["one",10]]) }).state, "ready");
  const short = check({ reservations: new Map([["one",10.01]]) });
  assert.equal(short.state, "missing");
  assert.equal(short.lines[0].shortage, 1);
});

test("missing estimates, unmatched materials and multiple small rolls cannot imply readiness", () => {
  assert.equal(check({}, { ...plate, grams: null, materials: [{ ...material, grams: null }] }).state, "review");
  assert.equal(check({}, { ...plate, materials: [] }).state, "review");
  assert.equal(check({}, { ...plate, materials: [{ ...material, material: "PETG" }] }).state, "missing");
  assert.equal(check({ colors: new Map() }).state, "missing");
  assert.equal(check({ colors: new Map([[red, { rolls: [{ ...roll, remainingGrams: null }] }]]) }).state, "review");
  const small = { ...roll, remainingGrams: 11 };
  assert.equal(check({ colors: new Map([[red, { rolls: [small, { ...small, id: "two" }] }]]) }).state, "review");
  const multi = check({}, { ...plate, materials: [material, { ...material, id: 2 }] });
  assert.equal(multi.lines.length, 1);
  assert.equal(multi.lines[0].shortage, 1000);
  assert.equal(check({}, { ...plate, materials: [material, { ...material, id: 2, color: "#000000" }] }).state, "missing");
});

test("each next copy and total demand use different quantities, excluding completed and current jobs", () => {
  const plates = [plate, { ...plate, index: 2 }];
  const plan = productionTargets(plates, {}, null, singleSet);
  const result = projectMaterials(plates, plan, stock);
  assert.deepEqual([...result.byPlate.values()].map(row => row.state), ["ready","ready"]);
  assert.equal(result.totals[0].shortage, 1000);
  const live = productionTargets(plates, {1:[{ stage:"completed", at:1 }]}, 2, { sets:1, perSet:{2:3} });
  const pending = projectMaterials(plates, live, stock);
  assert.equal(pending.byPlate.has(1), false);
  assert.equal(pending.byPlate.get(2)?.state, "review");
  assert.equal(pending.totals[0].amount, 4000);
  assert.equal(pending.totals[0].shortage, 1000);
});

test("waiting for the current print must be the only obstacle, including shared copies and reservations", () => {
  const plates = [plate, { ...plate, index: 2 }, { ...plate, index: 3 }];
  const plan = productionTargets(plates, {}, 1, singleSet);
  const colors = new Map([[red, { rolls: [{ ...roll, remainingGrams: 60 }] }]]);
  const state = (changes: Partial<MaterialStock> = {}) => projectMaterials(plates, plan, { ...stock, colors, ...changes }).byPlate.get(2)?.state;
  assert.equal(state(), "inUse");
  assert.equal(state({ reservations: new Map([["one", 0.01]]) }), "review");
  assert.equal(state({ colors: new Map() }), "missing");
  assert.equal(state({ assigned: new Map() }), "review");
  for (const change of [{ liveLoaded: false }, { liveExactMatch: false }, { liveMqttConnected: false },
    { liveMatchedInventorySpoolId: "other" }, { livePrinterLastSeenAt: "2000-01-01T00:00:00Z" }]) {
    assert.equal(state({ assigned: new Map([["one", { ...slot, ...change }]]) }), "review");
  }
  const unsliced = { ...plate, grams: null, materials: [{ ...material, grams: null }] };
  for (const index of [1, 2]) {
    const unknown = plates.map(p => p.index === index ? { ...unsliced, index } : p);
    assert.equal(projectMaterials(unknown, plan, { ...stock, colors }).byPlate.get(2)?.state, "review");
  }
  const repeat = productionTargets([plate], {}, 1, { sets: 3, perSet: {} });
  const supply = projectMaterials([plate], repeat, { ...stock, colors });
  assert.equal(supply.byPlate.get(1)?.state, "inUse");
  assert.equal(supply.totals[0].amount, 4000);
});

test("a passive wait requires the other colors to cover all upcoming copies too", () => {
  const blue = "#0000FF";
  const materials = [material, { ...material, id: 2, color: blue }];
  const plates = [plate, ...[2, 3].map(index => ({ ...plate, index, materials, grams: 40 }))];
  const plan = productionTargets(plates, {}, 1, singleSet);
  const state = (remainingGrams: number, loaded = true) => {
    const colors = new Map([
      [red, { rolls: [{ ...roll, remainingGrams: 60 }] }],
      [blue, { rolls: [{ ...roll, id: "two", remainingGrams }] }],
    ]);
    const assigned = new Map(stock.assigned);
    if (loaded) assigned.set("two", { ...slot, slotId: "A2", liveMatchedInventorySpoolId: "two" });
    return projectMaterials(plates, plan, { ...stock, colors, assigned }).byPlate.get(2)?.state;
  };
  assert.equal(state(40), "inUse");
  assert.equal(state(40, false), "review");
  assert.equal(state(39.99), "review");
  assert.equal(state(19.99), "missing");
});

test("white PLA follows the selected printer's exact roll even when the model lacks sliced grams", () => {
  const white = "#FFFFFF";
  const jade = { ...roll, id: "basic", remainingGrams: 330 };
  const tough = { ...roll, id: "tough", remainingGrams: 410 };
  const whitePlate = { ...plate, grams: null, materials: [{ ...material, grams: null, color: white }] };
  const ams = { ...slot, liveColorHex: white, liveFilamentType: "PLA", liveMatchedInventorySpoolId: jade.id };
  for (const rolls of [[tough, jade], [jade, tough]]) {
    const colors = new Map([[white, { rolls }]]);
    const line = (change: Partial<typeof ams>) => check({
      colors, assigned: new Map([[jade.id, { ...ams, ...change }]]),
    }, whitePlate).lines[0];
    assert.equal(line({}).choice?.id, jade.id);
    assert.equal(line({}).choice?.state, "ready");
    assert.equal(line({}).state, "review");
    assert.equal(line({}).available, 74000);
    const stale = line({ livePrinterLastSeenAt: "2000-01-01T00:00:00Z" });
    assert.equal(stale.choice?.id, jade.id);
    assert.equal(stale.choice?.state, "review");
    for (const change of [{ liveMatchedInventorySpoolId: "different" }, { liveExactMatch: false },
      { liveColorHex: "#000000" }, { liveLoaded: false }, { liveFilamentType: "PETG" }]) {
      assert.equal(line(change).choice, undefined);
    }
  }
});
