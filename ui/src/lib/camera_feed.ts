import { CameraPlayer, type CameraDisplay } from "./camera_video";
import type { PrinterMedia } from "./tauri_printer_media_client";

export type CameraState = { result: PrinterMedia | null; decoded?: boolean };

// One serial read loop per visible panel. Closing a modal never starts
// another connection, and a late IPC response cannot revive a closed view.
export function watchCamera(
  intervalMs: number,
  paired: boolean,
  display: CameraDisplay,
  read: (cursor?: string) => Promise<PrinterMedia>,
  publish: (state: CameraState) => void,
) {
  const live = intervalMs === 1000;
  let cursor: string | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let captured: string | null = null;
  let shown: string | undefined;

  function stop() {
    stopped = true;
    clearTimeout(timer);
    player.close();
    display.clear();
  }

  function failed() {
    stop();
    publish({ result: { status: "camera_format", data_url: null, label: null, captured_at: null } });
  }

  const player = new CameraPlayer((source, width, height) => {
    if (stopped) return;
    display.paint(source, width, height);
    const second = captured?.slice(0, 19) ?? "";
    if (shown !== second) {
      shown = second;
      publish({ decoded: true, result: { status: "ready", data_url: null, label: null, captured_at: captured } });
    }
  }, failed, paired ? 1100 : 300);

  async function refresh() {
    const started = performance.now();
    let response: PrinterMedia | null = null;
    try {
      response = await read(live ? cursor ?? "start" : undefined);
    } catch {
      // The connection can disappear between batches. Do not display raw errors.
    }
    if (stopped) return;
    if (response?.status === "ready" && response.video) {
      captured = response.captured_at;
      cursor = response.video.cursor;
      try {
        player.push(response.video, live);
      } catch {
        failed();
        return;
      }
      // A paired read uses both a health check and a media request. At most
      // one batch per second leaves half the Host's IP budget for other use.
      const delay = live ? (paired ? Math.max(0, 1000 - (performance.now() - started)) : 0) : intervalMs;
      if (intervalMs && !stopped) timer = setTimeout(refresh, delay);
    } else {
      cursor = shown = undefined;
      player.close();
      display.clear();
      publish({ result: response });
      if (intervalMs && (!response || response.status === "unavailable")) {
        timer = setTimeout(refresh, Math.max(intervalMs, 10_000));
      }
    }
  }
  void refresh();
  return stop;
}
