import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { watchCamera, type CameraState } from "./camera_feed";
import { CameraDisplay, CameraPlayer } from "./camera_video";
import type { PrinterMedia } from "./tauri_printer_media_client";

const image: PrinterMedia = { status: "ready", data_url: "data:image/jpeg;base64,AA==", captured_at: "2026-01-01T09:00:01Z", label: null };
const limited = (seconds = 1) => JSON.stringify({ code: "common.unavailable", retry_after_seconds: seconds });

function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.mock.method(performance, "now", () => Date.now());
  return async (ms: number) => {
    t.mock.timers.tick(ms);
    await Promise.resolve();
  };
}

test("paired video yields to library reads, observes Retry-After and gradually returns to live", async t => {
  const tick = clock(t);
  const requests: Array<[number, string | undefined]> = [];
  const states: CameraState[] = [];
  let libraryPause = 0;
  t.mock.method(CameraPlayer.prototype, "push", () => {});
  const stop = watchCamera(1000, true, new CameraDisplay(), async cursor => {
    requests.push([Date.now(), cursor]);
    if (requests.length === 2) throw limited(3);
    if (requests.length === 3) throw limited();
    return { ...image, data_url: null, video: { width: 1, height: 1, cursor: "next", frames: [] } };
  }, state => states.push(state), { libraryPauseMs: () => libraryPause });
  await tick(0);
  libraryPause = 500;
  await tick(1000);
  libraryPause = 0;
  await tick(500);
  assert.deepEqual(requests, [[0, "start"], [1500, "next"]]);
  assert.equal(states.at(-1)?.throttled, true);
  await tick(2999);
  assert.equal(requests.length, 2);
  await tick(1);
  await tick(4000);
  assert.deepEqual(requests.slice(2), [[4500, "start"], [8500, "start"]]);
  for (const delay of [2000, 1000, 1000, 1000]) await tick(delay);
  assert.deepEqual(requests.slice(4).map(([time]) => time), [10_500, 11_500, 12_500, 13_500]);
  stop();
  await tick(60_000);
  assert.equal(requests.length, 8);
});

test("a paired JPEG retains its original time briefly, clears on sustained pressure and recovers", async t => {
  const tick = clock(t);
  const states: CameraState[] = [];
  let calls = 0;
  const stop = watchCamera(1000, true, new CameraDisplay(), async cursor => {
    assert.equal(cursor, undefined);
    calls++;
    if (calls >= 2 && calls <= 4) throw limited();
    return image;
  }, state => states.push(state), { rtsps: false });
  await tick(0);
  await tick(1000);
  await tick(2000);
  assert.equal(states.at(-1)?.result?.captured_at, image.captured_at);
  assert.equal(states.at(-1)?.throttled, true);
  await tick(4000);
  assert.equal(states.at(-1)?.result, null);
  await tick(8000);
  assert.deepEqual(states.at(-1), { result: image });
  stop();
});

test("slow reads cannot stack up and leave a gap for other requests", async t => {
  const tick = clock(t);
  let calls = 0;
  let respond!: (value: PrinterMedia) => void;
  const stop = watchCamera(1000, true, new CameraDisplay(), () => {
    calls++;
    return new Promise(resolve => { respond = resolve; });
  }, () => {}, { rtsps: false });
  await tick(4500);
  assert.equal(calls, 1);
  respond(image);
  await tick(0);
  await tick(999);
  assert.equal(calls, 1);
  await tick(1001);
  assert.equal(calls, 2);
  stop();
  respond(image);
  await tick(0);
  await tick(30_000);
  assert.equal(calls, 2);
});

test("manual capture, stopping during backoff and rejected login never start another read", async t => {
  const tick = clock(t);
  for (const mode of ["manual", "closed", "rejected"]) {
    let calls = 0;
    const stop = watchCamera(mode === "manual" ? 0 : 1000, true, new CameraDisplay(), async () => {
      calls++;
      if (mode === "rejected") return { ...image, data_url: null, status: "camera_auth" };
      throw limited();
    }, () => {}, { rtsps: mode !== "rejected" });
    await tick(0);
    if (mode === "closed") stop();
    await tick(60_000);
    assert.equal(calls, 1, mode);
    stop();
  }
});
