import assert from "node:assert/strict";
import test from "node:test";
import { chooseTile, initialPoster, posterImage } from "./year_poster";
import type { YearTile } from "./print_year";

const tiles: YearTile[] = Array.from({ length: 7 }, (_, i) => ({
  name: "Same title", digest: String(i).repeat(64), card: String(i), count: 1, image: i ? "model-" + i : undefined,
}));

test("poster starts with five illustrated projects and no personal content", () => {
  const options = initialPoster(tiles);
  assert.deepEqual(options.selected, tiles.slice(1, 6));
  assert.equal(options.names, false);
  assert.equal(options.albums, undefined);
  assert.equal(options.cover, undefined);
  assert.equal(options.headline, "");
  assert.deepEqual(initialPoster([]).selected, []);
});

test("selection and cover follow model identity and keep other projects in order", () => {
  const { selected } = initialPoster(tiles);
  assert.deepEqual(chooseTile(selected, tiles[6]), selected);
  const reduced = chooseTile(selected, tiles[2]);
  const updated = chooseTile(reduced, tiles[6]);
  assert.deepEqual(chooseTile(updated, tiles[4], true).map(t => t.card), ["4", "1", "3", "5", "6"]);
  assert.deepEqual(chooseTile([], tiles[1], true), [tiles[1]]);
  assert.deepEqual(chooseTile([tiles[1]], tiles[1]), []);
  assert.equal(selected.length, 5);
});

test("poster photos use the selected album cover and fall back to the model without album access", () => {
  const tile = tiles[1];
  const album = { scope: "demo", digest: tile.digest, revision: 0, images: ["first", "second"], cover: 1 };
  const albums = new Map([[tile.digest, album]]);
  assert.equal(posterImage(tile, albums), "second");
  assert.equal(posterImage(tile), "model-1");
  assert.equal(posterImage(tiles[0], albums), undefined);
});
