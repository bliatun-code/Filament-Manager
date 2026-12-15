import assert from "node:assert/strict";
import test from "node:test";
import { paletteStorageKey, readPalettes, savePalettes, type SavedPalette } from "./inventory_palette_library";

const palette: SavedPalette = { name: "Fjord", motif: "orbit", colors: ["#0033FF", "multi(#333333,#AABBCC)"] };

test("palette preferences stay on the selected library and exact Client target", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) };
  const key = paletteStorageKey("A", true, "host", 1);
  assert.ok(savePalettes(key, [palette], storage));
  assert.deepEqual(readPalettes(key, storage), [palette]);
  for (const other of [paletteStorageKey("A", true, "host", 2), paletteStorageKey("B", true, "host", 1),
    paletteStorageKey("A", true, "other", 1), paletteStorageKey("A", false, null, 1)]) {
    assert.deepEqual(readPalettes(other, storage), []);
  }
  assert.equal(paletteStorageKey("A", true, null, 1), null);
  assert.equal(paletteStorageKey(null, false, null, 1), null);
  assert.ok(savePalettes(key, [], storage));
  assert.deepEqual(readPalettes(key, storage), []);
});

test("invalid colors, duplicates, oversized collections and failed writes do not replace favorites", () => {
  let raw: string | null = null;
  const storage = { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; } };
  assert.ok(savePalettes("k", [palette], storage));
  assert.equal(savePalettes("k", [palette, { ...palette, name: " FJORD " }], storage), false);
  assert.equal(savePalettes("k", [{ ...palette, colors: ["url(bad)"] }], storage), false);
  assert.equal(savePalettes("k", Array.from({ length: 500 }, (_, i) => ({ ...palette, name: String(i) })), storage), false);
  assert.equal(savePalettes("k", [], { ...storage, setItem: () => { throw Error(); } }), false);
  assert.deepEqual(readPalettes("k", storage), [palette]);
});
