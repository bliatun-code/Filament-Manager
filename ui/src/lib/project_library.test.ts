import assert from "node:assert/strict";
import test from "node:test";
import { planKey, saveChanges } from "./inventory_plate_plan";
import { saveTargets } from "./inventory_plate_targets";
import { isModelFavorite, saveModelFavorite, projectSummary, rate, type SavedModel } from "./project_library";

test("project cards preserve repeated jobs, waiting plates and scope across archive changes", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  const model: SavedModel = { scope: "library", saved: 1, archived: false, project: {
    filename: "Demo.3mf", digest: "a".repeat(64), printer: null,
    plates: [1, 2].map(index => ({ index, name: null, image: null, grams: 10, seconds: 600, materials: [] })),
  } };
  const key = planKey(model.scope, model.project.digest);
  const summary = () => projectSummary(model, storage);
  assert.equal(summary().status, "planned");
  saveChanges(key, 1, [2, 3].map(at => ({ at, stage: "completed", copy: true })), storage);
  assert.equal(summary().status, "active");
  assert.equal(summary().plan.jobs, 2);
  assert.equal(summary().plan.outstanding, 1);
  assert.equal(summary().plan.readySets, 0);
  saveChanges(key, 2, [{ at: 4, stage: "waiting" }], storage);
  assert.equal(summary().status, "waiting");
  assert.equal(summary().updated, 4);
  assert.equal(projectSummary({ ...model, scope: "other" }, storage).status, "planned");
  assert.equal(projectSummary({ ...model, archived: true }, storage).status, "archived");
  saveChanges(key, 2, [{ at: 5, stage: "completed" }], storage);
  assert.equal(summary().status, "completed");
  saveTargets(key, { sets: 2, perSet: {} }, storage);
  assert.equal(summary().status, "active");
  assert.equal(summary().plan.grams, 10);
});

test("local material rates require a finite nonnegative price and currency code", () => {
  const value = { price: 249.5, currency: "NOK" };
  assert.deepEqual(rate(value), value);
  for (const price of [-1, Infinity, NaN, "99"]) assert.equal(rate({ ...value, price }), null);
  assert.equal(rate({ ...value, currency: "kr" }), null);
});

test("stars follow the exact library and file, with no change after failed persistence", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  const digest = "e".repeat(64);
  const key = planKey("library", digest);
  assert.ok(saveModelFavorite(key, true, storage));
  assert.equal(isModelFavorite(planKey("other", digest), storage), false);
  assert.equal(isModelFavorite(planKey("library", "f".repeat(64)), storage), false);
  assert.equal(saveModelFavorite(null, true, storage), false);
  assert.equal(saveModelFavorite(key, false, { ...storage, setItem() { throw new Error("Quota"); } }), false);
  assert.equal(isModelFavorite(key, storage), true);
  assert.ok(saveModelFavorite(key, false, storage));
  assert.equal(isModelFavorite(key, storage), false);
});
