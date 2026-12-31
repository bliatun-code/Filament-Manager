import assert from "node:assert/strict";
import test from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, printCount, readJournal, reviewPrint, saveChanges, undoAutomaticPrint } from "./inventory_plate_plan";
import { saveTargets } from "./inventory_plate_targets";
import { autoLinkSetting, linkConfirmedPrints, setAutoLink } from "./project_auto_link";
import { completedRun, completionTracker, type WatchedReview } from "./project_completion";
import { productionReport, projectHistory } from "./project_history";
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

async function library(preferences: Record<string, string> = {}, saved = model, original = true) {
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
          model: modelData(saved), album: null, has_original: original, deleted: false };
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

const name = "Winter trees - CS-" + digest.slice(0, 12);
const studio: SavedModel = { ...model, originalDigest: digest, project: {
  digest, filename: name + ".3mf", printer: "Bambu Lab P1S 0.4 nozzle",
  plates: [{ ...model.project.plates[1], parts: 1, grams: null, seconds: null, exportKey: "b".repeat(64),
    materials: model.project.plates[1].materials.map(m => ({ ...m, grams: null })) }],
} };
const proof = { file: name + ".gcode.3mf", revision: 1, estimate: {
  model: digest, exportKey: "b".repeat(64), digest: "c".repeat(64), index: 2, profile: "Bambu Lab P3C",
  grams: 11.75, seconds: 2100, layers: 95, materials: [{ id: 1, grams: 2.21 }, { id: 2, grams: 9.54 }],
} };
const finished = { ...review.run, name, file: null, plate_digest: proof.estimate.digest,
  started: new Date(now - 500000).toISOString() };
const observed = { ...review, proof, run: finished };
const preferred = (id: string) => ({ ["plates:" + digest + ":printer"]: JSON.stringify({ version: 1, value: id }) });

const interrupted = { ...finished, success: false, grams: 1.175, colors: ["#000000"], cost: { NOK: 0.410075 },
  plate_digest: undefined, failed_plate_digest: proof.estimate.digest, archived_plate: true };
const failure = { id: interrupted.id, started: interrupted.started, color: "#000000", observedAt: review.autoSince!,
  revision: 1, slice: { file: proof.file, estimate: proof.estimate } };
const stopped = { ...review, run: interrupted, failure };
const pause = { id: failure.id, started: failure.started, plate: {
  file_name: proof.file, plate_index: 2, weight_g: proof.estimate.grams, content_sha256: proof.estimate.digest,
} };

test("pausing before cancellation preserves only the verified waste observation, without renewing it", async () => {
  const { save, writes } = await library({}, studio);
  for (const result of ["expired", "success", "cancel"] as const) {
    const tracker = completionTracker();
    const seen = result === "expired" ? now - 301000 : review.seen;
    tracker.observe(studio, generation, "p", "North", 2, seen, review.autoSince, proof, failure);
    assert.equal(tracker.pause("p", pause, proof.estimate.profile), true);
    assert.equal(tracker.pause("p", pause, proof.estimate.profile), true);
    if (result !== "success") tracker.manualOnly("p", true);
    const candidates = await tracker.reviews([studio], generation, ["p"], async () =>
      [result === "success" ? finished : interrupted]);
    if (result === "expired") assert.deepEqual(candidates, []);
    if (result === "success") assert.equal(candidates[0]?.autoSince, undefined);
    if (result === "cancel") assert.equal(candidates[0]?.seen, seen);
    assert.equal((await save(...candidates)).size, result === "cancel" ? 1 : 0);
  }
  assert.equal(writes(), 1);
  assert.equal(journal()[0].run?.failed, true);
  assert.equal(projectSummary(studio).plan.outstanding, 1);
});

test("a missing or changed local session on pause cancels the failure watch", async () => {
  await library({}, studio);
  for (const slice of [undefined, { ...pause, id: "other" }, { ...pause, started: interrupted.finished },
    { ...pause, plate: { ...pause.plate, content_sha256: "d".repeat(64) } }]) {
    const tracker = completionTracker();
    tracker.observe(studio, generation, "p", "North", 2, review.seen, undefined, undefined, failure);
    assert.equal(tracker.pause("p", slice, proof.estimate.profile), false);
    tracker.manualOnly("p", true);
    assert.deepEqual(await tracker.reviews([studio], generation, ["p"], async () => [interrupted]), []);
  }
});

