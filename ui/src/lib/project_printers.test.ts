import assert from "node:assert/strict";
import test from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, readJournal } from "./inventory_plate_plan";
import { replaceModel } from "./inventory_plate_revision";
import { historyModel } from "./project_capture";
import { galleryRuns } from "./project_gallery";
import { productionReport, wasteReport } from "./project_history";
import { historyGroups } from "./project_history_identity";
import { inspirationDeck } from "./project_inspiration";
import { projectSummary } from "./project_library";
import { ProjectRepository } from "./project_repository";

const host = "https://host.test";
const target = { expected_library_id: "lib", base_url: host, target_generation: 1 };
const scope = paletteStorageKey("lib", true, host, 1)!;
const packed = (value: unknown) => JSON.stringify({ version: 1, value });

async function capture(run: string, revision: number, name: string, id?: string, file = "Snowman.3mf") {
  const job = { file, name: file, id: run, finished: "2026-12-10T08:00:00Z", success: true, grams: 20, plate: 1 };
  const { project, event } = (await historyModel(job, name, undefined, id))!;
  const key = project.digest!;
  const model = JSON.stringify({ project, saved: event.at, archived: false });
  const preferences = JSON.stringify({ ["plates:" + key + ":1"]: packed([event]) });
  return { id: key, revision, model, preferences, album: null, has_original: false, deleted: false };
}

const empty = { revisions: {}, original: null, more: false };

test("a name-only Host refresh updates an open gallery across pages, without editing old journals", async () => {
  const old = await capture("old", 1, "Brutus");
  const newer = await capture("new", 2, "Desk", "a");
  const other = await capture("other", 3, "Desk", "b");
  const orphan = await capture("missing", 4, "Desk");
  let names = { a: "Brutus", b: "Desk" };
  const db = new ProjectRepository(scope, target, async (source, request) => {
    assert.equal(source, target);
    assert.equal(request.op, "changes");
    if (!request.after) return { ...empty, rows: [old], run_printers: { old: "a" }, printer_names: names, more: true };
    return { ...empty, rows: request.after === 1 ? [newer, other, orphan] : [], printer_names: names };
  });
  await db.refresh();
  db.bind();
  const entries = [...db.models.values()];
  const raw = JSON.stringify(entries);
  const gallery = () => galleryRuns(entries, scope);
  const first = gallery().find(row => row.project.historyRun === "new")!;
  assert.equal(first.project.historyPrinterId, "a");
  assert.equal(first.history.prints[0].run?.printerId, "a");
  assert.equal(first.historyPrinter?.name, "Brutus");
  const { repeated, singles } = historyGroups(gallery());
  assert.equal(repeated.length, 1);
  assert.deepEqual(repeated[0][1].map(r => r.project.historyRun), ["old", "new"]);
  assert.deepEqual(singles.map(r => r.project.historyRun), ["other", "missing"]);

  const close = db.edit();
  let updates = 0;
  const unsubscribe = db.printers.subscribe(() => { updates++; });
  names = { a: "Desk", b: "Desk" };
  assert.ok(await db.refresh());
  assert.equal(await db.refresh(), false);
  assert.equal(updates, 1);
  const after = gallery();
  assert.ok(after.every(r => r.historyPrinter?.name === "Desk" && r.history.prints[0].run?.printer === "Desk"));
  assert.equal(historyGroups(after).repeated[0][0], repeated[0][0]);
  assert.equal(historyGroups(after).singles.length, 2);
  assert.equal(inspirationDeck(after, undefined, new Set(), new Date(2026, 11, 17)).length, 3);
  assert.equal(db.saveState, "saved");
  assert.equal(db.versions.get(old.id), 1);
  assert.equal(JSON.stringify(entries), raw);
  assert.equal(readJournal(planKey(scope, old.id), [1])[1][0].run?.printer, "Brutus");
  unsubscribe();
  close();
});

