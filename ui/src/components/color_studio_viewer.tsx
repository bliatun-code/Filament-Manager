import { Minus, Plus, Scan } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { studioRenderer } from "../lib/color_studio_render";
import {
  magnify, orbit, project, studioFrame,
  type Camera, type Frame, type Geometry, type Point, type StudioPaint,
} from "../lib/color_studio_render_math";
import { raster } from "../lib/color_studio_render_software";
import { useI18n } from "../lib/i18n";

type Props = StudioPaint & { model: Geometry; onPick: (id: number) => void };

function groundShadow(model: Geometry, frame: Frame, ratio: number) {
  const [x, y, h] = model.half;
  const mid = project(frame, 0, 0, -h);
  const a = project(frame, x * 1.4, 0, -h);
  const b = project(frame, 0, y * 1.4, -h);
  const s = 128 * ratio;
  return `matrix(${(a.x - mid.x) / s},${(a.y - mid.y) / s},${(b.x - mid.x) / s},${(b.y - mid.y) / s},${mid.x / ratio},${mid.y / ratio})`;
}

const control = "app-control-focus inline-flex h-10 min-w-10 items-center justify-center rounded-lg hover:bg-[var(--app-theme-subtle-background)] disabled:opacity-45";

export function ColorStudioViewer(props: Props) {
  const { model } = props;
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const onFailure = useCallback(() => setFailed(true), []);
  useEffect(() => setFailed(false), [model]);
  if (failed) return <p role="status" className="grid h-full place-items-center p-6 text-sm">
    {t("inventory.studioUnavailable", "3D preview unavailable. Check that WebGL is enabled.")}
  </p>;
  return <Stage {...props} onFailure={onFailure} />;
}

