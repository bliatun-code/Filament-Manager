import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTags, readModelTags, saveModelTags, TAG_LIMIT, uniqueTags } from "./project_tags";
import { planKey } from "./inventory_plate_plan";

test("tags keep emoji and the first spelling, and match across case and Unicode forms", () => {
  assert.deepEqual(uniqueTags([" 🎄 Jul ", "🎄 JUL", "Blå", "Bla\u030a", "", "Gaver"]), ["🎄 Jul", "Blå", "Gaver"]);
  assert.equal(normalizeTags(["a\nb"]), null);
  assert.equal(normalizeTags(["x".repeat(41)]), null);
  assert.equal(normalizeTags(["ok", 5]), null);
  assert.equal(normalizeTags(Array.from({ length: TAG_LIMIT + 1 }, (_, n) => String(n))), null);
});

test("model tags are scoped to the library and digest, survive failed writes, and clear independently", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  const digest = "a".repeat(64);
  const first = planKey("local", digest);
  const second = planKey("local", "b".repeat(64));
  assert.ok(saveModelTags(first, ["Jul", "Gaver"], storage));
  assert.deepEqual(readModelTags(planKey("other", digest), storage), []);
  assert.deepEqual(readModelTags(second, storage), []);
  assert.ok(saveModelTags(second, ["Jul"], storage));
  assert.equal(saveModelTags(first, [], { ...storage, setItem() { throw new Error("Quota"); } }), false);
  assert.deepEqual(readModelTags(first, storage), ["Jul", "Gaver"]);
  assert.ok(saveModelTags(first, [], storage));
  assert.deepEqual(readModelTags(first, storage), []);
  assert.deepEqual(readModelTags(second, storage), ["Jul"]);
});
