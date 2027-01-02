import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { resolve } from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";

async function projectsPage(t: TestContext) {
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
  const context = await browser.newContext({ viewport: { width: 1302, height: 840 }, colorScheme: "light" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  return { page, errors, address, fixture };
}

for (const success of [true, false]) test("unplanned live history in an empty library ends " +
  (success ? "completed" : "failed") + " without creating a second project", async t => {
  const { page, errors, address, fixture } = await projectsPage(t);
  page.setDefaultTimeout(6500);
  await page.setViewportSize({ width: success ? 1220 : 768, height: 760 });
  const printer = fixture.printerRows[0];
  const id = printer.printer.id;
  fixture.printerRows = [printer];
  const started = new Date(Date.now() - 30000).toISOString();
  const job = { id: "session-1", name: "Box", file: "Box.gcode.3mf", plate: 1, started };
  let ended = "";
  let priced = false;
  const settled = () => ({ ...job, success, finished: ended, grams: 2.51, estimated: true, seconds: 30 });
  const sha = "a".repeat(64);
  const artwork: { preview?: string; cover?: string } = {};
  const rows: { id: string; model: string; revision: number; preferences: string; has_original: boolean; deleted: boolean }[] = [];
  let writes = 0;
  // In the failed run, publish the first capture after Projects reads an empty
  // library but before the final library status check lets the list mount.
  const releasePrinter = Promise.withResolvers<void>();
  const published = Promise.withResolvers<void>();
  let historyReads = 0;
  let emptyRead = false;
  await installTauriFixtureBridge(page, fixture, [], async (data, command, payload) => {
    if (command === "get_project_capture") return true;
    if (command === "get_library_sync_page_status" && emptyRead && !writes) {
      releasePrinter.resolve();
      await published.promise;
    }
    if (command === "project_library_exchange") {
      const { request } = payload as { request: { op: string; after: number;
        entries: { id: string; expected: number; model: string; preferences: Record<string, string> }[] } };
      // The dashboard also reads the library during startup.
      if (!success && !writes && request.op === "changes" && await page.locator(".projects-page").count()) emptyRead = true;
      if (request.op === "save") {
        const [patch] = request.entries;
        assert.equal(patch.expected, rows[0]?.revision ?? 0);
        if (rows.length) assert.equal(patch.id, rows[0].id);
        rows[0] = { id: patch.id, model: patch.model, revision: ++writes,
          preferences: patch.preferences ? JSON.stringify(patch.preferences) : rows[0].preferences, has_original: false, deleted: false };
      }
      return { rows: rows.filter(row => row.revision > request.after), more: false,
        run_usage: priced ? { [job.id]: [id, { ...settled(), cost: { NOK: 0.75049 } }] } : undefined,
        revisions: rows.length ? { [rows[0].id]: rows[0].revision } : {}, original: null };
    }
    if (command === "get_printer_media") {
      const { preview, cover } = artwork;
      if (!preview || ended) return { status: "unavailable" };
      assert.equal((payload as { runId: string }).runId, job.id);
      return { status: "ready", label: job.id, cover, data_url: "data:image/png;base64," + preview,
        plate: { content_sha256: sha, plate_index: 1, file_name: job.file, objects: [], filaments: [] } };
    }
    if (command === "get_printer_settings") {
      if (!writes && payload?.historyPrinter === id) {
        historyReads++;
        await releasePrinter.promise;
      }
      const { preview, cover } = artwork;
      const now = new Date().toISOString();
      return { ...data.printerSettings, active_project_run: ended ? null : { ...job, seen: now,
        artwork_digest: preview ? sha : undefined, has_design: !!cover },
        project_runs: !ended ? [] : [settled()],
        bambu_live_integrations: [{ printer_id: id, config: { enabled: true, media_available: true, tls_trust_state: "TRUSTED",
          observed_state: { online: true, mqtt_connected: true, last_seen_at: now, job_activity_at: now,
            gcode_state: ended ? success ? "FINISH" : "FAILED" : "RUNNING", progress_percent: ended ? null : 22,
            remaining_minutes: ended ? null : 7, subtask_name: job.name, trays: [],
            job_details: { plate_index: 1, current_layer: 10, total_layers: 100, gcode_file: job.file } } } }],
      };
    }
    return resolveUiBrowserPerformanceInvoke(data, command, payload);
  });
  const open = async () => {
    await page.getByRole("navigation").first().getByRole("button", { name: "Projects", exact: true }).click();
  };
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=en`);
  if (!success) {
    await page.exposeFunction("historyPublished", () => published.resolve());
    await page.evaluate(() => window.addEventListener("fm-history-added", () => window.historyPublished(), { once: true }));
    // Both the initial collection and the live monitor are waiting for the printer.
    await t.waitFor(() => assert.ok(historyReads >= 2), { timeout: 6500 });
  }
  await open();
  if (success) {
    await page.getByRole("button", { name: "All · 0", exact: true }).waitFor();
    assert.equal(writes, 0);
    releasePrinter.resolve();
  }
  const card = page.getByTestId("project-card");
  await page.getByRole("button", { name: "In progress · 1" }).click();
  await card.getByTestId("round-live").waitFor();
  assert.equal(await card.count(), 1);
  assert.match(await card.innerText(), /Box/);
  assert.equal(writes, 1);
  const key = rows[0].id;
  assert.equal(JSON.parse(rows[0].model).project.historyActive, true);
  assert.deepEqual(JSON.parse(rows[0].preferences), {});
  await page.reload();
  await open();
  await card.click();
  const detail = page.getByTestId("history-active");
  await detail.getByTestId("round-live").waitFor();
  assert.match(await detail.innerText(), /22/);
  assert.equal(await page.getByTestId("update-model").count(), 0);
  assert.equal(writes, 1);
  const images = await page.evaluate(() => ["#005577", "#ff9020"].map(color => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    context.fillStyle = color;
    context.fillRect(0, 0, 100, 100);
    return canvas.toDataURL("image/png").split(",")[1];
  }));
  artwork.preview = images[0];
  artwork.cover = success ? images[1] : undefined;
  const { preview, cover } = artwork;
  await page.evaluate(() => window.dispatchEvent(new Event("fm-capture-changed")));
  const activeImage = detail.getByTestId("history-active-plate");
  await activeImage.waitFor();
  assert.equal(await activeImage.getAttribute("src"), "data:image/png;base64," + preview);
  assert.equal(writes, 2);
  assert.equal(JSON.parse(rows[0].model).project.historyActive, true);
  await page.locator(".projects-page").getByRole("button", { name: "Projects", exact: true }).click();
  await card.locator('[data-status="active"]').waitFor();
  assert.equal(await card.locator("img").first().getAttribute("src"), "data:image/png;base64," + (cover ?? preview));
  await card.click();
  await activeImage.waitFor();
  ended = new Date().toISOString();
  await page.evaluate(() => window.dispatchEvent(new Event("fm-capture-changed")));
  await detail.waitFor({ state: "detached" });
  await page.getByTestId(success ? "project-stats" : "history-failed").waitFor();
  assert.equal(rows[0].id, key);
  assert.equal(writes, 3);
  assert.equal(JSON.parse(rows[0].model).project.cover, cover);
  assert.equal(JSON.parse(rows[0].model).project.plates[0].image, preview);
  const events = JSON.parse(JSON.parse(rows[0].preferences)["plates:" + key + ":1"]).value;
  assert.equal(events.length, 1);
  assert.equal(events[0].run.id, job.id);
  assert.equal(!!events[0].run.failed, !success);
  await page.locator(".projects-page").getByRole("button", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: (success ? "Completed" : "Failed") + " · 1" }).click();
  await card.locator(success ? '[data-status="completed"]' : '[data-status="failed"]').waitFor();
  assert.equal(await card.count(), 1);
  assert.equal(await page.getByTestId("round-live").count(), 0);
  // A later RFID registration changes the valuation without saving another attempt.
  const totals = card.getByTestId("archive-totals");
  assert.match(await totals.innerText(), /Not valued/);
  priced = true;
  await page.evaluate(() => window.dispatchEvent(new Event("fm-capture-changed")));
  await totals.getByText(/0\.75/).waitFor();
  assert.match(await totals.innerText(), /2\.51 g/);
  assert.equal(writes, 3);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
});

test("a paired client values a planned multi-color project from the Host without relinking its attempts", async t => {
  const { page, errors, address, fixture } = await projectsPage(t);
  page.setDefaultTimeout(7000);
  const host = "http://workshop.local:4278";
  const printerId = fixture.printerRows[0].printer.id;
  const snapshot = { library_id: fixture.librarySyncSettings.library_id, device_name: "Workshop", inventory: fixture.overview,
    captured_at: new Date().toISOString(), sync_mode: "HOST", printers: 1 };
  Object.assign(fixture.librarySyncSettings, { mode: "CLIENT", host_base_url: host, host_device_name: "Workshop",
    client_auth_paired: true, target_generation: 5, cached_snapshot: snapshot });
  const id = "a".repeat(64);
  const saved = Date.UTC(2025, 3, 12, 10);
  const colors = ["#118AC7", "#EDAF38", "#6933AA"];
  const project = { digest: id, filename: "Windmill.3mf", printer: "Test Printer Mk II",
    plates: [{ index: 1, grams: 52.83, seconds: 6200, parts: 1,
      materials: colors.map((color, i) => ({ id: i + 1, material: "PLA", color })) }] };
  const attempts = [5.13, 41.22, 52.83].map((grams, i) => {
    const at = saved + (i + 1) * 7200000;
    return { at, stage: i ? "completed" : "planned", run: { id: "print-" + i, printerId, printer: "Meadow",
      finished: new Date(at).toISOString(), grams, colors: i ? colors : colors.slice(0, 1), estimated: true,
      failed: i ? undefined : true, automatic: i === 2 ? true : undefined, cost: i === 1 ? { NOK: 10.83 } : null } };
  });
  const key = "plates:" + id;
  const row = { id, revision: 1, model: JSON.stringify({ project, saved, archived: false }),
    preferences: JSON.stringify({ [key + ":1"]: JSON.stringify({ version: 1, value: attempts }),
      [key + ":targets"]: JSON.stringify({ version: 1, value: { sets: 2, perSet: {} } }) }),
    album: null, has_original: true, deleted: false };
  const writes: unknown[] = [];
  let price: number | null | undefined;
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    switch (command) {
      case "fetch_library_sync_snapshot": return snapshot;
      case "fetch_library_sync_printer_overview": return data.printerRows;
      case "fetch_library_sync_printer_settings": return data.printerSettings;
      case "fetch_library_sync_domain_revisions": return data.revisions;
      case "fetch_library_sync_catalog_masters": return data.catalogRows;
      case "fetch_library_sync_spool_snapshot": return { rows: data.spoolRows, captured_at: snapshot.captured_at };
      case "fetch_library_sync_active_loans": return { rows: [], captured_at: snapshot.captured_at };
      case "fetch_library_sync_wishlist_items": return [];
      case "project_library_exchange": {
        const { request, target } = payload;
        assert.equal(target.base_url, host);
        if (request.op !== "changes") writes.push(request);
        const run_usage = Object.fromEntries(attempts.map(({ run }, i) => [run.id, [printerId, {
          id: run.id, finished: run.finished, grams: run.grams, estimated: true, success: !run.failed,
          plate: 1, name: "Windmill", file: null, cost: { NOK: [1.37, 77, price][i] },
        }]]));
        return { rows: request.after ? [] : [row], revisions: {}, more: false,
          run_usage: price == null ? {} : run_usage, run_cost_missing: price === null ? ["print-2"] : undefined };
      }
      default: return resolveUiBrowserPerformanceInvoke(data, command, payload);
    }
  });
  const open = async () => {
    await page.getByRole("navigation").first().getByRole("button", { name: "Projects", exact: true }).click();
    await page.getByRole("button", { name: "Completed · 1", exact: true }).click();
  };
  const card = page.getByTestId("project-card");
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("fm-capture-changed")));
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=en`);
  await open();
  await card.getByText(/Not valued/).waitFor();
  price = 14.56;
  await refresh();
  await card.getByText(/NOK\s*26\.76/).waitFor();
  assert.match(await card.innerText(), /99\.18 g/);
  await card.click();
  const timeline = page.getByTestId("project-timeline");
  await timeline.getByText(/NOK\s*14\.56/).waitFor();
  assert.equal(await timeline.locator("li").count(), 3);
  assert.match(await timeline.innerText(), /NOK\s*10\.83/);
  assert.match(await timeline.innerText(), /NOK\s*1\.37/);
  await page.getByTestId("open-memory").click();
  const memory = page.getByTestId("project-memory");
  await memory.getByText(/NOK\s*26\.76/).waitFor();
  price = 15.23;
  await refresh();
  await memory.getByText(/NOK\s*27\.43/).waitFor();
  await page.keyboard.press("Escape");
  await memory.waitFor({ state: "detached" });
  await timeline.getByText(/NOK\s*15\.23/).waitFor();
  assert.match(await page.getByTestId("project-stats").innerText(), /2\/2/);
  await page.reload();
  await open();
  await card.getByText(/NOK\s*27\.43/).waitFor();
  price = null;
  await refresh();
  await card.getByText(/Not valued/).waitFor();
  assert.match(await card.innerText(), /99\.18 g/);
  await card.click();
  await timeline.getByText(/NOK\s*10\.83/).waitFor();
  assert.match(await timeline.innerText(), /NOK\s*1\.37/);
  assert.doesNotMatch(await timeline.innerText(), /15\.23/);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test("project stock separates three black TPU products and shows RFID only on tagged slots", async t => {
  const { page, errors, address, fixture } = await projectsPage(t);
  const now = new Date().toISOString();
  const color = "#000000";
  const id = "f".repeat(64);
  const [printer, other] = fixture.printerRows;
  const products = [
    { name: "TPU for AMS", material: "TPU-AMS", profile: "GFU02", remaining: 810 },
    { name: "TPU", material: "TPU", profile: "GFU99", remaining: 150 },
    { name: "TPU 75A (2.85mm)", material: "TPU", profile: "GFU06", remaining: 250 },
  ];
  const plates = products.map(({ material, profile }, n) => ({
    index: n + 1, grams: 23.76, seconds: 600, parts: 1, materials: [{ id: 1, color, grams: 23.76, material,
      ...(n === 2 ? { profileId: profile, diameterMm: 2.85 } : {}) }],
  }));
  const project = { digest: id, filename: "Flexible parts.3mf", printer: "Bambu Lab P3C", plates };
  const row = { id, revision: 1, model: JSON.stringify({ project, saved: Date.now(), archived: false }),
    preferences: "{}", album: null, has_original: false, deleted: false };
  fixture.spoolRows = products.map(({ name, remaining }, n) => {
    const { master, spool } = fixture.spoolRows[n];
    return {
      master: { ...master, vendor: n === 1 ? "Generic" : "Bambu", filament_name: name, material: "TPU", color_name: "Black", hex_color: color },
      spool: { ...spool, status: "ASSIGNED", remaining_g: remaining, rfid_tag: n === 1 ? null : "tag-" + n },
    };
  });
  const slots = products.map(({ name, material, profile, remaining }, n) => {
    const { id, rfid_tag } = fixture.spoolRows[n].spool;
    return { ...printer.slots[n], ams_id: printer.printer.id + "_ams_34", slot_index: n + 1, spool_id: id,
      spool_material: "TPU", spool_filament_name: name, spool_hex_color: color, spool_color_name: "Black", spool_remaining_g: remaining,
      spool_rfid_tag: rfid_tag, live_loaded: true, live_mqtt_connected: true, live_printer_last_seen_at: now, live_last_metadata_seen_at: now,
      live_matched_inventory_mode: rfid_tag ? "exact_rfid" : "configured_metadata", live_match_status: "clear_match",
      live_observed_rfid_tag: rfid_tag, live_matched_inventory_spool_id: id, live_color_hex: color, live_filament_type: material,
      live_tray_info_idx: profile };
  });
  fixture.printerRows = [
    { ...printer, printer: { ...printer.printer, model: "Bambu Lab P3C" }, slots },
    { ...other, printer: { ...other.printer, model: "Bambu Lab P1S" }, slots: [] },
  ];
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    if (command === "get_project_capture") return false;
    if (command === "project_library_exchange") return { rows: (payload as { request: { after: number } }).request.after ? [] : [row],
      more: false, revisions: { [id]: 1 }, original: null };
    return resolveUiBrowserPerformanceInvoke(data, command, payload);
  });
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=nb`);
  await page.getByRole("navigation").first().getByRole("button", { name: "Prosjekter", exact: true }).click();
  await page.getByTestId("project-card").click();
  const supply = page.getByTestId("material-summary");
  await supply.locator("summary").click();
  const platesShown = page.getByTestId("plate-readiness");
  await platesShown.nth(2).waitFor();
  assert.deepEqual(await platesShown.evaluateAll(rows => rows.map(el => el.getAttribute("data-state"))), ["ready", "ready", "ready"]);
  assert.equal((await supply.innerText()).match(/RFID/g)?.length, 2);
  assert.match(await platesShown.nth(1).innerText(), /Lastet/);
  assert.doesNotMatch(await platesShown.nth(1).innerText(), /RFID|EXT/);
  assert.match(await supply.innerText(), /TPU \(2,85\s*mm\)/);
  const picker = page.getByTestId("project-printer");
  assert.equal(await picker.inputValue(), printer.printer.id);
  await picker.selectOption(other.printer.id);
  await supply.getByText(/Sjekk at skriveren støtter/).waitFor();
  assert.equal(await platesShown.nth(2).getAttribute("data-state"), "review");
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await supply.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(errors, []);
});

test("verified model repeats show one total across colors and all three production cards remain accessible", async t => {
  const { page, errors, address, fixture } = await projectsPage(t);
  page.setDefaultTimeout(7000);
  const image = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
  const printerId = fixture.printerRows[0].printer.id;
  const saved = Date.UTC(2026, 2, 29, 12);
  const preference = (value: unknown) => JSON.stringify({ version: 1, value });
  // Only the first capture mentions the model name. The later slice has its own filename.
  const filenames = ["Marvin.3mf", "0.20mm_PETG_Reprint.3mf"];
  const rows = ["a", "b"].map((letter, i) => {
    const id = letter.repeat(64);
    const prefix = "plates:" + id;
    const color = i ? "#FFFFFF" : "#238433";
    const project = { digest: id, filename: filenames[i], historyRun: "job-" + i,
      historyPrinterId: printerId, printer: "Workshop", cover: image,
      plates: [{ index: 1, grams: 10 + i, seconds: 900, materials: [{ id: 1, material: "PLA", color, grams: 10 + i }] }] };
    const preferences: Record<string, string> = {};
    if (i) {
      preferences[prefix + ":rounds"] = preference([{ closed: saved + 90000, goal: { sets: 1, perSet: {} } }]);
      preferences[prefix + ":profile"] = preference({ model: id, printer: null, colors: [color], plates: [[1, 1, 11, 900, null]] });
    }
    for (const job of i ? [1, 2] : [0]) {
      const at = saved + 60000 * job;
      const receipt = { id: "job-" + job, grams: 10 + job, finished: new Date(at).toISOString() };
      const run = { ...receipt, printerId, printer: "Workshop", colors: job === 1 ? undefined : ["#238433"],
        estimated: true, ...(job === 2 ? { automatic: true } : { cost: { NOK: job ? 0.80 : 0.74 } }) };
      preferences[prefix + (job === 2 ? ":round:1:1" : ":1")] = preference([{ stage: "completed", at, run }]);
      preferences[prefix + ":capture:" + receipt.id] = preference({ ...receipt, printer: printerId, plate: 1,
        model: "d".repeat(64), preview: String(job).repeat(64), ...(job === 2 && { standard: { NOK: 0.502 } }) });
    }
    return { id, revision: i + 1, model: JSON.stringify({ project, saved: saved + 60000 * i, archived: false }),
      preferences: JSON.stringify(preferences), album: null, has_original: false, deleted: false };
  });
  const attempts: string[] = [];
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    if (command === "get_project_capture") return false;
    if (command === "project_library_exchange") {
      const { request } = payload as { request: { op: string; after: number } };
      if (request.op !== "changes") attempts.push(request.op);
      return { rows: rows.filter(row => row.revision > request.after), more: false, revisions: {}, original: null };
    }
    return resolveUiBrowserPerformanceInvoke(data, command, payload);
  });
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=en`);
  await page.getByRole("navigation").first().getByRole("button", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "Completed · 1", exact: true }).click();
  const group = page.getByTestId("model-group");
  const summary = group.locator("summary").first();
  assert.equal(await summary.locator("strong").first().innerText(), "Marvin");
  assert.match(await summary.innerText(), /33 g/);
  assert.equal(await summary.getByTestId("model-total").innerText(), "Completed 3/3");
  assert.match(await summary.getByTestId("model-cost").innerText(), /≈ NOK\s*2\.04/);
  assert.match(await summary.getByTestId("model-priced-cost").innerText(), /≈ NOK\s*1\.54 \(2\/3\)/);
  assert.match(await summary.getByTestId("model-standard-cost").innerText(), /≈ NOK\s*0\.50 \(1\/3\)/);
  assert.equal(await summary.locator("img").count(), 1);
  const swatches = "span[title^='#']";
  assert.deepEqual(await summary.locator(swatches).evaluateAll(nodes => nodes.map(n => n.getAttribute("title")).sort()), ["#238433", "#FFFFFF"]);
  assert.equal(await page.getByTestId("history-group").count(), 0);
  const search = page.getByRole("searchbox", { name: "Project name" });
  await search.fill("0.20mm_PETG");
  assert.equal(await summary.locator("strong").first().innerText(), "Marvin");
  await page.getByRole("button", { name: "Archived · 1", exact: true }).click();
  await search.fill("Marvin");
  assert.equal(await summary.getByTestId("model-total").innerText(), "Completed 3/3");
  await search.clear();
  await page.getByRole("button", { name: "Completed · 1", exact: true }).click();
  await page.setViewportSize({ width: 320, height: 740 });
  assert.ok(await summary.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.setViewportSize({ width: 1220, height: 760 });
  await summary.click();
  assert.equal(await page.getByTestId("project-card").count(), 3);
  const audit = await new AxeBuilder({ page }).include('[data-testid="model-group"]').withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  assert.deepEqual(audit.violations.map(v => [v.id, v.nodes.map(n => n.target)]), []);
  for (const [i, round, past] of [[0, 0, false], [1, 0, true], [1, 1, false]] as const) {
    const card = group.locator('[data-project-link="' + rows[i].id + ':' + round + '"]');
    const title = card.locator("strong[title]");
    assert.equal(await title.getAttribute("title"), filenames[i]);
    assert.equal(await title.innerText(), i === 0 ? "Marvin" : "0.20mm PETG Reprint");
    assert.equal(await card.locator(swatches).getAttribute("title"), past ? "#FFFFFF" : "#238433");
    await card.click();
    await page.getByTestId("project-timeline").waitFor();
    assert.equal(await page.getByTestId("archived-round").count(), Number(past));
    assert.match(await page.getByTestId("project-stats").innerText(), /1\/1/);
    await page.locator(".projects-page").getByRole("button", { name: "Projects", exact: true }).click();
    await card.waitFor();
  }
  assert.deepEqual(attempts, []);
  assert.deepEqual(errors, []);
});