test("failed and rejected prints group by printer across rounds, even when two printers share a name", async () => {
  const row = await capture("seed", 1, "Brutus");
  const model = JSON.parse(row.model);
  delete model.project.historyRun;
  model.project.printer = "Bambu Lab P1S 0.4 nozzle";
  row.model = JSON.stringify(model);
  const prefix = "plates:" + row.id;
  const failed = (id: string, printer: string, printerId?: string) => ({
    stage: "planned", at: 1, run: { id, printer, printerId, failed: true, grams: 7, finished: "2026-12-09T08:00:00Z" },
  });
  row.preferences = JSON.stringify({
    [prefix + ":rounds"]: packed([{ closed: 2, goal: { sets: 1, perSet: {} } }]),
    [prefix + ":1"]: packed([failed("old", "Brutus")]),
    [prefix + ":round:1:1"]: packed([
      failed("other", "Desk", "b"),
      { stage: "completed", at: 3, defect: "color",
        run: { id: "new", printer: "Brutus", printerId: "a", grams: 8, finished: "2026-12-10T08:00:00Z" } },
    ]),
  });
  const db = new ProjectRepository(scope, target, async () => ({ ...empty, rows: [row],
    run_printers: { old: "a" }, printer_names: { a: "Desk", b: "Desk" } }));
  await db.refresh();
  db.bind();
  const runs = galleryRuns([...db.models.values()], scope);
  assert.equal(runs.length, 2);
  assert.ok(runs.every(r => r.project.printer === model.project.printer && !r.historyPrinter));
  const sources = runs.map(r => ({ label: "Snowman", prints: r.history.prints }));
  const { rows, total } = wasteReport(sources, "printer");
  assert.equal(total.grams, 22);
  assert.deepEqual(rows.map(r => [r.printerId, r.key, r.count, r.grams]), [["a", "Desk", 2, 15], ["b", "Desk", 1, 7]]);
});

test("the same session and printer IDs cannot leak names between Hosts, libraries or generations", async () => {
  const row = await capture("same", 1, "Brutus", "a", "plate_1.3mf");
  async function connect(library: string, address: string, generation: number, name?: string) {
    const key = paletteStorageKey(library, true, address, generation)!;
    const db = new ProjectRepository(key, { base_url: address, expected_library_id: library, target_generation: generation },
      async () => ({ ...empty, rows: [row], printer_names: name ? { a: name } : undefined }));
    await db.refresh();
    db.bind();
    return db.models.get(row.id)!;
  }
  const entries = await Promise.all([connect("lib", host, 1, "First"), connect("lib", host, 2, "Second"),
    connect("lib", "https://other.test", 1, "Third"), connect("different", host, 1)]);
  assert.deepEqual(entries.map(m => projectSummary(m).historyPrinter?.name), ["First", "Second", "Third", "Brutus"]);
  assert.match(projectSummary(entries[0]).displayName, /^First · /);

  const source = { ...entries[0].project, filename: "Model.3mf", digest: "c".repeat(64), printer: "A1 0.4 nozzle",
    historyRun: undefined, historyPrinterId: undefined, historyName: undefined };
  const updated = replaceModel(scope, entries[0].project, source)!;
  assert.equal(updated.historyPrinterId, "a");
  assert.equal(updated.printer, source.printer);
  assert.equal(projectSummary({ ...entries[0], project: updated }).historyPrinter?.name, "First");
});

test("a history-only receipt follows the job across renames and cannot replace recorded consumption", () => {
  const { printers } = new ProjectRepository(scope, target);
  const saved = { id: "boat", printer: "Old name", printerId: "p1", finished: "2026-01-24T12:30:00Z", grams: 0 };
  const fresh = { ...saved, name: "Boat v2.324", file: null, plate: 1, grams: 144.34, estimated: true, success: true };
  assert.ok(printers.update({ run_usage: { boat: ["p1", fresh] } }));
  assert.equal(printers.update({ run_usage: { boat: ["p1", fresh] } }), false);
  assert.ok(printers.update({ printer_names: { p1: "Aurora" } }));
  assert.equal(printers.run(saved).grams, 144.34);
  assert.deepEqual(printers.run({ ...saved, cost: { NOK: 0 } }).cost, { NOK: 0 });
  assert.equal(printers.run(saved).printer, "Aurora");
  for (const change of [{ id: "other" }, { printerId: "other" }, { finished: "other" }, { failed: true }, { grams: 12 }]) {
    const different = { ...saved, ...change };
    assert.equal(printers.run(different).grams, different.grams);
  }
  assert.equal(saved.grams, 0);
});

