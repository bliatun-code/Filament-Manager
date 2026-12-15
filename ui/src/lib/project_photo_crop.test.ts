import assert from "node:assert/strict";
import test from "node:test";
import { dragFrame, fitFrame, pixelFrame } from "./project_photo_crop";
import { albumCover, cropPhoto, removePhoto, type Album } from "./project_photos";
import { albumData } from "./project_repository";

test("all crop corners stay inside portrait and landscape images with locked proportions", () => {
  for (const size of [{ width: 1024, height: 733 }, { width: 365, height: 913 }]) {
    for (const ratio of [0, 1, 16 / 9, 4 / 3, 3 / 4]) {
      const start = fitFrame(size, ratio, 0.8);
      for (const handle of ["nw", "ne", "sw", "se", "move"] as const) {
        for (const dx of [-2000, 11, 2000]) for (const dy of [-2000, -9, 2000]) {
          const frame = dragFrame(size, start, handle, dx, dy, ratio);
          if (ratio) assert.ok(Math.abs(frame.width / frame.height - ratio) < 0.00001);
          const rect = pixelFrame(size, frame);
          assert.ok(rect.x >= 0 && rect.y >= 0 && rect.width >= 1 && rect.height >= 1);
          assert.ok(rect.x + rect.width <= size.width && rect.y + rect.height <= size.height);
        }
      }
    }
  }
});

test("free resize anchors the opposite corner and never returns an empty crop", () => {
  const size = { width: 800, height: 600 };
  const start = fitFrame(size);
  assert.deepEqual(dragFrame(size, start, "nw", 52, 100, 0), { x: 52, y: 100, width: 748, height: 500 });
  assert.deepEqual(pixelFrame({ width: 1, height: 1 }, fitFrame({ width: 1, height: 1 }, 16 / 9)),
    { x: 0, y: 0, width: 1, height: 1 });
});

test("saved crops follow their album image after reload and deletion, without changing the cover", () => {
  const album: Album = { digest: "a".repeat(64), scope: "test", images: ["first", "full"], cover: 1, revision: 3 };
  const crop = { source: "full", frame: { x: 2, y: 1, width: 16, height: 9 } };
  const saved = cropPhoto(album, 1, "wide", crop);
  assert.equal(albumCover(album), "full");
  assert.equal(albumCover(saved), "wide");
  const reloaded = { ...JSON.parse(albumData(saved)), scope: album.scope };
  const remaining = removePhoto(reloaded, 0);
  assert.equal(remaining.cover, 0);
  assert.deepEqual(remaining.crops, [crop]);
  assert.equal(albumCover(remaining), "wide");
  const restored = cropPhoto(remaining, 0, remaining.crops![0]!.source);
  assert.equal(albumCover(restored), "full");
  assert.equal(restored.crops, undefined);
  assert.equal(albumData(removePhoto(saved, 1)).includes("full"), false);
});