test("project navigation keeps a short library readable and calendar browsing read-only", async t => {
  const { page, errors, address, fixture } = await projectsPage(t);
  const attempts: string[] = [];
  let printerName = "Brutus";
  const saved = Date.UTC(2026, 2, 29, 12);
  const rows = ["Blue clips", "Holder for the middle shelf", "Spacers", "Snowman", "Snowman"].map((name, i) => {
    const id = String(i + 1).repeat(64);
    const historyRun = i === 3 ? "legacy" : i === 4 ? "newer" : undefined;
    const printerId = i === 4 ? "p" : undefined;
    const project = {
      digest: id, filename: name + ".3mf", printer: historyRun ? "Brutus" : "Bambu Lab P1S",
      historyRun, historyPrinterId: printerId,
      plates: [{ index: 1, grams: 20, seconds: 900, parts: 1, materials: [{ id: 1, material: "PLA", color: "#224477", grams: 20 }] }],
    };
    const log = [{ stage: "completed", at: saved, copy: true, defect: null,
      run: historyRun && { id: historyRun, printerId, finished: new Date(saved).toISOString(), printer: "Brutus", grams: 20 } }];
    return { id, revision: i + 1, model: JSON.stringify({ project, saved, archived: false }),
      preferences: JSON.stringify({ ["plates:" + id + ":1"]: JSON.stringify({ version: 1, value: log }) }),
      album: null, has_original: false, deleted: false };
  });
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    if (command === "get_project_capture") return false;
    if (command === "project_library_exchange") {
      const { request } = payload as { request: { op: string; after: number } };
      if (request.op !== "changes") attempts.push(request.op);
      return { printer_names: { p: printerName }, run_printers: request.after ? undefined : { legacy: "p" },
        rows: rows.filter(row => row.revision > request.after), trash_supported: true, more: false, revisions: {}, original: null };
    }
    return resolveUiBrowserPerformanceInvoke(data, command, payload);
  });
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=en`);
  await page.getByRole("navigation").first().getByRole("button", { name: "Projects", exact: true }).click();
  const cards = page.getByTestId("project-card");
  await cards.nth(2).waitFor();
  const boxes = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  assert.ok(boxes.every(box => box.y === boxes[0].y && Math.abs(box.width - boxes[0].width) < 1));
  assert.ok(boxes[2].right > 1200, "Three cards should fill the row");
  const filter = page.locator(".project-filter-row input");
  await filter.fill("Brutus");
  const group = page.getByTestId("history-group");
  await group.locator("summary").click();
  assert.equal(await group.getByTestId("project-card").count(), 2);
  await group.getByTestId("project-card").first().click();
  const timeline = page.getByTestId("project-timeline");
  await timeline.getByText("Brutus", { exact: true }).waitFor();
  printerName = "Studio P1S";
  await page.evaluate(() => window.dispatchEvent(new Event("fm-models-changed")));
  await timeline.getByText(printerName, { exact: true }).waitFor();
  assert.ok(!(await page.getByTestId("project-plates").textContent())?.includes("Brutus"));
  await page.locator(".projects-page").getByRole("button", { name: "Projects", exact: true }).click();
  await filter.fill("Brutus");
  await cards.first().waitFor({ state: "detached" });
  await filter.fill(printerName);
  await group.locator("summary").getByText(/Studio P1S/).waitFor();
  assert.equal(await cards.count(), 2);
  for (const card of await cards.all()) assert.match(await card.textContent() ?? "", /Studio P1S/);
  await filter.fill("Clips");
  await cards.nth(1).waitFor({ state: "detached" });
  assert.equal(await cards.count(), 1);
  assert.ok(await cards.first().evaluate(card => card.clientWidth <= 440));
  await page.getByTestId("open-library").press("End");
  const calendar = page.getByTestId("project-calendar");
  await calendar.getByRole("listitem").nth(2).waitFor();
  assert.equal(await page.getByTestId("project-settings").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Import 3MF" }).count(), 0);
  const audit = await new AxeBuilder({ page }).include(".projects-page").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  assert.deepEqual(audit.violations.map(v => [v.id, v.nodes.map(n => n.target)]), []);
  await page.setViewportSize({ width: 320, height: 700 });
  assert.ok(await calendar.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await page.getByTestId("open-calendar").press("Home");
  await cards.first().waitFor();
  assert.equal(await filter.inputValue(), "Clips");
  assert.equal(await cards.count(), 1);
  assert.deepEqual(attempts, []);
  assert.deepEqual(errors, []);
});

async function reviewLibrary(t: TestContext, scenario: "live" | "archived" | "difference" | "automatic" | "disabled" | "shared" | "studio" | "studioSupport") {
  const { page, errors, address, fixture } = await projectsPage(t);
  const printer = fixture.printerRows[0];
  fixture.printerRows = [{ ...printer, printer: { ...printer.printer, name: "Brutus", model: "Bambu Lab P1S" } }];
  const id = "d".repeat(64);
  const peerId = "e".repeat(64);
  const key = "plates:" + id;
  const now = Date.now();
  const archived = scenario === "archived";
  const support = scenario === "studioSupport";
  const studio = scenario === "studio" || support;
  const automatic = scenario === "automatic" || scenario === "disabled" || studio;
  const shared = scenario === "shared";
  const slot = printer.slots[0];
  if (shared) Object.assign(slot, {
    live_loaded: true, live_mqtt_connected: true, live_printer_last_seen_at: new Date(now).toISOString(),
    live_matched_inventory_mode: "exact_rfid", live_match_status: "clear_match",
    live_matched_inventory_spool_id: slot.spool_id, live_color_hex: slot.spool_hex_color, live_filament_type: "PLA",
  });
  const colors = support ? ["#224477", "#FFFFFF", "#C12E1F"] : ["#224477"];
  const materials = automatic || shared ? colors.map((color, i) => ({
    id: i + 1, color: shared ? slot.spool_hex_color : color, material: "PLA", grams: studio ? null : 21.57,
  })) : [];
  const plate = { index: 1, name: "Roll clip", grams: null, seconds: null, exportKey: id, materials };
  const plates = shared ? [plate, ...[2, 3].map(index => ({ ...plate, index, name: "Clip " + index, exportKey: String(index).repeat(64) }))] : [plate];
  const project = { digest: id, filename: "Paper.3mf", printer: "P1S", plates };
  const sliced = (grams: number) => JSON.stringify({ version: 1, value: plates.map(p => ({ ...p, grams, seconds: 600 })) });
  const estimate = sliced(21.57);
  const row = { id, model: JSON.stringify({ project, archived, saved: now - 600000 }),
    revision: 1, preferences: JSON.stringify({ [key + ":estimates"]: estimate }), album: null, has_original: false, deleted: false };
  const run = { id: "clip", name: "Paper_Roll clip", file: "Paper_Roll clip.gcode.3mf", plate: 1, success: true,
    finished: new Date(now - 10000).toISOString(), planned_grams: scenario === "difference" ? 32.2 : support ? 23.02 : 21.57,
    grams: 28.71, colors };
  const name = "Desk clip - CS-" + id.slice(0, 12);
  // White model PLA and white support have separate filament IDs and physical trays.
  const weights = support ? [12.34, 4.56, 4.67] : [21.57];
  const filaments = colors.map((color, i) => ({
    filament_id: i + 1, material: "PLA", color, used_g: weights[i], profile_id: "GFA00",
  }));
  if (support) filaments.push({ filament_id: 4, material: "PLA", color: "#FFFFFF", used_g: 1.45, profile_id: "GFS02" });
  const slots = filaments.map((_, tray_index) => ({ kind: "ams", ams_index: 0, tray_index }));
  const trays = support ? filaments.map(({ material, color, profile_id }, tray_index) => ({
    ams_index: 0, tray_index, loaded: true, filament_type: material, color_hex: color, tray_info_idx: profile_id,
  })) : [];
  const print_plate = { file_name: name + ".gcode.3mf", plate_index: 1, content_sha256: "a".repeat(64),
    weight_g: run.planned_grams, prediction_seconds: 1530, objects: [{ name: "clip" }], filaments };
  if (studio) {
    const original = { ...project, filename: name + ".3mf", printer: "Bambu Lab A1",
      plates: [{ ...plate, parts: 1, name: null }] };
    const targets = { version: 1, value: { sets: 2, perSet: {} } };
    Object.assign(row, { model: JSON.stringify({ project: original, archived, saved: now - 600000, originalDigest: id }),
      preferences: support ? JSON.stringify({ [key + ":targets"]: JSON.stringify(targets) }) : "{}", has_original: true });
    Object.assign(run, { name, file: null, started: new Date(now - 580000).toISOString(),
      plate_digest: print_plate.content_sha256, grams: print_plate.weight_g, estimated: true });
  }
  const older = { ...run, id: "earlier", finished: new Date(now - (archived ? 120000 : 2 * 86400000)).toISOString(),
    planned_grams: archived ? 21.57 : 49.55, grams: 46 };
  const rows = [row];
  if (scenario === "live") {
    rows.unshift({ ...row, id: peerId, model: JSON.stringify({ project: { ...project, digest: peerId }, archived, saved: now - 720000 }),
      preferences: JSON.stringify({ ["plates:" + peerId + ":estimates"]: sliced(120) }) });
  } else if (archived) {
    const saved = Date.parse(older.finished);
    const snapshot = { ...project, digest: peerId, historyRun: older.id, filename: older.file,
      plates: [{ ...plate, name: null, grams: older.planned_grams }] };
    const value = [{ stage: "completed", at: saved, run: { ...older, printer: "Brutus", printerId: printer.printer.id } }];
    rows.unshift({ ...row, id: peerId, model: JSON.stringify({ project: snapshot, archived: false, saved }),
      preferences: JSON.stringify({ ["plates:" + peerId + ":1"]: JSON.stringify({ version: 1, value }) }) });
  }
  row.revision = rows.length;
  const watched = scenario === "live" || automatic || shared;
  const activityAt = new Date(now - (automatic ? 30000 : 120000)).toISOString();
  let printing = watched;
  let omitPlate = false;
  const published: { plate: number }[][] = [];
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    if (command === "get_project_capture") return support;
    if (command === "publish_project_status") {
      published.push((payload as { rows: { plate: number }[] }).rows);
      return null;
    }
    if (command === "project_library_exchange") {
      const { request } = payload as { request: { op: string; after: number;
        entries: { id: string; expected: number; model?: string; preferences?: Record<string, string> }[] } };
      if (request.op === "save") {
        const [patch] = request.entries;
        assert.equal(patch.id, id);
        assert.equal(patch.expected, row.revision);
        if (patch.model) row.model = patch.model;
        if (patch.preferences) row.preferences = JSON.stringify(patch.preferences);
        row.revision++;
      }
      return { rows: rows.filter(item => item.revision > request.after), more: false, revisions: { [id]: row.revision }, original: null };
    }
    if (command === "get_printer_settings") return { ...data.printerSettings,
      active_project_run: support && printing ? { id: run.id, name, file: "plate_1.gcode", plate: 1,
        started: new Date(now - 580000).toISOString(), seen: new Date().toISOString(), artwork_digest: print_plate.content_sha256 } : null,
      project_runs: printing ? [] : watched ? [run] : [older, run],
      bambu_live_integrations: [{ printer_id: printer.printer.id, config: { enabled: true, tls_trust_state: "TRUSTED",
        observed_state: { online: true, mqtt_connected: true, last_seen_at: new Date().toISOString(),
          gcode_state: printing ? "RUNNING" : "IDLE", job_activity_at: activityAt,
          progress_percent: printing ? (omitPlate ? 64 : 63) : null, remaining_minutes: printing ? 7 : null, trays,
          subtask_name: printing ? run.name : null, job_details: printing ? { plate_index: 1, current_layer: 66,
            total_layers: 100, planned_weight_g: run.planned_grams, gcode_file: studio ? print_plate.file_name : run.file,
            ...(studio && !omitPlate && { print_plate }), ...(support && { tray_mapping: { source: "mapping", slots } }) } : null },
      } }] };
    return resolveUiBrowserPerformanceInvoke(data, command, payload);
  });
  const openLibrary = async () => {
    await page.getByRole("navigation").first().getByRole("button", { name: automatic ? "Projects" : "Prosjekter", exact: true }).click();
  };
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=${automatic ? "en" : "nb"}`);
  if (!shared) await openLibrary();
  const finish = async () => {
    printing = false;
    if (automatic) run.finished = new Date().toISOString();
    await page.evaluate(() => window.dispatchEvent(new Event("fm-models-changed")));
  };
  if (automatic && !support) {
    // Let the monitor see a live print before the printer returns to IDLE.
    await page.getByTestId("round-live").waitFor();
    if (studio) await page.getByTestId("project-card").click();
    if (scenario === "disabled") {
      await page.getByRole("button", { name: "Project settings" }).click();
      const link = page.getByRole("checkbox", { name: /Automatically link confirmed print matches/ });
      assert.equal(await link.isChecked(), true);
      await link.uncheck();
      await page.keyboard.press("Escape");
    }
    await finish();
    await page.getByTestId("round-live").waitFor({ state: "hidden" });
  }
  const briefUpdate = async () => {
    omitPlate = true;
    await page.evaluate(() => window.dispatchEvent(new Event("fm-models-changed")));
    await page.getByTestId("round-live").filter({ hasText: /64\s*%/ }).waitFor();
  };
  return { page, errors, printer, openLibrary, finish, briefUpdate, published, id, peerId, row, run, older, key, estimate };
}

