import assert from "node:assert/strict";
import test from "node:test";
import { initialPlan, moveColor, planRows } from "./inventory_ams_plan";
import { stockShades } from "./inventory_color_map";
import type { InventorySpool } from "./inventory_list_model";

function roll(id: string, hexColor: string, remainingGrams: number | null): InventorySpool {
  return { id, hexColor, remainingGrams, material: "PLA", status: "IN_STOCK", initialWeightGrams: 1000,
    masterId: id, colorName: id, vendor: "QA", filamentName: "Basic", ownershipType: "OWNED" };
}
const blue = "#0033FF";
const red = "#FF0000";

test("slot moves preserve the physical roll and demand across swaps, vacancies and artwork rotation", () => {
  const palette = stockShades([roll("first", blue, 180), roll("second", blue, 300), roll("third", red, 0)]);
  const plan = initialPlan([blue, red]);
  const rows = planRows(plan, palette, "");
  assert.equal(rows[0]?.roll, undefined);
  assert.equal(rows[1]?.choices.length, 0);
  plan.rolls[blue] = "first";
  plan.grams[blue] = "180,25";
  const moved = moveColor(moveColor(plan, 0, 1), 1, 3);
  assert.deepEqual(moved.slots, [red, null, null, blue]);
  assert.deepEqual(plan.slots, [blue, red, null, null]);
  const result = planRows(moved, palette.reverse(), "");
  assert.equal(result[3]?.roll?.id, "first");
  assert.equal(result[3]?.balance, -0.25);
  assert.equal(result[1], null);
});

test("no automatic substitutions, cross-material guesses or invented weights", () => {
  const palette = stockShades([roll("A", blue, null)]);
  const plan = initialPlan([blue, red]);
  plan.grams[blue] = "20.5";
  assert.equal(planRows(plan, palette, "PLA")[0]?.balance, null);
  assert.equal(planRows(plan, palette, "PETG")[0]?.roll, undefined);
  plan.rolls[blue] = "gone";
  assert.equal(planRows(plan, palette, "")[0]?.roll, undefined);
  assert.equal(planRows(plan, palette, "")[1], null);
});
