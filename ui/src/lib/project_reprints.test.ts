import test from "node:test";
import assert from "node:assert/strict";
import { paletteStorageKey } from "./inventory_palette_library";
import { journalEntries, planKey, saveChanges, undoAutomaticPrint } from "./inventory_plate_plan";
import { historyModel } from "./project_capture";
import { galleryRuns } from "./project_gallery";
import { capturedModelGroups, capturedStandardCost } from "./project_model_identity";
import { projectModelTotals } from "./project_model_totals";
import { modelData, ProjectRepository, type Patch } from "./project_repository";
import { reconcileReprints } from "./project_reprints";
import type { ProjectRun } from "./tauri_printer_client";

const scope = paletteStorageKey("test", false, null, 7)!;
const printer = { id: "test-printer", name: "North" };
const now = Date.parse("2026-12-30T16:00:00Z");
const time = (minutes: number) => new Date(now - minutes * 60000).toISOString();
const hash = (letter: string) => letter.repeat(64);

const first: ProjectRun = {
  id: "first", name: "Pendant", file: "Pendant.3mf", plate: 1, success: true,
  started: time(100), finished: time(80), seconds: 1200, grams: 2.61, planned_grams: 2.61,
  colors: ["#3F8E43"], estimated: true, archived_plate: true, plate_digest: hash("a"),
  preview_key: hash("1"), cost: { NOK: 0.76995 },
};
const second: ProjectRun = {
  ...first, id: "second", started: time(70), finished: time(50), grams: 2.51, planned_grams: 2.51,
  colors: ["#FFFFFF"], cost: null, standard_cost: { NOK: 0.502 },
  plate_digest: hash("b"), model_key: hash("f"), preview_key: hash("2"),
};
const third: ProjectRun = {
  ...first, id: "third", started: time(25), finished: time(5), plate_digest: hash("c"), model_key: hash("f"),
};
const pref = (value: unknown) => JSON.stringify({ value, version: 1 });
const enabled = { getItem: () => null, setItem: () => assert.fail() };

async function library({ remote = false, lost = false, other = false, root = second, change = {} }: {
  remote?: boolean; lost?: boolean; other?: boolean; root?: ProjectRun; change?: Record<string, string>;
} = {}) {
  const writes: Patch[][] = [];
  const rows = await Promise.all([first, root].map(async (run, position) => {
    const { project, event } = (await historyModel(run, printer.name, undefined, printer.id))!;
    const id = project.digest!;
    const fields = { "1": pref([event]), ...(run === root && {
      rounds: pref([{ closed: now - 30 * 60000, goal: { sets: 1, perSet: {} } }]),
      "round:1:printer": pref(printer.id), ...change,
    }) };
    const preferences = Object.fromEntries(Object.entries(fields).map(([k, v]) => ["plates:" + id + ":" + k, v]));
    return { id, revision: position + 1, deleted: false, album: null, has_original: false, preferences: JSON.stringify(preferences),
      model: modelData({ scope, saved: event.at, archived: false, project }) };
  }));
  let revision = rows.length;
  const db = new ProjectRepository(scope, { expected_library_id: "test", base_url: remote ? "https://host" : null, target_generation: 7 },
    async (_, request) => {
      if (request.op === "changes") return { rows, revisions: {}, original: null, more: false };
      assert.equal(request.op, "save");
      writes.push(request.entries);
      if (lost) throw Error("lost reply");
      const revisions: Record<string, number> = {};
      for (const patch of request.entries) {
        assert.deepEqual(Object.keys(patch).sort(), ["expected", "id", "preferences"]);
        revisions[patch.id] = ++revision;
      }
      return { rows: [], more: false, original: null, revisions };
    });
  await db.refresh();
  db.bind();
  const destination = rows[1].id;
  if (other) {
    const row = db.models.get(destination)!;
    db.models.set(hash("e"), { ...row, project: { ...row.project, digest: hash("e"), historyRun: undefined } });
  }
  const key = planKey(scope, destination)! + ":round:1";
  const history = () => galleryRuns([...db.models.values()], scope);
  const latest = () => history().find(item => item.project.digest === destination && !item.past)!;
  const sync = (runs = [first, root, third], settings = enabled) =>
    reconcileReprints(db, scope, 7, printer, runs, now, settings);
  return { db, sync, history, latest, writes, key };
}