test("Dashboard and Projects distinguish an ongoing print from an actionable review", async t => {
  const { page, errors, openLibrary, printer } = await reviewLibrary(t, "shared");
  const dashboard = page.getByTestId("dashboard-project");
  const waiting = "Venter til utskriften er ferdig";
  await dashboard.waitFor();
  assert.match(await dashboard.innerText(), /Skriver ut brett 1/);
  assert.match(await dashboard.innerText(), /Fullført 0\/3/);
  assert.ok((await dashboard.innerText()).includes("Neste brett · " + waiting));
  assert.doesNotMatch(await dashboard.innerText(), /Mulig treff|Må sjekkes|Sjekk kommende brett/);
  await openLibrary();
  await page.getByTestId("project-card").click();
  await page.getByTestId("possible-plate").getByText("Skriver ut brett 1").waitFor();
  const stats = await page.getByTestId("project-stats").innerText();
  assert.match(stats, /Fullført\s+0\/3/);
  assert.match(stats, /Planlagt forbruk\s+64,71 g/);
  const supply = page.getByTestId("material-summary");
  const order = page.getByTestId("plate-order");
  await supply.getByText(waiting, { exact: false }).first().waitFor();
  assert.ok((await supply.innerText()).includes(waiting + " · Byggeplate 2, 3"));
  assert.ok((await order.innerText()).includes(waiting + " (2)"));
  await order.getByRole("button").first().click();
  assert.equal(await order.getByRole("listitem").count(), 2);
  assert.equal(await page.locator('[data-testid="plate-readiness"][data-state="inUse"]').count(), 2);
  assert.doesNotMatch(await order.innerText(), /Må sjekkes/);
  await page.setViewportSize({ width: 900, height: 600 });
  for (const panel of [order, supply]) assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  printer.slots[0].live_mqtt_connected = false;
  await page.evaluate(() => window.dispatchEvent(new Event("fm-models-changed")));
  await page.getByRole("navigation").first().getByRole("button", { name: "Oversikt", exact: true }).click();
  await dashboard.getByText("Sjekk kommende brett").waitFor();
  assert.ok(!(await dashboard.innerText()).includes(waiting));
  assert.deepEqual(errors, []);
});

