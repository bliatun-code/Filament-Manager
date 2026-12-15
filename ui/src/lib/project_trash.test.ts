import assert from "node:assert/strict";
import test from "node:test";
import { initialPlan } from "./inventory_ams_plan";
import { readProjects, saveProjects, type Project } from "./inventory_ams_projects";
import { paletteStorageKey } from "./inventory_palette_library";
import { changeAmsTrash, readTrash } from "./project_trash";
import { ProjectRepository } from "./project_repository";

const target = { base_url: "https://host.test", expected_library_id: "trash", target_generation: 5 };
const scope = paletteStorageKey("trash", true, target.base_url, 5)!;
const id = "e".repeat(64);
const model = JSON.stringify({ project: { digest: id, filename: "Snow", plates: [] }, archived: false, saved: 1 });

test("an old Host cannot be sent a destructive fallback and a purged entry cannot be restored", async () => {
  let supported = false;
  let writes = 0;
  let revision = 0;
  const db = new ProjectRepository(scope, target, async (to, request) => {
    assert.deepEqual(to, target);
    const reply = { more: false, rows: [], revisions: {}, original: null, trash_supported: supported };
    if (request.op === "changes") return reply;
    assert.equal(request.op, "save");
    writes++;
    const entry = request.entries[0];
    assert.equal(entry.expected, revision);
    assert.equal(entry.remove, undefined);
    if (!entry.trash) return { ...reply, revisions: { [id]: ++revision } };
    const deleted = entry.trash !== "restore";
    const trash = entry.trash === "move" ? { title: "Snow", filename: "Snow", photos: 1, at: 1000, original: true } : undefined;
    return { ...reply, revisions: { [id]: ++revision }, rows: [{ id, deleted, trash, revision,
      model: deleted ? null : model, album: deleted ? null : JSON.stringify({ digest: id, images: ["abc"] }),
      preferences: null, has_original: !deleted }] };
  });
  await db.refresh();
  await db.save([{ id, model }]);
  await assert.rejects(db.save([{ id, trash: "move" }]), /Host update/);
  assert.equal(writes, 1);
  supported = true;
  await db.refresh();
  await db.save([{ id, trash: "move" }], false, 1);
  assert.equal(db.models.size, 0);
  assert.equal(db.trash.get(id)?.original, true);
  await db.save([{ id, trash: "restore" }], false, 2);
  assert.equal(db.trash.size, 0);
  assert.equal(db.models.get(id)?.project.filename, "Snow");
  assert.equal(db.hasCurrentOriginal(id), true);
  assert.equal(db.albums.get(id)?.images.length, 1);
  await db.save([{ id, trash: "move" }], false, 3);
  await assert.rejects(db.save([{ id, trash: "purge" }], false, 2), /changed/);
  await db.save([{ id, trash: "purge" }], false, 4);
  assert.equal(db.trash.size, 0);
  assert.equal(db.models.size, 0);
  assert.equal(db.versions.get(id), 5);
  assert.equal(writes, 5);
});

test("AMS active plans and Trash share one atomic revision, with duplicate names and failed writes protected", async () => {
  let revision = 0;
  let fail = false;
  const db = new ProjectRepository(scope, target, async (to, request) => {
    assert.deepEqual(to, target);
    const reply = { more: false, rows: [], revisions: {}, original: null, trash_supported: true };
    if (request.op === "changes") return reply;
    assert.equal(request.op, "save");
    assert.equal(request.entries.length, 1);
    assert.equal(request.entries[0].id, "shared");
    if (fail) throw new Error("No receipt");
    return { ...reply, revisions: { shared: ++revision } };
  });
  await db.refresh();
  db.bind();
  const colors = ["#FF0000"];
  const plan: Project = { name: "Santa", motif: "orbit", colors, minutes: 10, valued: 0, costs: [],
    plan: { ...initialPlan(colors), rolls: { "#FF0000": "roll" } }, tags: ["Jul"], favorite: true };
  const set = (rows: Project[]) => db.updatePreferences(scope, storage => { assert.ok(saveProjects(scope, rows, storage)); });
  await set([plan]);
  await changeAmsTrash(db, scope, { move: plan });
  assert.equal(revision, 2);
  assert.equal(readProjects(scope).length, 0);
  const item = readTrash(db).items[0];
  assert.ok("project" in item);
  await set([plan]);
  await assert.rejects(changeAmsTrash(db, scope, { item, restore: true }), /AMS_NAME_CONFLICT/);
  assert.equal(readTrash(db).items.length, 1);
  await set([]);
  await changeAmsTrash(db, scope, { item, restore: true });
  assert.equal(readTrash(db).items.length, 0);
  assert.deepEqual(readProjects(scope)[0], plan);
  fail = true;
  await assert.rejects(changeAmsTrash(db, scope, { move: plan }), /No receipt/);
  assert.equal(readTrash(db).items.length, 0);
  assert.deepEqual(readProjects(scope)[0], plan);
});

test("malformed shared data is visible as an error and never overwritten by a restore", async () => {
  const fake = { trash: new Map(), amsTrash: "{" };
  assert.deepEqual(readTrash(fake as unknown as ProjectRepository), { items: [], invalidAms: true });
  let writes = 0;
  const db = new ProjectRepository(scope, target, async (_, request) => {
    if (request.op === "save") writes++;
    return { more: false, rows: [], revisions: { shared: writes }, original: null, trash_supported: true };
  });
  await db.refresh();
  await db.updatePreferences(scope, storage => storage.setItem(scope + ":projects", '{"version":2}'));
  await assert.rejects(changeAmsTrash(db, scope, { move: { name: "Stale plan" } as Project }), /Invalid AMS projects/);
  assert.equal(writes, 1);
});
