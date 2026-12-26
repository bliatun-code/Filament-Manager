import assert from "node:assert/strict";
import test from "node:test";
import { planKey, saveChanges, type Change } from "./inventory_plate_plan";
import { saveTargets } from "./inventory_plate_targets";
import { projectSummary, type SavedModel } from "./project_library";
import { readRoundNote, saveRoundNote, PROJECT_NOTE_LIMIT, closedRounds, journalKey, previousRunIds, projectSwatches, roundPlan, startRound } from "./project_rounds";
import { projectHistory, productionReport } from "./project_history";
import { replaceModel } from "./inventory_plate_revision";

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

test("the first new reprint preserves the displayed legacy estimates without guessing its printer profile", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
  const previous = { ...model.project, printer: "Bambu Lab P1S 0.4 nozzle" };
  const changed = { ...model.project, printer: "Bambu Lab P3C 0.4 nozzle", digest: "b".repeat(64),
    plates: model.project.plates.map(plate => ({ ...plate, parts: 3, grams: 17 })) };
  assert.ok(saveChanges(key, 1, [job("one")], storage));
  assert.ok(startRound(key, 0, storage));
  assert.ok(saveChanges(journalKey(key, 1), 1, [job("two")], storage));
  assert.ok(startRound(key, 1, storage, previous));
  const updated = replaceModel(model.scope, previous, changed, storage);
  assert.ok(updated);
  const rounds = closedRounds(key, storage);
  const legacy = roundPlan(updated, key, 0, rounds[0].goal, storage);
  assert.equal(legacy.project.printer, null);
  assert.equal(legacy.targetGrams, 20);
  assert.equal(projectHistory(legacy).prints[0].run?.printer, "P1S");
  assert.equal(roundPlan(updated, key, 1, rounds[1].goal, storage).project.printer, previous.printer);
  assert.deepEqual(previousRunIds(key, [1, 2], 2, storage), new Set(["one", "two"]));
});

test("a card keeps its original swatches when the next run uses a different palette", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
  const color = (hex: string) => ({ color: hex, id: 1, material: "PLA", grams: 10 });
  const previous = { ...model.project, plates: model.project.plates.map((p, i) => ({
    ...p, materials: [color("#FFFFFF"), color(i ? "#FFA500" : "#000000")],
  })) };
  assert.ok(startRound(key, 0, storage, previous));
  const next = { ...model.project, modelDigest: "b".repeat(64),
    plates: model.project.plates.map(p => ({ ...p, materials: [color("#008000")] })) };
  assert.deepEqual(projectSwatches(next), ["#008000"]);
  const first = roundPlan(next, key, 0, closedRounds(key, storage)[0].goal, storage);
  assert.deepEqual(first.savedColors, ["#FFFFFF", "#000000", "#FFA500"]);
});

test("a round plan is scoped, excludes file contents and fits all 256 plates", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
  const project = { ...model.project, plates: Array.from({ length: 256 }, (_, i) => ({
    ...model.project.plates[0], index: i + 1, parts: 7, layers: 642, image: "preview",
  })) };
  assert.equal(startRound(key, 0, storage, { ...project, digest: "c".repeat(64) }), false);
  assert.equal(startRound(key, 0, storage, { ...project, plates: [project.plates[0], project.plates[0]] }), false);
  assert.equal(startRound(key, 0, { ...storage, setItem() { throw new Error("full"); } }, project), false);
  assert.equal(data.size, 0);
  assert.ok(startRound(key, 0, storage, project));
  assert.doesNotMatch([...data.values()].join(""), /preview/);
  const revision = { ...project, modelDigest: "b".repeat(64), plates: project.plates.map(p => ({ ...p, grams: 30 })) };
  const plan = roundPlan(revision, key, 0, closedRounds(key, storage)[0].goal, storage);
  assert.equal(plan.targetGrams, 2560);
  assert.equal(plan.project.plates[255].image, null);
  assert.equal(plan.project.plates[255].layers, 642);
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
