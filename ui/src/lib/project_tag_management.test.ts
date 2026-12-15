import assert from "node:assert/strict";
import test from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { initialPlan } from "./inventory_ams_plan";
import { readProjects, saveProjects } from "./inventory_ams_projects";
import { planKey } from "./inventory_plate_plan";
import { ProjectRepository } from "./project_repository";
import { readModelTags, saveModelTags } from "./project_tags";
import { manageTag, tagColors } from "./project_tag_management";

const target = { expected_library_id: "tags", base_url: "https://host.test", target_generation: 6 };
const scope = paletteStorageKey("tags", true, target.base_url, 6)!;
const id = "a".repeat(64);
const key = planKey(scope, id)!;

async function library() {
  let reject = false;
  const requests: string[][] = [];
  let revision = 0;
  const db = new ProjectRepository(scope, target, async (to, request) => {
    assert.deepEqual(to, target);
    assert.equal(request.op, "save");
    requests.push(request.entries.map(entry => entry.id));
    if (reject) throw new Error("Lost receipt");
    const revisions = Object.fromEntries(request.entries.map(entry => [entry.id, ++revision]));
    return { rows: [], revisions, more: false, original: null };
  });
  await db.save([{ id, model: JSON.stringify({ project: { digest: id, plates: [] }, archived: true, saved: 5 }) }]);
  db.bind();
  const colors = ["#FF0000"];
  await db.updatePreferences(scope, storage => {
    assert.ok(saveModelTags(key, ["Blå", "Jul"], storage));
    assert.ok(saveProjects(scope, [{ name: "AMS", motif: "orbit", colors, minutes: 10, valued: 0, costs: [],
      plan: { ...initialPlan(colors), rolls: { "#FF0000": "spool" } }, tags: ["BLÅ"], favorite: true }], storage));
    storage.setItem(key + ":note", '"untouched"');
  });
  return { db, requests, loseReceipt: () => { reject = true; } };
}

test("one Host save renames tags across archived models and AMS, merges and deletes without removing projects", async () => {
  const { db, requests } = await library();
  await manageTag(db, scope, { from: "Blå", to: "Ocean", color: "#102030", merge: false }, 2);
  assert.deepEqual(requests[2], ["shared", id]);
  assert.equal(requests.length, 3);
  assert.deepEqual(readModelTags(key), ["Ocean", "Jul"]);
  assert.equal(tagColors(scope).get("ocean"), "#102030");
  assert.deepEqual(readProjects(scope)[0].tags, ["Ocean"]);
  await manageTag(db, scope, { from: "Jul", to: "Jul", color: "#ffffff", merge: false });
  await assert.rejects(manageTag(db, scope, { from: "Ocean", to: "Jul", merge: false }));
  await manageTag(db, scope, { from: "Ocean", to: "Jul", merge: true });
  assert.deepEqual(readModelTags(key), ["Jul"]);
  assert.deepEqual(readProjects(scope)[0].tags, ["Jul"]);
  assert.deepEqual([...tagColors(scope)], [["jul", "#ffffff"]]);
  await manageTag(db, scope, { from: "Jul", to: "", merge: false });
  assert.equal(tagColors(scope).size, 0);
  assert.deepEqual(readModelTags(key), []);
  assert.ok(db.models.get(id)?.archived);
  assert.equal(readProjects(scope)[0].favorite, true);
  assert.equal(readProjects(scope)[0].tags, undefined);
  await db.updatePreferences(scope, storage => assert.equal(storage.getItem(key + ":note"), '"untouched"'));
});

test("wrong scope, stale count and lost receipt cannot apply or replay tag changes", async () => {
  const { db, requests, loseReceipt } = await library();
  const edit = { from: "Blå", to: "", merge: false };
  await assert.rejects(manageTag(db, "elsewhere", edit));
  await assert.rejects(manageTag(db, scope, edit, 1));
  assert.equal(requests.length, 2);
  loseReceipt();
  await assert.rejects(manageTag(db, scope, edit));
  await assert.rejects(manageTag(db, scope, edit));
  assert.equal(requests.length, 3);
  assert.deepEqual(readModelTags(key), ["Blå", "Jul"]);
  assert.deepEqual(readProjects(scope)[0].tags, ["BLÅ"]);
});
