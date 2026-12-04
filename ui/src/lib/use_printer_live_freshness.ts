import { useEffect, useState } from "react";

/** Redraw visible telemetry as it ages, even when library revisions stay unchanged. */
export function usePrinterLiveFreshness(enabled: boolean) {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const redraw = () => {
      if (!document.hidden) refresh((value) => value + 1);
    };
    const timer = window.setInterval(redraw, 30_000);
    document.addEventListener("visibilitychange", redraw);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", redraw);
    };
  }, [enabled]);
}
