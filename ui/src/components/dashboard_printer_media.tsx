import { createPortal } from "react-dom";
import { AppModal } from "./app_modal";
import { CloseButton } from "./close_button";
import { Aperture, Box, Camera, Maximize2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { DashboardSyncSource } from "../lib/dashboard_data_source";
import { dashboardPlateIdentity } from "../lib/dashboard_plate_identity";
import { dashboardSyncTimeLocale } from "../lib/dashboard_sync_time";
import { useI18n } from "../lib/i18n";
import type { BambuLiveIntegrationEntry } from "../lib/tauri_client";
import { CameraDisplay } from "../lib/camera_video";
import { watchCamera, type CameraState } from "../lib/camera_feed";
import { getPrinterMedia } from "../lib/tauri_printer_media_client";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";

type MediaKind = "plate" | "camera";
type MediaView = { kind: MediaKind; intervalMs: number };
// Keep only operator choices across reconnects in this window. Frames and timers belong to the mounted panel.
const mediaViews = new Map<string, MediaView>();
const PLATE_RETRY_DELAYS = [5_000, 15_000, 45_000];
type MediaResult = Awaited<ReturnType<typeof getPrinterMedia>>;
const streamStages = new Map<MediaResult["status"], string>([
  ["camera_describe", "RTSP DESCRIBE"], ["camera_sdp", "SDP"],
  ["camera_setup", "RTSP SETUP"], ["camera_play", "RTSP PLAY"],
  ["camera_rtp", "RTP"], ["camera_h264", "RTP / H.264"],
  // Earlier Hosts used one status for both stream negotiation and video format.
  ["camera_format", "RTSPS / H.264"],
]);

function useVisibleDocument() {
  const [visible, setVisible] = useState(() => typeof document !== "undefined" && !document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    update();
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

type MediaProps = {
  viewKey: string;
  rtsps: boolean;
  cameraSupported: boolean;
  mediaLabel: string;
  printerId: string;
  syncSource: DashboardSyncSource;
  target: WishlistPurchaseTarget;
  config: BambuLiveIntegrationEntry["config"];
  lastJob: string | null;
};
type ModelSample = { jobKey: string; result: MediaResult | null; retrying: boolean };

export function DashboardPrinterMedia({ viewKey, rtsps, cameraSupported, mediaLabel, printerId, syncSource, target, config, lastJob }: MediaProps) {
  const { t, locale } = useI18n();
  const [previousIdentity, setPreviousIdentity] = useState(() => dashboardPlateIdentity(null, config, lastJob));
  const identity = dashboardPlateIdentity(previousIdentity, config, lastJob);
  if (identity !== previousIdentity) setPreviousIdentity(identity);
  const jobKey = String(identity.jobKey);
  const refreshKey = String(identity.refreshKey);
  const { mode, library_id, host_base_url, target_generation } = target;
  const [display] = useState(() => new CameraDisplay());
  const [view, setView] = useState<MediaView>(() => mediaViews.get(viewKey)
    ?? { kind: "plate", intervalMs: rtsps ? 1000 : 0 });
  const { kind, intervalMs } = view;
  function updateView(change: Partial<MediaView>) {
    const next = { ...view, ...change };
    mediaViews.set(viewKey, next);
    setView(next);
  }
  const [expanded, setExpanded] = useState(false);
  const [request, setRequest] = useState(0);
  const [model, setModel] = useState<ModelSample | null>(null);
  const [camera, setCamera] = useState<CameraState | null>(null);
  const [busy, setBusy] = useState(false);
  const visible = useVisibleDocument();
  const plate = kind === "plate";
  const modelKey = plate ? jobKey : "";
  const modelRefresh = plate ? refreshKey : "";

  useEffect(() => {
    const source = { library_id, target_generation, mode, host_base_url };
    if (kind === "camera" && rtsps) {
      setCamera(null);
      setBusy(visible);
      if (!visible) return;
      return watchCamera(intervalMs, mode === "CLIENT", display,
        cursor => getPrinterMedia(printerId, kind, syncSource, source, undefined, cursor),
        state => { setCamera(state); setBusy(false); });
    }
    if (!visible) return;
    let cancelled = false;
    let plateAttempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      setBusy(true);
      let result: MediaResult | null = null;
      try {
        result = await getPrinterMedia(printerId, kind, syncSource, source);
      } catch {
        // The native and Host endpoints may go away mid-frame. Keep raw errors off the Dashboard.
      }
      if (cancelled) return;
      const retryDelay = kind === "plate" && result?.status === "unavailable"
        ? PLATE_RETRY_DELAYS[plateAttempts++] : undefined;
      if (kind === "plate") {
        setModel(previous => {
          // Sparse MQTT reports may temporarily leave the current plate unresolved.
          if (previous?.jobKey === modelKey && previous.result?.data_url
            && (result === null || result.status === "unavailable" || result.status === "offline")) {
            return previous;
          }
          return { jobKey: modelKey, result, retrying: retryDelay !== undefined };
        });
      } else {
        setCamera({ result });
      }
      setBusy(false);
      if (retryDelay !== undefined) {
        timer = setTimeout(refresh, retryDelay);
      } else if (kind === "camera" && intervalMs > 0 && result?.status !== "unsupported" && result?.status !== "disabled") {
        timer = setTimeout(refresh, result?.data_url ? intervalMs : Math.max(intervalMs, 10_000));
      }
    }
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visible, printerId, kind, rtsps, display, modelKey, modelRefresh, syncSource, mode, library_id, host_base_url, target_generation, intervalMs, request]);

  const currentModel = model?.jobKey === jobKey ? model : null;
  const current = plate ? currentModel : camera;
  const result = current?.result;
  const image = result?.data_url;
  const decoded = !plate && camera?.decoded;
  const title = plate ? t("dashboard.modelView", "Model") : t("dashboard.cameraView", "Camera");
  const expandLabel = `${title} · ${t("statistics.viewDetails", "View details")}`;
  const openCamera = t("dashboard.openCamera", "Open camera");
  const timestamp = result?.captured_at ? new Date(result.captured_at) : null;
  const captured = timestamp && Number.isFinite(timestamp.getTime())
    ? timestamp.toLocaleString(dashboardSyncTimeLocale(locale), { dateStyle: "short", timeStyle: "medium" }) : null;
  const stage = result && streamStages.get(result.status);
  const noImage = result?.status === "offline" ? t("dashboard.printerOffline", "Printer disconnected")
    : result?.status === "camera_auth" ? t("dashboard.cameraAuth", "Camera login failed. Check the printer access code.")
    : result?.status === "camera_tls" ? t("dashboard.cameraTls", "Could not verify the camera connection. Check the printer identity in Settings.")
    : stage ? t("dashboard.cameraStreamError", "Could not read the camera stream ({stage}).", { stage })
    : result?.status === "camera_codec" ? t("dashboard.cameraCodec", "The printer did not provide a supported H.264 stream.")
    : result?.status === "camera_decode" ? t("dashboard.cameraFormat", "Could not play the camera video. Check H.264 support on this device.")
    : result?.status === "unsupported" && rtsps && mode === "CLIENT"
      ? t("dashboard.cameraHost", "Update Filament Manager on the host to use this camera.")
    : result?.status === "unsupported" ? t("dashboard.mediaUnsupported", "Unavailable on this printer")
    : plate ? t("dashboard.noModelImage", "No model image available") : t("dashboard.noCameraImage", "No camera image available");
  const waitingForModel = plate && (!currentModel || currentModel.retrying || busy);
  const emptyMessage = waitingForModel ? t("dashboard.waitingForModelImage", "Waiting for the model image …")
    : !current ? t("common.loading", "Loading...") : noImage;
  const showLiveviewHelp = rtsps && !plate && current && (!result || result.status === "unavailable" || result.status === "camera_tls");
  const imageContent = (dialog: boolean) => decoded
    ? <canvas ref={dialog ? display.expanded : display.inline} role="img" aria-label={title} />
    : image ? <img className={plate ? "object-contain" : "object-cover"} src={image} alt={result?.label || title} /> : (
    <span className="fm-monitor-empty">
      {plate ? <Box aria-hidden="true" size={26} /> : <Aperture aria-hidden="true" size={26} />}
      <span>{emptyMessage}</span>
      {showLiveviewHelp && <span>{t("settings.bambuLiveLocalVideo",
        "For live video, enable “{liveview}” on the printer’s touchscreen. Cloud access can stay on.",
        { liveview: "LAN Only Liveview" })}</span>}
    </span>
  );

  return (
    <section className="fm-monitor" aria-label={mediaLabel}>
      <div className="fm-monitor-toolbar">
        {cameraSupported ? <div className="fm-view-switch">
          <button type="button" aria-pressed={plate} onClick={() => { updateView({ kind: "plate" }); setCamera(null); }}><Box size={14} aria-hidden="true" />{t("dashboard.modelView", "Model")}</button>
          <button type="button" aria-pressed={!plate} onClick={() => updateView({ kind: "camera" })}><Camera size={14} aria-hidden="true" />{t("dashboard.cameraView", "Camera")}</button>
        </div> : <span className="inline-flex items-center gap-1 text-xs font-medium"><Box size={14} aria-hidden="true" />{mediaLabel}</span>}
        <button type="button" className="fm-enlarge" aria-haspopup="dialog"
          aria-label={expandLabel} title={expandLabel} disabled={!image && !decoded} onClick={() => setExpanded(true)}>
          <Maximize2 size={16} aria-hidden="true" />
        </button>
        <button type="button" className="fm-refresh" aria-label={t("common.refresh", "Refresh")} title={t("common.refresh", "Refresh")} disabled={busy || !visible}
          onClick={() => setRequest(value => value + 1)}><RefreshCw size={15} aria-hidden="true" /></button>
      </div>
      {plate && cameraSupported ? (
        <button type="button" className="fm-monitor-stage" aria-label={openCamera} onClick={() => updateView({ kind: "camera" })}>
          {imageContent(false)}<span className="fm-open-camera"><Camera size={14} aria-hidden="true" />{openCamera}</span>
        </button>
      ) : plate && image ? (
        <button type="button" className="fm-monitor-stage" aria-label={expandLabel} aria-haspopup="dialog" onClick={() => setExpanded(true)}>
          {imageContent(false)}
        </button>
      ) : <div className="fm-monitor-stage">{imageContent(false)}</div>}
      <div className="fm-monitor-caption">
        {plate ? <span>{result?.label}</span> : <label>{t("dashboard.frameInterval", "Refresh interval")}
          <select className="input" value={intervalMs} onChange={event => updateView({ intervalMs: Number(event.target.value) })}>
            <option value={0}>{t("printers.manualAssignment", "Manual")}</option>
            {[10, 30, 60].map(seconds => <option key={seconds} value={1000 * seconds}>{new Intl.NumberFormat(dashboardSyncTimeLocale(locale), { style: "unit", unit: "second", unitDisplay: "short" }).format(seconds)}</option>)}
            <option value={1000}>{t("dashboard.liveFrames", "Live")}</option>
          </select>
        </label>}
        {captured ? <time dateTime={timestamp!.toISOString()}>{captured}</time> : null}
      </div>
      {expanded && createPortal(
        <AppModal ariaLabel={title} closeOnBackdrop onBackdropClose={() => setExpanded(false)}
          panelClassName="app-modal-panel fm-media-dialog">
          <header>
            <strong>{title}</strong>
            <span>{result?.label}</span>
            {captured && <time dateTime={timestamp!.toISOString()}>{captured}</time>}
            <CloseButton label={t("common.close", "Close")} onClick={() => setExpanded(false)} />
          </header>
          <div className="fm-media-frame">{imageContent(true)}</div>
        </AppModal>, document.body
      )}
    </section>
  );
}
