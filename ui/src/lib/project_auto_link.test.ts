import assert from "node:assert/strict";
import test from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, printCount, readJournal, reviewPrint, saveChanges, undoAutomaticPrint } from "./inventory_plate_plan";
import { saveTargets } from "./inventory_plate_targets";
import { autoLinkSetting, linkConfirmedPrints, setAutoLink } from "./project_auto_link";
import { completionTracker, type WatchedReview } from "./project_completion";
import { projectHistory } from "./project_history";
import { projectSummary, type SavedModel } from "./project_library";
import { subscribeJournal } from "./project_preferences";
import { modelData, ProjectRepository } from "./project_repository";
import { startRound } from "./project_rounds";

const generation = 3;
const digest = "a".repeat(64);
const scope = paletteStorageKey("demo", false, null, generation)!;
const key = planKey(scope, digest)!;
const now = Date.now();
const model: SavedModel = { saved: now - 1000000, archived: false, scope, project: {
  digest, filename: "Forest .3mf", printer: null,
  plates: [11.41, 11.75, 11.85, 11.83].map((grams, i) => ({
    index: i + 1, name: null, grams, seconds: 2138, image: null,
    materials: [{ id: 1, material: "PLA", color: "#FFFFFF", grams: 2.22 },
      { id: 2, material: "PLA", color: "#3F8E43", grams: 9.54 }],
  })),
} };
const review: WatchedReview = { digest, scope, generation, printer: "North", printerId: "p", plate: 2, round: 0,
  seen: now - 30000, autoSince: now - 29000,
  run: { id: "job", success: true, finished: new Date(now - 1500).toISOString(), name: "Forest _plate_2",
    file: "Forest _plate_2.gcode.3mf", plate: 2, planned_grams: 11.75, grams: 11.75,
    seconds: 2138, colors: ["#3F8E43", "#FFFFFF"], estimated: true, cost: { NOK: 3.45 } },
};

async function library(preferences: Record<string, string> = {}) {
  let revision = 1;
  let writes = 0;
  let loseReceipt = false;
  const connect = (base_url: string | null) => {
    const local = paletteStorageKey("demo", !!base_url, base_url, generation)!;
    return new ProjectRepository(local, { base_url, target_generation: generation, expected_library_id: "demo" },
      async (_, request) => {
        if (request.op === "save") {
          writes++;
          assert.equal(request.entries.length, 1);
          const patch = request.entries[0];
          assert.equal(patch.expected, revision);
          preferences = patch.preferences!;
          revision++;
          if (loseReceipt) throw new Error("Receipt lost");
          return { rows: [], more: false, original: null, revisions: { [digest]: revision } };
        }
        assert.equal(request.op, "changes");
        const row = { id: digest, revision, preferences: JSON.stringify(preferences),
          model: modelData(model), album: null, has_original: true, deleted: false };
        return { rows: request.after < revision ? [row] : [], more: false, original: null, revisions: {} };
      });
  };
  const db = connect(null);
  await db.refresh();
  db.bind();
  const save = (...items: WatchedReview[]) => linkConfirmedPrints(db, scope, generation, items, now);
  return { db, save, connect, writes: () => writes, disconnect: () => { loseReceipt = true; } };
}

const journal = () => readJournal(key, [2])[2];
const summary = () => projectSummary(model).plan;

