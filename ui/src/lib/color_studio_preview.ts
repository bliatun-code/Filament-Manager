import { originalColors, type Colors } from "./color_studio";
import { decodeStudioMesh, studioFrame, type Geometry } from "./color_studio_render_math";
import { softwareRenderer } from "./color_studio_render_software";
import { isStudioCopy, studioMesh, type SelectedProject } from "./tauri_project_client";

// Render just the saved variant. The interactive canvas may be zoomed, in
// comparison mode or already cleared by WebGL by the time the user saves.
export function studioThumbnail(model: Geometry, colors: Colors) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const renderer = softwareRenderer(canvas, model);
  try {
    renderer.draw(studioFrame(model, model.home, canvas.width, canvas.height), { colors, finishes: {}, printed: false });
    const png = canvas.toDataURL("image/png");
    return png.startsWith("data:image/png;base64,") ? png.slice(png.indexOf(",") + 1) : null;
  } finally {
    renderer.dispose();
    canvas.width = canvas.height = 0;
  }
}

// Only replace display images. The embedded PNGs are part of the 3MF's
// slicer identity, so leave the archive and all inspected keys untouched.
export async function studioProjectPreviews(project: SelectedProject, file: File, active?: { plate: number; geometry: Geometry }) {
  if (!isStudioCopy(project)) return project;
  const colors = originalColors(project);
  const plates = project.plates.map(plate => ({ ...plate, image: null as string | null }));
  let remaining = 8 * 1024 * 1024;
  // One plate at a time bounds memory even when the file has many copies.
  const order = [...plates].sort((a, b) => Number(b.index === active?.plate) - Number(a.index === active?.plate));
  for (const plate of order.slice(0, 32)) {
    if (plate.parts === 0 || !plate.materials.length || remaining <= 0) continue;
    try {
      const geometry = active?.plate === plate.index ? active.geometry : decodeStudioMesh(await studioMesh(file, plate.index));
      const image = studioThumbnail(geometry, colors);
      if (!image || image.length * 0.75 > Math.min(remaining, 2 * 1024 * 1024)) continue;
      plate.image = image;
      remaining -= image.length * 0.75;
    } catch {
      // A plate without a supported mesh can still be planned. Prefer its
      // filament swatches over an image with the original designer's colors.
    }
  }
  return { ...project, cover: null, plates };
}
