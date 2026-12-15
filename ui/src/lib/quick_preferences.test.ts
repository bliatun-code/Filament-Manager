import test from "node:test";
import assert from "node:assert/strict";
import { normalizeQuickPreferences } from "./quick_preferences";

test("quick preferences keep unique known actions and at most three recent commands", () => {
  assert.deepEqual(normalizeQuickPreferences({
    favorites: ["wishlist", "add", "add", "private-id"],
    recent: ["low", "low", "ordered", "locations", "add"],
  }), { favorites: ["wishlist", "add"], recent: ["low", "ordered", "locations"] });
  assert.deepEqual(normalizeQuickPreferences({ favorites: "add", recent: [null, {}] }), { favorites: [], recent: [] });
});
