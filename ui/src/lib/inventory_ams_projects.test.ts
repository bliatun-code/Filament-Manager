import assert from "node:assert/strict";
import test from "node:test";
import { projectDemand } from "./inventory_project_demand";
import { initialPlan, moveColor, planRows } from "./inventory_ams_plan";
import { projectEstimate, readProjects, saveProjects, type Project } from "./inventory_ams_projects";
import { stockShades } from "./inventory_color_map";
import type { InventorySpool } from "./inventory_list_model";

const colors = ["#FF0000", "#EEBB00", "#000000", "#0000FF"];
function roll(index: number, overrides: Partial<InventorySpool> = {}): InventorySpool {
  return { id: String(index), hexColor: colors[index], material: "PLA", vendor: "QA", status: "IN_STOCK",
    masterId: "m", filamentName: "Matte", colorName: "QA", ownershipType: "OWNED", remainingGrams: 120,
    initialWeightGrams: 500, purchasePrice: 150, purchaseCurrency: "NOK", ...overrides };
}

test("project estimate uses planned grams, aggregates by currency and reports incomplete prices", () => {
  const plan = initialPlan(colors);
  plan.grams = Object.fromEntries(colors.map(key => [key, "150,5"]));
  const palette = stockShades([roll(0), roll(1, { purchaseCurrency: "nok" }),
    roll(2, { purchasePrice: 10, purchaseCurrency: "EUR" }), roll(3, { initialWeightEstimated: true })]);
  const result = projectEstimate(plan, palette, "");
  assert.equal(result.valued, 3);
  assert.deepEqual(result.costs, [{ currency: "NOK", amount: 90.3 }, { currency: "EUR", amount: 3.01 }]);
  assert.deepEqual(plan.rolls, {});
  const invalid = stockShades([roll(0, { purchasePrice: null }), roll(1, { purchaseCurrency: null }),
    roll(2, { initialWeightGrams: 0 }), roll(3, { purchasePrice: 0 })]);
  assert.equal(projectEstimate(plan, invalid, "").valued, 1);
});

test("saved plans pin unique and unresolved choices without replacing disappeared rolls", () => {
  const palette = stockShades([roll(0), roll(1), roll(1, { id: "other" })]);
  const plan = moveColor(initialPlan(colors), 0, 3);
  plan.grams[colors[0]] = "23";
  const project: Project = { name: "Lake", minutes: 395, colors, motif: "orbit", ...projectEstimate(plan, palette, "") };
  let raw = "";
  const storage = { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; } };
  assert.ok(saveProjects("QA", [project], storage));
  assert.deepEqual(readProjects("QA", storage), [project]);
  const changed = stockShades([roll(0, { id: "replacement" }), roll(1)]);
  const rows = planRows(readProjects("QA", storage)[0].plan, changed, "");
  assert.equal(rows[3]?.roll, undefined);
  assert.equal(rows[1]?.roll, undefined);
  assert.equal(rows[3]?.input, "23");
  assert.equal(saveProjects("QA", [{ ...project, minutes: -10 }], storage), false);
  assert.equal(saveProjects("QA", [{ ...project, plan: initialPlan([]) }], storage), false);
  assert.equal(saveProjects("QA", [project, project], storage), false);
  assert.deepEqual(readProjects("QA", storage), [project]);
  const starred = { ...project, favorite: true, tags: ["Gaver"] };
  assert.ok(saveProjects("QA", [starred], storage));
  assert.deepEqual(readProjects("QA", storage), [starred]);
  raw = "broken";
  assert.deepEqual(readProjects("QA", storage), []);
});

test("demand includes plans, reserves only ready and active work and excludes the edited project", () => {
  const palette = stockShades([roll(0)]);
  const stock = new Map(palette.map(item => [item.key, item]));
  const key = colors[0];
  function make(name: string, amount: string, stage?: Project["stage"]): Project {
    const plan = initialPlan([key]);
    plan.grams[key] = amount;
    return { name, stage, minutes: 0, colors: [key], motif: "orbit", ...projectEstimate(plan, palette, "") };
  }
  const projects = [make("A", "50,01", "ready"), make("B", "69.99", "active"), make("C", "12"), make("D", "500", "completed")];
  const total = projectDemand(projects, stock);
  assert.equal(total.needed, 132);
  assert.equal(total.reserved, 120);
  assert.equal(total.lines[0].shortage, 12);
  assert.deepEqual(total.lines[0].names, ["A", "B", "C"]);
  const editing = projectDemand(projects, stock, "A");
  assert.equal(planRows(projects[0].plan, palette, "", editing.reservations)[0]?.balance, 0);
  assert.equal(projectDemand([{ ...projects[0], stage: "completed" }], stock).reserved, 0);
  const replacement = stockShades([roll(0, { id: "replacement" })]);
  const missing = projectDemand(projects, new Map([[key, replacement[0]]]));
  assert.equal(missing.reserved, 0);
  assert.equal(missing.needed, 132);
  assert.equal(missing.lines[0].roll, undefined);
  const unknown = stockShades([roll(0, { remainingGrams: null })]);
  const partial = projectDemand([...projects, make("E", "", "active")], new Map([[key, unknown[0]]]));
  assert.equal(partial.lines[0].incomplete, true);
  assert.equal(partial.lines[0].remaining, null);
  assert.equal(partial.lines[0].shortage, 0);
});
