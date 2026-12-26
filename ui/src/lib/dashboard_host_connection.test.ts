import assert from "node:assert/strict";
import test from "node:test";

import {
  createDashboardHostConnectionState,
  dashboardHostPollTiming,
  isDashboardHostFailureInGrace,
  observeDashboardHostConnection,
} from "./dashboard_host_connection";

test("cache-first checks preserve the last known host tone", () => {
  const live = createDashboardHostConnectionState("live");
  const checking = observeDashboardHostConnection(live, "checking");

  assert.strictEqual(checking, live);
  assert.equal(checking.tone, "live");
  assert.equal(checking.consecutiveCoreFailures, 0);
});

test("host connection warnings require two consecutive core failures", () => {
  const live = createDashboardHostConnectionState("live");
  const firstFailure = observeDashboardHostConnection(live, "failed");
  const secondFailure = observeDashboardHostConnection(firstFailure, "failed");

  assert.equal(firstFailure.tone, "live");
  assert.equal(isDashboardHostFailureInGrace(firstFailure, "failed"), true);
  assert.equal(secondFailure.tone, "warn");
  assert.equal(isDashboardHostFailureInGrace(secondFailure, "failed"), false);
});

test("only a verified connection can stay green through brief rate limiting", () => {
  const live = createDashboardHostConnectionState("live");
  const first = observeDashboardHostConnection(live, "throttled", 2000, 500);
  assert.equal(first.tone, "live");
  assert.equal(first.consecutiveCoreFailures, 0);
  assert.equal(first.throttle?.retryAt, 2500);
  assert.equal(isDashboardHostFailureInGrace(first, "throttled"), true);
  const later = observeDashboardHostConnection(first, "throttled", 1000, 15_499);
  assert.equal(later.tone, "live");
  const expired = observeDashboardHostConnection(later, "throttled", 1000, 15_500);
  assert.equal(expired.tone, "warn");
  assert.equal(isDashboardHostFailureInGrace(expired, "throttled"), false);
  assert.deepEqual(observeDashboardHostConnection(expired, "succeeded"), live);
  assert.equal(observeDashboardHostConnection(first, "repair").tone, "warn");
  assert.equal(observeDashboardHostConnection(first, "unconfigured").tone, "off");
  for (const previous of [createDashboardHostConnectionState(), createDashboardHostConnectionState("warn"),
    observeDashboardHostConnection(live, "failed")]) {
    assert.notEqual(observeDashboardHostConnection(previous, "throttled").tone, "live");
  }
});

test("poll timing wakes to mark a stale view without polling before Retry-After", () => {
  const live = createDashboardHostConnectionState("live");
  assert.equal(dashboardHostPollTiming(live, 4000, 0).delayMs, 4000);
  const limited = observeDashboardHostConnection(live, "throttled", 60_000, 0);
  assert.deepEqual(dashboardHostPollTiming(limited, 4000, 0), { delayMs: 15_000, graceExpired: false });
  assert.deepEqual(dashboardHostPollTiming(limited, 0, 15_000), { delayMs: 45_000, graceExpired: true });
  const cached = { ...limited, tone: "warn" as const };
  assert.deepEqual(dashboardHostPollTiming(cached, 0, 15_000), { delayMs: 45_000, graceExpired: false });
  assert.equal(dashboardHostPollTiming(cached, 0, 60_000).delayMs, 0);
  const brief = observeDashboardHostConnection(live, "throttled", 1000, 0);
  assert.equal(dashboardHostPollTiming(brief, 4000, 0).delayMs, 4000);
  assert.equal(dashboardHostPollTiming(brief, 8000, 12_000).delayMs, 3000);
});

test("a successful core read clears failures while repair warnings are immediate", () => {
  const warned = observeDashboardHostConnection(
    createDashboardHostConnectionState("live"),
    "repair",
  );
  assert.equal(warned.tone, "warn");

  const recovered = observeDashboardHostConnection(warned, "succeeded");
  assert.deepEqual(recovered, {
    consecutiveCoreFailures: 0,
    tone: "live",
  });
});
