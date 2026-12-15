import assert from "node:assert/strict";
import test from "node:test";
import { planKey, saveChanges, type Change } from "./inventory_plate_plan";
import { saveTargets } from "./inventory_plate_targets";
import { projectSummary, type SavedModel } from "./project_library";
import { readRoundNote, saveRoundNote, PROJECT_NOTE_LIMIT, closedRounds, journalKey, previousRunIds, roundPlan, startRound } from "./project_rounds";
import { projectHistory, productionReport } from "./project_history";

const model: SavedModel = { scope: "library", saved: 1, archived: false, project: {
  filename: "Demo.3mf", digest: "a".repeat(64), printer: null,
  plates: [1, 2].map(index => ({ index, name: null, image: null, grams: 10, seconds: 600, materials: [] })),
} };
const key = planKey(model.scope, model.project.digest)!;
const job = (id: string, failed = false): Change => ({ stage: "completed", at: 1200, run: {
  id, failed, finished: "2026-12-13T00:00:00Z", printer: "P1S", grams: 10, cost: { NOK: 2 }, estimated: true,
} });

test("rounds preserve goals, copies, failures and prices, independently of later edits", () => {
  const data = new Map<string,string>();
  const storage = { getItem: (k:string) => data.get(k) ?? null, setItem: (k:string,v:string) => data.set(k,v) };
  saveTargets(key, { sets: 1, perSet: { 1: 2 } }, storage);
  saveChanges(key, 1, [job("1"), job("2"), job("3", true)], storage);
  saveChanges(key, 2, [job("4")], storage);
  assert.equal(projectSummary(model, storage).status, "completed");
  assert.ok(startRound(key, 0, storage));
  assert.equal(startRound(key, 0, storage), false);
  const fresh = projectSummary(model, storage);
  assert.equal(fresh.plan.jobs, 0);
  assert.equal(fresh.plan.outstanding, 3);
  assert.equal(fresh.status, "planned");
  saveTargets(key, { sets: 2, perSet: {} }, storage);
  saveChanges(journalKey(key, 1), 1, [job("5")], storage);
  assert.ok(startRound(key, 1, storage));
  const rounds = closedRounds(key, storage);
  assert.equal(rounds.length, 2);
  assert.deepEqual(previousRunIds(key, [1,2], 2, storage), new Set(["1","2","3","4","5"]));
  const first = roundPlan(model.project, key, 0, rounds[0].goal, storage);
  assert.equal(first.readySets, 1);
  assert.equal(first.outstanding, 0);
  assert.equal(productionReport(projectHistory(first), model.project.plates, first.readySets).perSet?.get("NOK"), 8);
  assert.equal(roundPlan(model.project, key, 1, rounds[1].goal, storage).outstanding, 3);
  assert.equal(projectSummary(model, storage).plan.outstanding, 4);
  assert.deepEqual(closedRounds("another", storage), []);
  assert.equal(startRound(key, 2, { ...storage, setItem() { throw Error("quota"); } }), false);
  assert.equal(closedRounds(key, storage).length, 2);
});

test("a matching active plate reduces future demand without adding a completed copy", () => {
  const data = new Map<string,string>();
  const storage = { getItem: (k:string) => data.get(k) ?? null, setItem: (k:string,v:string) => data.set(k,v) };
  saveChanges(key, 1, [job("one")], storage);
  const active = projectSummary(model, storage, 2);
  assert.equal(active.plan.future, 0);
  assert.equal(active.plan.jobs, 1);
  assert.equal(active.plan.readySets, 0);
  assert.equal(active.plan.outstanding, 1);
  assert.equal(projectSummary({ ...model, archived: true }, storage, 2).plan.future, 1);
});

test("round notes survive archiving and stay local to the library, model and round", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
  const note = "Brett 3 – svarte sko\n0,16 mm 🎅";
  assert.ok(saveRoundNote(key, 0, note, storage));
  assert.ok(startRound(key, 0, storage));
  assert.equal(readRoundNote(key, 1, storage), "");
  assert.equal(readRoundNote(planKey("other", model.project.digest), 0, storage), "");
  assert.equal(readRoundNote(planKey(model.scope, "b".repeat(64)), 0, storage), "");
  assert.ok(saveRoundNote(key, 1, "New", storage));
  assert.equal(readRoundNote(key, 0, storage), note);
  assert.equal(saveRoundNote(key, 0, "x".repeat(PROJECT_NOTE_LIMIT + 1), storage), false);
  assert.equal(saveRoundNote(key, 0, "", { ...storage, setItem() { throw new Error("Quota"); } }), false);
  assert.equal(readRoundNote(key, 0, storage), note);
  assert.ok(saveRoundNote(key, 0, "", storage));
  assert.equal(readRoundNote(key, 0, storage), "");
  assert.equal(readRoundNote(key, 1, storage), "New");
  assert.equal(closedRounds(key, storage).length, 1);
});
