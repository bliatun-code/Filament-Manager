import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";
import type { LibraryReadTarget, StudioProfileRequest } from "../lib/tauri_library_sync_client";

test("Studio sharing requires a reviewed snapshot, a current host and a confirmed write", async t => {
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
  const page = await browser.newPage({ viewport: { width: 1140, height: 820 } });
  page.setDefaultTimeout(9000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const host = "http://workshop.local:4278";
  const id = fixture.librarySyncSettings.library_id;
  const settings = Object.assign(fixture.librarySyncSettings, {
    mode: "CLIENT", host_base_url: host, target_generation: 12, host_device_name: "Workshop", device_name: "Studio",
    client_auth_paired: true, client_auth_paired_at: "2026-12-05T10:11:12Z", client_auth_expires_at: "2099-12-19T10:11:12Z",
    last_checked_at: "2026-12-15T03:00:00Z",
  });
  const snapshot = {
    inventory: fixture.overview, total_spools: 4, in_use: 2, low_stock: 1, active_loans: 0, printers: 1,
    library_id: id, device_name: "Workshop", sync_mode: "HOST", captured_at: settings.last_checked_at,
  };
  const requests: { target: LibraryReadTarget; request: StudioProfileRequest }[] = [];
  let state = "ready";
  let revision: string | null = null;
  let digest = "a";
  let saved = "";
  const profiles = [
    { id: "Pa31fe42", profile: { vendor: "eSUN", material: "PETG", name: "eSUN PETG +HS" } },
    ...Array.from({ length: 10 }, (_, i) => ({
      id: "P00000ab" + i, profile: { vendor: "Test", material: "PLA", name: "PLA Finish " + (i + 1) },
    })),
  ];
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    switch (command) {
      case "get_library_sync_settings": return { ...settings, cached_snapshot: snapshot };
      case "fetch_library_sync_snapshot": return snapshot;
      case "fetch_library_sync_printer_overview": return data.printerRows;
      case "fetch_library_sync_printer_settings": return data.printerSettings;
      case "fetch_library_sync_spool_snapshot": return { rows: data.spoolRows, captured_at: snapshot.captured_at };
      case "fetch_library_sync_active_loans": return { rows: [], captured_at: snapshot.captured_at };
      case "fetch_library_sync_wishlist_items": return [];
      case "fetch_library_sync_domain_revisions": return data.revisions;
      case "fetch_library_sync_catalog_masters": return data.catalogRows;
      case "validate_library_sync_host": return {
        base_url: host, library_id: id, device_name: "Workshop", sync_mode: "HOST", app_version: "0.51.0", api_version: "1",
        capabilities: ["studio-profiles-v1"], target_generation: settings.target_generation, reachable: true, ok: true,
        pairing_checked: true, pairing_valid: true, matches_library_id: true, message: "Connected",
      };
      case "project_library_exchange": return { rows: [], more: false, revisions: {}, trash_supported: true };
      case "studio_profile_sharing": {
        const call = payload as (typeof requests)[number];
        requests.push(call);
        if (state === "old") throw new Error("STUDIO_SHARE_UPGRADE");
        if (call.request.action !== "status") {
          if (state === "changed") throw new Error("STUDIO_SHARE_CHANGED");
          revision = "r" + requests.length;
          saved = call.request.action === "publish" ? call.request.digest : "";
          if (state === "uncertain") throw new Error("STUDIO_SHARE_UNCONFIRMED");
        }
        return {
          receipt: { library: state === "wrong" ? "unrelated" : id, revision, digest: saved, count: saved ? profiles.length : 0,
            conflicts: state === "conflict" ? ["Pa31fe42"] : [] },
          profiles: state === "failed" ? null : profiles,
          digest: state === "failed" || settings.mode === "HOST" ? null : digest,
        };
      }
      default: return resolveUiBrowserPerformanceInvoke(data, command, payload);
    }
  });

  const section = page.locator(".settings-studio-profiles");
  const button = (name: string) => section.getByRole("button", { name, exact: true });
  const open = async () => {
    await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=nb`);
    await page.getByRole("navigation").first().getByRole("button", { name: "Innstillinger", exact: true }).click();
    await page.getByRole("tab", { name: "Bibliotek og Companion" }).click();
  };
  await open();
  await section.locator("summary").waitFor();
  assert.deepEqual(requests, []);
  await section.locator("summary").click();
  await section.getByText("eSUN PETG +HS").waitFor();
  const target = { base_url: host, expected_library_id: id, target_generation: 12 };
  assert.deepEqual(requests, [{ target, request: { action: "status" } }]);
  const list = section.getByRole("list", { name: "Filamentprofiler fra Bambu Studio" });
  await button("Oppdater").press("Tab");
  assert.ok(await list.evaluate(node => document.activeElement === node && node.scrollHeight > node.clientHeight));
  await page.keyboard.press("End");
  await page.waitForFunction(() => (document.querySelector(".settings-studio-profiles ul")?.scrollTop ?? 0) > 0);
  await button("Del profiler").click();
  const update = button("Oppdater profiler");
  await update.waitFor();
  assert.equal(await update.isDisabled(), true);
  assert.deepEqual(requests.at(-1), { target, request: { action: "publish", revision: null, digest: "a" } });
  await page.setViewportSize({ width: 360, height: 790 });
  state = "conflict";
  digest = "b";
  await button("Oppdater").click();
  await section.getByText(/brukes ikke til automatisk/).waitFor();
  assert.ok(await section.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  state = "changed";
  await update.click();
  await section.getByText(/Profilene er endret/).waitFor();
  assert.equal(await update.count(), 0);
  state = "uncertain";
  await button("Oppdater").click();
  await update.click();
  await section.getByText(/Kunne ikke bekrefte/).waitFor();
  assert.equal(await update.count(), 0);
  state = "failed";
  await button("Oppdater").click();
  await section.getByText(/Kunne ikke lese/).waitFor();
  assert.equal(requests.filter(call => call.request.action === "publish").length, 3);
  assert.deepEqual(requests.at(-1), { target, request: { action: "status" } });
  const confirmedRevision = revision;
  await button("Stopp deling").click();
  await button("Stopp deling").waitFor({ state: "detached" });
  assert.deepEqual(requests.at(-1), { target, request: { action: "withdraw", revision: confirmedRevision } });
  state = "old";
  await button("Oppdater").click();
  await section.getByText(/Oppdater verten/).waitFor();
  state = "wrong";
  await button("Oppdater").click();
  await section.getByRole("alert").filter({ hasNotText: /Oppdater verten/ }).waitFor();
  assert.equal(await button("Del profiler").count(), 0);

  state = "ready";
  Object.assign(settings, { mode: "HOST", client_auth_paired: false, host_base_url: null, target_generation: 13 });
  saved = "b";
  await page.setViewportSize({ width: 1100, height: 800 });
  await open();
  await section.locator("summary").click();
  await section.getByText(/Delt av klienter/).waitFor();
  await section.getByText("Pa31fe42").waitFor();
  assert.deepEqual(requests.at(-1), { target: { ...target, base_url: null, target_generation: 13 }, request: { action: "status" } });
  assert.equal(await section.getByRole("button").count(), 1);
  Object.assign(settings, { mode: "STANDALONE", target_generation: 14 });
  await open();
  await page.locator(".library-overview").waitFor();
  assert.equal(await section.count(), 0);
  assert.deepEqual(errors, []);
});
