import type { YearTile } from "./print_year";
import { albumCover, type Albums } from "./project_photos";

export type PosterData = {
  scope: string; year: number; title: string; tiles: YearTile[];
  colors: [string, number][];
  facts: { title: string; value: string; detail?: string }[];
  months: { label: string; jobs: number }[];
  cost?: { title: string; value: string; detail: string; selection: string };
  color?: { label: string; value: string };
};
export const posterThemes = [
  { dark: "#0b172b", light: "#f9f7f1", accent: "#65efd8", print: "#00766d" },
  { dark: "#281224", light: "#fff2ed", accent: "#ff997d", print: "#ac3038" },
  { dark: "#0b2925", light: "#f6f5e6", accent: "#f8d678", print: "#846218" },
  { dark: "#191536", light: "#f5f0ff", accent: "#c2a4ff", print: "#6244b0" },
  { dark: "#062040", light: "#edf7ff", accent: "#81ccff", print: "#125db1" },
];
export const posterLimit = 5;
export type PosterOptions = {
  subset: boolean; light: boolean; names: boolean; headline: string; theme: number;
  selected: YearTile[]; albums?: Albums; cover?: string;
};

export function posterImage(tile: YearTile, albums?: Albums) {
  const album = albums?.get(tile.digest);
  return albumCover(album) || album?.images[0] || tile.image;
}

export function initialPoster(tiles: YearTile[]): PosterOptions {
  return { subset: false, light: false, names: false, headline: "", theme: 0,
    selected: tiles.filter(tile => tile.image).slice(0, posterLimit) };
}

export function chooseTile(selected: YearTile[], tile: YearTile, main = false) {
  const rest = selected.filter(item => item.digest !== tile.digest);
  if (main) return [tile, ...rest].slice(0, posterLimit);
  if (rest.length !== selected.length) return rest;
  return selected.length < posterLimit ? [...selected, tile] : selected;
}

async function artwork(tile: YearTile, options: PosterOptions) {
  const cover = options.selected[0] === tile ? options.cover : undefined;
  for (const source of [cover || posterImage(tile, options.albums), tile.image]) {
    if (!source) continue;
    const image = new Image();
    image.src = "data:image/png;base64," + source;
    try {
      await image.decode();
      if (image.naturalWidth && image.naturalHeight) return { image, name: tile.name };
    } catch { /* Try the embedded model if the saved photo cannot be decoded. */ }
  }
}

