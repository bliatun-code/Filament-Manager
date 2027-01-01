import assert from "node:assert/strict";
import test from "node:test";
import { reviewPrint, recordPrint, type Change, type Journal } from "./inventory_plate_plan";
import { productionTargets, singleSet } from "./inventory_plate_targets";
import { productionReport, projectHistory, wasteReport } from "./project_history";

const plates = [1, 2].map(index => ({ index, name: null, image: null, grams: 40, seconds: 900, materials: [] }));
const manual: Change = { stage: "completed", at: 2000 };
const run: Change = { ...manual, at: 5000, run: { id: "job", printer: "P1S", grams: 38.5, finished: new Date(1000).toISOString() } };
function history(journal: Journal) {
  return projectHistory(productionTargets(plates, journal, 2, singleSet));
}

test("timeline orders by actual finish, excludes duplicates and never counts surplus against the active plate", () => {
  const result = history({ 1: [run, run, { ...manual, copy: true }], 2: [{ stage: "waiting", at: 4000 }] });
  assert.deepEqual(result.prints.map(row => row.at), [2000, 1000]);
  assert.equal(result.covered, 1);
  assert.equal(result.required, 2);
  assert.equal(result.grams, 38.5);
  assert.equal(result.measured, 1);
});

test("reconciliation replaces one manual registration and undo restores it without inventing material use", () => {
  const copies = recordPrint([manual], { ...manual, at: 3000 }, true);
  const matched = recordPrint(copies, run);
  const result = history({ 1: matched, 2: [{ ...run, run: { ...run.run!, id: "other", grams: null } }] });
  assert.deepEqual(result.prints.map(row => [row.index, row.at]), [[1, 2000], [1, 1000], [2, 1000]]);
  assert.equal(result.measured, 1);
  const undone = history({ 1: matched.slice(0, -1) });
  assert.deepEqual(undone.prints.map(row => row.at), [3000, 2000]);
  assert.equal(undone.grams, null);
  assert.equal(undone.measured, 0);
});

test("a failed attempt adds time and cost without completing a waiting plate or consuming manual copies", () => {
  const entries: Change[] = [{ ...manual, copy: true }, { stage: "waiting", at: 4000 }];
  const failure: Change = { ...run, run: { ...run.run!, failed: true, seconds: 120, cost: { NOK: 7 } } };
  const linked = recordPrint(entries, failure);
  assert.equal(recordPrint(linked, failure), linked);
  const plan = productionTargets(plates, { 1: linked }, null, { sets: 2, perSet: {} });
  assert.equal(plan.stage(1), "waiting");
  assert.equal(plan.jobs, 1);
  assert.equal(plan.rows.get(1)?.manual, 1);
  const result = productionReport(projectHistory(plan), plates, plan.readySets);
  assert.equal(result.total.failed, 1);
  assert.equal(result.total.seconds, 120);
  assert.equal(result.total.plannedSeconds, 900);
  assert.equal(result.total.priced, 1);
  assert.equal(result.failures.costs.get("NOK"), 7);
  assert.equal(result.perSet, null);
  assert.equal(history({ 1: linked.slice(0, -1) }).prints.length, 1);
});

test("cost per complete set includes reprints and failures, never mixes currencies or treats missing costs as free", () => {
  const job = (id: string, failed = false): Change => ({ ...run, run: { ...run.run!, id, failed, estimated: false,
    seconds: 800, cost: { NOK: 2, EUR: 1 } } });
  const journal = { 1: [job("a"), job("b"), job("c"), job("d", true)], 2: [job("e"), job("f")] };
  const data = history(journal);
  const report = productionReport(data, plates, 2);
  assert.equal(data.surplus, 3);
  assert.equal(report.total.completed, 5);
  assert.equal(report.total.failed, 1);
  assert.equal(report.total.plannedGrams, 200);
  assert.equal(report.total.grams, 231);
  assert.equal(report.total.estimated, false);
  assert.equal(report.perSet?.get("NOK"), 6);
  assert.equal(report.perSet?.get("EUR"), 3);
  assert.equal(report.rows[0].costs.get("NOK"), 8);
  assert.equal(productionReport(history({ ...journal, 2: [run] }), plates, 1).perSet, null);
});

test("older links only pick up duration and price from the same finished job", () => {
  const plan = productionTargets(plates, { 1: [run] }, null, singleSet);
  const live = { ...run.run!, name: "Test", file: null, plate: 1, success: true, estimated: true, cost: { NOK: 5 }, seconds: 300 };
  assert.equal(projectHistory(plan, new Map([[1,[live]]])).prints[0].run?.seconds, 300);
  assert.equal(projectHistory(plan, new Map([[1,[{ ...live, finished: "2026-12-01T00:00:00Z" }]]])).prints[0].run?.cost, undefined);
  const saved = productionTargets(plates, { 1: [{ ...run, run: { ...run.run!, cost: { NOK: 0 } } }] }, null, singleSet);
  assert.deepEqual(projectHistory(saved, new Map([[1, [live]]])).prints[0].run?.cost, { NOK: 0 });
});