test("an RFID price refreshes a completed card without a project edit or a second material charge", async () => {
  const saved = { id: "print", printer: "Desk", printerId: "p", finished: "2026-12-10T08:00:00Z", grams: 2.51,
    estimated: true, seconds: 184, automatic: true };
  const card = await capture(saved.id, 1, saved.printer, saved.printerId);
  card.preferences = JSON.stringify({ ["plates:" + card.id + ":1"]: packed([
    { stage: "completed", at: Date.parse(saved.finished), run: saved },
  ]) });
  const priced = { ...saved, name: "Snowman", file: null, success: true, plate: 1, cost: { NOK: 0.502 },
    seconds: 212, colors: ["#224466"], filaments: ["Blue PLA"] };
  const db = new ProjectRepository(scope, target, async (_, request) => {
    assert.equal(request.op, "changes");
    if (!request.after) return { ...empty, rows: [card] };
    return { ...empty, rows: [], run_usage: { print: ["p", priced] } };
  });
  await db.refresh();
  db.bind();
  const close = db.edit();
  const gallery = () => galleryRuns([...db.models.values()], scope)[0];
  assert.equal(gallery().history.prints[0].run?.cost, undefined);
  assert.ok(await db.refresh());
  assert.equal(await db.refresh(), false);
  const { history, project } = gallery();
  const report = productionReport(history, project.plates, 1).total;
  assert.deepEqual([report.grams, report.priced, report.count, report.costs.get("NOK")], [2.51, 1, 1, 0.502]);
  assert.deepEqual(history.prints[0].run, { ...saved, cost: priced.cost, colors: priced.colors, filaments: priced.filaments });
  assert.deepEqual(readJournal(planKey(scope, card.id), [1])[1][0].run, saved);
  assert.equal(db.versions.get(card.id), 1);
  assert.equal(db.saveState, "saved");
  close();
});

test("an RFID price only fills the exact settled plate and never replaces saved choices", () => {
  const { printers } = new ProjectRepository(scope, target);
  const saved = { id: "print", printer: "Desk", printerId: "p", finished: "2026-12-10T08:00:00Z", grams: 2.51,
    estimated: true, colors: ["#000000"], filaments: ["Original"] };
  const job = { ...saved, name: "Snowman", file: null, success: true, plate: 2, cost: { NOK: 0.502 },
    colors: ["#224466"], filaments: ["Blue PLA"] };
  assert.ok(printers.update({ run_usage: { print: ["p", job] } }));
  assert.deepEqual(printers.run(saved, 2), { ...saved, cost: job.cost });
  assert.deepEqual(printers.run(saved, 1), saved);
  for (const patch of [{ id: "other" }, { printerId: "other" }, { printerId: undefined }, { finished: "2026-12-10T08:00:01Z" },
    { failed: true }, { grams: 2.50 }, { estimated: false }, { cost: { NOK: 0 } }]) {
    const different = { ...saved, ...patch };
    assert.deepEqual(printers.run(different, 2), different);
  }
  const failed = { ...saved, id: "failed", failed: true };
  printers.update({ run_printers: { print: "p" } });
  assert.equal(printers.run({ ...saved, printerId: undefined }, 2).cost, undefined);
  assert.ok(printers.update({ run_usage: { failed: ["p", { ...job, id: "failed", success: false }] } }));
  assert.deepEqual(printers.run(failed, 2), { ...failed, cost: job.cost });
  for (const other of [{ ...failed, failed: false }, { ...failed, grams: 0 }, { ...failed, grams: 2.52 }]) {
    assert.deepEqual(printers.run(other, 2), other);
  }
});

test("only an explicit missing price withdraws the dynamic cost and keeps the job metadata", () => {
  const { printers } = new ProjectRepository(scope, target);
  const saved = { id: "print", printerId: "p", printer: "Meadow", finished: "2025-04-12T12:00:00Z", grams: 5.13, estimated: true, failed: true };
  const job = { ...saved, name: "Windmill", plate: 1, file: null, success: false, cost: { NOK: 1.37 },
    colors: ["#118AC7"], filaments: ["Azure PLA"] };
  const receipt = () => printers.update({ run_usage: { print: ["p", job] } });
  receipt();
  let notifications = 0;
  const stop = printers.subscribe(() => notifications++);
  assert.equal(printers.update({}), false);
  assert.equal(printers.update({ run_usage: {}, run_cost_missing: ["other"] }), false);
  assert.deepEqual(printers.run(saved, 1).cost, job.cost);
  const missing = { run_cost_missing: ["print", "print"] };
  assert.ok(printers.update(missing));
  assert.equal(printers.update(missing), false);
  assert.equal(notifications, 1);
  assert.deepEqual(printers.run(saved, 1), { ...saved, colors: job.colors, filaments: job.filaments });
  assert.deepEqual(printers.run({ ...saved, cost: { NOK: 0 } }, 1).cost, { NOK: 0 });
  assert.ok(receipt());
  assert.equal(notifications, 2);
  assert.deepEqual(printers.run(saved, 1).cost, { NOK: 1.37 });
  stop();
});

