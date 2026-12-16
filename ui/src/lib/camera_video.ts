import { showKeyframe } from "./camera_keyframe";
import type { CameraVideo } from "./tauri_printer_media_client";

type Picture = { key: boolean; timestamp: number; due: number; data: Uint8Array<ArrayBuffer> };
type Surface = HTMLCanvasElement | null;
type Paint = (source: CanvasImageSource, width: number, height: number) => void;

function draw(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  canvas.getContext("2d", { alpha: false })?.drawImage(source, 0, 0, width, height);
}

// Both views share the same decoder. Retain at most one still until React
// mounts the inline canvas, then copy from that canvas when expanding.
export class CameraDisplay {
  private panel: Surface = null;
  private dialog: Surface = null;
  private pending: Surface = null;

  inline = (canvas: Surface) => {
    this.panel = canvas;
    if (canvas && this.pending) {
      draw(canvas, this.pending, this.pending.width, this.pending.height);
      this.pending = null;
    }
  };

  expanded = (canvas: Surface) => {
    this.dialog = canvas;
    const source = this.panel ?? this.pending;
    if (canvas && source) draw(canvas, source, source.width, source.height);
  };

  paint: Paint = (source, width, height) => {
    const panel = this.panel ?? (this.pending ??= document.createElement("canvas"));
    draw(panel, source, width, height);
    if (this.dialog) draw(this.dialog, source, width, height);
  };

  clear() {
    this.pending = null;
    for (const canvas of [this.panel, this.dialog]) {
      if (canvas) canvas.width = 0;
    }
  }
}

function bytes(data: string) {
  const binary = atob(data);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function codecName(data: Uint8Array) {
  return "avc1." + Array.from(data.slice(5, 8), n => n.toString(16).padStart(2, "0")).join("");
}

function follows(previous: string, batch: CameraVideo) {
  const [id, position] = previous.split(".");
  const [next, end] = batch.cursor.split(".");
  return id === next && BigInt("0x" + position) + BigInt(batch.frames.length) === BigInt("0x" + end);
}

// Pace compressed input instead of retaining decoded GPU frames. Presentation
// timestamps are from the printer's 90 kHz clock, which wraps every ~13 hours.
export class CameraPlayer {
  private decoder?: VideoDecoder;
  private pictures: Picture[] = [];
  private fallback = typeof VideoDecoder === "undefined" || typeof EncodedVideoChunk === "undefined";
  private still?: AbortController;
  private animation?: number;
  private startup?: ReturnType<typeof setTimeout>;
  private previousPts?: number;
  private painted = false;
  private due = 0;
  private timestamp = 0;
  private configuration = "";
  private cursor = "";
  private paint: Paint;
  private bufferMs: number;
  private failed: () => void;

  constructor(paint: Paint, failed: () => void, bufferMs = 300) {
    this.bufferMs = bufferMs;
    this.paint = paint;
    this.failed = failed;
  }

  private release() {
    clearTimeout(this.startup);
    this.still?.abort();
    if (this.animation !== undefined) cancelAnimationFrame(this.animation);
    this.animation = undefined;
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = undefined;
    this.pictures = [];
    this.previousPts = undefined;
    this.painted = false;
    this.timestamp = 0;
    this.configuration = "";
  }

  close() {
    this.release();
    this.cursor = "";
  }

  private snapshot(batch: Pick<CameraVideo, "width" | "height">, key: Uint8Array) {
    this.release();
    this.fallback = true;
    this.still = new AbortController();
    try {
      showKeyframe(batch, key, this.still.signal,
        video => this.paint(video, batch.width, batch.height), this.failed);
    } catch {
      this.failed();
    }
  }

  private configure(batch: CameraVideo, key: Uint8Array, codec: string) {
    this.release();
    const { width, height } = batch;
    const fallback = () => {
      if (this.decoder !== decoder) return;
      // A mid-stream decode error should resync at the next IDR. Replaying
      // the startup image here would give an old picture a new timestamp.
      if (this.painted) this.release();
      else this.snapshot({ width, height }, key);
    };
    const decoder: VideoDecoder = new VideoDecoder({
      output: frame => {
        try {
          if (this.decoder !== decoder) return;
          clearTimeout(this.startup);
          this.paint(frame, width, height);
          this.painted = true;
        } catch {
          this.failed();
        } finally {
          frame.close();
        }
      },
      error: fallback,
    });
    this.decoder = decoder;
    this.startup = setTimeout(fallback, 4_000);
    decoder.configure({ codec, codedWidth: width, codedHeight: height, optimizeForLatency: true });
    this.configuration = `${codec}/${width}/${height}`;
  }

  private advance = () => {
    this.animation = undefined;
    const decoder = this.decoder;
    if (!decoder || decoder.state !== "configured") return;
    const now = performance.now();
    try {
      while (this.pictures.length && this.pictures[0].due <= now && decoder.decodeQueueSize < 6) {
        const { key, timestamp, data } = this.pictures.shift()!;
        decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }));
      }
      if (this.pictures.length) this.animation = requestAnimationFrame(this.advance);
    } catch {
      this.failed();
    }
  };

  push(batch: CameraVideo, live: boolean) {
    const first = batch.frames[0];
    if (!live || !this.cursor || !follows(this.cursor, batch)) {
      this.release();
      if (!first?.key) throw Error();
    }
    this.cursor = batch.cursor;
    if (this.fallback) {
      const key = batch.frames.slice().reverse().find(frame => frame.key);
      if (key) this.snapshot(batch, bytes(key.data));
      return;
    }
    for (const frame of batch.frames) {
      const data = bytes(frame.data);
      if (frame.key) {
        const codec = codecName(data);
        if (`${codec}/${batch.width}/${batch.height}` !== this.configuration || this.decoder?.state !== "configured") {
          try { this.configure(batch, data, codec); }
          catch { this.snapshot(batch, data); return; }
        }
      }
      if (!this.decoder) continue;
      if (this.pictures.length >= 120) {
        this.release(); // A very slow decoder must rejoin on an IDR.
        continue;
      }
      const start = this.previousPts === undefined;
      const ticks = start ? 0 : (frame.pts - this.previousPts!) >>> 0;
      const delta = ticks > 90_000 ? 0 : ticks / 90;
      const now = performance.now();
      this.timestamp += Math.round(delta * 1000);
      this.due += delta;
      if (start || this.due < now - 250 || this.due > now + this.bufferMs + 500) this.due = now + this.bufferMs;
      this.pictures.push({ key: frame.key, timestamp: this.timestamp, due: start ? now : this.due, data });
      this.previousPts = frame.pts;
    }
    if (this.animation === undefined) this.advance();
    const active = this.decoder;
    if (active && !live) {
      // An interval or manual refresh is exactly one independently decoded frame.
      const finish = () => {
        if (this.decoder !== active) return;
        if (this.painted) this.release();
        else this.snapshot(batch, bytes(first.data));
      };
      void active.flush().then(finish, finish);
    }
  }
}
