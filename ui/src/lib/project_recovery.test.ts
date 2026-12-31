import assert from "node:assert/strict";
import test from "node:test";
import { compareProjectRuns, planKey, saveChanges } from "./inventory_plate_plan";
import { attachEstimates } from "./inventory_plate_revision";
import { journalKey, startRound } from "./project_rounds";
import { estimateReviews, ignoredEstimates, ignoreEstimate, restoredReviews, reviewContext } from "./project_recovery";
import { historyModel } from "./project_capture";
import type { ProjectRun } from "./tauri_printer_client";

const model = { scope: "library", archived: false, saved: Date.now(), project: {
  digest: "a".repeat(64), filename: "Hearts.3mf", printer: null,
  plates: [{ index: 1, grams: 17.96, seconds: 3014, image: null, name: null, materials: [] }],
} };
const key = planKey(model.scope, model.project.digest)!;
function job(id: string, time: number): ProjectRun {
  return { id, plate: 1, success: true, finished: new Date(time).toISOString(),
    name: "Hearts", file: "Hearts.3mf", grams: 17.96, planned_grams: 17.96 };
}
function setup() {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) };
  const history = (runs: ProjectRun[]) => ({ printerId: "printer", printer: "P1S", runs });
  return { storage, history };
}

test("an interrupted session already journaled under a different filename is unavailable", () => {
  const { storage } = setup();
  const other = { ...model, project: { ...model.project, digest: "b".repeat(64), filename: "Replaced.3mf" } };
  const run = { ...job("interrupted", Date.now()), success: false };
  const otherKey = planKey(other.scope, other.project.digest);
  assert.ok(saveChanges(otherKey, 1, [{ stage: "planned", at: Date.now(),
    run: { ...run, failed: true, printerId: "p", printer: "North" } }], storage));
  const context = reviewContext(model, [model, other], storage)!;
  assert.equal(context.available(run), false);
  assert.equal(context.available({ ...run, id: "next" }), true);
});

test("restore suggests each successful execution once and leaves the journal untouched", () => {
  const { storage, history } = setup();
  const now = Date.now();
  const first = job("first", now - 120000);
  const next = job("next", now);
  const rows = [first, next, { ...first, id: "failed", success: false }, job("old", now - 86400001),
    job("future", now + 65000), { ...first, id: "different", planned_grams: 17 }];
  const reviews = restoredReviews(model, [model], 4, [history(rows), history([first])], now, storage);
  assert.deepEqual(reviews.map(r => [r.run.id, r.generation, r.plate, r.printerId]),
    [["next", 4, 1, "printer"], ["first", 4, 1, "printer"]]);
  assert.equal(storage.getItem(key + ":1"), null);
});

test("restore excludes previous rounds, linked and rejected copies, and ambiguous revisions", () => {
  const { storage, history } = setup();
  const now = Date.now() + 1000;
  const event = (id: string) => ({ stage: "completed" as const, at: now, run: { ...job(id, now), printer: "P1S" } });
  assert.ok(saveChanges(key, 1, [event("past")], storage));
  assert.ok(startRound(key, 0, storage));
  assert.ok(saveChanges(journalKey(key, 1), 1, [event("linked"), { ...event("bad"), defect: "color" }], storage));
  const rows = [history([job("before", now - 5000), ...["past", "linked", "bad", "new"].map(id => job(id, now))])];
  const peer = { ...model, project: { ...model.project, digest: "b".repeat(64) } };
  assert.deepEqual(restoredReviews(model, [model, peer], 1, rows, now, storage), []);
  assert.deepEqual(restoredReviews({ ...model, archived: true }, [model], 1, rows, now, storage), []);
  assert.deepEqual(restoredReviews(model, [model, { ...peer, scope: "elsewhere" }], 1, rows, now, storage)
    .map(r => r.run.id), ["new"]);
});

test("an older automatic entry with the same name only reserves its own job until promoted", async () => {
  const { storage, history } = setup();
  const now = Date.now();
  const old = job("old", now - 7200000);
  const fresh = job("fresh", now - 120000);
  const captured = (await historyModel(old, "Brutus", undefined, "printer"))!;
  const other = { ...model, project: captured.project };
  const peerKey = planKey(model.scope, other.project.digest)!;
  assert.ok(saveChanges(peerKey, 1, [captured.event], storage));
  const reviews = (peer: typeof other) => restoredReviews(model, [model, peer], 4,
    [history([fresh, old, fresh])], now, storage).map(row => row.run.id);
  assert.deepEqual(reviews(other), ["fresh"]);
  assert.deepEqual(reviews({ ...other, archived: true }), ["fresh"]);
  assert.deepEqual(reviews({ ...other, scope: "another" }), ["fresh", "old"]);
  assert.deepEqual(restoredReviews(other, [other], 4, [history([fresh])], now, storage), []);
  assert.ok(startRound(peerKey, 0, storage));
  assert.deepEqual(reviews(other), [], "a new production round makes the history entry a real competing plan");
  assert.equal(storage.getItem(key + ":1"), null);
});

