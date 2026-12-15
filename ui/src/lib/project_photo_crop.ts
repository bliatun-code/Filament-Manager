export type Size = { width: number; height: number };
export type Frame = Size & { x: number; y: number };
export type Handle = "move" | "nw" | "ne" | "sw" | "se";
export type PhotoCrop = { source: string; frame: Frame };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function fitFrame(size: Size, ratio = 0, scale = 1, center?: Frame): Frame {
  const w = Math.min(size.width, ratio ? size.height * ratio : size.width) * scale;
  const h = Math.min(size.height, ratio ? size.width / ratio : size.height) * scale;
  const cx = center ? center.x + center.width / 2 : size.width / 2;
  const cy = center ? center.y + center.height / 2 : size.height / 2;
  return { x: clamp(cx - w / 2, 0, size.width - w), y: clamp(cy - h / 2, 0, size.height - h), width: w, height: h };
}

// Work in source pixels, independent of the viewport and device scale.
export function dragFrame(size: Size, start: Frame, handle: Handle, dx: number, dy: number, ratio: number): Frame {
  if (handle === "move") return { ...start,
    x: clamp(start.x + dx, 0, size.width - start.width),
    y: clamp(start.y + dy, 0, size.height - start.height) };
  const left = handle.endsWith("w"), top = handle.startsWith("n");
  const anchorX = left ? start.x + start.width : start.x;
  const anchorY = top ? start.y + start.height : start.y;
  const maxW = left ? anchorX : size.width - anchorX;
  const maxH = top ? anchorY : size.height - anchorY;
  const w = start.width + (left ? -dx : dx);
  const h = start.height + (top ? -dy : dy);
  const minimum = Math.max(1, Math.min(size.width, size.height) * 0.08);
  const width = ratio ? clamp((ratio * w + h) / (ratio + 1 / ratio),
    minimum * Math.max(1, ratio), Math.min(maxW, maxH * ratio)) : clamp(w, minimum, maxW);
  const height = ratio ? width / ratio : clamp(h, minimum, maxH);
  return { x: left ? anchorX - width : anchorX, y: top ? anchorY - height : anchorY, width, height };
}

export function pixelFrame(size: Size, frame: Frame): Frame {
  const x = clamp(Math.round(frame.x), 0, size.width - 1);
  const y = clamp(Math.round(frame.y), 0, size.height - 1);
  return { x, y, width: clamp(Math.round(frame.x + frame.width) - x, 1, size.width - x),
    height: clamp(Math.round(frame.y + frame.height) - y, 1, size.height - y) };
}

export function renderCrop(image: HTMLImageElement, frame: Frame) {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(image, frame.x, frame.y, frame.width, frame.height, 0, 0, frame.width, frame.height);
  const png = canvas.toDataURL("image/png").split(",")[1];
  if (!png) throw new Error("Invalid crop");
  return png;
}
