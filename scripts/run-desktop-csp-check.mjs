// Opens the built desktop UI under the content policy from tauri.conf.json.
// A blocked file, image, style or script fails the run, as it would be missing
// in the installed app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import nodePath, { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import * as playwright from "playwright";

import { createVisualQaFixture } from "./create-visual-qa-fixture.mjs";
import {
  DATA_BACKED_ACCESSIBILITY_PAGES,
  installTauriFixtureBridge,
} from "./run-data-backed-accessibility.mjs";
import { buildUiBrowserPerformanceFixture } from "./ui-browser-performance-probe.mjs";
import { cleanupVisualQaDatabase, prepareVisualQaDatabase } from "./visual-qa-db.mjs";

const TIMEOUT_MS = 15_000;
const DIST = resolve("ui", "dist");
const CONTENT_TYPES = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

export function readDesktopContentPolicy(path = resolve("src-tauri", "tauri.conf.json")) {
  const directives = JSON.parse(readFileSync(path, "utf8")).app?.security?.csp;
  assert.ok(directives, "The desktop window needs a content policy.");
  return directives;
}

/** Returns what would let a page run or send something the app did not ship. */
export function contentPolicyWeaknesses(directives) {
  const weaknesses = [];
  for (const name of ["default-src", "object-src", "frame-src", "base-uri", "form-action"]) {
    if (directives[name] !== "'none'") weaknesses.push(`${name} must be 'none'`);
  }
  for (const [name, sources] of Object.entries(directives)) {
    for (const source of sources.split(/\s+/)) {
      const local = source === "http://ipc.localhost" && name === "connect-src";
      if (/unsafe|\*/.test(source) || (/^(https?|wss?):/.test(source) && !local)) {
        weaknesses.push(`${name} must not allow ${source}`);
      }
    }
  }
  for (const name of ["script-src", "style-src", "worker-src"]) {
    if (directives[name] !== "'self'") weaknesses.push(`${name} must be 'self'`);
  }
  return weaknesses;
}

/** The built file for an address, or null outside the build. */
export function builtFilePath(address, dist = DIST, path = nodePath) {
  // Compare the address before it becomes a file path: Windows turns "/" into "\\".
  const name = decodeURIComponent(new URL(address, "http://localhost").pathname);
  const file = path.join(dist, name === "/" ? "index.html" : name);
  const inside = path.relative(dist, file);
  return inside && !inside.startsWith("..") && !path.isAbsolute(inside) ? file : null;
}

async function serveBuiltUi(policy) {
  const server = createServer((request, response) => {
    try {
      const file = builtFilePath(request.url);
      if (!file) throw new Error("outside the build");
      const body = readFileSync(file);
      response.writeHead(200, {
        "Content-Security-Policy": policy,
        "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

async function openEveryPage(browserName, url, fixture) {
  const browser = await playwright[browserName].launch();
  try {
    const page = await browser.newPage({ locale: "en-US", viewport: { width: 1440, height: 1000 } });
    const problems = [];
    let current = "Startup";
    page.on("pageerror", (error) => problems.push(`${current}: ${error.message}`));
    await page.exposeFunction("__reportBlocked", (blocked) => problems.push(`${current}: ${blocked}`));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (event) => {
        const source = event.sourceFile ? ` from ${event.sourceFile}:${event.lineNumber}` : "";
        window.__reportBlocked(
          `${event.effectiveDirective} blocked ${event.blockedURI.slice(0, 120)}${source}`,
        );
      });
    });
    await installTauriFixtureBridge(page, fixture, []);
    await page.goto(`${url}/?bfm_locale=en`, { waitUntil: "domcontentloaded" });
    for (const [index, spec] of DATA_BACKED_ACCESSIBILITY_PAGES.entries()) {
      current = spec.label;
      if (spec.evidenceKey === "loans") {
        await page.locator("#inventory-loans-tab").click();
      } else if (index > 0) {
        await page
          .getByRole("navigation", { name: "Navigation", exact: true })
          .getByRole("button", { exact: true, name: spec.label })
          .click();
      }
      await page
        .getByRole("heading", { exact: true, name: spec.heading })
        .waitFor({ state: "visible", timeout: TIMEOUT_MS })
        .catch((error) => {
          const seen = problems.length > 0 ? `\n${problems.join("\n")}` : " Nothing was reported as blocked.";
          throw new Error(`${browserName} did not show ${spec.label}: ${error.message}${seen}`);
        });
      await page.waitForLoadState("networkidle");
      const missing = await page.evaluate(() =>
        [...document.images].filter((image) => image.complete && !image.naturalWidth).map((image) => image.src.slice(0, 120)),
      );
      problems.push(...missing.map((source) => `${current}: image did not load: ${source}`));
    }
    assert.deepEqual(problems, [], `${browserName} reported blocked or broken content`);

    // The policy itself must be active, or an empty list would prove nothing.
    current = "Injected";
    const ran = await page.evaluate(async () => {
      const script = document.createElement("script");
      script.textContent = "window.__injected = true;";
      document.body.append(script);
      const image = new Image();
      image.src = "http://127.0.0.1:9/leak.png";
      await new Promise((done) => { image.onload = image.onerror = done; });
      return Boolean(window.__injected);
    });
    assert.equal(ran, false, "an injected script must not run");
    assert.ok(problems.some((problem) => problem.includes("script-src")), "script-src must report");
    assert.ok(problems.some((problem) => problem.includes("img-src")), "img-src must report");
  } finally {
    await browser.close();
  }
}

async function main() {
  const directives = readDesktopContentPolicy();
  assert.deepEqual(contentPolicyWeaknesses(directives), []);
  const policy = Object.entries(directives).map(([name, sources]) => `${name} ${sources}`).join("; ");
  const browsers = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["chromium"];
  const generated = createVisualQaFixture();
  let database = null;
  let server = null;
  try {
    database = await prepareVisualQaDatabase({ profile: "base", sourcePath: generated.outputPath });
    const fixture = buildUiBrowserPerformanceFixture(database.targetPath);
    server = await serveBuiltUi(policy);
    const url = `http://127.0.0.1:${server.address().port}`;
    for (const name of browsers) await openEveryPage(name, url, fixture);
    console.log(
      `Desktop content policy: OK (${DATA_BACKED_ACCESSIBILITY_PAGES.length} pages in ${browsers.join(" and ")}).`,
    );
  } finally {
    server?.close();
    for (const path of [database?.live ? null : database?.targetPath, generated.outputPath]) {
      if (path) cleanupVisualQaDatabase(path);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
