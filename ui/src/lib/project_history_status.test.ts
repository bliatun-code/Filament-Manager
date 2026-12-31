import assert from "node:assert/strict";
import test from "node:test";
import { planKey, saveChanges, type Change } from "./inventory_plate_plan";
import { completesHistory, missedHistory, projectSummary, refreshHistory, type SavedModel } from "./project_library";
import { journalKey, startRound } from "./project_rounds";

const project = {
  digest: "a".repeat(64), filename: "Clip.3mf", printer: "Workshop",
  historyRun: "job", historyPrinterId: "p", historyName: "Clip",
  plates: [{ index: 2, image: null, name: null, materials: [], grams: null, seconds: null }],
};
const saved: SavedModel = { scope: "library", saved: 1, archived: false, project };
const active = { ...saved, project: { ...project, historyActive: true } };
const key = planKey(saved.scope, project.digest)!;
const failed: Change = { stage: "planned", at: 2, run: {
  id: "job", printerId: "p", printer: "Workshop", failed: true, finished: "2026-12-13T10:30:00Z", grams: 2.3,
} };

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
}

test("a saved running job stays active without live telemetry and settles from the matching receipt", () => {
  const storage = memory();
  assert.equal(projectSummary(active, storage).status, "active");
  assert.equal(projectSummary(active, storage, 2).status, "active");
  assert.ok(completesHistory(active, saved));
  saveChanges(key, 2, [failed], storage);
  assert.equal(projectSummary(saved, storage).status, "failed");
  assert.equal(projectSummary({ ...saved, archived: true }, storage).status, "archived");
  saveChanges(key, 2, [{ ...failed, stage: "completed", run: { ...failed.run!, failed: false } }], storage);
  assert.equal(projectSummary(saved, storage).status, "completed");
});

test("manual misprints, unrelated failures and later rounds keep normal planning states", () => {
  const storage = memory();
  saveChanges(key, 2, [failed], storage);
  for (const historyRun of [undefined, "other"]) {
    assert.equal(projectSummary({ ...saved, project: { ...project, historyRun } }, storage).status, "active");
  }
  saveChanges(key, 2, [{ ...failed, stage: "completed", defect: "color", run: { ...failed.run!, failed: false } }], storage);
  assert.equal(projectSummary(saved, storage).status, "active");
  saveChanges(key, 2, [failed], storage);
  assert.ok(startRound(key, 0, storage));
  assert.equal(projectSummary(saved, storage).status, "planned");
  saveChanges(journalKey(key, 1), 2, [failed], storage);
  assert.equal(projectSummary(saved, storage).status, "active");
});

test("catching up with the library only copies visible changes to print history", () => {
  const calibration = { ...saved, project: { ...project, digest: "b".repeat(64), filename: "auto_cali.gcode" } };
  const plan = { ...saved, project: { ...project, digest: "c".repeat(64), historyRun: undefined } };
  const rows = [active, calibration, plan, { ...saved, scope: "another library" }];
  const added = missedHistory(saved.scope, [], rows);
  assert.deepEqual(added, [active]);
  assert.notEqual(added[0].project, active.project);
  assert.deepEqual(missedHistory(saved.scope, added, rows), []);
  assert.deepEqual(missedHistory(saved.scope, added, [saved]), [saved]);
  assert.deepEqual(missedHistory(saved.scope, [saved], [active]), []);
});

test("only an open capture of the same job, printer and library can be replaced", () => {
  for (const row of [saved, { ...active, scope: "other" }, { ...active, archived: true },
    { ...active, project: { ...active.project, modelDigest: "b".repeat(64) } }]) {
    assert.equal(completesHistory(row, saved), false);
  }
  for (const patch of [{ historyActive: true }, { historyPrinterId: "other" }, { historyRun: "other" }, { digest: "c".repeat(64) }]) {
    assert.equal(completesHistory(active, { ...saved, project: { ...project, ...patch } }), false);
  }
});

test("late artwork fills only missing images before and after the final receipt", () => {
  const storage = memory();
  for (const row of [active, saved]) {
    const cover = refreshHistory(row, { ...row, project: { ...row.project, cover: "photo" } }, storage);
    assert.equal(cover.project.cover, "photo");
    assert.equal(cover.saved, row.saved);
    const illustrated = refreshHistory(cover, { ...row, project: { ...row.project, cover: "another",
      filename: "unrelated", plates: [{ ...project.plates[0], image: "plate", grams: 99 }] } }, storage);
    assert.deepEqual(illustrated, { ...row, project: { ...row.project, cover: "photo",
      plates: [{ ...project.plates[0], image: "plate" }] } });
    assert.equal(refreshHistory(illustrated, cover, storage), illustrated);
  }
  assert.equal(refreshHistory(active, saved, storage), saved);
  assert.equal(refreshHistory(saved, active, storage), saved);
});

test("a provisional plate can be corrected while printing, never after a receipt", () => {
  const storage = memory();
  const provisional = { ...active, project: { ...active.project, plates: [{ ...project.plates[0], index: 1 }] } };
  const incoming = { ...active, project: { ...active.project, plates: [{ ...project.plates[0], image: "plate" }] } };
  assert.deepEqual(refreshHistory(provisional, incoming, storage), incoming);
  for (const row of [active, saved]) {
    const otherPlate = { ...row, project: { ...row.project, plates: [{ ...project.plates[0], index: 3, image: "other" }] } };
    assert.equal(refreshHistory(row, otherPlate, storage), row);
  }
});

test("artwork stays bound to the original session, printer, library and round", () => {
  const storage = memory();
  const photo = { ...saved, project: { ...project, cover: "photo" } };
  for (const next of [{ ...photo, scope: "other" }, { ...photo, saved: 99 },
    ...[{ historyPrinterId: "other" }, { historyRun: "other" }, { digest: "b".repeat(64) }, { historyActive: true }]
      .map(patch => ({ ...photo, project: { ...photo.project, ...patch } }))]) {
    assert.equal(refreshHistory(saved, next, storage), saved);
  }
  for (const patch of [{ modelDigest: "c".repeat(64) }, { enriched: true }, { slicedDigest: "d".repeat(64) }]) {
    const edited = { ...saved, project: { ...project, ...patch } };
    assert.equal(refreshHistory(edited, photo, storage), edited);
  }
  assert.ok(startRound(key, 0, storage));
  assert.equal(refreshHistory(saved, photo, storage), saved);
});
