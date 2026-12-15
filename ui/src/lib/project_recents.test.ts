import assert from "node:assert/strict";
import test from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { forgetAmsProject, recentProjects, rememberProject } from "./project_recents";

function fixture() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

test("recents keep one shortcut per project and reopen the last visited round", () => {
  const storage = fixture();
  const model = { kind: "model", id: "a".repeat(64), round: null } as const;
  const archive = { ...model, round: 0 };
  const ams = { kind: "ams", id: "Kyst" } as const;
  const second = { kind: "ams", id: "Nisse" } as const;
  const third = { kind: "ams", id: "Fjord" } as const;
  for (const item of [model, ams, archive, archive]) assert.ok(rememberProject("scope", item, storage));
  assert.deepEqual(recentProjects("scope", storage), [archive, ams]);
  for (const item of [second, model, third]) rememberProject("scope", item, storage);
  assert.deepEqual(recentProjects("scope", storage), [third, model, second]);
  forgetAmsProject("scope", third.id, storage);
  assert.deepEqual(recentProjects("scope", storage), [model, second]);
});

test("recents isolate paired hosts, library and target generations and ignore bad records", () => {
  const storage = fixture();
  const key = paletteStorageKey("library", true, "host", 1)!;
  const item = { kind: "ams", id: "Demo" } as const;
  assert.ok(rememberProject(key, item, storage));
  for (const other of [null, paletteStorageKey("library", true, "host", 2),
    paletteStorageKey("other", true, "host", 1), paletteStorageKey("library", true, "other", 1)]) {
    assert.deepEqual(recentProjects(other, storage), []);
  }
  assert.equal(rememberProject(key, { kind: "model", id: "a".repeat(64), round: -1 }, storage), false);
  assert.deepEqual(recentProjects(key, storage), [item]);
  storage.setItem(key + ":recent-projects", "broken");
  assert.deepEqual(recentProjects(key, storage), []);
});
