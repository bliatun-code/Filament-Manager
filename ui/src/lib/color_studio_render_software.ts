import { project, studioPanes, surface, type Frame, type Geometry, type Point, type StudioPaint } from "./color_studio_render_math";

// An exact visibility test for a single pointer pixel also gives us a small
// software renderer on webviews with hardware acceleration disabled. Both
// sides of each triangle are visible, including mirrored components.
export function raster(model: Geometry, frame: Frame, selection: Point | {
  paint: Pick<StudioPaint, "colors" | "finishes" | "printed">;
  image: ImageData;
  depth: Float32Array;
}) {
  const output = "image" in selection ? selection : undefined;
  const { vertices: v, ranges } = model;
  const { width, height, basis: m, distance } = frame;
  const target = "x" in selection ? selection : undefined;
  let nearest = -Infinity, selected: number | undefined;
  for (const { first, count, id } of ranges) {
    const finish = output && surface(output.paint.colors[id], output.paint.finishes[id]);
    for (let i = first * 3; i < (first + count) * 3; i += 9) {
      const a = project(frame, v[i], v[i + 1], v[i + 2]);
      const b = project(frame, v[i + 3], v[i + 4], v[i + 5]);
      const c = project(frame, v[i + 6], v[i + 7], v[i + 8]);
      const x0 = target?.x ?? Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)));
      const x1 = target?.x ?? Math.min(width - 1, Math.floor(Math.max(a.x, b.x, c.x)));
      const y0 = target?.y ?? Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y)));
      const y1 = target?.y ?? Math.min(height - 1, Math.floor(Math.max(a.y, b.y, c.y)));
      if (x0 > x1 || y0 > y1) continue;
      const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - a.x, vy = c.y - a.y;
      const area = ux * vy - uy * vx;
      if (Math.abs(area) < 1e-7) continue;
      let brightness = 0, spec = 0, layers = false;
      if (output && finish) {
        const abX = v[i + 3] - v[i], abY = v[i + 4] - v[i + 1], abZ = v[i + 5] - v[i + 2];
        const acX = v[i + 6] - v[i], acY = v[i + 7] - v[i + 1], acZ = v[i + 8] - v[i + 2];
        const nx = abY * acZ - abZ * acY, ny = abZ * acX - abX * acZ, nz = abX * acY - abY * acX;
        const k = -Math.sign(area) / (Math.hypot(nx, ny, nz) || 1);
        const x = (m[0] * nx + m[3] * ny) * k, y = (m[1] * nx + m[4] * ny + m[7] * nz) * k;
        const z = (m[2] * nx + m[5] * ny + m[8] * nz) * k;
        const key = Math.max(0, -0.49 * x + 0.73 * y + 0.476 * z);
        const rim = Math.max(0, 0.73 * x + 0.49 * y - 0.47 * z);
        const highlight = Math.max(0, -0.3 * x + 0.42 * y + 0.85 * z);
        brightness = 0.6 + 0.125 * nz * k + 0.36 * key + 0.16 * rim;
        spec = 5 + 9 * key + 15 * rim + finish.gloss * 180 * Math.pow(highlight, 24);
        layers = output.paint.printed && Math.abs(nz * k) < 0.9 && frame.scale > 6;
      }
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const u = ((x - a.x) * vy - (y - a.y) * vx) / area;
          const w = ((y - a.y) * ux - (x - a.x) * uy) / area;
          if (u < 0 || w < 0 || u + w > 1) continue;
          const depth = a.depth + (b.depth - a.depth) * u + (c.depth - a.depth) * w;
          if (!output || !finish) {
            if (depth > nearest) {
              nearest = depth;
              selected = id;
            }
            continue;
          }
          const pixel = y * width + x;
          if (depth <= output.depth[pixel]) continue;
          output.depth[pixel] = depth;
          let light = brightness;
          if (layers) {
            const z = (v[i + 2] * (1 + a.depth / distance) * (1 - u - w) +
              v[i + 5] * (1 + b.depth / distance) * u + v[i + 8] * (1 + c.depth / distance) * w) / (1 + depth / distance);
            light += 0.045 * Math.sin(z * Math.PI * 10);
          }
          const data = output.image.data;
          for (let j = 0; j < 3; j++) data[pixel * 4 + j] = finish.rgb[j] * light + spec;
          data[pixel * 4 + 3] = 255;
        }
      }
    }
  }
  return selected;
}

export function softwareRenderer(canvas: HTMLCanvasElement, model: Geometry) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No canvas context");
  let image: ImageData | undefined;
  let depth = new Float32Array();
  return {
    software: true,
    draw(frame: Frame, paint: StudioPaint) {
      if (!image || image.width !== frame.width || image.height !== frame.height) {
        image = ctx.createImageData(frame.width, frame.height);
        depth = new Float32Array(frame.width * frame.height);
      }
      let x = 0;
      for (const pane of studioPanes(paint)) {
        image.data.fill(0);
        depth.fill(-Infinity);
        raster(model, frame, { paint: { ...pane, printed: paint.printed }, image, depth });
        ctx.putImageData(image, x, 0);
        x += frame.width;
      }
    },
    dispose() {
      image = undefined;
      depth = new Float32Array();
    },
  };
}