test("an old measured AMS job gains the verified price through its Host session, without changing the journal", async () => {
  const saved = { id: "measured", printer: "Desk", finished: "2026-06-01T00:00:00.000Z", grams: 110, estimated: false, cost: null };
  const row = await capture(saved.id, 1, saved.printer);
  row.preferences = JSON.stringify({ ["plates:" + row.id + ":1"]: packed([
    { stage: "completed", at: Date.parse(saved.finished), run: saved },
  ]) });
  const priced = { ...saved, name: "Clip", plate: null, file: null, success: true, cost: { NOK: 37.29 }, colors: ["#FFC72C"] };
  const db = new ProjectRepository(scope, target, async (_, request) => {
    assert.equal(request.op, "changes");
    if (!request.after) return { ...empty, rows: [row] };
    return { ...empty, rows: [], printer_names: { p: "Renamed" },
      run_printers: { measured: "p" }, run_usage: { measured: ["p", priced] } };
  });
  await db.refresh();
  db.bind();
  const close = db.edit();
  const gallery = () => galleryRuns([...db.models.values()], scope)[0];
  assert.equal(gallery().history.prints[0].run?.cost, null);
  assert.ok(await db.refresh());
  assert.equal(await db.refresh(), false);
  const { history, project } = gallery();
  assert.deepEqual(history.prints[0].run, { ...saved, printerId: "p", printer: "Renamed", cost: priced.cost,
    colors: priced.colors, filaments: undefined });
  const total = productionReport(history, project.plates, 1).total;
  assert.deepEqual([total.grams, total.priced, total.costs.get("NOK")], [110, 1, 37.29]);
  assert.deepEqual(readJournal(planKey(scope, row.id), [1])[1][0].run, saved);
  assert.equal(db.versions.get(row.id), 1);
  close();
});

test("measured plate jobs need a saved printer and exact plate, including interrupted jobs", () => {
  const { printers } = new ProjectRepository(scope, target);
  const saved = { id: "print", printerId: "p", printer: "Meadow", finished: "2025-04-15T12:00:00.000Z", grams: 57, estimated: false };
  const job = { ...saved, name: "Windmill", file: null, plate: 2, planned_grams: 61.25, success: true, cost: { NOK: 16.88 } };
  printers.update({ run_printers: { print: "p" }, run_usage: { print: ["p", job] } });
  assert.deepEqual(printers.run(saved, 2).cost, job.cost);
  assert.equal(printers.run(saved, 1).cost, undefined);
  assert.equal(printers.run(saved).cost, undefined);
  for (const patch of [{ printerId: undefined }, { printerId: "other" }, { grams: 58 }, { estimated: true },
    { finished: "2025-04-15T12:00:01.000Z" }, { failed: true }]) {
    assert.equal(printers.run({ ...saved, ...patch }, 2).cost, undefined);
  }
  printers.update({ run_usage: { print: ["p", { ...job, success: false }] } });
  assert.deepEqual(printers.run({ ...saved, failed: true }, 2).cost, job.cost);
  assert.equal(printers.run(saved, 2).cost, undefined);
  printers.update({ run_usage: { print: ["p", { ...job, grams: 56.99 }] } });
  assert.equal(printers.run({ ...saved, grams: 56.99 }, 2).cost, undefined);
});

test("a measured price requires the same owner, result, finished time and whole grams", () => {
  const { printers } = new ProjectRepository(scope, target);
  const saved = { id: "measured", printer: "Desk", finished: "2026-06-01T00:00:00.000Z", grams: 40, estimated: false };
  const job = { ...saved, name: "Clip", file: null, plate: null, success: true, cost: { NOK: 13.56 } };
  printers.update({ run_usage: { measured: ["p", job] } });
  assert.deepEqual(printers.run(saved, 1), saved);
  assert.deepEqual(printers.run({ ...saved, printerId: "p" }, 1).cost, job.cost);
  printers.update({ run_printers: { measured: "other" } });
  assert.equal(printers.run(saved, 1).cost, undefined);
  printers.update({ run_printers: { measured: "p" } });
  for (const patch of [{ id: "other" }, { printerId: "other" }, { finished: "2026-06-01T00:00:01.000Z" },
    { failed: true }, { grams: 39 }, { grams: 0 }, { grams: null }, { estimated: true }, { estimated: undefined }]) {
    assert.equal(printers.run({ ...saved, ...patch }, 1).cost, undefined);
  }
  assert.deepEqual(printers.run({ ...saved, cost: { NOK: 0 } }, 1).cost, { NOK: 0 });
  for (const patch of [{ plate: 1 }, { estimated: true }, { planned_grams: 40 }, { archived_plate: true }]) {
    printers.update({ run_usage: { measured: ["p", { ...job, ...patch }] } });
    assert.equal(printers.run(saved, 1).cost, undefined);
  }
  printers.update({ run_usage: { measured: ["p", { ...job, success: false }] } });
  assert.equal(printers.run(saved, 1).cost, undefined);
  assert.deepEqual(printers.run({ ...saved, failed: true }, 1).cost, job.cost);
});