test("a weight warning cannot take a print from an exact revision, a snapshot or an earlier round", async () => {
  const { storage, history } = setup();
  const now = Date.now() + 5000;
  const fresh = { ...job("new", now), planned_grams: 32.2 };
  const runs = [{ ...fresh, id: "old", finished: new Date(now - 10000).toISOString() }, fresh,
    { ...fresh, id: "future", finished: new Date(now + 90000).toISOString() }];
  const { differences } = compareProjectRuns(model.project, runs);
  const warnings = (peers = [model]) => estimateReviews(model, peers, differences, now, storage).map(item => item.run.id);
  assert.deepEqual(warnings(), ["new", "old"]);
  assert.deepEqual(restoredReviews(model, [model], 1, [history(runs)], now, storage), []);
  assert.deepEqual(estimateReviews({ ...model, archived: true }, [], differences, now, storage), []);
  const snapshot = (await historyModel(fresh, "Brutus"))!;
  const peer = { ...model, project: snapshot.project };
  assert.deepEqual(estimateReviews(model, [peer], differences, now, storage).map(item => item.run.id), ["old"]);
  const revision = { ...model, project: { ...model.project, digest: "b".repeat(64),
    plates: [{ ...model.project.plates[0], exportKey: "e".repeat(64) }] } };
  assert.deepEqual(warnings([revision]), ["new", "old"]);
  assert.ok(attachEstimates(model.scope, revision.project, { ...revision.project, filename: "Hearts.gcode.3mf",
    digest: "c".repeat(64), plates: [{ ...revision.project.plates[0], grams: 32.2 }] }, storage));
  assert.deepEqual(warnings([revision]), []);
  assert.deepEqual(warnings([{ ...revision, scope: "another" }]), ["new", "old"]);
  assert.ok(startRound(key, 0, storage));
  assert.deepEqual(warnings(), ["new"]);
  assert.ok(saveChanges(journalKey(key, 1), 1, [{ stage: "completed", at: now, defect: "color",
    run: { ...fresh, printer: "P1S" } }], storage));
  assert.deepEqual(warnings(), []);
});

test("ignoring a discrepancy can be undone and leaves other projects, the journal and exact matches alone", () => {
  const { storage, history } = setup();
  const now = Date.now();
  assert.ok(ignoreEstimate(key, "job", true, storage));
  assert.ok(ignoreEstimate(key, "job", true, storage));
  assert.deepEqual(ignoredEstimates(key, storage), ["job"]);
  assert.deepEqual(ignoredEstimates(planKey(model.scope, "b".repeat(64))!, storage), []);
  assert.deepEqual(ignoredEstimates(planKey("another", model.project.digest)!, storage), []);
  assert.equal(storage.getItem(key + ":1"), null);
  assert.equal(restoredReviews(model, [model], 1, [history([job("job", now)])], now, storage).length, 1);
  assert.equal(ignoreEstimate(key, "job", false, { ...storage, setItem: () => { throw Error("blocked"); } }), false);
  assert.deepEqual(ignoredEstimates(key, storage), ["job"]);
  assert.ok(ignoreEstimate(key, "job", false, storage));
  assert.deepEqual(ignoredEstimates(key, storage), []);
});

test("a manually reviewed job stays with the chosen revision even after another round", () => {
  const { storage } = setup();
  const now = Date.now();
  const run = { ...job("confirmed", now), planned_grams: 32.2 };
  const again = { ...run, id: "new-copy" };
  const { differences } = compareProjectRuns(model.project, [run, again]);
  const other = { ...model, project: { ...model.project, digest: "e".repeat(64),
    plates: [{ ...model.project.plates[0], grams: 21.57 }] } };
  const peerKey = planKey(model.scope, other.project.digest)!;
  const offers = () => estimateReviews(model, [model, other], differences, now, storage).map(item => item.run.id);
  assert.deepEqual(offers(), ["confirmed", "new-copy"]);
  assert.ok(saveChanges(peerKey, 1, [{ stage: "completed", at: now, run: { ...run, printer: "Brutus" } }], storage));
  assert.deepEqual(offers(), ["new-copy"]);
  assert.ok(startRound(peerKey, 0, storage));
  assert.deepEqual(offers(), ["new-copy"]);
});
