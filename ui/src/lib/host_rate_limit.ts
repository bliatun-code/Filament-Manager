// Only native health checks and reads that actually received HTTP 429 attach
// this field. A generic unavailable error or a string mentioning 429 is not
// evidence of throttling.
export function hostRetryAfterMs(error: unknown): number | null {
  let value = error instanceof Error ? error.message : error;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== "object" || !("code" in value) ||
      value.code !== "common.unavailable" || !("retry_after_seconds" in value)) return null;
  const seconds = value.retry_after_seconds;
  return typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 60
    ? seconds * 1000 : null;
}