test("a new slice closes the right repeat round, preserving both earlier journals and their prices", async () => {
  const { sync, history, latest, writes } = await library();
  await sync();
  await sync();
  assert.equal(writes.length, 1);
  const rows = history();
  assert.deepEqual(rows.map(row => row.history.covered), [1, 1, 1]);
  const printed = latest().history.prints[0].run!;
  assert.equal(printed.automatic, true);
  assert.equal(printed.id, third.id);
  assert.deepEqual(printed.colors, third.colors);
  const groups = capturedModelGroups(rows);
  const result = projectModelTotals(rows, groups, capturedStandardCost).get(rows[0])!;
  assert.equal(groups.size, 1);
  assert.deepEqual([result.covered, result.required, result.usage.count], [3,3,3]);
  assert.equal(result.usage.grams.toFixed(2), "7.73");
  assert.equal(result.usage.costs.get("NOK")!.toFixed(2), "1.54");
  assert.equal(result.combined?.get("NOK")?.toFixed(2), "2.04");
  assert.equal(rows.find(row => row.past)!.history.prints[0].run!.cost, null);
  const extra = await sync([first, second, third, { ...third, id: "extra", started: time(4), finished: time(1) }]);
  assert.deepEqual([...extra], ["extra"]);
  assert.equal(writes.length, 1);
});

test("an undo removes the connection, survives polling and does not remove source history", async () => {
  const { db, sync, latest, history, writes, key } = await library();
  await sync();
  await db.updatePreferences(scope, storage => {
    const entries = journalEntries(storage.getItem(key + ":1"))!;
    assert.ok(saveChanges(key, 1, undoAutomaticPrint(entries, 0), storage));
  });
  await sync();
  assert.equal(writes.length, 2);
  assert.equal(latest().history.covered, 0);
  assert.equal(history().flatMap(row => row.history.prints).length, 2);
  assert.equal([...capturedModelGroups(history()).values()][0].length, 2);
});

test("a verified legacy preview can identify a repeat but never override conflicting MakerWorld IDs", async () => {
  const { sync, latest } = await library({ root: { ...second, model_key: undefined, preview_key: first.preview_key } });
  await sync([first, { ...second, model_key: undefined, preview_key: first.preview_key }, third]);
  assert.equal(latest().history.covered, 1);
  const other = await library();
  const wrong = { ...third, model_key: hash("d"), preview_key: second.preview_key };
  await other.sync([first, second, wrong]);
  assert.equal(other.latest().history.covered, 0);
});

test("a name, color or total alone cannot link a reprint or recover a cancelled or stale job", async () => {
  for (const patch of [
    { success: false }, { archived_plate: false }, { history_only: true as const }, { plate_digest: undefined },
    { model_key: undefined }, { planned_grams: 3 }, { plate: 2 }, { name: "Other" }, { file: "Other.3mf" },
    { started: time(31) }, { grams: null }, { estimated: false }, { model_key: "invalid" },
  ]) {
    const { sync, latest } = await library();
    await sync([first, second, { ...third, ...patch }]);
    assert.equal(latest().history.covered, 0, JSON.stringify(patch));
  }
});

test("reconciliation respects printer, auto-link, conflicting plans, previous decisions, target and uncertain writes", async () => {
  for (const params of [{ other: true }, { change: { "round:1:printer": pref("south") } },
    { change: { ignoredEstimates: pref([third.id]) } }, { change: { "round:1:1": "bad" } }]) {
    const { sync, latest } = await library(params);
    await sync();
    assert.equal(latest().history.covered, 0);
  }
  const { db, sync, latest, writes } = await library();
  await reconcileReprints(db, scope, 8, printer, [first, second, third], now, enabled);
  assert.equal(writes.length, 0);
  for (const option of [{ enabled: false, since: 0 }, { enabled: true, since: now }])
    await sync(undefined, { ...enabled, getItem: () => pref(option) });
  await sync([first, second, third, third]);
  db.ignored.add(third.id);
  await sync();
  assert.equal(latest().history.covered, 0);
  const remote = await library({ remote: true });
  await remote.sync();
  assert.equal(remote.writes.length, 0);
  const lost = await library({ lost: true });
  await assert.rejects(lost.sync(), /lost reply/);
  await lost.sync();
  assert.equal(lost.writes.length, 1);
  assert.equal(lost.latest().history.covered, 0);
});