test("disabling automatic links during a print leaves the job for review and persists on reload", async t => {
  const { page, errors, openLibrary, row } = await reviewLibrary(t, "disabled");
  await page.reload();
  await openLibrary();
  await page.getByRole("button", { name: "Project settings" }).click();
  assert.equal(await page.getByRole("checkbox", { name: /Automatically link confirmed print matches/ }).isChecked(), false);
  await page.keyboard.press("Escape");
  await page.getByTestId("project-card").click();
  await page.getByTestId("review-print").waitFor();
  assert.equal(await page.getByTestId("auto-linked-print").count(), 0);
  assert.equal(row.revision, 1);
  assert.deepEqual(errors, []);
});

test("an open Color Studio plan gains the printer estimate on finish and loses it on Undo", async t => {
  const { page, errors, row, key } = await reviewLibrary(t, "studio");
  const linked = page.getByTestId("auto-linked-print");
  await linked.waitFor();
  await page.getByText("Print profile · Bambu Lab P1S", { exact: true }).waitFor({ timeout: 5000 });
  assert.match(await page.locator(".project-detail").innerText(), /26 min/);
  assert.match(await page.getByTestId("project-stats").innerText(), /1\/1/);
  const prefs = JSON.parse(row.preferences);
  assert.equal(prefs[key + ":estimates"], undefined);
  const [event] = JSON.parse(prefs[key + ":1"]).value;
  assert.equal(event.run.printerEstimate.seconds, 1530);
  assert.equal(event.run.printerEstimate.grams, 21.57);
  assert.equal(event.run.printerEstimate.layers, 100);
  assert.equal(JSON.parse(row.model).project.plates[0].grams, null);
  await linked.getByRole("button", { name: /^Review print · / }).click();
  await page.getByRole("dialog", { name: "Review print" }).getByRole("button", { name: "Undo link" }).click();
  await page.getByText("Saved automatically", { exact: true }).waitFor();
  await page.getByText("Print profile · Bambu Lab A1", { exact: true }).waitFor({ timeout: 5000 });
  assert.doesNotMatch(await page.locator(".project-detail").innerText(), /26 min/);
  assert.match(await page.getByTestId("project-stats").innerText(), /0\/1/);
  assert.deepEqual(JSON.parse(JSON.parse(row.preferences)[key + ":1"]).value, []);
  assert.deepEqual(errors, []);
});