test("a watched finish completes the fourth plate once, keeping project costs and printer identity", async () => {
  const { db, save, writes } = await library();
  await db.updatePreferences(scope, storage => {
    for (const i of [1, 3, 4]) saveChanges(key, i, [{ at: 1, stage: "completed" }], storage);
  });
  const tracker = completionTracker();
  const poll = () => tracker.reviews([model], generation, ["p"], async () => [review.run]);
  assert.deepEqual(await poll(), []); // History alone cannot trigger an automatic link.
  tracker.observe(model, generation, "p", "North", 2, review.seen, review.autoSince);
  assert.equal(summary().outstanding, 1);
  const completion = await poll();
  assert.deepEqual(await save(...completion), new Set(["job"]));
  assert.equal(summary().readySets, 1);
  assert.equal(summary().outstanding, 0);
  const entry = journal()[0].run!;
  assert.equal(entry.automatic, true);
  assert.equal(entry.printerId, "p");
  assert.deepEqual(entry.colors, review.run.colors);
  assert.deepEqual(entry.cost, review.run.cost);
  assert.equal((await save(...completion)).size, 0);
  assert.equal(writes(), 2);
  await db.updatePreferences(scope, storage => {
    assert.ok(saveChanges(key, 2, undoAutomaticPrint(journal(), 0), storage));
  });
  assert.equal(summary().outstanding, 1);
  const afterUndo = await poll();
  assert.equal(afterUndo[0]?.run.id, "job");
  assert.equal((await save(...afterUndo)).size, 0);
  assert.equal(writes(), 3);
  assert.deepEqual(journal(), []);
});

test("misprints keep their usage and cost, undo of an older copy preserves subsequent reviews", async () => {
  const { db, save } = await library();
  await save(review);
  const failed = reviewPrint(journal(), 0, "color");
  await db.updatePreferences(scope, storage => { saveChanges(key, 2, failed, storage); });
  assert.equal(summary().rows.get(2)?.missing, 1);
  const report = projectHistory(summary());
  assert.equal(report.grams, 11.75);
  assert.equal(report.prints[0].defect, "color");
  assert.equal(report.prints[0].run?.cost?.NOK, 3.45);
  assert.equal(printCount(reviewPrint(failed, 0, null)).count, 1);
  const later = { ...failed[0], run: { ...failed[0].run!, id: "later" } };
  const entries = reviewPrint([...failed, later], 2, "other");
  const remaining = undoAutomaticPrint(entries, 0);
  assert.equal(remaining.length, 2);
  assert.equal(remaining[1].reviewOf, 0);
  assert.equal(printCount(remaining).attempts[0].defect, "other");
  assert.equal(printCount(remaining).attempts[0].run?.id, "later");
  assert.equal(printCount(reviewPrint(remaining, 0, null)).count, 1);
  assert.equal(undoAutomaticPrint(remaining, 1), remaining);
});

test("unwatched, stale, conflicting and cross-target completions stay manual", async () => {
  const { db, save, writes } = await library();
  for (const change of [
    { autoSince: undefined }, { autoSince: now }, { seen: now - 305000 }, { generation: 4 },
    { scope: "other" }, { round: 1 }, { run: { ...review.run, success: false } },
    { run: { ...review.run, planned_grams: 12 } }, { run: { ...review.run, colors: ["#FF0000"] } },
  ]) assert.equal((await save({ ...review, ...change })).size, 0);
  assert.equal((await save(review, { ...review, printerId: "second", run: { ...review.run, id: "second" } })).size, 0);
  db.ignored.add(review.run.id);
  assert.equal((await save(review)).size, 0);
  db.ignored.clear();
  const peer = "b".repeat(64);
  db.models.set(peer, { ...model, archived: true, project: { ...model.project, digest: peer } });
  assert.equal((await save(review)).size, 0);
  db.models.delete(peer);
  db.models.set(digest, { ...model, archived: true });
  assert.equal((await save(review)).size, 0);
  db.models.set(digest, { ...model, project: { ...model.project, historyRun: "prior" } });
  assert.equal((await save(review)).size, 0);
  assert.equal(writes(), 0);
});

