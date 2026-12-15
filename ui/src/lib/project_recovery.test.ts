import assert from "node:assert/strict";
import test from "node:test";
import { planKey, saveChanges } from "./inventory_plate_plan";
import { journalKey, startRound } from "./project_rounds";
import { restoredReviews } from "./project_recovery";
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