test("a live Color Studio repeat shows the sliced support separately and saves it only on completion", async t => {
  const { page, errors, row, key, finish, briefUpdate, openLibrary } = await reviewLibrary(t, "studioSupport");
  const card = page.getByTestId("project-card");
  await card.getByTestId("round-live").waitFor();
  await card.getByText("After the current print · 1 · 23.02 g · 26 min").waitFor();
  await briefUpdate();
  assert.match(await card.innerText(), /After the current print · 1 · 23.02 g · 26 min/);
  await card.click();
  const stats = page.getByTestId("project-stats");
  const supply = page.getByTestId("material-summary");
  const checkRepeat = async () => {
    await page.getByTestId("target-estimates").filter({ hasText: "Jobs · 1 · 23.02 g · 26 min" }).waitFor();
    await supply.locator("summary").click();
    for (const [material, grams] of [["PLA", "4.56"], ["PLA-S", "1.45"]]) {
      const line = supply.getByText(material + " #FFFFFF", { exact: true }).locator("..");
      await line.getByText("Remaining · " + grams + " g", { exact: true }).waitFor();
    }
    assert.doesNotMatch(await page.locator(".project-detail").innerText(), /No sliced estimates/);
  };
  await checkRepeat();
  assert.match(await stats.innerText(), /0\/2/);
  assert.match(await stats.innerText(), /Planned filament\s+46\.04 g/);
  assert.equal(row.revision, 1);
  assert.deepEqual(Object.keys(JSON.parse(row.preferences)), [key + ":targets"]);
  await finish();
  await page.getByTestId("auto-linked-print").waitFor();
  await stats.filter({ hasText: "1/2" }).waitFor();
  const prefs = JSON.parse(row.preferences);
  assert.equal(prefs[key + ":estimates"], undefined);
  const [event] = JSON.parse(prefs[key + ":1"]).value;
  assert.equal(event.run.automatic, true);
  assert.deepEqual(event.run.printerEstimate.materials, [
    { id: 1, grams: 12.34 }, { id: 2, grams: 4.56 }, { id: 3, grams: 4.67 },
    { id: 4, grams: 1.45, support: { profileId: "GFS02", material: "PLA-S", color: "#FFFFFF" } },
  ]);
  const original = JSON.parse(row.model).project.plates[0];
  assert.equal(original.grams, null);
  assert.equal(original.materials.length, 3);
  await page.reload();
  await openLibrary();
  await card.click();
  await checkRepeat();
  assert.deepEqual(errors, []);
});

