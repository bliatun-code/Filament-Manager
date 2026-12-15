import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";

test("library status compares verified builds and discards stale or unavailable Host totals", async t => {
  const generated = createVisualQaFixture();
  t.after(() => cleanupVisualQaDatabase(generated.outputPath));
  const fixture = buildUiBrowserPerformanceFixture(generated.outputPath);
  const server = await createUiViteServer({ configFile: resolve("ui/vite.config.ts"), root: resolve("ui"),
    logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = "http://workshop.local:4278";
  const id = fixture.librarySyncSettings.library_id;
  const generation = 12;
  const settings = {
    mode: "CLIENT", library_id: id, host_base_url: host, target_generation: generation,
    host_device_name: "Workshop", device_name: "Studio", client_auth_paired: true,
    client_auth_paired_at: "2026-12-05T10:11:12Z", client_auth_expires_at: "2099-12-19T10:11:12Z",
    // Refresh must work even when the timestamp and build are unchanged.
    last_checked_at: "2026-12-15T03:00:00Z",
  };
  const snapshot = {
    inventory: fixture.overview, total_spools: 4, in_use: 2, low_stock: 1, active_loans: 0, printers: 1,
    library_id: id, device_name: "Workshop", sync_mode: "HOST", captured_at: settings.last_checked_at,
    app_version: "0.40.0", build_number: "2026121101",
  };
  Object.assign(fixture.librarySyncSettings, settings);
  const seen: unknown[] = [];
  const errors: string[] = [];
  const page = await browser.newPage({ viewport: { width: 1200, height: 840 } });
  page.setDefaultTimeout(9000);
  page.on("pageerror", error => errors.push(error.message));
  let state = "same";
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    switch (command) {
      case "get_app_version": return "0.40.0";
      case "get_app_build_number": return "2026121501";
      case "get_library_sync_settings": return { ...settings, cached_snapshot: snapshot };
      case "fetch_library_sync_snapshot": return snapshot;
      case "validate_library_sync_host": return {
        base_url: host, library_id: id, device_name: "Workshop", sync_mode: "HOST", app_version: "0.40.0", api_version: "1",
        build_number: state === "same" ? "2026121501" : state === "older" ? null : "2026121401",
        capabilities: state === "older" ? [] : ["library-overview-v1", "project-backup-v2", "project-trash-v1"],
        target_generation: state === "stale" ? generation - 2 : generation,
        reachable: state !== "offline", ok: state !== "offline", pairing_checked: true, pairing_valid: true,
        matches_library_id: true, message: "Connected",
      };
      case "get_library_overview":
        seen.push((payload as { target: unknown }).target);
        return {
          library_id: state === "wrong" ? "wrong" : id, mode: "HOST",
          counts: { projects: state === "same" ? 3 : state === "changed" ? 16 : 42, photos: 12, originals: 2, plates: 87, printers: 2 },
          backup: { enabled: true, failed: false, last: 1797294200 },
        };
      case "project_library_exchange": return { rows: [], more: false, revisions: {}, trash_supported: true };
      default: return resolveUiBrowserPerformanceInvoke(data, command, payload);
    }
  });
  const overview = page.locator(".library-overview");
  const counts = overview.locator("dd");
  const refresh = async (next: string) => {
    state = next;
    await overview.getByRole("button", { name: "Oppdater" }).click();
  };
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=nb`);
  await page.getByRole("navigation").first().getByRole("button", { name: "Innstillinger", exact: true }).click();
  await page.getByRole("tab", { name: "Bibliotek og webapp" }).click();
  const same = overview.getByText("Vert og klient bruker samme bygg.");
  await same.waitFor();
  await counts.first().waitFor();
  assert.equal(await counts.first().innerText(), "3");
  assert.deepEqual(seen.at(-1), { base_url: host, expected_library_id: id, target_generation: generation });
  await refresh("different");
  await overview.getByText(/Vert og klient bruker ulike bygg/).waitFor();
  await overview.getByText("42", { exact: true }).waitFor();
  await refresh("changed");
  await overview.getByText("16", { exact: true }).waitFor();
  await page.setViewportSize({ width: 360, height: 790 });
  assert.ok(await overview.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await refresh("older");
  await overview.getByText(/Oppdater verten/).waitFor();
  assert.equal(await counts.count(), 0);
  const before = seen.length;
  await refresh("stale");
  await overview.getByText(/Appversjonen på verten/).waitFor();
  assert.equal(seen.length, before);
  await refresh("wrong");
  await overview.getByText(/Forespørselen kunne ikke fullføres/).waitFor();
  assert.equal(await counts.count(), 0);
  await refresh("same");
  await counts.first().waitFor();
  await refresh("offline");
  await page.getByText(/Verten er utilgjengelig/).first().waitFor();
  assert.equal(await counts.count(), 0);
  assert.equal(await same.count(), 0);
  assert.deepEqual(errors, []);
});
