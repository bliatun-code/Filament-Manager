import type { CameraVideo } from "./tauri_printer_media_client";

type Dimensions = Pick<CameraVideo, "width" | "height">;

// Older system WebViews can have native AVC playback but no VideoDecoder.
// Wrap one independently decodable picture as an in-memory, single-sample
// ISO BMFF movie. No media URL or container supplied by a printer is loaded.
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => u32(n).slice(2);
const zero = (n: number): number[] => Array(n).fill(0);
const chars = (s: string) => Array.from(s, c => c.charCodeAt(0));
const box = (type: string, ...bytes: number[]) => [...u32(8 + bytes.length), ...chars(type), ...bytes];
const full = (type: string, ...body: number[]) => box(type, ...u32(0), ...body);
const matrix = [...u32(65536), ...zero(12), ...u32(65536), ...zero(12), ...u32(0x40000000)];

function keyMovie({ width, height }: Dimensions, key: Uint8Array): Blob {
  const units: Uint8Array[] = [];
  let start = 4;
  for (let i = start; i + 3 < key.length; i++) {
    if (!key[i] && !key[i + 1] && !key[i + 2] && key[i + 3] === 1) {
      units.push(key.subarray(start, i));
      start = i + 4;
      i += 3;
    }
  }
  units.push(key.subarray(start));
  const [sps, pps, ...slices] = units;
  if (!sps || !pps || !slices.length || (sps[0] & 31) !== 7 || (pps[0] & 31) !== 8) throw Error();
  const sample = new Uint8Array(slices.reduce((size, nal) => size + 4 + nal.length, 0));
  let offset = 0;
  for (const nal of slices) {
    sample.set(u32(nal.length), offset);
    sample.set(nal, offset + 4);
    offset += nal.length + 4;
  }
  const ftyp = box("ftyp", ...chars("isom"), ...u32(512), ...chars("isomiso2avc1mp41"));
  const clock = [...zero(8), ...u32(1000), ...u32(1000)];
  const mvhd = full("mvhd", ...clock, ...u32(65536), 1, 0, ...zero(10), ...matrix, ...zero(24), ...u32(2));
  const tkhd = box("tkhd", ...u32(7), ...zero(8), ...u32(1), ...zero(4), ...u32(1000), ...zero(16),
    ...matrix, ...u32(width << 16), ...u32(height << 16));
  const mdhd = full("mdhd", ...clock, ...u16(0x55c4), 0, 0);
  const hdlr = full("hdlr", ...zero(4), ...chars("vide"), ...zero(13));
  const vmhd = box("vmhd", ...u32(1), ...zero(8));
  const dinf = box("dinf", ...full("dref", ...u32(1), ...box("url ", ...u32(1))));
  const avcC = box("avcC", 1, sps[1], sps[2], sps[3], 255, 225, ...u16(sps.length), ...sps,
    1, ...u16(pps.length), ...pps);
  const avc1 = box("avc1", ...zero(6), 0, 1, ...zero(16), ...u16(width), ...u16(height),
    ...u32(72 << 16), ...u32(72 << 16), ...zero(4), 0, 1, ...zero(32), 0, 24, 255, 255, ...avcC);
  const stbl = box("stbl", ...full("stsd", ...u32(1), ...avc1), ...full("stts", ...u32(1), ...u32(1), ...u32(1000)),
    ...full("stsc", ...u32(1), ...u32(1), ...u32(1), ...u32(1)), ...full("stsz", ...u32(sample.length), ...u32(1)),
    ...full("stco", ...u32(1), ...u32(ftyp.length + 8)));
  const mdia = box("mdia", ...mdhd, ...hdlr, ...box("minf", ...vmhd, ...dinf, ...stbl));
  const moov = box("moov", ...mvhd, ...box("trak", ...tkhd, ...mdia));
  return new Blob([new Uint8Array([...ftyp, ...u32(sample.length + 8), ...chars("mdat")]), sample,
    new Uint8Array(moov)], { type: "video/mp4" });
}

export function showKeyframe(batch: Dimensions, data: Uint8Array, signal: AbortSignal,
  paint: (source: CanvasImageSource) => void, fail: () => void) {
  const video = document.createElement("video");
  const url = URL.createObjectURL(keyMovie(batch, data));
  const timeout = setTimeout(error, 5_000);
  let closed = false;
  function clean() {
    closed = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", clean);
    video.onloadedmetadata = video.onseeked = video.onerror = null;
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
  function error() {
    clean();
    fail();
  }
  signal.addEventListener("abort", clean, { once: true });
  video.muted = video.playsInline = true;
  video.preload = "auto";
  video.onerror = error;
  // Waiting for a seek within the sample avoids painting before a WebView
  // has made the first decoded picture available to drawImage.
  video.onloadedmetadata = () => { video.currentTime = 0.1; };
  video.onseeked = async () => {
    // Allow the WebView to commit the newly decoded surface before copying.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    try {
      if (!closed) paint(video);
    } catch {
      fail();
    } finally {
      clean();
    }
  };
  video.src = url;
}
