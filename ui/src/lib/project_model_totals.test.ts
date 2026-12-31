import assert from "node:assert/strict";
import test from "node:test";
import { planKey, saveChanges, type Change } from "./inventory_plate_plan";
import { paletteStorageKey } from "./inventory_palette_library";
import { galleryRuns } from "./project_gallery";
import type { SavedModel } from "./project_library";
import { capturedModelGroups, capturedStandardCost, saveProof } from "./project_model_identity";
import { modelCount, projectCardColors, projectModelTotals } from "./project_model_totals";
import { saveProjectName } from "./project_name";
import { bindProjectPreferences } from "./project_preferences";
import { journalKey, startRound } from "./project_rounds";

const green = "#238433";
const white = "#FFFFFF";
const model = "d".repeat(64);
const scope = paletteStorageKey("group totals", false, null, 1)!;

function receipt(id: string, color: string, grams: number, cost?: Record<string, number>): Change {
  const at = 1700000000000 + Number(id) * 60000;
  return { at, stage: "completed", run: { id, colors: [color], estimated: true, grams, cost,
    printerId: "printer", printer: "Workshop", finished: new Date(at).toISOString() } };
}

function fixture() {
  const data = new Map<string, string>();
  const memory = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  bindProjectPreferences(scope, memory);
  const rows: SavedModel[] = [];
  function add(letter: string, event: Change, captured = true) {
    const run = event.run!;
    const digest = letter.repeat(64);
    const key = planKey(scope, digest)!;
    const project = { digest, filename: "Marvin.gcode.3mf", printer: "Workshop",
      ...(captured && { historyRun: run.id, historyPrinterId: "printer" }),
      plates: [{ index: 1, name: null, image: null, grams: run.grams, seconds: 360,
        materials: [{ id: 1, material: "PLA", color: run.colors![0], grams: run.grams }] }] };
    rows.push({ scope, saved: event.at, archived: false, project });
    assert.ok(saveChanges(key, 1, [event], memory));
    if (captured) assert.ok(saveProof(key, { id: run.id, finished: run.finished, grams: run.grams, model,
      printer: "printer", plate: 1, preview: letter.repeat(64) }, memory));
    return { key, project };
  }
  const first = receipt("1", green, 10, { NOK: 0.74 });
  const second = receipt("2", white, 11, { NOK: 0.80 });
  const third = receipt("3", green, 8);
  third.run!.automatic = true;
  const a = add("a", first);
  const b = add("b", second);
  assert.ok(startRound(b.key, 0, memory, b.project));
  const next = journalKey(b.key, 1)!;
  assert.ok(saveProof(b.key, { id: "3", grams: 8, finished: third.run!.finished, model,
    printer: "printer", plate: 1, standard: { NOK: 0.50 } }, memory));
  const read = () => {
    const library = galleryRuns(rows, scope);
    const groups = projectModelTotals(library, capturedModelGroups(library), capturedStandardCost);
    return { library, groups, group: [...groups.values()][0] };
  };
  return { data, memory, first, second, third, a, b, next, add, read };
}

test("the first capture names the group across new filenames, archived rounds and library sort orders", () => {
  const { a, b, memory, add, read } = fixture();
  b.project.filename = "0.20mm_PETG_Marvin.3mf";
  assert.equal(read().group.title, "Marvin");
  assert.ok(startRound(a.key, 0, memory, a.project));
  const latest = add("c", receipt("4", white, 11));
  latest.project.filename = "Winter_Keychain.3mf";
  const { library, group } = read();
  assert.ok(library.some(row => row.past && row.project.historyRun === "1"));
  assert.equal(group.title, "Marvin");
  assert.equal(library.find(row => row.project === latest.project)?.displayName, "Winter Keychain");
  const reversed = library.toReversed();
  const groups = projectModelTotals(reversed, capturedModelGroups(reversed), capturedStandardCost);
  assert.equal(groups.get(reversed[0])?.title, "Marvin");
  assert.ok(saveProjectName(a.key, "My keychain", memory));
  assert.equal(read().group.title, "My keychain");
  assert.equal(latest.project.filename, "Winter_Keychain.3mf");
});

