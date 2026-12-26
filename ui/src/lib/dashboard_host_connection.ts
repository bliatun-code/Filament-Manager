export type DashboardHostConnectionTone = "off" | "live" | "warn";

export type DashboardHostConnectionObservation =
  | "checking"
  | "succeeded"
  | "throttled"
  | "failed"
  | "repair"
  | "unconfigured";

export type DashboardHostConnectionState = {
  consecutiveCoreFailures: number;
  tone: DashboardHostConnectionTone;
  throttle?: { since: number; retryAt: number };
};

export const DASHBOARD_HOST_FAILURE_THRESHOLD = 2;
const DASHBOARD_THROTTLE_GRACE_MS = 15_000;

// When the Host asks for a long pause, wake up at the grace deadline to
// show cached data. This wake-up must not issue an early network request.
export function dashboardHostPollTiming(
  { tone, throttle }: DashboardHostConnectionState,
  delayMs: number,
  now = performance.now(),
) {
  if (!throttle) return { delayMs, graceExpired: false };
  const retry = Math.max(delayMs, throttle.retryAt - now);
  const remaining = throttle.since + DASHBOARD_THROTTLE_GRACE_MS - now;
  return {
    delayMs: tone === "live" && remaining > 0 ? Math.min(retry, remaining) : retry,
    graceExpired: tone === "live" && remaining <= 0,
  };
}

export function createDashboardHostConnectionState(
  tone: DashboardHostConnectionTone = "off",
): DashboardHostConnectionState {
  return {
    consecutiveCoreFailures:
      tone === "warn" ? DASHBOARD_HOST_FAILURE_THRESHOLD : 0,
    tone,
  };
}

export function observeDashboardHostConnection(
  state: DashboardHostConnectionState,
  observation: DashboardHostConnectionObservation,
  retryAfterMs = 1000,
  now = performance.now(),
): DashboardHostConnectionState {
  if (observation === "checking") {
    return state;
  }
  if (observation === "unconfigured") {
    return createDashboardHostConnectionState();
  }
  if (observation === "repair") {
    return {
      consecutiveCoreFailures: DASHBOARD_HOST_FAILURE_THRESHOLD,
      tone: "warn",
    };
  }
  if (observation === "succeeded") {
    return createDashboardHostConnectionState("live");
  }
  if (observation === "throttled") {
    const since = state.throttle?.since ?? now;
    // A 429 does not authenticate a Host. Only an existing live connection
    // can stay green, and a stream of 429s cannot extend its grace period.
    const keepLive = state.tone === "live" && state.consecutiveCoreFailures === 0 &&
      now - since < DASHBOARD_THROTTLE_GRACE_MS;
    return {
      ...createDashboardHostConnectionState(keepLive ? "live" : "warn"),
      throttle: { since, retryAt: now + retryAfterMs },
    };
  }

  const consecutiveCoreFailures = state.consecutiveCoreFailures + 1;
  return {
    consecutiveCoreFailures,
    tone:
      consecutiveCoreFailures >= DASHBOARD_HOST_FAILURE_THRESHOLD
        ? "warn"
        : state.tone,
  };
}

export function isDashboardHostFailureInGrace(
  state: DashboardHostConnectionState,
  observation: DashboardHostConnectionObservation,
): boolean {
  return (
    (observation === "failed" && state.consecutiveCoreFailures < DASHBOARD_HOST_FAILURE_THRESHOLD) ||
    (observation === "throttled" && state.tone === "live")
  );
}