test("undoing an automatic link keeps the run available for manual review after reload", async t => {
  const { page, errors, openLibrary, row, key, run } = await reviewLibrary(t, "automatic");
  const linked = page.getByTestId("auto-linked-print");
  const review = page.getByTestId("review-print");
  const stats = page.getByTestId("project-stats");
  const saved = page.getByText("Saved automatically", { exact: true });
  await page.getByTestId("project-card").click();
  await linked.waitFor();
  assert.match(await linked.innerText(), /Linked automatically/);
  assert.match(await stats.innerText(), /1\/1/);
  assert.equal(await review.count(), 0);
  await linked.getByRole("button", { name: /^Review print · / }).click();
  await page.getByRole("dialog", { name: "Review print" }).getByRole("button", { name: "Undo link" }).click();
  await saved.waitFor();
  assert.match(await stats.innerText(), /0\/1/);
  await page.reload();
  await openLibrary();
  await page.getByTestId("project-card").click();
  await review.waitFor();
  assert.match(await review.innerText(), /Name, plate and G-code estimate match/);
  assert.equal(await linked.count(), 0);
  assert.match(await stats.innerText(), /0\/1/);
  await review.getByRole("button", { name: "Link as completed" }).click();
  await saved.waitFor();
  assert.equal(await linked.count(), 0);
  assert.match(await stats.innerText(), /1\/1/);
  const events = JSON.parse(JSON.parse(row.preferences)[key + ":1"]).value;
  assert.equal(events.length, 1);
  assert.equal(events[0].run.id, run.id);
  assert.notEqual(events[0].run.automatic, true);
  assert.deepEqual(errors, []);
});