test("the model includes both green copies and archived white, retaining separate prices, targets and journals", () => {
  const { data, memory, third, next, read } = fixture();
  const before = read().group;
  assert.deepEqual([before.covered, before.required], [2, 3]);
  assert.ok(saveChanges(next, 1, [third], memory));
  const untouched = new Map(data);
  const { library, groups, group } = read();
  assert.deepEqual([group.covered, group.required], [3, 3]);
  assert.deepEqual(group.rows.map(r => r.history.required), [1, 1, 1]);
  assert.ok(group.rows.some(row => row.past && row.history.prints[0].run?.id === "2"));
  assert.equal(modelCount(library.filter(row => row.status === "completed"), groups), 1);
  assert.equal(modelCount(library.filter(row => row.past), groups), 1);
  assert.deepEqual(new Set(group.colors), new Set([green, white]));
  assert.equal(group.usage.grams, 29);
  assert.equal(group.usage.priced, 2);
  assert.equal(group.usage.costs.get("NOK"), 1.54);
  assert.equal(group.standard.get("NOK"), 0.5);
  assert.equal(group.combined?.get("NOK"), 2.04);
  assert.deepEqual(data, untouched);
  third.run!.cost = { EUR: 0.63 };
  assert.ok(saveChanges(next, 1, [third], memory));
  const settled = read().group;
  assert.equal(settled.estimated, 0);
  assert.equal(settled.combined, undefined);
  assert.equal(settled.usage.costs.get("EUR"), 0.63);
  assert.equal(settled.usage.priced, 3);
});

test("an unmatched receipt leaves the priced subtotal partial and the unpriced copy visible", () => {
  const { next, third, memory, read } = fixture();
  third.run!.grams = 8.01;
  assert.ok(saveChanges(next, 1, [third], memory));
  const { group } = read();
  assert.equal(group.combined, undefined);
  assert.equal(group.estimated, 0);
  assert.equal(group.usage.costs.get("NOK"), 1.54);
  assert.deepEqual([group.usage.priced, group.usage.count], [2, 3]);
});

test("captured colors belong to one execution, with the frozen palette only for its original job", () => {
  const { memory, first, second, third, a, b, next, read } = fixture();
  first.run!.colors = undefined;
  second.run!.colors = undefined;
  b.project.plates[0].materials[0].color = "#C12E1F";
  assert.ok(saveChanges(a.key, 1, [first], memory));
  assert.ok(saveChanges(b.key, 1, [second], memory));
  assert.ok(saveChanges(next, 1, [third], memory));
  const { library, group } = read();
  assert.deepEqual(new Set(group.colors), new Set([green, white]));
  for (const row of library) assert.deepEqual(projectCardColors(row), [row.past ? white : green]);
  third.run!.colors = undefined;
  assert.ok(saveChanges(next, 1, [third], memory));
  assert.deepEqual(projectCardColors(read().library.find(row => row.round === 1)!), []);
  assert.deepEqual(new Set(read().group.colors), new Set([green, white]));
});

test("a session owned by a separate project contributes no duplicate usage or implicit capture goal", () => {
  const { first, add, read } = fixture();
  add("c", first, false);
  const { library, groups, group } = read();
  assert.equal(modelCount(library, groups), 2);
  assert.equal(group.usage.grams, 11);
  assert.deepEqual([group.covered, group.required], [1, 2]);
  assert.equal(group.usage.count, 1);
});

test("failed runs, defects and old surplus do not complete an open production target", () => {
  const { first, third, a, next, memory, read } = fixture();
  assert.ok(saveChanges(a.key, 1, [first, receipt("4", green, 12)], memory));
  third.defect = "color";
  const failed = receipt("5", green, 2);
  failed.stage = "planned";
  failed.run!.failed = true;
  assert.ok(saveChanges(next, 1, [third, failed], memory));
  const { group } = read();
  assert.deepEqual([group.covered, group.required], [2, 3]);
  assert.deepEqual([group.failed, group.rejected], [1, 1]);
  assert.equal(group.usage.grams, 43);
  assert.equal(group.usage.count, 5);
  assert.equal(group.combined, undefined);
});
