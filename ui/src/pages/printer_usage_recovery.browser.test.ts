import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";

test("missing usage needs an exact sliced file and an explicit, target-bound save", async t => {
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
  for (const client of [false, true]) await t.test(client ? "unconfirmed client write" : "local receipt", async () => {
    const page = await browser.newPage({ viewport: { width: 1080, height: 660 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const fixture = structuredClone(source);
    const rows = ["Aurora", "Borealis"].map((name, i) => ({
      ...fixture.printerRows[0], slots: [],
      printer: { ...fixture.printerRows[0].printer, name, id: "p" + i, model: i ? "Bambu Lab P1S" : "Bambu Lab P3C" },
    }));
    fixture.printerRows = rows;
    Object.assign(fixture.printerSettings, { printers: rows.map(r => r.printer), active_printer_id: "p0",
      bambu_live_integrations: rows.map(p => ({ printer_id: p.printer.id, config: { enabled: true, tls_trust_state: "TRUSTED" } })) });
    const snapshot = { library_id: fixture.librarySyncSettings.library_id, device_name: "Workshop",
      inventory: fixture.overview, captured_at: new Date().toISOString(), sync_mode: "HOST", printers: 2 };
    const base = client ? "http://workshop.local:4278" : null;
    Object.assign(fixture.librarySyncSettings, client ? {
      mode: "CLIENT", host_base_url: base, host_device_name: "Workshop", client_auth_paired: true,
      target_generation: 42, cached_snapshot: snapshot,
    } : { target_generation: 42 });
    const writes: Record<string, unknown>[] = [];
    const calls: { command: string }[] = [];
    const run = { id: "test-run", name: "Test Boat", file: "plate_1.gcode", plate: 1, recovery_layers: 240,
      success: true, finished: "2026-01-24T12:30:00Z", grams: null };
    const digest = "f".repeat(64);
    await installTauriFixtureBridge(page, fixture, calls, (data, command, payload) => {
      switch (command) {
        case "fetch_library_sync_snapshot": return snapshot;
        case "fetch_library_sync_printer_overview": return rows;
        case "fetch_library_sync_printer_settings":
        case "get_printer_settings": {
          if (!payload?.historyPrinter) return data.printerSettings;
          assert.equal(command, client ? "fetch_library_sync_printer_settings" : "get_printer_settings");
          if (client) assert.equal(payload.expectedGeneration, 42);
          return { ...data.printerSettings, project_runs: payload.historyPrinter === "p0" && !writes.length
            ? [run, { ...run, id: "settled", recovery_layers: undefined, grams: 18 }] : [] };
        }
        case "fetch_library_sync_domain_revisions": return data.revisions;
        case "fetch_library_sync_catalog_masters": return data.catalogRows;
        case "fetch_library_sync_spool_snapshot": return { rows: data.spoolRows, captured_at: snapshot.captured_at };
        case "fetch_library_sync_active_loans": return { rows: [], captured_at: snapshot.captured_at };
        case "fetch_library_sync_wishlist_items": return [];
        case "inspect_bambu_project": return { digest, plates: [{ index: 1, grams: 36.7, materials: [
          { id: 1, grams: 15.61, color: "#188037" }, { id: 2, grams: 21.09, color: "#C12E1F" },
        ] }] };
        case "project_library_exchange":
          if (payload.request.op !== "record_print_usage") return { rows: [], more: false, revisions: {} };
          writes.push(payload);
          if (client) throw new Error("PROJECT_WRITE_UNCONFIRMED");
          return { recorded_usage: run.id };
        default: return resolveUiBrowserPerformanceInvoke(data, command, payload);
      }
    });
    try {
      await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=en`);
      await page.getByRole("navigation").first().getByRole("button", { name: "Printers", exact: true }).click();
      const open = page.getByRole("button", { name: "Record missing usage" });
      const modal = page.getByRole("dialog");
      const save = modal.getByRole("button", { name: "Save", exact: true });
      const file = (name: string) => modal.locator('input[type="file"]').setInputFiles({
        name, mimeType: "application/octet-stream", buffer: Buffer.from("example"),
      });
      const name = "Test Boat.gcode.3mf";
      await open.click();
      const printers = modal.getByRole("combobox").first();
      await modal.getByText(/Total layers 240/).waitFor();
      assert.equal(await modal.locator("select").nth(1).locator("option").count(), 1);
      assert.equal(await modal.getByText(/paired host/).count(), Number(client));
      assert.equal(await modal.locator('input[type="file"]').getAttribute("accept"), ".3mf");
      for (const invalid of ["Other.gcode.3mf", "Test Boat.3mf"]) {
        await file(invalid);
        await modal.getByRole("alert").waitFor();
        assert.ok(await save.isDisabled());
      }
      assert.equal(calls.filter(c => c.command === "inspect_bambu_project").length, 0);
      await file(name);
      await modal.getByText(/36.7 g/).first().waitFor();
      assert.equal(await modal.getByRole("listitem").count(), 2);
      await printers.selectOption("p1");
      await modal.getByText(/No recent prints/).waitFor();
      await page.keyboard.press("Escape");
      await open.click();
      await modal.getByText(/Total layers 240/).waitFor();
      assert.ok(await save.isDisabled());
      await file(name);
      await modal.getByText(/36.7 g/).first().waitFor();
      assert.equal(writes.length, 0);
      await save.click();
      if (client) {
        await modal.getByText(/did not confirm/).waitFor();
        await modal.getByRole("button", { name: "Refresh" }).click();
        await modal.getByText(/No recent prints/).waitFor();
      } else {
        await modal.getByText(/Spool balances are unchanged/).waitFor();
      }
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "detached" });
      assert.deepEqual(writes, [{
        target: { base_url: base, expected_library_id: snapshot.library_id, target_generation: 42 },
        request: { op: "record_print_usage", printer: "p0", session: run.id, plate: 1, layers: 240, digest,
          source: JSON.stringify({ name, bytes: Buffer.from("example").toString("base64") }) },
      }]);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
});
