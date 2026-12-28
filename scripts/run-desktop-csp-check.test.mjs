import assert from "node:assert/strict";
import test from "node:test";

import {
  contentPolicyWeaknesses,
  readDesktopContentPolicy,
} from "./run-desktop-csp-check.mjs";

test("the desktop window only runs and loads what the app ships", () => {
  const policy = readDesktopContentPolicy();
  assert.deepEqual(contentPolicyWeaknesses(policy), []);
  assert.match(policy["connect-src"], /\bipc:/, "Tauri commands need the ipc protocol");
});

test("a weaker content policy is reported", () => {
  const policy = readDesktopContentPolicy();
  for (const [name, value] of [
    ["script-src", "'self' 'unsafe-inline'"],
    ["script-src", "'self' 'unsafe-eval'"],
    ["connect-src", "'self' ipc: https://example.com"],
    ["img-src", "'self' data: https:"],
    ["img-src", "*"],
    ["default-src", "'self'"],
  ]) {
    assert.notDeepEqual(contentPolicyWeaknesses({ ...policy, [name]: value }), [], `${name} ${value}`);
  }
});