test("a discarded poll or a busy repository may retry a failure only before the first write", async () => {
  for (const lost of [false, true]) {
    const { db, save, disconnect, writes } = await library({}, studio);
    const tracker = completionTracker();
    tracker.observe(studio, generation, "p", "North", 2, review.seen, undefined, undefined, failure);
    const poll = () => tracker.reviews([studio], generation, ["p"], async () => [interrupted]);
    const discarded = await poll();
    assert.equal(discarded.length, 1);
    const busy = Object.create(db, { saveState: { value: "saving" } });
    assert.equal((await linkConfirmedPrints(busy, scope, generation, await poll(), now)).size, 0);
    assert.equal(writes(), 0);
    if (lost) {
      disconnect();
      await assert.rejects(save(...await poll()), /Receipt lost/);
      assert.equal(db.saveState, "unconfirmed");
    } else assert.deepEqual(await save(...await poll()), new Set([interrupted.id]));
    assert.deepEqual(await poll(), []);
    assert.equal(discarded[0].consumeFailure?.(), false);
    assert.equal(writes(), 1);
  }
});

test("a verified single-feeder failure records waste once and preserves both later successful copies", async () => {
  const { db, save, writes } = await library(preferred("p"), studio);
  await db.updatePreferences(scope, storage => { saveTargets(key, { sets: 2, perSet: {} }, storage); });
  const tracker = completionTracker();
  tracker.observe(studio, generation, "p", "North", 2, review.seen, undefined, undefined,
    { ...failure, revision: db.versions.get(digest)! });
  tracker.manualOnly("p", true);
  const poll = () => tracker.reviews([studio], generation, ["p"], async () => [interrupted]);
  assert.deepEqual(await tracker.reviews([studio], generation, ["p"], async () =>
    [{ ...interrupted, failed_plate_digest: undefined }]), []);
  const attempt = await poll();
  assert.deepEqual(await save(...attempt), new Set(["job"]));
  assert.deepEqual(await poll(), []);
  assert.equal((await save(...attempt)).size, 0);
  assert.equal(writes(), 2);
  const first = journal()[0];
  assert.equal(first.stage, "planned");
  assert.equal(first.run?.failed, true);
  assert.equal(first.run?.automatic, undefined);
  assert.equal(first.run?.printerEstimate, undefined);
  assert.deepEqual(first.run?.colors, ["#000000"]);
  assert.equal(projectSummary(studio).project.plates[0].grams, null);
  assert.equal(projectSummary(studio).plan.outstanding, 2);
  for (const i of [1, 2]) {
    const at = now + 100000 * i;
    const item = { ...observed, autoSince: at - 35000, seen: at - 36000, proof: { ...proof, revision: db.versions.get(digest)! },
      run: { ...finished, id: "copy-" + i, started: new Date(at - 70000).toISOString(), finished: new Date(at - 1000).toISOString() } };
    assert.deepEqual(await linkConfirmedPrints(db, scope, generation, [item], at), new Set([item.run.id]));
  }
  const { plan, project, status } = projectSummary(studio);
  const history = projectHistory(plan);
  const report = productionReport(history, project.plates, plan.readySets);
  assert.deepEqual([status, history.covered, history.required, report.total.failed], ["completed", 2, 2, 1]);
  assert.equal(report.failures.grams, 1.175);
  assert.equal(report.failures.costs.get("NOK"), 0.410075);
  assert.equal(report.total.priced, 3);
  assert.equal(project.plates[0].grams, proof.estimate.grams);
});

