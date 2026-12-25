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

async function reviewLibrary(t: TestContext, scenario: "live" | "archived" | "difference" | "automatic" | "disabled" | "shared") {
  const { page, errors, address, fixture } = await projectsPage(t);
  const printer = fixture.printerRows[0];
  fixture.printerRows = [{ ...printer, printer: { ...printer.printer, name: "Brutus", model: "Bambu Lab P1S" } }];
  const id = "d".repeat(64);
  const peerId = "e".repeat(64);
  const key = "plates:" + id;
  const now = Date.now();
  const archived = scenario === "archived";
  const automatic = scenario === "automatic" || scenario === "disabled";
  const shared = scenario === "shared";
  const slot = printer.slots[0];
  if (shared) Object.assign(slot, {
    live_loaded: true, live_mqtt_connected: true, live_printer_last_seen_at: new Date(now).toISOString(),
    live_matched_inventory_mode: "exact_rfid", live_match_status: "clear_match",
    live_matched_inventory_spool_id: slot.spool_id, live_color_hex: slot.spool_hex_color, live_filament_type: "PLA",
  });
  const materials = automatic || shared ? [{ id: 1, color: shared ? slot.spool_hex_color : "#224477", material: "PLA", grams: 21.57 }] : [];
  const plate = { index: 1, name: "Roll clip", grams: null, seconds: null, exportKey: id, materials };
  const plates = shared ? [plate, ...[2, 3].map(index => ({ ...plate, index, name: "Clip " + index, exportKey: String(index).repeat(64) }))] : [plate];
  const project = { digest: id, filename: "Paper.3mf", printer: "P1S", plates };
  const sliced = (grams: number) => JSON.stringify({ version: 1, value: plates.map(p => ({ ...p, grams, seconds: 600 })) });
  const estimate = sliced(21.57);
  const row = { id, model: JSON.stringify({ project, archived, saved: now - 600000 }),
    revision: 1, preferences: JSON.stringify({ [key + ":estimates"]: estimate }), album: null, has_original: false, deleted: false };
  const run = { id: "clip", name: "Paper_Roll clip", file: "Paper_Roll clip.gcode.3mf", plate: 1, success: true,
    finished: new Date(now - 10000).toISOString(), planned_grams: scenario === "difference" ? 32.2 : 21.57,
    grams: 28.71, colors: ["#224477"] };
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
  const published: { plate: number }[][] = [];
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    if (command === "get_project_capture") return false;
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
      project_runs: printing ? [] : watched ? [run] : [older, run],
      bambu_live_integrations: [{ printer_id: printer.printer.id, config: { enabled: true, tls_trust_state: "TRUSTED",
        observed_state: { online: true, mqtt_connected: true, last_seen_at: new Date().toISOString(),
          gcode_state: printing ? "RUNNING" : "IDLE", job_activity_at: activityAt,
          progress_percent: printing ? 63 : null, remaining_minutes: printing ? 7 : null, trays: [],
          subtask_name: printing ? run.name : null, job_details: printing ? { plate_index: 1, current_layer: 66,
            total_layers: 100, planned_weight_g: run.planned_grams, gcode_file: run.file } : null },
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
  if (automatic) {
    // Let the monitor see a live print before the printer returns to IDLE.
    await page.getByTestId("round-live").waitFor();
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
  return { page, errors, printer, openLibrary, finish, published, id, peerId, row, run, older, key, estimate };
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
  await linked.getByRole("button", { name: "Undo", exact: true }).click();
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
  await linked.getByRole("button", { name: "Misprint" }).click();
  assert.ok(await linked.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await linked.getByRole("button", { name: "Wrong color" }).click();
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
  await timeline.getByRole("button", { name: "Count as completed" }).click();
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
