import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";

test("only Settings edits the device's printer order, shared by Dashboard and Printers", async t => {
  const generated = createVisualQaFixture();
  t.after(() => cleanupVisualQaDatabase(generated.outputPath));
  const source = buildUiBrowserPerformanceFixture(generated.outputPath);
  const server = await createUiViteServer({ configFile: resolve("ui/vite.config.ts"), root: resolve("ui"),
    logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const client of [false, true]) await t.test(client ? "paired client" : "local library", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(9000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const fixture = structuredClone(source);
    const names = ["Borealis", "Workshop", "Aurora"];
    const rows = names.map((name, i) => ({
      ...fixture.printerRows[0], slots: [],
      printer: { ...fixture.printerRows[0].printer, name, id: "p" + i,
        model: ["Bambu Lab P1S", "Prusa CORE One", "Bambu Lab P3C"][i] },
    }));
    fixture.printerRows = rows;
    Object.assign(fixture.printerSettings, { printers: rows.map(row => row.printer),
      active_printer_id: "p0", bambu_live_integrations: [] });
    const snapshot = { library_id: fixture.librarySyncSettings.library_id, device_name: "Workshop",
      inventory: fixture.overview, captured_at: new Date().toISOString(), sync_mode: "HOST", printers: 3 };
    if (client) Object.assign(fixture.librarySyncSettings, {
      mode: "CLIENT", host_base_url: "http://workshop.local:4278", host_device_name: "Workshop",
      client_auth_paired: true, target_generation: 42, cached_snapshot: snapshot,
    });
    const calls: { command: string }[] = [];
    await installTauriFixtureBridge(page, fixture, calls, (data, command, payload) => {
      switch (command) {
        case "fetch_library_sync_snapshot": return snapshot;
        case "fetch_library_sync_printer_overview": return rows;
        case "fetch_library_sync_printer_settings": return data.printerSettings;
        case "fetch_library_sync_domain_revisions": return data.revisions;
        case "fetch_library_sync_catalog_masters": return data.catalogRows;
        case "fetch_library_sync_spool_snapshot": return { rows: data.spoolRows, captured_at: snapshot.captured_at };
        case "fetch_library_sync_active_loans": return { rows: [], captured_at: snapshot.captured_at };
        case "fetch_library_sync_wishlist_items": return [];
        case "project_library_exchange": return { rows: [], more: false, revisions: {} };
        default: return resolveUiBrowserPerformanceInvoke(data, command, payload);
      }
    });
    const go = (name: string) => page.getByRole("navigation").first().getByRole("button", { name, exact: true }).click();
    const dashboard = page.locator(".fm-printer-choice strong");
    const cards = page.locator(".printer-balanced-identity .text-base");
    const editor = page.locator(".settings-printer-order");
    const openEditor = async () => {
      await go("Innstillinger");
      await page.getByRole("tab", { name: "3D-printere" }).click();
      await editor.locator("summary").click();
    };
    try {
      await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=nb`);
      await dashboard.nth(2).waitFor();
      assert.deepEqual(await dashboard.allTextContents(), names);
      await dashboard.nth(1).click();
      await openEditor();
      assert.deepEqual(await editor.locator("li strong").allTextContents(), names);
      assert.ok(await editor.locator("li").evaluateAll(items => items.every(item =>
        item.querySelector(".printer-model-preview")!.getBoundingClientRect().right <=
        item.querySelector("strong")!.getBoundingClientRect().left)));
      const up = editor.getByRole("button", { name: "Flytt Aurora opp" });
      assert.ok(await editor.getByRole("button", { name: "Flytt Borealis opp" }).isDisabled());
      await up.press("Enter");
      assert.ok(await up.evaluate(button => button === document.activeElement));
      await page.keyboard.press("Enter");
      assert.ok(await up.isDisabled());
      const order = ["Aurora", "Borealis", "Workshop"];
      assert.deepEqual(await editor.locator("li strong").allTextContents(), order);
      await go("Printere");
      await cards.nth(2).waitFor();
      assert.deepEqual(await cards.allTextContents(), order);
      assert.equal(await editor.count(), 0);
      await go("Oversikt");
      await dashboard.nth(2).waitFor();
      assert.deepEqual(await dashboard.allTextContents(), order);
      assert.equal(await page.locator(".fm-printer-choice[aria-pressed=true] strong").textContent(), "Workshop");
      assert.equal(await editor.count(), 0);

      rows[0].printer.name = "Polaris";
      await page.reload();
      await dashboard.filter({ hasText: "Polaris" }).waitFor();
      assert.deepEqual(await dashboard.allTextContents(), ["Aurora", "Polaris", "Workshop"]);
      await openEditor();
      await editor.getByRole("button", { name: "Flytt Aurora ned" }).click();
      assert.deepEqual(await editor.locator("li strong").allTextContents(), ["Polaris", "Aurora", "Workshop"]);
      await editor.getByRole("button", { name: "Standardrekkefølge" }).click();
      assert.ok(await editor.locator("summary").evaluate(node => node === document.activeElement));
      await page.setViewportSize({ width: 320, height: 800 });
      assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("filament-manager:printer-order:")) throw new Error("Storage full");
          return write.call(this, key, value);
        };
      });
      await up.click();
      await editor.getByRole("alert").waitFor();
      assert.deepEqual(await editor.locator("li strong").allTextContents(), ["Polaris", "Workshop", "Aurora"]);
      await go("Printere");
      await cards.nth(2).waitFor();
      assert.deepEqual(await cards.allTextContents(), ["Polaris", "Workshop", "Aurora"]);
      assert.deepEqual(calls.filter(call => /(?:save|update|set|delete).*printer/.test(call.command)), []);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
});