test("an interrupted job needs both local execution receipts, the right roll, model, revision and existing plan", async () => {
  const { db, save, writes } = await library({}, studio);
  for (const patch of [
    { started: undefined }, { started: new Date(now - 10000).toISOString() }, { id: "other" }, { estimated: false },
    { history_only: true as const }, { archived_plate: false }, { planned_grams: 12 }, { grams: 0 }, { grams: 12 },
    { colors: ["#000000", "#FFFFFF"] }, { colors: ["#FF0000"] }, { colors: [] }, { success: true },
    { name: "another" }, { file: "another.3mf" }, { plate: 1 }, { plate_digest: proof.estimate.digest },
    { failed_plate_digest: undefined }, { failed_plate_digest: "d".repeat(64) },
  ]) assert.equal((await save({ ...stopped, run: { ...interrupted, ...patch } })).size, 0);
  const late = new Date(studio.saved - 1).toISOString();
  assert.equal((await save({ ...stopped, run: { ...interrupted, started: late }, failure: { ...failure, started: late } })).size, 0);
  for (const missing of [undefined, { ...failure, revision: 3 }, { ...failure, started: late },
    { ...failure, slice: { ...failure.slice, estimate: { ...proof.estimate, exportKey: "f".repeat(64) } } }])
    assert.equal((await save({ ...stopped, failure: missing })).size, 0);
  assert.equal((await save(stopped, { ...stopped })).size, 0);
  assert.equal(writes(), 0);
  const peer = "e".repeat(64);
  db.models.set(peer, { ...studio, project: { ...studio.project, digest: peer } });
  assert.equal((await save(stopped)).size, 0);
  for (const other of [await library(preferred("other"), studio), await library({}, studio, false), await library({}, model)]) {
    assert.equal((await other.save(stopped)).size, 0);
  }
});

test("a failed watch cannot adopt a different session, survive revoked trust or complete a copy", async () => {
  for (const rows of [[{ ...interrupted, id: "other" }], [interrupted, { ...interrupted, id: "other" }], [interrupted]]) {
    const { save, writes } = await library({}, studio);
    const tracker = completionTracker();
    tracker.observe(studio, generation, "p", "North", 2, review.seen, undefined, undefined, failure);
    if (rows.length === 1 && rows[0].id === interrupted.id) tracker.manualOnly("p");
    const candidates = await tracker.reviews([studio], generation, ["p"], async () => rows);
    assert.deepEqual(candidates, []);
    assert.equal((await save(...candidates)).size, 0);
    assert.equal(writes(), 0);
  }
});

test("a second attempt with the same G-code updates an unsliced Studio plan once, in one reversible write", async () => {
  const { db, save, writes } = await library(preferred("p"), studio);
  const tracker = completionTracker();
  const previous = { ...finished, id: "cancelled", success: false, finished: new Date(now - 510000).toISOString() };
  tracker.observe(studio, generation, "p", "North", 2, now - 520000, now - 519000, proof);
  const poll = (rows = [finished, previous]) => tracker.reviews([studio], generation, ["p"], async () => rows);
  assert.deepEqual(await poll([previous]), []);
  assert.equal(writes(), 0);
  tracker.observe(studio, generation, "p", "North", 2, review.seen, review.autoSince, proof);
  assert.deepEqual(await save(...await poll()), new Set(["job"]));
  assert.equal(writes(), 1);
  assert.deepEqual(journal().map(e => e.run?.id), ["job"]);
  assert.equal(journal()[0].run?.seconds, 2138);
  assert.deepEqual(journal()[0].run?.printerEstimate, proof.estimate);
  const { project, status } = projectSummary(studio);
  assert.equal(status, "completed");
  assert.equal(project.printer, proof.estimate.profile);
  assert.equal(project.plates[0].seconds, 2100);
  assert.deepEqual(project.plates[0].materials.map(m => m.grams), [2.21, 9.54]);
  assert.equal(project.slicedDigest, undefined);
  assert.equal(studio.project.plates[0].grams, null);
  await db.updatePreferences(scope, storage => {
    assert.ok(saveChanges(key, 2, undoAutomaticPrint(journal(), 0), storage));
  });
  assert.equal(projectSummary(studio).project.plates[0].grams, null);
  assert.equal((await save(...await poll())).size, 0);
  assert.equal(writes(), 2);
});

