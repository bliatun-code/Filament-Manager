import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { decodeSource, type Patch } from "./project_repository";
import { planStudioProject } from "./project_studio";

function variant(name: string) {
  const file = new File([name], name + ".3mf");
  const digest = createHash("sha256").update(name).digest("hex");
  return { file, project: { digest, filename: file.name, printer: "P1S", plates: [] } };
}

test("studio plans use only the paired revision, keep existing runs and never replay a lost receipt", async t => {
  const target = { base_url: "https://printer.test", expected_library_id: "studio", target_generation: 8 };
  const scope = paletteStorageKey("studio", true, target.base_url, 8)!;
  const status = { mode: "CLIENT", library_id: "studio", host_base_url: target.base_url, target_generation: 8, client_auth_paired: true };
  const old = variant("blue");
  const fresh = variant("green");
  const removed = variant("orange");
  const lost = variant("red");
  const previous = { saved: 11, archived: true, project: { ...old.project, filename: "First model.3mf", enriched: true } };
  const writes: (Patch & { expected: number })[] = [];
  async function invoke(command: string, payload: { target: typeof target; request: { op: string; entries: typeof writes } }) {
    if (command === "get_library_sync_page_status") return status;
    assert.equal(command, "project_library_exchange");
    assert.deepEqual(payload.target, target);
    const { request } = payload;
    if (request.op === "changes") return { more: false, rows: [
      { id: old.project.digest, revision: 1, model: JSON.stringify(previous), has_original: false },
      { id: removed.project.digest, revision: 2, deleted: true, trash: { title: "orange" } },
    ] };
    assert.equal(request.op, "save");
    assert.equal(request.entries.length, 1);
    const entry = request.entries[0];
    writes.push(entry);
    if (entry.id === lost.project.digest) throw new Error("No receipt");
    return { revisions: { [entry.id]: 2 + writes.length } };
  }
  for (const [key, value] of Object.entries({
    window: Object.assign(new EventTarget(), { __TAURI__: { invoke } }),
    localStorage: { getItem: (name: string) => name === scope + ":host-import-v1" ? "done" : null },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const plan = (item: ReturnType<typeof variant>) => planStudioProject(scope, item.project, item.file);
  await assert.rejects(plan({ ...fresh, file: new File(["other"], fresh.file.name) }), /Model file changed/);
  await assert.rejects(plan(removed), /PROJECT_IN_TRASH/);
  assert.equal(writes.length, 0);
  const row = await plan(fresh);
  assert.equal(row.archived, false);
  assert.equal(writes[0].expected, 0);
  assert.equal((await decodeSource(writes[0].original!, fresh.project.digest)).name, fresh.file.name);
  assert.deepEqual(await plan(fresh), row);
  assert.equal(writes.length, 1);
  const attached = await plan(old);
  assert.equal(writes[1].expected, 1);
  assert.equal(writes[1].preferences, undefined);
  assert.deepEqual(JSON.parse(writes[1].model!), { ...previous, originalDigest: old.project.digest });
  assert.deepEqual(await plan(old), attached);
  status.target_generation++;
  await assert.rejects(plan(lost), /Library changed/);
  assert.equal(writes.length, 2);
  status.target_generation--;
  await assert.rejects(plan(lost), /PROJECT_UNCONFIRMED/);
  await assert.rejects(plan(lost), /PROJECT_UNCONFIRMED/);
  assert.equal(writes.length, 3);
});
