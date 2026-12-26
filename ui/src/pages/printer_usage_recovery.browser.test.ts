import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import test, { type TestContext } from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";

async function setup(t: TestContext) {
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
  return { source, browser, address };
}

test("missing usage needs an exact sliced file and an explicit, target-bound save", async t => {
  const { source, browser, address } = await setup(t);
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
    const reply = Promise.withResolvers<void>();
    let stallCheck = false;
    const calls: { command: string }[] = [];
    const run = { id: "test-run", name: "Test Boat", file: "plate_1.gcode", plate: 1, recovery_layers: 240,
      success: true, finished: "2026-01-24T12:30:00Z", grams: null };
    const digest = "f".repeat(64);
    await installTauriFixtureBridge(page, fixture, calls, async (data, command, payload) => {
      switch (command) {
        case "fetch_library_sync_snapshot": return snapshot;
        case "fetch_library_sync_printer_overview": return rows;
        case "fetch_library_sync_printer_settings":
        case "get_printer_settings": {
          if (!payload?.historyPrinter) return data.printerSettings;
          assert.equal(command, client ? "fetch_library_sync_printer_settings" : "get_printer_settings");
          if (client) assert.equal(payload.expectedGeneration, 42);
          if (stallCheck && payload.historyPrinter === "p0") {
            await reply.promise;
            throw new Error("Host unavailable during refresh");
          }
          return { ...data.printerSettings, project_runs: payload.historyPrinter === "p0"
            ? [writes.length ? { ...run, grams: 36.7, recovery_layers: undefined } : run,
              { ...run, id: "settled", recovery_layers: undefined, grams: 18 }] : [] };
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
      assert.equal(await page.getByRole("button", { name: "Record missing usage" }).count(), 0);
      await page.getByRole("navigation").first().getByRole("button", { name: "Projects", exact: true }).click();
      await page.getByTestId("open-calendar").click();
      const calendar = page.getByTestId("project-calendar");
      await calendar.getByRole("checkbox").check();
      const open = calendar.getByRole("button", { name: "Update usage" });
      const modal = page.getByTestId("usage-review");
      const save = modal.getByRole("button", { name: "Confirm usage", exact: true });
      const file = (name: string) => modal.locator('input[type="file"]').setInputFiles({
        name, mimeType: "application/octet-stream", buffer: Buffer.from("example"),
      });
      const name = "Test Boat.gcode.3mf";
      await open.click();
      assert.equal(await open.count(), 1);
      await modal.getByText(/Total layers 240/).waitFor();
      assert.equal(await modal.getByRole("combobox").count(), 0);
      assert.equal(await modal.getByText(/paired host/).count(), Number(client));
      assert.equal(await modal.locator('input[type="file"]').getAttribute("accept"), ".3mf");
      for (const invalid of ["Other.gcode.3mf", "Test Boat.3mf"]) {
        await file(invalid);
        await modal.getByRole("alert").waitFor();
        assert.equal(await save.count(), 0);
      }
      assert.equal(calls.filter(c => c.command === "inspect_bambu_project").length, 0);
      await file(name);
      await modal.getByText(/36.7 g/).first().waitFor();
      assert.equal(await modal.getByRole("listitem").count(), 2);
      await modal.getByRole("button", { name: "Cancel" }).press("Escape");
      await modal.waitFor({ state: "detached" });
      await open.click();
      await modal.getByText(/Total layers 240/).waitFor();
      assert.equal(await save.count(), 0);
      await file(name);
      await modal.getByText(/36.7 g/).first().waitFor();
      assert.equal(writes.length, 0);
      await save.click();
      if (client) {
        await modal.getByText(/did not confirm/).waitFor();
        const refresh = modal.getByRole("button", { name: "Refresh" });
        const marker = () => page.evaluate(() => Object.keys(sessionStorage).some(k => k.startsWith("fm:verify-usage:")));
        assert.equal(await marker(), true);
        stallCheck = true;
        try {
          await refresh.click();
          await modal.getByRole("status").waitFor();
          assert.equal(await modal.getByRole("button", { name: "Cancel" }).count(), 0);
          assert.equal(await modal.locator('input[type="file"]').count(), 0);
          assert.equal(await refresh.isDisabled(), true);
          await modal.press("Escape");
          await open.click();
          assert.equal(await modal.isVisible(), true);
          assert.equal(await marker(), true);
          assert.equal(writes.length, 1);
        } finally { stallCheck = false; reply.resolve(); }
        await modal.getByRole("alert").filter({ hasText: /Failed to load/ }).waitFor();
        assert.equal(await marker(), true);
        assert.equal(await modal.getByRole("button", { name: "Cancel" }).count(), 0);
        await refresh.click();
      }
      await modal.waitFor({ state: "detached" });
      await calendar.getByText(/36.7 g/).first().waitFor();
      assert.equal(await open.count(), 0);
      assert.equal(await page.evaluate(() => Object.keys(sessionStorage).some(k => k.startsWith("fm:verify-usage:"))), false);
      assert.deepEqual(writes, [{
        target: { base_url: base, expected_library_id: snapshot.library_id, target_generation: 42 },
        request: { op: "record_print_usage", printer: "p0", session: run.id, plate: 1, layers: 240, digest,
          source: JSON.stringify({ name, bytes: Buffer.from("example").toString("base64") }) },
      }]);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
});

test("linked usage and printer selection stay in Projects", async t => {
  const { source, browser, address } = await setup(t);
  for (const scenario of ["automatic", "link", "project", "printer", "sliceFirst", "conflict", "older", "interrupted"] as const) await t.test(scenario, async () => {
    const context = await browser.newContext({ viewport: { width: 1120, height: 820 }, colorScheme: "dark" });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const data = structuredClone(source);
    const printers = ["Borealis", "Aurora"].map((name, i) => ({
      ...data.printerRows[0], slots: [],
      printer: { ...data.printerRows[0].printer, name, id: "p" + i, model: i ? "Bambu Lab P3C" : "Bambu Lab P1S" },
    }));
    data.printerRows = printers;
    Object.assign(data.printerSettings, { printers: printers.map(p => p.printer), active_printer_id: "p0",
      bambu_live_integrations: printers.map(p => ({ printer_id: p.printer.id, config: {
        enabled: true, tls_trust_state: "TRUSTED", media_available: true,
      } })) });
    const host = "http://workshop.local:4278";
    const snapshot = { library_id: data.librarySyncSettings.library_id, device_name: "Workshop", inventory: data.overview,
      captured_at: new Date().toISOString(), sync_mode: "HOST", printers: 2 };
    Object.assign(data.librarySyncSettings, { mode: "CLIENT", host_base_url: host, host_device_name: "Workshop",
      client_auth_paired: true, target_generation: 31, cached_snapshot: snapshot });
    const id = "a".repeat(64);
    const digest = "f".repeat(64);
    const name = "Boat v2.324";
    const older = scenario === "older";
    const linking = scenario === "link";
    const sliceFirst = scenario === "sliceFirst";
    const automatic = linking || sliceFirst || scenario === "automatic" || scenario === "interrupted";
    const hold = Promise.withResolvers<void>();
    let committed = false;
    const colors = ["#C12E1F", "#FFFFFF", "#000000", "#F7E6DE", "#FFFFFF"];
    const materials = [66.03, 46.14, 8.78, 7.15, 16.23].map((grams, i) =>
      ({ id: i + 1, color: colors[i], grams, material: i === 4 ? "PLA-S" : "PLA" }));
    const plate = { file_name: name + ".gcode.3mf", plate_index: 1, content_sha256: digest, weight_g: 144.34,
      filaments: materials.map(m => ({ filament_id: m.id, color: m.color, material: m.material, used_g: m.grams })) };
    const project = { digest: id, filename: name + ".3mf", printer: "Bambu Lab P3C 0.4 nozzle",
      plates: [{ index: 1, grams: 144.34, seconds: 32400, layers: 625, parts: 1, materials,
        exportKey: "2".repeat(64), layoutKey: "3".repeat(64) }] };
    const at = linking ? Date.now() - 300_000 : Date.UTC(2026, 0, 24, 12, 30);
    const run = { id: "boat-run", name, file: null, success: true, plate: 1, recovery_layers: 625, grams: null,
      finished: new Date(at).toISOString(), seconds: 32700 };
    const result = { ...run, estimated: true, grams: plate.weight_g, recovery_layers: null, colors: colors.slice(0, 4) };
    const journal = [{ stage: "completed", at, copy: true, defect: null,
      run: { ...run, printerId: "p1", printer: "Former name", grams: 0 } }];
    const row = { id, revision: 1, model: JSON.stringify({ project, saved: at - 40_000_000, archived: false }),
      preferences: JSON.stringify(linking ? {} : { ["plates:" + id + ":1"]: JSON.stringify({ version: 1, value: journal }) }),
      album: null, has_original: false, deleted: false };
    const replace = scenario === "project";
    const modelBytes = Buffer.from("new layout for P1S");
    const modelDigest = createHash("sha256").update(modelBytes).digest("hex");
    const targetPlate = { ...project.plates[0], exportKey: "4".repeat(64),
      ...(replace && { parts: 3, layoutKey: "6".repeat(64) }) };
    let inspectingModel = false;
    const writes: unknown[] = [];
    const reads: unknown[] = [];
    const saves: unknown[] = [];
    await installTauriFixtureBridge(page, data, [], (data, command, payload) => {
      switch (command) {
        case "get_project_capture": return false;
        case "inspect_bambu_project": return inspectingModel ? {
          digest: modelDigest, printer: "Bambu Lab P1S 0.4 nozzle",
          plates: [{ ...targetPlate, grams: null, seconds: null, layers: null, materials: materials.map(m => ({ ...m, grams: null })) }],
        } : {
          digest: "7".repeat(64), printer: "Bambu Lab P1S 0.4 nozzle",
          plates: [{ ...targetPlate, grams: 150.34, seconds: 33000, layers: 645,
            materials: materials.map(m => m.id === 1 ? { ...m, grams: m.grams + 6 } : m) }],
        };
        case "fetch_library_sync_snapshot": return snapshot;
        case "fetch_library_sync_printer_overview": return printers;
        case "fetch_library_sync_domain_revisions": return data.revisions;
        case "fetch_library_sync_catalog_masters": return data.catalogRows;
        case "fetch_library_sync_spool_snapshot": return { rows: data.spoolRows, captured_at: snapshot.captured_at };
        case "fetch_library_sync_active_loans": return { rows: [], captured_at: snapshot.captured_at };
        case "fetch_library_sync_wishlist_items": return [];
        case "fetch_library_sync_printer_settings": return { ...data.printerSettings,
          project_runs: !older && payload?.historyPrinter === "p1" ? [committed ? result : run] : [] };
        case "get_printer_media":
          if (payload.kind !== "usage") return { status: "disabled" };
          reads.push(payload);
          return { status: "ready", label: run.id, plate: { ...plate, content_sha256: scenario === "conflict" ? "e".repeat(64) : digest } };
        case "project_library_exchange": {
          const request = payload.request;
          switch (request.op) {
            case "changes": return { rows: request.after < row.revision ? [row] : [], usage_supported: true,
              printer_names: { p0: "Borealis", p1: "Aurora" }, more: false, revisions: {},
              run_usage: committed ? { [run.id]: ["p1", result] } : {} };
            case "saved_print_usage": return scenario === "printer" ? {} :
              { saved_usage: { file: { layers: 625, plate }, compare_printer: !older && scenario !== "project" },
                run_usage: { [run.id]: ["p1", committed ? result : run] } };
            case "confirm_print_usage":
              writes.push(payload);
              if (scenario === "interrupted") return hold.promise.then(() => {
                committed = true;
                throw new Error("PROJECT_WRITE_UNCONFIRMED");
              });
              committed = true;
              return { recorded_usage: run.id, run_usage: { [run.id]: ["p1", result] } };
            case "save_sliced_project":
            case "save": {
              saves.push(request);
              const persist = () => {
                const patch = request.entries[0];
                assert.equal(patch.id, id);
                if (patch.preferences) row.preferences = JSON.stringify(patch.preferences);
                if (patch.model) row.model = patch.model;
                if (patch.original) row.has_original = true;
                return { rows: [], revisions: { [id]: ++row.revision } };
              };
              return linking ? hold.promise.then(persist) : persist();
            }
            default: throw new Error("Unexpected project request");
          }
        }
        default: return resolveUiBrowserPerformanceInvoke(data, command, payload);
      }
    });
    try {
      await page.goto("http://127.0.0.1:" + address.port + "/?bfm_locale=nb");
      await page.getByRole("navigation").first().getByRole("button", { name: "Prosjekter", exact: true }).click();
      await page.getByTestId("project-card").click();
      const live = page.getByTestId("production-live");
      if (linking) {
        await page.getByRole("button", { name: "Koble til som fullført" }).first().click();
        await live.getByText("Skrevet ut på").waitFor();
        await page.getByRole("status").filter({ hasText: "Lagrer..." }).first().waitFor();
        assert.equal(reads.length + writes.length, 0);
        hold.resolve();
      }
      await live.getByText("Skrevet ut på").waitFor();
      await live.getByText(/Aurora · Bambu Lab P3C/).waitFor();
      assert.equal(await page.getByTestId("project-printer").count(), 0);
      const stats = page.getByTestId("project-stats");
      const update = stats.getByRole("button", { name: "Oppdater forbruk" });
      if (scenario === "interrupted") {
        const nav = page.getByRole("navigation").first();
        const saving = stats.getByRole("button", { name: "Lagrer..." });
        await saving.waitFor();
        await nav.getByRole("button", { name: "Printere", exact: true }).click();
        await stats.waitFor({ state: "detached" });
        await nav.getByRole("button", { name: "Prosjekter", exact: true }).click();
        await page.getByTestId("project-card").click();
        await saving.waitFor();
        assert.equal(writes.length, 1);
        hold.resolve();
        const warning = page.getByTestId("usage-review");
        await warning.getByText(/Verten bekreftet ikke/).waitFor();
        await warning.getByRole("button", { name: "Oppdater", exact: true }).click();
      } else if (!automatic) {
        await update.click();
        assert.doesNotMatch(await page.getByTestId("project-timeline").innerText(), /≈ 0 g/);
        const panel = page.getByTestId("usage-review");
        if (scenario === "conflict") {
          await panel.getByRole("alert").waitFor();
          assert.equal(await panel.getByRole("button", { name: "Bekreft forbruk" }).count(), 0);
          assert.equal(writes.length, 0);
          return;
        }
        await panel.getByText(scenario === "printer" ? /G-kode funnet på Aurora/ : /G-kodeestimater fra prosjektet/).waitFor();
        await panel.getByText(/PLA-S · 16,23/).waitFor();
        assert.equal(await panel.getByRole("listitem").count(), 5);
        assert.equal(writes.length, 0);
        if (scenario === "printer") {
          const audit = await new AxeBuilder({ page }).include('[data-testid="usage-review"]')
            .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
          assert.deepEqual(audit.violations.map(v => v.id), []);
          await page.setViewportSize({ width: 320, height: 740 });
          assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
          await page.setViewportSize({ width: 1120, height: 820 });
        }
        await panel.getByRole("button", { name: "Bekreft forbruk" }).click();
      }
      await stats.getByText(/144,34/).waitFor();
      await page.getByTestId("project-timeline").getByText(/144,34/).first().waitFor();
      assert.equal(await update.count(), 0);
      assert.deepEqual(writes, [{
        target: { base_url: host, expected_library_id: snapshot.library_id, target_generation: 31 },
        request: { op: "confirm_print_usage", printer: "p1", session: run.id, digest, project: id,
          from_printer: !older && scenario !== "project", automatic },
      }]);
      assert.equal(reads.length > 0, !older && scenario !== "project");
      assert.equal(saves.length, Number(linking));
      if (scenario === "printer" || replace || sliceFirst) {
        async function uploadSlice() {
          const chooser = page.waitForEvent("filechooser");
          await page.getByTestId("add-estimates").click();
          await (await chooser).setFiles({ name: name + ".gcode.3mf", mimeType: "application/octet-stream", buffer: Buffer.from("sliced for P1S") });
        }
        const next = page.getByTestId("new-round");
        const picker = page.getByTestId("project-printer");
        await next.click();
        await live.getByText(/Aurora er foreslått/).waitFor();
        assert.ok(await page.getByTestId("update-model").isDisabled());
        assert.ok(await page.getByTestId("add-estimates").isDisabled());
        assert.equal(await picker.inputValue(), "p1");
        await stats.getByText(/144,34/).waitFor();
        await page.getByTestId("plan-run").getByText(/625/).waitFor();
        await picker.selectOption("p0");
        await live.getByText(/Velg P1S i Bambu Studio/).waitFor();
        assert.doesNotMatch(await page.getByTestId("plan-run").innerText(), /144,34|625/);
        await page.setViewportSize({ width: 320, height: 740 });
        assert.ok(await picker.evaluate(el => el.clientWidth >= 220 && el.getBoundingClientRect().right <= window.innerWidth));
        await page.setViewportSize({ width: 1120, height: 820 });
        await page.getByTestId("plan-run").getByRole("button", { name: "Avbryt" }).click();
        await live.getByText("Skrevet ut på").waitFor();
        assert.equal(saves.length, 0);
        if (sliceFirst) {
          await uploadSlice();
          const plan = page.getByTestId("plan-run");
          await plan.getByText(/150,34/).waitFor();
          await page.getByText(/Boat v2\.324\.gcode\.3mf/).waitFor();
          assert.equal(await picker.inputValue(), "p0");
          await plan.getByRole("button", { name: "Avbryt" }).click();
          await live.getByText("Skrevet ut på").waitFor();
          assert.equal(saves.length, 0);
          await uploadSlice();
          await plan.getByText(/645/).waitFor();
        } else if (replace) {
          inspectingModel = true;
          const file = page.waitForEvent("filechooser");
          await page.getByTestId("update-model").click();
          await (await file).setFiles({ name: project.filename, mimeType: "application/octet-stream", buffer: modelBytes });
          const reprint = page.getByTestId("reprint-model");
          const preview = page.locator("aside").filter({ has: reprint });
          assert.match(await preview.innerText(), /1 → 3/);
          assert.equal(await page.getByTestId("confirm-model").count(), 0);
          assert.equal(await next.count(), 0);
          assert.ok(await page.getByTestId("add-estimates").isDisabled());
          await page.setViewportSize({ width: 320, height: 740 });
          assert.ok(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
          await reprint.click();
          assert.equal(await picker.inputValue(), "p0");
          await page.getByTestId("plan-run").getByRole("button", { name: "Avbryt" }).click();
          await live.getByText("Skrevet ut på").waitFor();
          assert.equal(saves.length, 0);
          await page.setViewportSize({ width: 1120, height: 820 });
          await reprint.click();
          await live.getByText(/Borealis er foreslått/).waitFor();
          assert.doesNotMatch(await stats.innerText(), /144,34/);
        } else {
          await next.click();
          await picker.selectOption("p0");
        }
        await next.click();
        await page.getByTestId("plan-run").waitFor({ state: "detached" });
        if (replace) {
          await page.getByTestId("confirm-model").waitFor();
          assert.equal(await live.getByText(/Velg P1S i Bambu Studio/).count(), 0);
          assert.match(await live.innerText(), /Oppdater prosjekt/);
        } else if (!sliceFirst) await live.getByText(/Velg P1S i Bambu Studio/).waitFor();
        assert.equal(await picker.inputValue(), "p0");
        assert.equal(saves.length, 1);
        const prefs = JSON.parse(row.preferences);
        assert.equal(JSON.parse(prefs["plates:" + id + ":round:1:printer"]).value, "p0");
        assert.deepEqual(JSON.parse(prefs["plates:" + id + ":1"]).value, journal);
        if (replace) {
          // The file selected before preview is still pending explicit confirmation.
          assert.equal(JSON.parse(row.model).project.modelDigest, undefined);
          await page.getByTestId("confirm-model").click();
          await page.getByTestId("confirm-model").waitFor({ state: "detached" });
          assert.equal(JSON.parse(row.model).project.modelDigest, modelDigest);
          assert.equal(row.has_original, true);
          assert.doesNotMatch(await stats.innerText(), /144,34/);
          inspectingModel = false;
        }
        if (!sliceFirst) await uploadSlice();
        await page.getByTestId("project-plates").getByText(/150,34/).first().waitFor();
        assert.equal(await live.getByText(/Velg P1S i Bambu Studio/).count(), 0);
        assert.equal(await picker.inputValue(), "p0");
        assert.equal(saves.length, sliceFirst ? 1 : replace ? 3 : 2);
        assert.equal((saves.at(-1) as { op: string }).op, "save_sliced_project");
        const updated = JSON.parse(row.preferences);
        const [estimate] = JSON.parse(updated["plates:" + id + ":estimates"]).value;
        assert.equal(estimate.layers, 645);
        assert.equal(estimate.sliceDigest, "7".repeat(64));
        assert.equal(estimate.exportKey, replace ? targetPlate.exportKey : project.plates[0].exportKey);
        assert.deepEqual(JSON.parse(updated["plates:" + id + ":1"]).value, journal);
        await page.reload();
        await page.getByRole("navigation").first().getByRole("button", { name: "Prosjekter", exact: true }).click();
        await page.getByRole("button", { name: /^Arkivert · 1$/ }).click();
        await page.getByTestId("project-card").click();
        const archived = page.getByTestId("archived-round");
        await archived.getByText(/Utskriftsprofil · Bambu Lab P3C/).waitFor();
        assert.match(await archived.innerText(), /Skrevet ut på · Aurora/);
        assert.match(await archived.innerText(), /144,34/);
        assert.doesNotMatch(await archived.innerText(), /150,34/);
        await archived.getByRole("button", { name: "Produksjon 2" }).click();
        await page.getByTestId("project-plates").getByText(/150,34/).first().waitFor();
        assert.equal(await picker.inputValue(), "p0");
        assert.equal(writes.length, 1);
      }
      assert.deepEqual(errors, []);
    } finally { hold.resolve(); await context.close(); }
  });
});