test("a filename or matching total never substitutes for the watched execution and its actual rolls", async () => {
  const { save, writes } = await library({}, studio);
  for (const change of [
    { started: undefined }, { started: new Date(now - 5000).toISOString() },
    { plate_digest: undefined }, { plate_digest: "f".repeat(64) }, { estimated: false }, { success: false },
    { name: null }, { file: "Other.gcode.3mf" }, { planned_grams: 11.8 },
    { colors: undefined }, { colors: ["#000000"] }, { colors: ["#FFFFFF"] },
  ]) assert.equal((await save({ ...observed, run: { ...finished, ...change } })).size, 0);
  for (const evidence of [undefined, { ...proof, revision: 2 },
    ...[{ model: "d".repeat(64) }, { index: 1 }, { exportKey: "c".repeat(64) }].map(change =>
      ({ ...proof, estimate: { ...proof.estimate, ...change } }))]) {
    assert.equal((await save({ ...observed, proof: evidence })).size, 0);
  }
  assert.equal(writes(), 0);
  for (const other of [await library(preferred("different"), studio), await library({}, studio, false),
    await library({ ["plates:" + digest + ":estimates"]: "damaged" }, studio)]) {
    assert.equal((await other.save(observed)).size, 0);
    assert.equal(other.writes(), 0);
  }
});

test("only the watched, verified repair can count a Studio copy, even when earlier jobs used the same file", async () => {
  const { db, save, writes } = await library({}, studio);
  const run = { ...finished, history_only: true as const };
  const prior = { ...run, id: "prior", finished: new Date(now - 600000).toISOString() };
  const tracker = completionTracker();
  const poll = () => tracker.reviews([studio], generation, ["p"], async () => [run, prior]);
  assert.deepEqual(await poll(), []);
  for (const change of [
    { plate_digest: undefined }, { plate_digest: digest }, { grams: 11.74 }, { grams: null },
    { colors: [] }, { started: undefined }, { success: false },
  ]) assert.equal((await save({ ...observed, run: { ...run, ...change } })).size, 0);
  assert.equal((await save({ ...observed, proof: undefined, run })).size, 0);
  const peer = "e".repeat(64);
  db.models.set(peer, { ...studio, project: { ...studio.project, digest: peer } });
  assert.equal((await save({ ...observed, run })).size, 0);
  db.models.delete(peer);
  tracker.observe(studio, generation, "p", "North", 2, review.seen, review.autoSince, proof);
  assert.deepEqual(await save(...await poll()), new Set([run.id]));
  assert.deepEqual(await poll(), []);
  assert.deepEqual(journal().map(event => event.run?.id), [run.id]);
  assert.deepEqual(journal()[0].run?.printerEstimate, proof.estimate);
  assert.equal(journal()[0].run?.automatic, true);
  assert.equal(projectSummary(studio).plan.outstanding, 0);
  assert.equal(writes(), 1);
});

test("a repaired pre-sliced print needs the actual G-code digest, never just a matching model or mass", async () => {
  const archive = "c".repeat(64);
  const run = { ...review.run, history_only: true as const, started: finished.started, plate_digest: archive };
  const prepared = { ...model, project: { ...model.project, enriched: true, slicedDigest: archive } };
  const { save, writes } = await library({}, prepared);
  for (const change of [
    { plate_digest: undefined }, { plate_digest: digest }, { plate_digest: "d".repeat(64) },
    { started: new Date(now - 5000).toISOString() }, { colors: [] }, { colors: ["#FFFFFF"] },
    { estimated: false }, { grams: null }, { grams: 12 }, { name: "Other" },
  ]) assert.equal((await save({ ...review, run: { ...run, ...change } })).size, 0);
  assert.deepEqual(await save({ ...review, run }), new Set([run.id]));
  assert.equal(journal()[0].run?.printerEstimate, undefined);
  assert.equal(writes(), 1);
  const design = await library();
  assert.equal((await design.save({ ...review, run: { ...run, plate_digest: digest } })).size, 0);
  const direct = await library({}, { ...model, project: { ...model.project, filename: "Forest .gcode.3mf" } });
  assert.deepEqual(await direct.save({ ...review, run: { ...run, plate_digest: digest } }), new Set([run.id]));
});

