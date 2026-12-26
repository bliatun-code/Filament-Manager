import { CameraPlayer, type CameraDisplay } from "./camera_video";
import { hostRetryAfterMs } from "./host_rate_limit";
import type { PrinterMedia } from "./tauri_printer_media_client";

export type CameraState = { result: PrinterMedia | null; decoded?: boolean; throttled?: boolean };

type CameraOptions = {
  rtsps?: boolean;
  libraryPauseMs?: () => number;
};

// One serial read loop per visible panel. Closing a modal never starts
// another connection, and a late IPC response cannot revive a closed view.
export function watchCamera(
  intervalMs: number,
  paired: boolean,
  display: CameraDisplay,
  read: (cursor?: string) => Promise<PrinterMedia>,
  publish: (state: CameraState) => void,
  { rtsps = true, libraryPauseMs }: CameraOptions = {},
) {
  const live = intervalMs === 1000;
  let cursor: string | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let captured: string | null = null;
  let shown: string | undefined;
  let pacingMs = 1000;
  let fastReads = 0;
  let lastFrame: CameraState | undefined;

  function frame(state: CameraState) {
    lastFrame = state;
    publish(state);
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    player.close();
    display.clear();
  }

  function failed() {
    stop();
    publish({ result: { status: "camera_decode", data_url: null, label: null, captured_at: null } });
  }

  const player = new CameraPlayer((source, width, height) => {
    if (stopped) return;
    display.paint(source, width, height);
    const second = captured?.slice(0, 19) ?? "";
    if (shown !== second) {
      shown = second;
      frame({ decoded: true, result: { status: "ready", data_url: null, label: null, captured_at: captured } });
    }
  }, failed, paired ? 1100 : 300);

  function schedule(delay: number) {
    if (!intervalMs || stopped) return;
    timer = setTimeout(() => {
      // Let a busy library retry first, even if this batch was scheduled
      // before the Dashboard received its Retry-After.
      const pause = paired ? libraryPauseMs?.() ?? 0 : 0;
      if (pause > 0) timer = setTimeout(refresh, pause);
      else void refresh();
    }, delay);
  }

  function nextBatch(elapsed: number) {
    if (!live) return intervalMs;
    if (!paired) return rtsps ? 0 : intervalMs;
    // After a successful batch, stay inside the Host's three-second
    // RTSPS lease. Repeated 429s can still require a longer pause.
    const maxInterval = rtsps ? 2000 : 4000;
    pacingMs = Math.min(pacingMs, maxInterval);
    if (elapsed >= 1500) {
      // Slow round trips must not turn into continuous back-to-back reads.
      fastReads = 0;
      pacingMs = Math.min(maxInterval, pacingMs * 2);
      return Math.max(1000, pacingMs - elapsed);
    }
    if (pacingMs > 1000 && ++fastReads >= 2) {
      pacingMs /= 2;
      fastReads = 0;
    }
    return rtsps ? Math.max(0, pacingMs - elapsed) : pacingMs;
  }

  async function refresh() {
    if (stopped) return;
    const started = performance.now();
    let response: PrinterMedia | null = null;
    try {
      response = await read(rtsps && live ? cursor ?? "start" : undefined);
    } catch (error) {
      if (stopped) return;
      const retryAfter = paired ? hostRetryAfterMs(error) : null;
      if (retryAfter) {
        pacingMs = Math.min(16_000, pacingMs * 2);
        fastReads = 0;
        const delay = Math.max(retryAfter, intervalMs, pacingMs);
        // Keep the original capture time through a short pause. Drop a
        // prolonged freeze, and rejoin the stream at a fresh keyframe.
        player.close();
        cursor = shown = undefined;
        if (delay > 4000) {
          display.clear();
          lastFrame = undefined;
        }
        publish({ ...(lastFrame ?? { result: null }), throttled: true });
        schedule(delay);
        return;
      }
      // The connection can disappear between batches. Do not display raw errors.
    }
    if (stopped) return;
    if (!rtsps && response?.status === "ready" && response.data_url) {
      frame({ result: response });
      schedule(nextBatch(performance.now() - started));
    } else if (rtsps && response?.status === "ready" && response.video) {
      captured = response.captured_at;
      cursor = response.video.cursor;
      try {
        player.push(response.video, live);
      } catch {
        failed();
        return;
      }
      schedule(nextBatch(performance.now() - started));
    } else {
      cursor = shown = undefined;
      lastFrame = undefined;
      player.close();
      display.clear();
      publish({ result: response });
      if (!response || response.status === "unavailable" || (!rtsps && response.status === "offline")) {
        schedule(Math.max(intervalMs, 10_000));
      }
    }
  }
  void refresh();
  return stop;
}
