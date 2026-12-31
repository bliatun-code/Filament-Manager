import { hexToRgb } from "./color_utils";

export type StudioPaint = {
  colors: Record<number, string>;
  compare?: Record<number, string>;
  finishes: Record<number, string>;
  compareFinishes?: Record<number, string>;
  printed: boolean;
};

export function studioPanes(paint: StudioPaint) {
  const panes = [{ colors: paint.colors, finishes: paint.finishes }];
  if (paint.compare) panes.unshift({ colors: paint.compare, finishes: paint.compareFinishes ?? {} });
  return panes;
}

export type Camera = { yaw: number; pitch: number; zoom: number; panX: number; panY: number };
export type Point = { x: number; y: number };

// Columns of the world-to-view matrix. Z is up in the file, positive
// view depth points toward the camera. Keep this basis orthonormal at the poles.
export function cameraBasis({ yaw, pitch }: Camera) {
  const s = Math.sin(yaw), c = Math.cos(yaw), sin = Math.sin(pitch), cos = Math.cos(pitch);
  return [-c, -s * sin, s * cos, s, -c * sin, c * cos, 0, cos, sin];
}

export function orbit(camera: Camera, dx: number, dy: number): Camera {
  return { ...camera, yaw: camera.yaw + dx, pitch: Math.min(Math.PI / 2, Math.max(-Math.PI / 2, camera.pitch + dy)) };
}

// Pan and optional zoom anchor are fractions of one pane relative to the
// neutral camera target. They survive resizing and switching comparison on/off.
export function magnify(camera: Camera, factor: number, x = 0, y = 0): Camera {
  const zoom = Math.min(12, Math.max(0.25, camera.zoom * factor));
  const scale = zoom / camera.zoom;
  return { ...camera, zoom, panX: x + (camera.panX - x) * scale, panY: y + (camera.panY - y) * scale };
}

// Group once by filament, so recoloring only changes uniforms. Translate
// to the model center before projection, especially for remote build plates.
export function decodeStudioMesh(mesh: ArrayBuffer) {
  if (!mesh.byteLength || mesh.byteLength % 40) throw new Error("Invalid triangle records");
  const data = new DataView(mesh);
  const counts = new Map<number, number>();
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.byteLength; i += 40) {
    const id = data.getUint32(i + 36, true);
    if (!id) throw new Error("Invalid filament id");
    counts.set(id, (counts.get(id) ?? 0) + 3);
    for (let j = 0; j < 9; j++) {
      const value = data.getFloat32(i + j * 4, true);
      min[j % 3] = Math.min(min[j % 3], value);
      max[j % 3] = Math.max(max[j % 3], value);
    }
  }
  const half = max.map((value, i) => (value - min[i]) / 2);
  const radius = Math.hypot(...half);
  if (!Number.isFinite(radius) || !radius) throw new Error("Invalid model bounds");
  const center = min.map((value, i) => value + half[i]);
  const home: Camera = {
    yaw: half[0] < half[1] ? -1.002 : 2.57,
    pitch: half[2] < Math.max(half[0], half[1]) * 0.24 ? 0.91 : 0.465,
    zoom: 1, panX: 0, panY: 0,
  };
  const basis = cameraBasis(home);
  const distance = radius * 5;
  const vertices = new Float32Array(mesh.byteLength / 40 * 9);
  let start = 0, extentX = 0, extentY = 0;
  const ranges = Array.from(counts, ([id, count]) => {
    const first = start;
    counts.set(id, first * 3);
    start += count;
    return { id, count, first };
  });
  for (let i = 0; i < mesh.byteLength; i += 40) {
    const id = data.getUint32(i + 36, true);
    let offset = counts.get(id)!;
    for (let p = i; p < i + 36; p += 12) {
      const x = vertices[offset++] = data.getFloat32(p, true) - center[0];
      const y = vertices[offset++] = data.getFloat32(p + 4, true) - center[1];
      const z = vertices[offset++] = data.getFloat32(p + 8, true) - center[2];
      const w = 1 - (basis[2] * x + basis[5] * y + basis[8] * z) / distance;
      extentX = Math.max(extentX, Math.abs(basis[0] * x + basis[3] * y) / w);
      extentY = Math.max(extentY, Math.abs(basis[1] * x + basis[4] * y + basis[7] * z) / w);
    }
    counts.set(id, offset);
  }
  // Thin or edge-on geometry should not explode out of the view when rotated.
  const fitWidth = 2 * Math.max(extentX, radius * 0.35);
  const fitHeight = 2 * Math.max(extentY, radius * 0.35);
  return { vertices, ranges, home, distance, half, fitWidth, fitHeight };
}

export type Geometry = ReturnType<typeof decodeStudioMesh>;

export function studioFrame(model: Geometry, camera: Camera, width: number, height: number, density = 1) {
  // Leave room for the caption and camera controls even on the minimum-height stage.
  const usableHeight = Math.min(height * 0.76, Math.max(height * 0.5, height - 128 * density));
  const scale = camera.zoom * Math.min(width * 0.87 / model.fitWidth, usableHeight / model.fitHeight);
  const cx = width * (0.5 + camera.panX), cy = height * (0.465 + camera.panY);
  return { width, height, scale, cx, cy, basis: cameraBasis(camera), distance: model.distance };
}

export type Frame = ReturnType<typeof studioFrame>;

export function project(frame: Frame, x: number, y: number, z: number) {
  const { basis: b, cx, cy, distance, scale } = frame;
  const depth = b[2] * x + b[5] * y + b[8] * z;
  const k = 1 / (1 - depth / distance);
  return {
    x: cx + scale * k * (b[0] * x + b[3] * y),
    y: cy - scale * k * (b[1] * x + b[4] * y + b[7] * z),
    depth: depth * k,
  };
}

export function surface(color: string, finish: string) {
  const rgb = hexToRgb(color) ?? [203, 213, 225];
  const silk = finish === "silk" || finish === "silk-metal";
  const metal = finish === "metallic" || finish === "silk-metal";
  const gloss = finish === "matte" ? 0.045 : silk ? 0.66 : metal ? 0.43 : 0.18;
  return { rgb, gloss, silk, metal };
}