function Stage({ model, colors, compare, finishes, compareFinishes, printed, onPick, onFailure }: Props & {
  onFailure: () => void;
}) {
  const { t, locale } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const floor = useRef<HTMLDivElement>(null);
  const [software, setSoftware] = useState(false);
  const [camera, setCamera] = useState(model.home);
  const pointers = useRef(new Map<number, Point>());
  const click = useRef<Point | null>(null);
  const paint = useRef({ colors, compare, finishes, compareFinishes, printed, camera });
  const invalidate = useRef<() => void>(undefined);
  const paneCount = compare ? 2 : 1;

  useEffect(() => setCamera(model.home), [model]);
  useEffect(() => {
    paint.current = { colors, compare, finishes, compareFinishes, printed, camera };
    invalidate.current?.();
  }, [colors, compare, finishes, compareFinishes, printed, camera]);

  useEffect(() => {
    const node = canvas.current!;
    const fail = () => software ? onFailure() : setSoftware(true);
    let renderer: ReturnType<typeof studioRenderer>;
    try { renderer = studioRenderer(node, model, software); }
    catch { fail(); return; }
    let request = 0;
    function draw() {
      request = 0;
      if (!node.clientWidth || !node.clientHeight) return;
      const state = paint.current;
      const panes = state.compare ? 2 : 1;
      const ratio = Math.min(window.devicePixelRatio || 1, renderer.software ? 1.25 : 2, 3072 / Math.max(node.clientWidth, node.clientHeight));
      const width = Math.max(1, Math.round(node.clientWidth * ratio / panes));
      const height = Math.max(1, Math.round(node.clientHeight * ratio));
      if (node.width !== width * panes) node.width = width * panes;
      if (node.height !== height) node.height = height;
      const frame = studioFrame(model, state.camera, width, height, ratio);
      try { renderer.draw(frame, state); }
      catch { fail(); return; }
      for (const shadow of floor.current?.querySelectorAll("span") ?? []) {
        shadow.style.transform = groundShadow(model, frame, ratio);
        shadow.style.opacity = String(Math.min(1, Math.max(0, frame.basis[8] * 4)));
      }
    }
    function redraw() {
      if (!request) request = requestAnimationFrame(draw);
    }
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const rect = node.getBoundingClientRect();
      const width = rect.width / (paint.current.compare ? 2 : 1);
      const x = (e.clientX - rect.left) % width / width - 0.5;
      const y = (e.clientY - rect.top) / rect.height - 0.465;
      const delta = e.deltaY * (e.deltaMode === 0 ? 1 : e.deltaMode === 1 ? 16 : rect.height);
      setCamera(c => magnify(c, Math.exp(-delta * (e.ctrlKey ? 0.012 : 0.0018)), x, y));
    }
    invalidate.current = redraw;
    const observer = new ResizeObserver(redraw);
    observer.observe(node);
    node.addEventListener("wheel", wheel, { passive: false });
    node.addEventListener("webglcontextlost", fail);
    redraw();
    return () => {
      invalidate.current = undefined;
      node.removeEventListener("wheel", wheel);
      node.removeEventListener("webglcontextlost", fail);
      observer.disconnect();
      cancelAnimationFrame(request);
      renderer.dispose();
    };
  }, [model, software, onFailure]);

  function press(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, p);
    click.current = pointers.current.size === 1 && e.button === 0 && !e.shiftKey ? p : null;
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    const previous = pointers.current.get(e.pointerId);
    if (!previous) return;
    const x = e.clientX, y = e.clientY;
    if (click.current && Math.hypot(x - click.current.x, y - click.current.y) < 4) return;
    click.current = null;
    const width = e.currentTarget.clientWidth / paneCount, height = e.currentTarget.clientHeight;
    const dx = x - previous.x, dy = y - previous.y;
    pointers.current.set(e.pointerId, { x, y });
    if (pointers.current.size === 2) {
      const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)![1];
      const distance = Math.hypot(previous.x - other.x, previous.y - other.y);
      const factor = Math.hypot(x - other.x, y - other.y) / Math.max(1, distance);
      setCamera(c => magnify({ ...c, panX: c.panX + dx / width / 2, panY: c.panY + dy / height / 2 }, factor));
    } else if (e.shiftKey || (e.buttons & 6)) {
      setCamera(c => ({ ...c, panX: c.panX + dx / width, panY: c.panY + dy / height }));
    } else setCamera(c => orbit(c, dx * 0.01, dy * 0.01));
  }
  function release(e: PointerEvent<HTMLCanvasElement>) {
    if (!pointers.current.delete(e.pointerId)) return;
    const origin = click.current;
    click.current = null;
    if (e.type !== "pointerup" || !origin || Math.hypot(e.clientX - origin.x, e.clientY - origin.y) >= 4) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const width = rect.width / paneCount;
    const id = raster(model, studioFrame(model, camera, width, rect.height), {
      x: (e.clientX - rect.left) % width, y: e.clientY - rect.top,
    });
    if (id != null) onPick(id);
  }
  function adjust(action: string) {
    const actions: Record<string, (c: Camera) => Camera> = {
      ArrowLeft: c => orbit(c, -Math.PI / 12, 0), ArrowRight: c => orbit(c, Math.PI / 12, 0),
      ArrowUp: c => orbit(c, 0, -Math.PI / 12), ArrowDown: c => orbit(c, 0, Math.PI / 12),
      "+": c => magnify(c, 1.25), "=": c => magnify(c, 1.25), "-": c => magnify(c, 0.8),
      Home: () => model.home, "0": () => model.home,
    };
    if (!Object.hasOwn(actions, action)) return false;
    setCamera(actions[action]);
    return true;
  }

  const reset = t("inventory.studioReset", "Reset view");
  const zoomIn = t("inventory.studioZoomIn", "Zoom in");
  const zoomOut = t("inventory.studioZoomOut", "Zoom out");
  const hint = t("inventory.studioNavigate", "Drag to rotate. Shift-drag to pan. Scroll to zoom. Click a color to select it.");
  return <div className="relative size-full min-h-80 overflow-hidden">
    <div ref={floor} aria-hidden="true" className="pointer-events-none absolute inset-0 flex">
      {Array.from({ length: paneCount }, (_, i) => <div key={i} className="relative flex-1 overflow-hidden">
        <span className="absolute -left-32 -top-32 size-64 bg-[radial-gradient(ellipse,rgba(7,13,23,0.39),rgba(7,13,23,0.16)_50%,transparent_72%)]" />
      </div>)}
    </div>
    <canvas key={String(software)} ref={canvas} tabIndex={0} aria-label={hint} title={hint}
      className="app-control-focus absolute inset-0 block size-full cursor-grab touch-none select-none active:cursor-grabbing"
      onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      onContextMenu={e => e.preventDefault()} onKeyDown={e => { if (adjust(e.key)) e.preventDefault(); }} />
    {compare && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-1/2 border-l border-[var(--app-theme-subtle-border)]" />}
    <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-data-card-base)] p-1 shadow-md">
      <button type="button" className={control} aria-label={zoomOut} title={zoomOut} disabled={camera.zoom <= 0.25}
        onClick={() => adjust("-")}><Minus size={17} aria-hidden="true" /></button>
      <button type="button" title={reset} aria-label={reset} onClick={() => adjust("Home")}
        className={control + " gap-1.5 px-2 text-xs font-semibold tabular-nums"}>
        <Scan size={16} aria-hidden="true" />{camera.zoom.toLocaleString(locale, { style: "percent", maximumFractionDigits: 0 })}
      </button>
      <button type="button" className={control} aria-label={zoomIn} title={zoomIn} disabled={camera.zoom >= 12}
        onClick={() => adjust("+")}><Plus size={17} aria-hidden="true" /></button>
    </div>
  </div>;
}
