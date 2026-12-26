import assert from "node:assert/strict";
import test from "node:test";
import { hostRetryAfterMs } from "./host_rate_limit";
import { validateLibrarySyncHost } from "./tauri_library_sync_client";

const limited = (seconds: unknown) => ({ code: "common.unavailable", retry_after_seconds: seconds });

test("only the bounded native 429 hint signals a read delay", () => {
  assert.equal(hostRetryAfterMs(limited(1)), 1000);
  assert.equal(hostRetryAfterMs(new Error(JSON.stringify(limited(60)))), 60_000);
  for (const error of [
    null, "429 Too Many Requests", new Error("Host 429 is offline"), { status: 429 },
    { code: "common.unauthorized", retry_after_seconds: 1 }, { code: "common.unavailable" },
    limited(0), limited(61), limited(1.5), limited("2"),
  ]) assert.equal(hostRetryAfterMs(error), null);
});

test("Settings retries a short public health limit once, with the original target review", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = globalThis.window;
  const calls: unknown[] = [];
  const settings = { mode: "CLIENT", library_id: "a", host_base_url: "http://host.test",
    target_generation: 5, client_auth_paired: true, device_name: "client" };
  let hint = limited(1);
  globalThis.window = { __TAURI__: { invoke: async (command: string, payload: unknown) => {
    assert.equal(command, "validate_library_sync_host");
    calls.push(payload);
    throw JSON.stringify(hint);
  } } } as unknown as Window & typeof globalThis;
  try {
    const validation = () => validateLibrarySyncHost(settings.host_base_url, "a", settings);
    const result = assert.rejects(validation(), error => hostRetryAfterMs(error) === 1000);
    await new Promise(resolve => setImmediate(resolve));
    settings.target_generation = 6;
    t.mock.timers.tick(999);
    assert.equal(calls.length, 1);
    t.mock.timers.tick(1);
    await result;
    t.mock.timers.tick(60_000);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], calls[0]);
    assert.equal((calls[1] as { review: typeof settings }).review.target_generation, 5);
    await assert.rejects(validateLibrarySyncHost(settings.host_base_url, "a"));
    hint = limited(60);
    await assert.rejects(validation());
    assert.equal(calls.length, 4);
  } finally {
    globalThis.window = previous;
  }
});
