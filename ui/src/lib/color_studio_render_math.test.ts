import assert from "node:assert/strict";
import test from "node:test";
import {
  cameraBasis, decodeStudioMesh, magnify, orbit, project, studioFrame, studioPanes, surface, type Camera,
} from "./color_studio_render_math";
import { raster } from "./color_studio_render_software";

function mesh(...triangles: number[][]) {
  const data = new DataView(new ArrayBuffer(triangles.length * 40));
  triangles.forEach((row, i) => {
    row.slice(0, 9).forEach((v, j) => data.setFloat32(i * 40 + j * 4, v, true));
    data.setUint32(i * 40 + 36, row[9], true);
  });
  return data.buffer;
}

const top: Camera = { yaw: Math.PI, pitch: Math.PI / 2, zoom: 1, panX: 0, panY: 0 };
const base = [-1, -1, 0, 1, -1, 0, 0, 1, 0, 7];
const raised = [-1, -1, 1, 0, 1, 1, 1, -1, 1, 42];
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8);

test("triangle records are centered and batched per filament, even for disjoint parts", () => {
  const remote = base.map((value, i) => i < 9 ? value + 240 : value);
  const model = decodeStudioMesh(mesh(base, raised, remote));
  assert.deepEqual(model.ranges, [{ first: 0, id: 7, count: 6 }, { first: 6, id: 42, count: 3 }]);
  assert.deepEqual([...model.vertices.slice(9, 12)], [119, 119, 120]);
  for (const [w, h] of [[184, 600], [820, 320], [800, 800]]) {
    const frame = studioFrame(model, model.home, w, h);
    const v = model.vertices;
    for (let i = 0; i < v.length; i += 3) {
      const p = project(frame, v[i], v[i + 1], v[i + 2]);
      assert.ok(p.x > 0 && p.x < w && p.y > 0 && p.y < h);
    }
  }
});

test("empty, truncated, non-finite and missing-filament geometry are rejected", () => {
  assert.throws(() => decodeStudioMesh(mesh()));
  assert.throws(() => decodeStudioMesh(mesh(base).slice(0, 38)));
  assert.throws(() => decodeStudioMesh(mesh([NaN, ...base.slice(1)])));
  assert.throws(() => decodeStudioMesh(mesh([...base.slice(0, 9), 0])));
  assert.throws(() => decodeStudioMesh(mesh([0, 0, 0, 0, 0, 0, 0, 0, 0, 1])));
});

test("orbit keeps a stable orthogonal view at either pole", () => {
  for (const dy of [-100, -2, 100]) {
    const angle = orbit(top, 0.9, dy);
    assert.ok(Math.abs(angle.pitch) <= Math.PI / 2);
    const b = cameraBasis(angle);
    for (const i of [0, 3, 6]) for (const j of [0, 3, 6]) {
      near(b[i] * b[j] + b[i + 1] * b[j + 1] + b[i + 2] * b[j + 2], i === j ? 1 : 0);
    }
  }
});

test("zoom preserves the point under the pointer after panning, and clamps extremes", () => {
  const model = decodeStudioMesh(mesh(base, raised));
  const camera = { ...top, panX: 0.05, panY: -0.1 };
  const point = (c: Camera) => project(studioFrame(model, c, 580, 390), 0.6, -0.1, 0.5);
  const a = point(camera);
  const next = magnify(camera, 2, a.x / 580 - 0.5, a.y / 390 - 0.465);
  near(point(next).x, a.x);
  near(point(next).y, a.y);
  assert.equal(magnify(camera, 0.001).zoom, 0.25);
  assert.equal(magnify(camera, 300).zoom, 12);
});

test("picking selects the frontmost visible filament from either side, ignoring winding and background", () => {
  for (const triangles of [[base, raised], [raised, base]]) {
    const model = decodeStudioMesh(mesh(...triangles));
    for (const side of [1, -1]) {
      const frame = studioFrame(model, { ...top, pitch: top.pitch * side, panX: 0.1 }, 320, 400);
      assert.equal(raster(model, frame, { x: frame.cx, y: frame.cy }), side > 0 ? 42 : 7);
      assert.equal(raster(model, frame, { x: 0, y: 0 }), undefined);
    }
  }
});

test("software fallback paints the visible face and leaves background transparent", () => {
  const model = decodeStudioMesh(mesh(raised, base));
  const frame = studioFrame(model, top, 80, 80);
  const colors = { 7: "#00ff00", 42: "#ff0000" };
  const image = { data: new Uint8ClampedArray(80 * 80 * 4) } as ImageData;
  const depth = new Float32Array(80 * 80).fill(-Infinity);
  raster(model, frame, { paint: { colors, finishes: {}, printed: true }, image, depth });
  assert.equal(image.data[3], 0);
  const i = (40 * 80 + 40) * 4;
  assert.ok(image.data[i] > image.data[i + 1]);
  assert.equal(image.data[i + 3], 255);
  assert.ok(surface("#fff", "matte").gloss < surface("#fff", "silk").gloss);
  assert.equal(surface("#fff", "silk-metal").metal, true);
});

test("a reference variant retains its own finish when trying a new color", () => {
  const paint = { colors: { 1: "#ff0" }, finishes: { 1: "silk" }, printed: true };
  const compare = { 1: "#000" };
  const compareFinishes = { 1: "matte" };
  assert.deepEqual(studioPanes({ ...paint, compare, compareFinishes }), [
    { colors: compare, finishes: compareFinishes },
    { colors: paint.colors, finishes: paint.finishes },
  ]);
});