test("red shoes stay in costs but only the black reprint completes the set", () => {
  const red = { ...run, run: { ...run.run!, id:"red", grams:4.96, seconds:1200, cost:{ NOK: 1.2 } } };
  const black = { ...red, run: { ...red.run, id:"black", cost:{ NOK:1.3 } } };
  const rejected = reviewPrint([red], 0, "color", 6000);
  const running = productionTargets(plates, {1:rejected}, 1, singleSet);
  assert.equal(running.jobs, 0);
  assert.equal(running.outstanding, 2);
  assert.equal(running.future, 1);
  assert.equal(running.stage(1), "planned");
  assert.equal(recordPrint(rejected, red), rejected);
  const next = recordPrint(rejected, black);
  const plan = productionTargets(plates, {1:next, 2:[{ ...black, run:{...black.run, id:"other"} }]}, null, singleSet);
  assert.equal(plan.readySets, 1);
  const result = productionReport(projectHistory(plan), plates, plan.readySets);
  assert.equal(result.total.failed, 0);
  assert.equal(result.total.rejected, 1);
  assert.equal(result.misprints.grams, 4.96);
  assert.equal(result.total.completed, 2);
  assert.equal(result.rows[0].seconds, 2400);
  assert.equal(result.perSet?.get("NOK"), 3.8);
  assert.equal(history({1:reviewPrint(next, 0, null)}).surplus, 1);
  assert.equal(history({1:next}).surplus, 0);
  assert.equal(history({1:next.slice(0,1)}).covered, 1);
  assert.equal(history({1:next}).prints.find(p=>p.run?.id==="red")?.defect,"color");
});

test("a rejected manual copy is not reconciled against the next successful job", () => {
  const marked = reviewPrint([manual], 0, "other");
  const linked = recordPrint(marked, run);
  assert.equal(history({1:linked}).prints.length, 2);
  assert.equal(history({1:linked}).covered, 1);
  const reconciled = recordPrint([manual], run);
  assert.equal(history({1:reviewPrint(reconciled, 1, "color")}).covered, 0);
  assert.equal(history({1:reviewPrint(reconciled, 1, "color")}).prints.length, 1);
});

test("waste counts a rejected session once across projects and excludes accepted reprints", () => {
  const red = { ...run, run: { ...run.run!, grams: 4.96, seconds: 1220, cost: { NOK: 1.24 } } };
  const black = { ...red, run: { ...red.run, id: "black" } };
  const first = { label: "A", prints: history({ 1: [...reviewPrint([red], 0, "color"), black] }).prints };
  const second = { label: "B", prints: history({ 2: reviewPrint([red], 0, "color") }).prints };
  const { total, rows } = wasteReport([first, second], "cause");
  assert.equal(total.count, 1);
  assert.equal(total.grams, 4.96);
  assert.equal(total.seconds, 1220);
  assert.equal(total.costs.get("NOK"), 1.24);
  assert.equal(rows[0].key, "color");
  assert.equal(wasteReport([first], "printer").rows[0].key, "P1S");
  assert.equal(wasteReport([second], "plate").rows[0].key, "2");
  assert.equal(wasteReport([{ ...first, prints: history({ 1: [red, black] }).prints }], "cause").total.count, 0);
});

test("failed jobs and manual defects retain partial coverage and separate currencies", () => {
  const failure = { ...run, run: { ...run.run!, failed: true, cost: { EUR: 2, NOK: 6 }, estimated: false } };
  const sources = [
    { label: "A", prints: history({ 1: [failure] }).prints },
    { label: "B", prints: history({ 2: reviewPrint([manual], 0, "other") }).prints },
  ];
  const { total, rows } = wasteReport(sources, "project");
  assert.deepEqual(rows.map(r => r.key), ["A", "B"]);
  assert.equal(total.count, 2);
  assert.equal(total.priced, 1);
  assert.equal(total.weighed, 1);
  assert.equal(total.timed, 0);
  assert.equal(total.estimated, false);
  assert.deepEqual([...total.costs], [["EUR", 2], ["NOK", 6]]);
  assert.deepEqual(wasteReport(sources, "cause").rows.map(r => r.key), ["failed", "other"]);
  assert.equal(wasteReport(sources, "printer").rows[1].key, undefined);
});

test("a zero placeholder on a successful link is missing usage until the same job has a verified estimate", () => {
  const linked = { ...run, run: { ...run.run!, grams: 0, estimated: true } };
  const plan = productionTargets(plates, { 1: [linked] }, null, singleSet);
  const before = projectHistory(plan);
  assert.equal(before.measured, 0);
  assert.equal(before.grams, null);
  assert.equal(before.prints[0].run?.grams, null);
  const recorded = { ...linked.run, grams: 144.34, name: "Test", file: null, plate: 1, success: true };
  const after = projectHistory(plan, new Map([[1, [recorded]]]));
  assert.equal(after.grams, 144.34);
  assert.equal(after.measured, 1);
  assert.equal(linked.run.grams, 0);
});