// Half-size design coordinates, rendered once at A4 / 300 dpi. The native
// Downloads writer stamps pHYs without resampling the preview pixels.
export async function renderYearPoster(data: PosterData, options: PosterOptions, signal: AbortSignal) {
  const pictures = (await Promise.all(options.selected.map(tile => artwork(tile, options)))).filter(item => item !== undefined);
  await document.fonts.ready;
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = 2480;
  canvas.height = 3508;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.scale(2, 2);
  const ink = options.light ? "#10213a" : "#f6f8fc";
  const muted = options.light ? "#41546b" : "#b6cadd";
  const theme = posterThemes[options.theme];
  const accent = options.light ? theme.print : theme.accent;
  const line = options.light ? "#c9d2d6" : "#2c415a";
  const background = options.light ? theme.light : theme.dark;
  const fill = (x: number, y: number, w: number, h: number, color: string, radius = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  };
  const text = (value: string, x: number, y: number, size: number, width: number, color = ink, weight = 700) => {
    ctx.fillStyle = color;
    const font = (n: number) => weight + " " + n + "px system-ui, sans-serif";
    ctx.font = font(size);
    const measured = ctx.measureText(value).width;
    if (measured > width) ctx.font = font(Math.max(18, size * width / measured));
    // Keep complete durations and localized units. Only shorten unusually long labels.
    if (ctx.measureText(value).width > width * 1.25) {
      const chars = Array.from(value).slice(0, 120);
      while (chars.length && ctx.measureText(chars.join("") + "…").width > width) chars.pop();
      value = chars.join("") + "…";
    }
    ctx.fillText(value, x, y, width);
  };
  const palette = options.theme ? [accent, theme.accent, ink, theme.print, accent] : data.colors.length ? data.colors.map(([hex]) => hex) : [accent, "#3fa5ef", "#fa9864"];
  const coils = (x: number, y: number, size: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    ctx.rotate(-0.32);
    for (let i = 0; i < 44; i++) {
      ctx.beginPath();
      ctx.ellipse((i - 22) * 8, 0, 94 + i * 0.8, 150, i * 0.042, 0, Math.PI * 2);
      ctx.strokeStyle = palette[Math.floor(i / 44 * Math.min(palette.length, 6))];
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    ctx.restore();
  };
  fill(0, 0, 1240, 1754, background);
  coils(998, 87, 0.9);
  text(String(data.year), 58, 225, 222, 660, ink, 900);
  text(options.headline.trim() || data.title, 72, 320, 62, 1096);
  const n = pictures.length;
  if (!n) {
    fill(72, 380, 1096, 596, line, 30);
    coils(620, 680, 1.46);
  }
  const layout = n === 1 ? [[72, 380, 1096, 596]] :
    n === 2 ? [[72, 380, 660, 596], [748, 380, 420, 596]] :
    [[72, 380, 602, 596], ...(n === 3 ? [[690, 380, 478, 290], [690, 686, 478, 290]] :
      [[690, 380, 231, 290], [937, 380, 231, 290], ...(n === 4 ? [[690, 686, 478, 290]] :
        [[690, 686, 231, 290], [937, 686, 231, 290]])])];
  pictures.forEach(({ image, name }, i) => {
    const [x, y, w, h] = layout[i];
    ctx.save();
    fill(x, y, w, h, "#dce4eb", 26);
    ctx.clip();
    const fit = Math.min(w / image.naturalWidth, h / image.naturalHeight);
    const cover = Math.max(w / image.naturalWidth, h / image.naturalHeight);
    const scale = i === 0 && cover < fit * 1.35 ? cover : fit;
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    ctx.drawImage(image, x + (w - width) / 2, y + (h - height) / 2, width, height);
    if (options.names) {
      fill(x, y + h - 60, w, 60, "#09172de8");
      text(name, x + 20, y + h - 21, i ? 24 : 30, w - 40, "#ffffff");
    }
    ctx.restore();
  });
  data.facts.forEach(({ title, value, detail }, i) => {
    const x = 72 + i % 3 * 374;
    const y = 1048 + Math.floor(i / 3) * 158;
    text(title, x, y, 26, 340, muted, 500);
    text(value, x, y + 70, 60, 340, i === 0 ? accent : ink, 800);
    if (detail) text(detail, x, y + 102, 22, 340, muted, 500);
  });
  fill(72, 1330, 1096, 2, line);
  const peak = Math.max(...data.months.map(m => m.jobs), 1);
  data.months.forEach(({ label, jobs }, i) => {
    const x = 72 + i * 92;
    const height = Math.max(5, 100 * jobs / peak);
    fill(x, 1500 - height, 78, height, jobs ? accent : line, 4);
    if (jobs) text(String(jobs), x, 1483 - height, 23, 78);
    text(label, x, 1539, 23, 83, muted, 500);
  });
  if (data.cost) {
    fill(72, 1577, 1096, 2, line);
    text(data.cost.title, 72, 1625, 26, 540, muted, 500);
    text(data.cost.value, 72, 1680, 46, 720, accent);
    text(data.cost.selection, 824, 1625, 26, 344);
    if (data.cost.detail) text(data.cost.detail, 824, 1676, 24, 344, muted, 500);
  } else if (data.color) {
    text(data.color.label, 72, 1612, 24, 480, muted, 500);
    text(data.color.value, 72, 1660, 38, 510);
    const total = data.colors.reduce((sum, [, grams]) => sum + grams, 0);
    let x = 620;
    for (const [hex, grams] of data.colors) {
      const width = 548 * grams / total;
      fill(x, 1596, width, 68, hex);
      x += width;
    }
  }
  if (!data.months.length && !data.color) fill(72, 1600, 1096, 12, accent);
  const url = canvas.toDataURL("image/png");
  canvas.width = 0;
  if (!url.startsWith("data:image/png;base64,")) throw new Error("PNG unavailable");
  return url;
}
