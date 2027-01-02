import assert from "node:assert/strict";
import test from "node:test";
import { changedColors, originalColors, STUDIO_VARIANT_LIMIT, studioAms, studioIdeas, studioLines, studioStock, studioVariants, variantFilename, type StudioPlate } from "./color_studio";
import { planRows } from "./inventory_ams_plan";
import { stockShades } from "./inventory_color_map";
import type { InventorySpool } from "./inventory_list_model";
import { previewEstimates } from "./inventory_plate_revision";

const red = "#CC0011", blue = "#124A99", white = "#FFFFFF";
function roll(id: string, hexColor: string, remainingGrams: number | null, material = "PLA"): InventorySpool {
  return { id, masterId: "m", material, vendor: "QA", filamentName: "Basic", colorName: "Test",
    ownershipType: "OWNED", status: "IN_STOCK", initialWeightGrams: 1000, remainingGrams, hexColor };
}
const base = { 1: red, 4: white };
const plate: StudioPlate = {
  index: 1, name: null, image: null, grams: 41.25, seconds: 20, parts: 1, exportKey: "a".repeat(64),
  materials: [{ id: 1, material: "PLA", color: red, grams: 20 }, { id: 4, material: "PLA", color: white, grams: 21.25 }],
};
const project = { digest: "b".repeat(64), filename: "Boat.3mf", printer: "A1", plates: [plate] };
const rolls = [roll("1", red, 33), roll("2", red, 35), roll("3", blue, 80), roll("4", white, null), roll("5", white, 200, "PETG")];
const stock = studioStock(rolls, new Map([["2", 16]]));

test("variants keep a stable, distinct printable filename when recolored and exported again", () => {
  const a = variantFilename("Båt+2 (ny).3MF", "a".repeat(64));
  assert.equal(a, "Båt 2 ny - CS-aaaaaaaaaaaa.3mf");
  assert.equal(variantFilename(a, "a".repeat(64)), a);
  assert.equal(variantFilename(a, "b".repeat(64)), "Båt 2 ny - CS-bbbbbbbbbbbb.3mf");
  assert.ok(Buffer.byteLength(variantFilename("𐐀".repeat(80) + ".3mf", "a".repeat(64))) <= 255);
  assert.throws(() => variantFilename(a, "bad"));
});

test("recolor by filament ID across plates without merging identical colors or editing the input", () => {
  const colors = originalColors({ ...project, plates: [plate, { ...plate, index: 2, materials: [
    { ...plate.materials[0], id: 9, color: red + "FF" },
  ] }] });
  assert.deepEqual(colors, { ...base, 9: red });
  assert.deepEqual(changedColors(colors, { ...colors, 1: white, 10: blue }), { 1: white });
  assert.deepEqual(originalColors(project), base);
});

test("available weight covers one physical roll after reservations, shared colors count once for AMS", () => {
  const lines = studioLines({ ...plate, materials: plate.materials.map(m => ({ ...m, color: red })) }, { ...base, 4: red }, stock);
  assert.deepEqual(lines.map(l => l.available), [33, 33]);
  assert.ok(lines.every(l => l.enough === false));
  assert.deepEqual(studioAms(lines, false), { keys: [red],
    plan: { slots: [red, null, null, null], rolls: { [red]: "1" }, grams: { [red]: "41.25" } } });
  assert.equal(studioLines(plate, base, stock)[1].enough, null);
  assert.equal(studioLines(plate, base, studioStock(rolls))[0].enough, null);
  assert.equal(studioLines(plate, base, stock)[0].roll?.id, "1");
});