test("leave an explicit status, a manual copy, a changed round and an unreadable journal alone", async () => {
  for (const stage of ["completed", "waiting", "partial"] as const) {
    const { db, save, writes } = await library();
    await db.updatePreferences(scope, storage => {
      saveTargets(key, { sets: 2, perSet: {} }, storage);
      saveChanges(key, 2, [{ stage, at: 1 }], storage);
    });
    assert.equal((await save(review)).size, 0);
    assert.equal(writes(), 1);
    assert.equal(journal()[0].stage, stage);
  }
  const { db, save } = await library();
  await db.updatePreferences(scope, storage => { startRound(key, 0, storage); });
  assert.equal((await save(review)).size, 0);
  const corrupt = await library({ ["plates:" + digest + ":2"]: "broken" });
  assert.equal((await corrupt.save(review)).size, 0);
  assert.equal(corrupt.writes(), 0);
});

test("auto-link is on by default, library scoped, and does not backfill after re-enabling", async () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
  const { db, writes } = await library();
  assert.equal(autoLinkSetting(scope, storage).enabled, true);
  assert.ok(setAutoLink(scope, false, storage));
  assert.equal(autoLinkSetting(scope, storage).enabled, false);
  assert.equal(autoLinkSetting("other", storage).enabled, true);
  const save = () => linkConfirmedPrints(db, scope, generation, [review], now, storage);
  assert.equal((await save()).size, 0);
  assert.ok(setAutoLink(scope, true, storage));
  assert.equal((await save()).size, 0);
  assert.equal(writes(), 0);
});

test("a paired editor receives pure automatic appends and never sends an automatic write", async () => {
  const { save, connect, writes } = await library();
  const client = connect("https://host.test");
  await client.refresh();
  client.bind();
  const local = client.models.get(digest)!.scope;
  const close = client.edit();
  let updates = 0;
  const stop = subscribeJournal(local, () => updates++);
  await linkConfirmedPrints(client, local, generation, [{ ...review, scope: local }], now);
  assert.equal(writes(), 0);
  await save(review);
  assert.equal(await client.refresh(), true);
  assert.equal(updates, 1);
  assert.equal(readJournal(planKey(local, digest), [2])[2][0]?.run?.automatic, true);
  assert.equal(client.saveState, "saved");
  assert.equal(writes(), 1);
  stop();
  close();
});

test("a lost receipt is surfaced and is never sent twice", async () => {
  const { db, save, disconnect, writes } = await library();
  disconnect();
  await assert.rejects(save(review), /Receipt lost/);
  assert.equal(db.saveState, "unconfirmed");
  assert.deepEqual(journal(), []);
  assert.equal((await save(review)).size, 0);
  assert.equal(writes(), 1);
});

test("only new executions count toward multiple planned copies of the same plate", async () => {
  const { db, save, writes } = await library();
  await db.updatePreferences(scope, storage => { saveTargets(key, { sets: 1, perSet: { 2: 2 } }, storage); });
  await save(review);
  assert.equal(summary().rows.get(2)?.missing, 1);
  const repeat = (id: string, time: number) => linkConfirmedPrints(db, scope, generation, [{
    ...review, seen: time - 50000, autoSince: time - 49000,
    run: { ...review.run, id, finished: new Date(time - 2000).toISOString() },
  }], time);
  assert.equal((await repeat("job", now + 60000)).size, 0);
  assert.equal((await repeat("second", now + 120000)).size, 1);
  assert.equal((await repeat("surplus", now + 180000)).size, 0);
  assert.deepEqual(journal().map(event => event.run?.id), ["job", "second"]);
  assert.equal(summary().rows.get(2)?.missing, 0);
  assert.equal(writes(), 3);
});

test("an automatic link cannot mask simultaneous changes to a Client's draft", async () => {
  const { db, save, connect } = await library();
  const client = connect("https://host.test");
  await client.refresh();
  const close = client.edit();
  await save(review);
  await db.updatePreferences(scope, storage => { saveTargets(key, { sets: 3, perSet: {} }, storage); });
  await assert.rejects(client.refresh(), /changed on another desktop/);
  assert.equal(client.versions.get(digest), 1);
  assert.equal(client.saveState, "unconfirmed");
  close();
});
