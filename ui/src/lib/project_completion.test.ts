import assert from "node:assert/strict";
import test from "node:test";
import { completedRun, completionSignal, completionTracker } from "./project_completion";

const model = { scope:"library", archived:false, saved:1, project:{
  digest:"a".repeat(64), filename:"Demo.3mf", printer:null,
  plates:[{ index:3, grams:4.96, seconds:1231, image:null, name:null, materials:[] }],
} };
const now = Date.now();
const black = { id:"black", plate:3, success:true, finished:new Date(now).toISOString(),
  name:"Demo_plate_3", file:"Demo_plate_3.3mf", grams:4.96, colors:["#000000"] };
const red = { ...black, id:"red", colors:["#C12E1F"], finished:new Date(now-3600000).toISOString() };

test("same plate and weight do not misidentify a prior print as a completed reprint", () => {
  const match = (rows: typeof black[]) => completedRun(model, 3, now-30000, rows, now);
  assert.equal(match([red]), undefined);
  assert.equal(match([red,black])?.id, "black");
  assert.equal(match([red,{...black, success:false}]), undefined);
  assert.equal(match([black,{...black, id:"ambiguous"}]), undefined);
  assert.equal(match([{...black, plate:4}]), undefined);
});

test("a delayed result can be reviewed only for the printer and generation that observed it", async () => {
  const tracker = completionTracker();
  tracker.observe(model, 3, "p", "P1S", 3, now-30000);
  const load = async () => [red,black];
  assert.deepEqual(await tracker.reviews([model],3,["other"],load), []);
  assert.deepEqual(await tracker.reviews([model],3,["p"],async () => [red]), []);
  assert.equal((await tracker.reviews([model],3,["p"],load))[0]?.run.id, "black");
  assert.deepEqual(await tracker.reviews([model],4,["p"],load), []);
  assert.deepEqual(await tracker.reviews([model],3,["p"],load), []);
});

const cleared = { online: true, mqtt_connected: true, gcode_state: null, progress_percent: null, remaining_minutes: null };

test("only connected terminal or cleared reports trigger a history check", () => {
  assert.equal(completionSignal(cleared), "cleared");
  assert.equal(completionSignal({ ...cleared, gcode_state: " " }), "cleared");
  for (const gcode_state of ["FINISH", "finished", "IDLE", "FAILED"]) {
    assert.equal(completionSignal({ ...cleared, gcode_state }), "terminal");
  }
  for (const gcode_state of ["RUNNING", "PREPARE", "PAUSE", "UNKNOWN"]) {
    assert.equal(completionSignal({ ...cleared, gcode_state }), null);
  }
  assert.equal(completionSignal(null), null);
  assert.equal(completionSignal({ ...cleared, online: false }), null);
  assert.equal(completionSignal({ ...cleared, mqtt_connected: false }), null);
  assert.equal(completionSignal({ ...cleared, progress_percent: 99 }), null);
  assert.equal(completionSignal({ ...cleared, remaining_minutes: 0 }), null);
});

test("a missed FINISH retries delayed history only for a recent watch and caches one review", async () => {
  const tracker = completionTracker();
  const ids = completionSignal(cleared) ? ["p", "idle", "expired"] : [];
  let reads = 0;
  const check = () => tracker.reviews([model], 3, ids, async id => {
    assert.equal(id, "p");
    reads++;
    if (reads === 1) throw new Error("History unavailable");
    return reads === 2 ? [red, { ...black, success: false }] : [red, black];
  });
  tracker.observe(model, 3, "expired", "P1S", 3, now - 301000);
  assert.deepEqual(await check(), []);
  assert.equal(reads, 0);
  tracker.observe(model, 3, "p", "P1S", 3, now - 46000);
  assert.deepEqual(await check(), []);
  assert.deepEqual(await check(), []);
  assert.deepEqual((await check()).map(r => r.run.id), ["black"]);
  assert.deepEqual((await check()).map(r => r.run.id), ["black"]);
  assert.equal(reads, 3);
});

test("Studio's named plate can be reviewed after completion, keeping conflicts and duplicate labels unresolved", () => {
  const plate = { ...model.project.plates[0], index: 1, name: "Roll clip", grams: 21.57 };
  const project = { ...model.project, filename: "Paper_Roll.3mf", plates: [plate] };
  const entry = { ...model, project };
  const run = { ...black, plate: 1, name: "Paper_Roll_Roll clip", file: "Paper_Roll_Roll clip.gcode.3mf",
    planned_grams: 21.57, grams: 21.57 };
  const review = (job: Partial<typeof run> | { plate: null } | { file: null }) =>
    completedRun(entry, 1, now - 10000, [{ ...run, ...job }], now);
  assert.equal(review({})?.id, run.id);
  assert.equal(review({ file: null })?.id, run.id);
  assert.equal(review({ plate: null })?.id, run.id);
  assert.equal(review({ plate: 2 }), undefined);
  assert.equal(review({ planned_grams: 20 }), undefined);
  assert.equal(review({ file: "Paper_Roll_plate_2.3mf" }), undefined);
  const duplicate = { ...project, plates: [plate, { ...plate, index: 3, grams: 14 }] };
  assert.equal(completedRun({ ...model, project: duplicate }, 1, now - 10000, [{ ...run, plate: null }], now), undefined);
});

test("an abort or another execution after the live observation rules out an automatic link", async () => {
  for (const gcode_state of ["FAILED", "stop", "STOPPED", "CANCEL", "CANCELLED", "CANCELED", "ABORT", "ABORTED"]) {
    assert.equal(completionSignal({ ...cleared, gcode_state }), "terminal");
  }
  for (const abort of [true, false]) {
    const tracker = completionTracker();
    tracker.observe(model, 3, "p", "P1S", 3, now - 30000, now - 25000);
    if (abort) tracker.manualOnly("p");
    const failed = { ...black, id: "other", success: false };
    const result = await tracker.reviews([model], 3, ["p"], async () => abort ? [black] : [failed, black]);
    assert.equal(result[0]?.run.id, "black");
    assert.equal(result[0].autoSince, undefined);
  }
});