test("AMS keeps the shown roll, drops all provisional grams and never substitutes a different material", () => {
  const petg = roll("other", blue, 300, "PETG");
  const rows = [...rolls, petg];
  const colors = { ...base, 4: blue };
  const supply = studioStock(rows, new Map([["2", 16]]));
  const handoff = studioAms(studioLines(plate, colors, supply), true)!;
  assert.deepEqual(handoff.plan.grams, {});
  assert.deepEqual(handoff.plan.rolls, { [red]: "1", [blue]: "3" });
  assert.equal(planRows(handoff.plan, stockShades(rows), "")[1]?.roll?.id, "3");
  assert.equal(planRows(handoff.plan, stockShades([petg]), "")[1]?.roll, undefined);
  const mixed = { ...plate, materials: [plate.materials[0], { ...plate.materials[1], material: "PETG" }] };
  assert.equal(studioAms(studioLines(mixed, { 1: blue, 4: blue }, supply), true), null);
  assert.equal(studioAms(studioLines(plate, base, stock), false), null);
  const empty = studioStock([roll("empty", blue, 0), petg, rolls[0]], new Map());
  assert.equal(studioAms(studioLines(plate, colors, empty), true), null);
  const reserved = studioStock(rows, new Map([["3", 80]]));
  assert.equal(studioAms(studioLines(plate, colors, reserved), true), null);
});

test("inspiration respects locks, materials and unknown requirements", () => {
  const ideas = studioIdeas(plate, base, new Set([1]), stock, true);
  assert.ok(ideas.length > 0);
  assert.ok(ideas.every(i => i.colors[1] === red && i.colors[4] === blue));
  const unsliced = { ...plate, grams: null, materials: plate.materials.map(m => ({ ...m, grams: null })) };
  assert.deepEqual(studioIdeas(unsliced, base, new Set(), stock, true), []);
  assert.ok(studioIdeas(unsliced, base, new Set(), stock, false).length > 0);
  assert.deepEqual(studioAms(studioLines(unsliced, base, studioStock([...rolls, roll("6", white, 30)], new Map())), false)?.plan.grams, {});
});

test("3MF studio estimates require matching G-code for the complete plate set and never persist changes", () => {
  const source = { ...project, digest: "c".repeat(64), filename: "Boat.gcode.3mf" };
  const model = { ...project, plates: [{ ...plate, grams: null, seconds: null }] };
  assert.equal(previewEstimates(model, source)?.plates[0].grams, 41.25);
  assert.equal(model.plates[0].grams, null);
  assert.equal(previewEstimates(model, { ...source, filename: "Boat.3mf" }), null);
  assert.equal(previewEstimates(model, { ...source, plates: [{ ...plate, exportKey: "d".repeat(64) }] }), null);
  assert.equal(previewEstimates(model, { ...source, plates: [plate, { ...plate, index: 2 }] }), null);
  const [one, two] = plate.materials;
  const withMaterials = (...materials: StudioPlate["materials"]) =>
    previewEstimates(model, { ...source, plates: [{ ...plate, materials }] });
  assert.ok(withMaterials(two, one));
  assert.equal(withMaterials(one), null);
  assert.equal(withMaterials(one, one), null);
  assert.equal(withMaterials(one, two, { ...one, id: 7, material: "Support for PLA" }), null);
  assert.equal(withMaterials(one, { ...two, color: blue }), null);
  assert.equal(withMaterials(one, { ...two, material: "PETG" }), null);
});

test("named variants are scoped by library generation and model digest, and revalidated on read", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const scope = 'filament-manager:palettes:["lib","host",1]';
  const variants = studioVariants(scope, project.digest, base, storage);
  assert.equal(variants.save([{ name: "A", colors: base }]), true);
  assert.equal(variants.save([{ name: "B", colors: { 1: red } }]), false);
  assert.equal(variants.read()[0].name, "A");
  const fill = (count: number) => Array.from({ length: count }, (_, i) => ({ name: "V" + i, colors: base }));
  assert.equal(variants.save(fill(STUDIO_VARIANT_LIMIT + 1)), false);
  assert.equal(variants.read().length, 1);
  assert.equal(variants.save(fill(STUDIO_VARIANT_LIMIT)), true);
  assert.equal(variants.read().length, STUDIO_VARIANT_LIMIT);
  assert.deepEqual(studioVariants(scope.replace("1]", "2]"), project.digest, base, storage).read(), []);
  assert.deepEqual(studioVariants(scope, "d".repeat(64), base, storage).read(), []);
  assert.deepEqual(studioVariants(scope, project.digest, { ...base, 5: blue }, storage).read(), []);
});