test("a narrow project view can reject an automatic print without losing its usage or counting it twice", async t => {
  const { page, errors, openLibrary } = await reviewLibrary(t, "automatic");
  const linked = page.getByTestId("auto-linked-print");
  const timeline = page.getByTestId("project-timeline");
  const stats = page.getByTestId("project-stats");
  const saved = page.getByText("Saved automatically", { exact: true });
  await page.getByTestId("project-card").click();
  await page.setViewportSize({ width: 320, height: 700 });
  const trigger = linked.getByRole("button", { name: /^Review print · / });
  const dialog = page.getByRole("dialog", { name: "Review print" });
  await trigger.waitFor();
  assert.equal(await linked.getByRole("button").count(), 1);
  assert.doesNotMatch(await timeline.innerText(), /Misprint|Undo/);
  await trigger.press("Enter");
  await dialog.getByRole("group", { name: "Misprint" }).waitFor();
  assert.ok(await linked.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  assert.match(await stats.innerText(), /1\/1/);
  await trigger.click();
  await dialog.getByRole("button", { name: "Wrong color" }).click();
  await saved.waitFor();
  assert.match(await stats.innerText(), /0\/1/);
  await page.setViewportSize({ width: 1302, height: 840 });
  await page.reload();
  await openLibrary();
  await page.getByTestId("project-card").click();
  await timeline.getByText(/Misprint · Wrong color/).waitFor();
  assert.equal(await linked.count(), 0);
  assert.match(await stats.innerText(), /0\/1/);
  assert.match(await stats.innerText(), /28\.71/);
  await timeline.getByRole("button", { name: /^Review print · / }).click();
  await dialog.getByRole("button", { name: "Count as completed" }).click();
  await saved.waitFor();
  assert.match(await stats.innerText(), /1\/1/);
  assert.equal(await timeline.getByRole("listitem").count(), 1);
  assert.deepEqual(errors, []);
});

test("only the matching G-code revision tracks the live job and offers review after IDLE", async t => {
  const { page, id, peerId, row, published, finish, errors } = await reviewLibrary(t, "live");
  const card = (digest: string) => page.getByTestId("project-card").and(page.locator('[data-project-link="' + digest + ':0"]'));
  await card(id).getByTestId("round-live").waitFor();
  assert.match(await card(id).getByTestId("round-live").innerText(), /Skriver ut brett 1/);
  assert.equal(await card(peerId).getByTestId("round-live").count(), 0);
  assert.deepEqual(published.at(-1)?.map(item => item.plate), [1]);
  await finish();
  await card(id).getByText("Vurder utskrift", { exact: true }).waitFor();
  assert.equal(await card(peerId).getByText("Vurder utskrift", { exact: true }).count(), 0);
  assert.equal(await page.getByTestId("round-live").count(), 0);
  await card(id).click();
  await page.getByTestId("review-print").waitFor();
  assert.equal(await page.getByTestId("estimate-conflict").count(), 0);
  assert.equal(row.revision, 2);
  assert.deepEqual(errors, []);
});

test("restore offers only the newer print when automatic history already contains the older one", async t => {
  const { page, key, row, run, errors } = await reviewLibrary(t, "archived");
  await page.getByRole("button", { name: /^Arkivert/ }).click();
  await page.getByTestId("project-card").click();
  await page.getByTestId("manage-project").click();
  await page.getByRole("button", { name: "Gjenopprett", exact: true }).click();
  const action = page.getByTestId("restored-prints").getByRole("button", { name: "Vurder utskrift" });
  await action.first().waitFor();
  assert.equal(await action.count(), 1);
  assert.equal(JSON.parse(row.preferences)[key + ":1"], undefined);
  await action.click();
  const review = page.getByTestId("review-print");
  assert.match(await review.innerText(), /28,71/);
  await review.getByRole("button", { name: "Koble til som fullført" }).click();
  await page.getByText("Lagret automatisk", { exact: true }).waitFor();
  const events = JSON.parse(JSON.parse(row.preferences)[key + ":1"]).value;
  assert.equal(events.length, 1);
  assert.equal(events[0].run.id, run.id);
  assert.deepEqual(errors, []);
});

test("a changed G-code estimate requires an explicit decision and survives a project reload", async t => {
  const { page, errors, row, key, estimate, older, printer, openLibrary } = await reviewLibrary(t, "difference");
  await page.getByTestId("project-card").click();
  const card = page.getByTestId("estimate-conflict").first();
  const stats = page.getByTestId("project-stats");
  const saved = page.getByText("Lagret automatisk", { exact: true });
  const action = (name: string) => card.getByRole("button", { name, exact: true });
  assert.match(await card.innerText(), /Ulike filamentanslag · Byggeplate 1 · Roll clip/);
  assert.match(await card.innerText(), /Brutus/);
  assert.deepEqual(await card.locator("dd").allTextContents(), ["21,57 g", "32,2 g"]);
  assert.equal(await page.getByTestId("review-print").count(), 0);
  assert.equal(await action("Koble til som fullført").count(), 0);
  await action("Vurder utskrift").click();
  assert.match(await card.innerText(), /Paper_Roll clip\.gcode\.3mf/);
  await page.setViewportSize({ width: 320, height: 700 });
  assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await action("Avbryt").click();
  assert.equal(row.revision, 1);
  await action("Ignorer").click();
  await saved.waitFor();
  const olderWarnings = page.locator("summary").filter({ hasText: "Ulike filamentanslag" });
  await olderWarnings.waitFor();
  assert.equal(await card.isVisible(), false);
  await olderWarnings.click();
  assert.match(await card.innerText(), /49,55/);
  await page.getByRole("button", { name: "Angre", exact: true }).click();
  await saved.waitFor();
  assert.match(await card.innerText(), /32,2/);
  await action("Ignorer").click();
  await saved.waitFor();
  assert.equal(JSON.parse(row.preferences)[key + ":1"], undefined);
  await page.reload();
  await openLibrary();
  await page.getByTestId("project-card").click();
  await olderWarnings.click();
  assert.match(await card.innerText(), /49,55/);
  assert.match(await stats.innerText(), /0\/1/);
  await action("Vurder utskrift").click();
  await action("Koble til som fullført").click();
  await saved.waitFor();
  assert.equal(await card.count(), 0);
  assert.match(await stats.innerText(), /1\/1/);
  const prefs = JSON.parse(row.preferences);
  assert.equal(prefs[key + ":estimates"], estimate);
  const events = JSON.parse(prefs[key + ":1"]).value;
  assert.equal(events.length, 1);
  assert.equal(events[0].run.id, older.id);
  assert.equal(events[0].run.grams, older.grams);
  assert.equal(events[0].run.printerId, printer.printer.id);
  assert.deepEqual(errors, []);
});

test("a failed project library keeps its message while it retries and then opens", async t => {
  const { page, errors, address, fixture } = await projectsPage(t);
  page.setDefaultTimeout(8000);
  let available = false;
  const answer = Promise.withResolvers<void>();
  await installTauriFixtureBridge(page, fixture, [], async (data, command, payload) => {
    if (command === "get_project_capture") return false;
    if (command === "project_library_exchange") {
      if (!available) throw new Error("[test] library unavailable");
      await answer.promise;
      return { rows: [], more: false, revisions: {}, original: null, trash_supported: true };
    }
    return resolveUiBrowserPerformanceInvoke(data, command, payload);
  });
  await page.goto(`http://127.0.0.1:${address.port}/?bfm_locale=en`);
  await page.getByRole("navigation").first().getByRole("button", { name: "Projects", exact: true }).click();
  const failure = page.locator(".projects-page").getByRole("alert").filter({ hasText: "Could not open the project library." });
  const retry = failure.getByRole("button", { name: "Refresh", exact: true });
  await retry.waitFor();
  await retry.click();
  await page.waitForFunction(() => !document.querySelector('.projects-page [aria-busy="true"]'));
  assert.equal(await retry.isEnabled(), true, "a second failure can be retried again");
  available = true;
  await retry.click();
  await failure.locator('[aria-busy="true"]').waitFor();
  assert.equal(await retry.isDisabled(), true);
  answer.resolve();
  await page.getByRole("button", { name: "All · 0", exact: true }).waitFor();
  assert.equal(await failure.count(), 0);
  assert.deepEqual(errors, []);
});
