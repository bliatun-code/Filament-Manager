import assert from "node:assert/strict";
import test from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, readJournal } from "./inventory_plate_plan";
import { replaceModel } from "./inventory_plate_revision";
import { historyModel } from "./project_capture";
import { galleryRuns } from "./project_gallery";
import { wasteReport } from "./project_history";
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
  assert.equal(printers.run(saved).printer, "Aurora");
  for (const change of [{ id: "other" }, { printerId: "other" }, { finished: "other" }, { failed: true }, { grams: 12 }]) {
    const different = { ...saved, ...change };
    assert.equal(printers.run(different).grams, different.grams);
  }
  assert.equal(saved.grams, 0);
});
