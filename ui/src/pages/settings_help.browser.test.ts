import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";
import { APP_REPOSITORY_URL } from "../lib/app_metadata";
import type { DesktopBuildInfo } from "../lib/desktop_build";

test("Help opens the right manuals for release, test and local builds sharing one version", { timeout: 90_000 }, async t => {
  const generated = createVisualQaFixture();
  t.after(() => cleanupVisualQaDatabase(generated.outputPath));
  const fixture = buildUiBrowserPerformanceFixture(generated.outputPath);
  const server = await createUiViteServer({
    configFile: resolve("ui/vite.config.ts"), root: resolve("ui"), logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  t.after(() => server.close());
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const tour = `${APP_REPOSITORY_URL}/blob/main/README.md`;
  const latest = `${APP_REPOSITORY_URL}/blob/main/docs/BRUKERVEILEDNING.md`;
  const installed = `${APP_REPOSITORY_URL}/blob/v0.50.0/docs/BRUKERVEILEDNING.md`;
  for (const kind of ["release", "test", "local", "unknown"] as const) {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    const calls: { command: string; payload: unknown }[] = [];
    const build = Promise.withResolvers<DesktopBuildInfo>();
    await installTauriFixtureBridge(page, fixture, calls, (data, command, payload) => {
      if (command === "get_app_version") return "0.50.0";
      if (command === "get_app_build_info") return build.promise;
      if (command === "open_external_url") return null;
      return resolveUiBrowserPerformanceInvoke(data, command, payload);
    });
    await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=nb`);
    await page.locator("nav.app-nav").getByRole("button", { name: "Innstillinger", exact: true }).click();
    const help = page.locator("section").filter({ has: page.getByRole("heading", { name: "Hjelp", exact: true }) });
    const links = help.getByRole("link");
    const urls = () => links.evaluateAll(items => items.map(item => item.getAttribute("href")));
    await help.locator("summary").filter({ hasText: "0.50.0" }).waitFor();
    assert.deepEqual(await urls(), [tour, latest]);
    await help.getByRole("link", { name: "Nyeste brukerveiledning", exact: true }).click();

    build.resolve({ build_number: "2026121601", build_kind: kind });
    await page.locator(`#settings-update-check [data-build-kind="${kind}"]`).waitFor();
    const expected = kind === "release" || kind === "unknown" ? [tour, installed, latest] : [tour, latest];
    assert.deepEqual(await urls(), expected);
    for (const link of await links.all()) await link.click();
    const opened = calls.filter(call => call.command === "open_external_url").map(call => call.payload);
    assert.deepEqual(opened, [latest, ...expected].map(url => ({ url })));
    await page.close();
  }
});
