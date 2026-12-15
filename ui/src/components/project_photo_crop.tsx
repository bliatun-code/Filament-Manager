import { Crop, Move, RotateCcw } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { dragFrame, fitFrame, pixelFrame, renderCrop, type Frame, type Handle, type PhotoCrop, type Size } from "../lib/project_photo_crop";
import { AppModal } from "./app_modal";
import { ModalHeader } from "./modal_chrome";

const control = "app-control-focus app-soft-control inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold disabled:opacity-50";
const corners = { nw: "↖", ne: "↗", sw: "↙", se: "↘" } as const;
const formats = [["1:1", 1], ["4:3", 4 / 3], ["3:4", 3 / 4], ["16:9", 16 / 9]] as const;
type Drag = { id: number; x: number; y: number; start: Frame; handle: Handle };

export default function PhotoEditor({ source, initial, preview, close, apply }: {
  source: string; initial?: Frame; preview: boolean; close: () => void;
  apply: (png: string, crop?: PhotoCrop) => Promise<void>;
}) {
  const { t } = useI18n();
  const image = useRef<HTMLImageElement>(null);
  const [drag, setDrag] = useState<Drag>();
  const [size, setSize] = useState<Size>();
  const [frame, setFrame] = useState<Frame>();
  const [ratio, setRatio] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = t("inventory.cropPhoto", "Crop photo");
  const free = t("inventory.freeCrop", "Free");
  const hint = t("inventory.cropHint", "Drag the frame to move it or a corner to resize. You can also use the arrow keys.");
  const failure = t("inventory.photoError", "Could not process the photo. Try a smaller JPEG or PNG.");
  const pixels = frame && size && pixelFrame(size, frame);
  const full = pixels && pixels.width === size?.width && pixels.height === size.height;
  const cancel = () => { if (!busy) close(); };

  function gestures(handle: Handle) {
    return {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (!frame || busy || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ id: e.pointerId, x: e.clientX, y: e.clientY, start: frame, handle });
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        const action = drag;
        if (!size || !action || action.id !== e.pointerId || !image.current) return;
        const bounds = image.current.getBoundingClientRect();
        setFrame(dragFrame(size, action.start, action.handle,
          (e.clientX - action.x) * size.width / bounds.width, (e.clientY - action.y) * size.height / bounds.height, ratio));
      },
      onLostPointerCapture() { setDrag(undefined); },
      onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
        if (!frame || !size || !e.key.startsWith("Arrow")) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        setFrame(dragFrame(size, frame, handle, e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
          e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0, ratio));
      },
    };
  }
  async function save() {
    if (!pixels || !image.current || busy) return;
    setError("");
    setBusy(true);
    try {
      const png = full ? source : renderCrop(image.current, pixels);
      try {
        await apply(png, full ? undefined : { source, frame: pixels });
        close();
      } catch { setError(t("inventory.projectSyncUnconfirmed", "Project changes are unconfirmed. Refresh the library and check before editing again.")); }
    } catch { setError(failure); }
    finally { setBusy(false); }
  }
  return createPortal(<AppModal closeOnBackdrop={!busy} onBackdropClose={cancel}
    panelClassName="app-modal-panel flex max-h-[calc(100dvh-3rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border">
    <ModalHeader title={title} closeLabel={t("common.close", "Close")} onClose={cancel} />
    <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-1.5">
        {([[free, 0], ...formats] as const).map(([label, value]) =>
          <button type="button" key={label} disabled={!size || busy} aria-pressed={ratio === value}
            className={control + " aria-pressed:ring-2 aria-pressed:ring-sky-500"} onClick={() => {
              setRatio(value);
              if (size && value) setFrame(fitFrame(size, value, 1, frame));
            }}>{label}</button>)}
        <button type="button" className={control + " ml-auto"} disabled={busy || !size}
          onClick={() => { if (size) setFrame(fitFrame(size)); setRatio(0); }}>
          <RotateCcw size={16} />{t("common.restore", "Restore")}
        </button>
      </div>
      <div className="flex select-none justify-center rounded-xl bg-slate-950 p-5">
        <div className="relative" style={{ width: size ? `min(100%, ${48 * size.width / size.height}dvh)` : "100%" }}>
          <img ref={image} alt={title} draggable={false} className="block h-auto w-full" src={"data:image/png;base64," + source}
            onError={() => setError(failure)} onLoad={event => {
              const el = event.currentTarget;
              const bounds = { width: el.naturalWidth, height: el.naturalHeight };
              setSize(bounds);
              setFrame(initial ? pixelFrame(bounds, initial) : fitFrame(bounds, 0, 0.84));
            }} />
          {size && frame && <>
            <div className="pointer-events-none absolute inset-0 overflow-hidden">
              <div className="absolute border-2 border-white shadow-[0_0_0_100vmax_rgba(2,6,23,0.65)]"
                style={{ left: frame.x / size.width * 100 + "%", top: frame.y / size.height * 100 + "%",
                  width: frame.width / size.width * 100 + "%", height: frame.height / size.height * 100 + "%" }}>
                <div className="absolute inset-y-0 left-1/3 right-1/3 border-x border-white/60" />
                <div className="absolute inset-x-0 top-1/3 bottom-1/3 border-y border-white/60" />
              </div>
            </div>
            <div className="absolute" data-testid="crop-frame" style={{ left: frame.x / size.width * 100 + "%", top: frame.y / size.height * 100 + "%",
              width: frame.width / size.width * 100 + "%", height: frame.height / size.height * 100 + "%" }}>
              <button type="button" disabled={busy} aria-label={hint} {...gestures("move")}
                className="absolute inset-0 grid size-full cursor-move touch-none place-items-center focus-visible:outline-2 focus-visible:outline-sky-400">
                <Move className="rounded-full bg-slate-950/60 p-1 text-white" size={28} />
              </button>
              {(Object.keys(corners) as (keyof typeof corners)[]).map(key =>
                <button key={key} type="button" disabled={busy} aria-label={title + " " + corners[key]} {...gestures(key)}
                  className="absolute grid size-9 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-sky-400"
                  style={{ left: key.endsWith("w") ? 0 : "100%", top: key.startsWith("n") ? 0 : "100%", cursor: key + "-resize" }}>
                  <span className="size-4 rounded-full border-2 border-white bg-sky-600 shadow-md" />
                </button>)}
            </div>
          </>}
        </div>
      </div>
      <p className="text-xs">{hint}</p>
      {!preview && <p className="text-xs">{t("inventory.cropOriginal", "The full photo stays in the library so you can adjust the crop later.")}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t p-3">
      {pixels && <span className="mr-auto text-xs tabular-nums">{pixels.width} × {pixels.height}</span>}
      <button type="button" className={control} disabled={busy} onClick={cancel}>{t("common.cancel", "Cancel")}</button>
      <button type="button" className={control + " app-primary-action"} disabled={busy || !pixels || !!error} onClick={save}>
        <Crop size={16} />{busy ? t("common.loading", "Loading...") : preview ? title : t("common.save", "Save")}
      </button>
    </div>
  </AppModal>, document.body);
}