test("an earlier printer estimate cannot make the next copy count without its own proof", async () => {
  const { db, save } = await library({}, studio);
  await db.updatePreferences(scope, storage => { saveTargets(key, { sets: 2, perSet: {} }, storage); });
  const evidence = () => ({ ...proof, revision: db.versions.get(digest)! });
  assert.equal((await save({ ...observed, proof: evidence() })).size, 1);
  const next = { ...observed, seen: now + 30000, autoSince: now + 31000,
    run: { ...finished, id: "new", started: new Date(now + 10000).toISOString(), finished: new Date(now + 50000).toISOString() } };
  const link = (proof?: WatchedReview["proof"]) => linkConfirmedPrints(db, scope, generation, [{ ...next, proof }], now + 60000);
  assert.equal((await link()).size, 0);
  assert.equal((await link({ ...evidence(), estimate: { ...proof.estimate, profile: "Bambu Lab A1" } })).size, 0);
  assert.deepEqual(await link(evidence()), new Set(["new"]));
  assert.equal(projectSummary(studio).status, "completed");
});

for (const history_only of [undefined, true] as const) test(
  (history_only ? "a repaired" : "a proven") + " re-slice with dedicated support replaces only the projected estimate and Undo restores the first", async () => {
  const { db, save, writes } = await library({}, studio);
  await db.updatePreferences(scope, storage => { saveTargets(key, { sets: 2, perSet: {} }, storage); });
  const current = () => db.versions.get(digest)!;
  assert.deepEqual(await save({ ...observed, proof: { ...proof, revision: current() } }), new Set(["job"]));
  const support = { color: "#FFFFFF", material: "PLA-S", profileId: "GFS02" };
  const materials = [...proof.estimate.materials, { id: 3, grams: 1.45, support }];
  const estimate = { ...proof.estimate, digest: "e".repeat(64), materials, grams: 13.20 };
  const later = { ...observed, seen: now + 30000, autoSince: now + 31000,
    run: { ...finished, history_only, id: "second", plate_digest: estimate.digest, planned_grams: 13.20, grams: 13.20,
      started: new Date(now + 10000).toISOString(), finished: new Date(now + 50000).toISOString() } };
  const link = (slice: typeof proof.estimate) => linkConfirmedPrints(db, scope, generation,
    [{ ...later, proof: { ...proof, revision: current(), estimate: slice } }], now + 60000);
  for (const change of [
    { digest: proof.estimate.digest }, { grams: proof.estimate.grams },
    { materials: [...proof.estimate.materials, { id: 3, grams: 1.45 }] },
    { materials: [...proof.estimate.materials, { id: 3, grams: 1.45, support: { ...support, color: "#FDFDFD" } }] },
  ]) assert.equal((await link({ ...estimate, ...change })).size, 0);
  assert.equal(writes(), 2);
  const watched = { ...proof, revision: current(), estimate };
  const after = now + 60000;
  assert.equal(completedRun(studio, 2, later.seen, [later.run], after), undefined);
  assert.equal(completedRun(studio, 2, later.seen, [later.run], after, proof), undefined);
  const tracker = completionTracker();
  tracker.observe(studio, generation, "p", "North", 2, later.seen, later.autoSince, watched);
  const reviews = await tracker.reviews([studio], generation, ["p"], async () => [later.run, finished]);
  assert.deepEqual(await linkConfirmedPrints(db, scope, generation, reviews, after), new Set(["second"]));
  assert.deepEqual(journal().map(e => e.run?.printerEstimate), [proof.estimate, estimate]);
  assert.deepEqual(projectSummary(studio).project.plates[0].materials.at(-1), { id: 3, grams: 1.45, ...support });
  assert.equal(projectSummary(studio).status, "completed");
  await db.updatePreferences(scope, storage => { saveChanges(key, 2, undoAutomaticPrint(journal(), 1), storage); });
  assert.equal(projectSummary(studio).project.plates[0].grams, proof.estimate.grams);
  assert.equal(projectSummary(studio).project.plates[0].materials.length, 2);
});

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
