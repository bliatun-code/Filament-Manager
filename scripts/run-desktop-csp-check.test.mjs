import assert from "node:assert/strict";
import { posix, win32 } from "node:path";
import test from "node:test";

import {
  builtFilePath,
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

test("the built files are found on Windows too, and nothing outside them", () => {
  for (const [path, dist] of [
    [posix, "/repo/ui/dist"],
    [win32, "C:\\repo\\ui\\dist"],
  ]) {
    assert.equal(builtFilePath("/?bfm_locale=en", dist, path), path.join(dist, "index.html"));
    assert.equal(builtFilePath("/assets/index.js", dist, path), path.join(dist, "assets", "index.js"));
    assert.equal(builtFilePath("/%2e%2e%2fsecret.txt", dist, path), null);
    assert.equal(builtFilePath("/..%2fdist-old%2findex.html", dist, path), null);
  }
});
