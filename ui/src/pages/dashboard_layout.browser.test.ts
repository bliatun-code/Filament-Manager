import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Locator } from "playwright";
import { build, preview } from "vite";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";

async function bounds(locator: Locator) {
  const rect = await locator.boundingBox();
  assert.ok(rect);
  return { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height };
}

test("Dashboard lays out the printer, consumption and inventory panels and opens their workspaces", async t => {
  const work = await mkdtemp(join(tmpdir(), "dashboard-layout-"));
  t.after(() => rm(work, { force: true, recursive: true }));
  const fixture = buildUiBrowserPerformanceFixture(createVisualQaFixture({ outputPath: join(work, "qa.db") }).outputPath);
  const now = new Date();
  const monthlyUsage = [35, 20, 80].map((used_grams, index) => ({
    month: new Date(Date.UTC(now.getFullYear(), now.getMonth() - 2 + index, 1)).toISOString().slice(0, 7),
    used_grams,
  }));
  Object.assign(fixture.localDashboard.overview, {
    consumption_12m_available: true, total_consumption_12m: 135, consumption_12m: monthlyUsage,
  });
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const config = { root, build: { outDir: join(work, "dist") }, logLevel: "error" as const };
  await build(config);
  const server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const screenshotDirectory = process.env.FILAMENT_MANAGER_DASHBOARD_LAYOUT_SCREENSHOTS;
  if (screenshotDirectory) await mkdir(screenshotDirectory, { recursive: true });

  await t.test("follow-up filters orders and loads shortages only on demand", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 850 }, colorScheme: "dark" });
    page.setDefaultTimeout(6000);
    try {
      const calls: { command: string }[] = [];
      const product = { material: "PLA", filament_name: "Matte", color_name: "Ocean", hex_color: "#1765CB", vendor: "Bambu Lab" };
      const orders = ["Lagoon", "Sand", "Mint", "Ivory"].map((color_name, i) => ({
        ...product, color_name, id: String(i), status: "ON_ORDER", quantity: 2, updated_at: new Date().toISOString(),
      }));
      await installTauriFixtureBridge(page, fixture, calls, (data, command, payload) => {
        if (command === "list_wishlist_items") return orders;
        if (command === "get_purchase_queue_page") return { matched: 0, offset: 0, rows: [] };
        if (command === "get_stock_card_page") return { cards: [], visible: 0, revisions: [1, 1] };
        const result = resolveUiBrowserPerformanceInvoke(data, command, payload);
        if (command === "statistics_period_report") return {
          ...result, filament_consumption: [{ ...product, ownership_type: "OWNED", used_grams: 540, jobs: 1 }],
        };
        return result;
      });
      await page.goto(server.resolvedUrls!.local[0] + "?bfm_locale=nb");
      const panel = page.getByTestId("dashboard-action-required");
      const filters = panel.getByRole("group").first();
      await filters.waitFor();
      if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "nb-1200.png") });
      assert.equal(calls.some(call => call.command === "statistics_period_report"), false);
      await filters.getByRole("button", { name: /Bestilt.*4$/ }).last().click();
      assert.equal(await panel.locator('[data-action-kind="ON_ORDER"]').count(), 3);
      await panel.locator("button[aria-expanded=false]").click();
      assert.equal(await panel.locator('[data-action-kind="ON_ORDER"]').count(), 4);
      await filters.getByRole("button", { name: "Innkjøpsassistent" }).click();
      const plan = panel.locator(".restock-plan");
      await plan.locator('button[aria-pressed=true]').waitFor();
      assert.match(await plan.innerText(), /Ocean/);
      assert.equal(calls.some(call => call.command === "ensure_dashboard_purchase"), false);
      for (const width of [1200, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
        if (screenshotDirectory) await panel.screenshot({ path: join(screenshotDirectory, `plan-${width}.png`) });
      }
      await filters.getByRole("button").first().click();
      assert.equal(await plan.count(), 0);
    } finally { await page.close(); }
  });

  await t.test("quick actions route through inventory and leave open dialogs and local shortcuts alone", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, colorScheme: "dark" });
    page.setDefaultTimeout(6000);
    try {
      await installTauriFixtureBridge(page, fixture, []);
      await page.goto(server.resolvedUrls!.local[0] + "?bfm_locale=nb");
      const trigger = page.locator(".quick-trigger");
      const menu = page.getByRole("dialog", { name: "Hurtighandlinger" });
      const query = menu.getByRole("combobox");
      await page.locator(".fm-control-room").waitFor();
      await trigger.click();
      await query.waitFor();
      await page.keyboard.press("ArrowDown");
      assert.match(await menu.getByRole("row", {selected:true}).innerText(), /Lav beholdning/);
      await page.keyboard.press("Shift+Enter");
      assert.equal(await menu.getByRole("row", { selected: true }).locator(".quick-star").getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Escape");
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
      await page.keyboard.press("Control+Shift+k");
      assert.match(await menu.getByRole("row", { selected: true }).innerText(), /Lav beholdning/);
      await query.fill("utlån");
      await page.keyboard.press("Enter");
      await page.locator('#inventory-loans-tab[aria-pressed="true"]').waitFor();
      await page.keyboard.press("Meta+Shift+k");
      await menu.getByRole("img", { name: "Nylig brukt" }).waitFor();
      await query.fill("Marine Blue");
      await page.keyboard.press("Enter");
      const stock = page.locator(".inventory-stock-search");
      await stock.waitFor();
      assert.equal(await stock.inputValue(), "Marine Blue");
      assert.doesNotMatch(await page.evaluate(() => localStorage.getItem("filament-manager:quick-actions") ?? ""), /Marine Blue/);
      await page.keyboard.press("Control+k");
      assert.ok(await stock.evaluate(el => el === document.activeElement));
      await page.keyboard.press("Control+Shift+k");
      await query.fill("legg til");
      await page.keyboard.press("Enter");
      await page.getByRole("dialog", {name:"Legg til filament"}).waitFor();
      await page.keyboard.press("Control+Shift+k");
      assert.equal(await menu.count(), 0);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({state:"hidden"});
      for (const [label, tab] of [["Lokasjoner", "locations"], ["Bestilt", "purchases"], ["Lager", "stock"]]) {
        await trigger.click();
        await menu.getByRole("button", { name: label, exact: true }).click();
        await page.locator(`#inventory-${tab}-tab[aria-pressed="true"]`).waitFor();
      }
      for (const width of [1200, 390, 320]) {
        await page.setViewportSize({width, height:720});
        await trigger.click();
        await query.waitFor();
        await menu.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)); });
        assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth));
        if (screenshotDirectory) await page.screenshot({path:join(screenshotDirectory, `quick-${width}.png`)});
        await page.keyboard.press("Escape");
      }
    } finally { await page.close(); }
  });

  await t.test("quick search opens a roll only in the matching library generation", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 760 }, colorScheme: "dark" });
    page.setDefaultTimeout(6000);
    try {
      let generation = 1;
      await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
        if (command === "get_library_sync_page_status") {
          return { ...resolveUiBrowserPerformanceInvoke(data, command, payload), target_generation: generation };
        }
        if (command === "get_stock_card_page" && payload.query.search === "Blue") {
          const cards = data.spoolRows.filter(row => row.master.color_name?.includes("Blue"))
            .map(row => ({ count: 1, remaining: row.spool.remaining_g, rows: [row] }));
          return { cards, visible: cards.length, groups: cards.length, total: data.spoolRows.length, borrowed: 0, revisions: [1, 1] };
        }
        return resolveUiBrowserPerformanceInvoke(data, command, payload);
      });
      await page.goto(server.resolvedUrls!.local[0] + "?bfm_locale=nb");
      await page.locator(".quick-trigger").waitFor();
      const trigger = page.locator(".quick-trigger");
      const menu = page.locator(".quick-dialog");
      const roll = menu.locator('[data-section="roll"] .quick-run').first();
      await trigger.click();
      await menu.getByRole("combobox").fill("Blue");
      assert.match(await roll.innerText(), /Blue[\s\S]*\d\s*g/);
      if (screenshotDirectory) await page.screenshot({path:join(screenshotDirectory, "quick-rolls.png")});
      generation++;
      await roll.click();
      await page.locator(".inventory-product-card").first().waitFor();
      assert.equal(await page.getByRole("dialog").count(), 0);
      await trigger.click();
      await menu.getByRole("button", { name: "Utlån", exact: true }).click();
      await page.locator('#inventory-loans-tab[aria-pressed="true"]').waitFor();
      await trigger.click();
      await menu.getByRole("combobox").fill("Blue");
      await roll.waitFor();
      assert.equal(await menu.locator('[data-section="roll"]').count(), 4);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await menu.waitFor({state:"hidden"});
      assert.match(await page.getByRole("dialog").innerText(), /Blue/);
    } finally { await page.close(); }
  });

  await t.test("narrow Norwegian navigation keeps whole labels and pairs inventory views", async () => {
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, locale: "nb-NO" });
    try {
      await installTauriFixtureBridge(page, fixture, []);
      await page.goto(server.resolvedUrls!.local[0] + "?bfm_locale=nb");
      await page.getByRole("navigation").getByRole("button", { name: "Lager", exact: true }).click();
      await page.locator(".inventory-product-card").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const labels = await page.locator(".app-nav-button span").evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().height <= parseFloat(getComputedStyle(node).lineHeight) + 1),
      );
      assert.deepEqual(labels, [true, true, true, true, true, true]);
      const rows = await page.locator(".inventory-workspace-tab").evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().top),
      );
      assert.equal(rows.length, 4);
      assert.ok(rows[0] === rows[1] && rows[2] === rows[3] && rows[0] < rows[2]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok((await bounds(page.locator(".inventory-product-card").first())).bottom <= 720);
      const card = page.locator(".inventory-product-card").first();
      await card.locator(".inventory-product-menu summary").click();
      const history = card.getByRole("button", {name:/Bruk og historikk/}).first();
      await history.waitFor();
      const reference = (await history.getAttribute("aria-label"))!.split(" · ").at(-1)!;
      await history.click();
      await page.locator("#inventory-detail-activity[open]").waitFor({ timeout: 6000 });
      assert.ok((await page.locator(".inventory-balanced-dialog .app-modal-header").innerText()).includes(reference));
      await page.keyboard.press("Escape");
      await card.locator(".inventory-roll-row").first().click();
      await page.locator("#inventory-detail-activity").waitFor({state:"attached"});
      assert.equal(await page.locator("#inventory-detail-activity[open]").count(), 0);
    } finally {
      await page.close();
    }
  });

  for (const width of [1200, 390]) {
    await t.test(`${width} px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 720 }, locale: "nb-NO", colorScheme: "dark" });
      try {
        await installTauriFixtureBridge(page, fixture, []);
        await page.goto(server.resolvedUrls!.local[0] + "?bfm_locale=nb");
        await page.getByRole("article").first().waitFor();
        const printer = page.getByTestId("dashboard-balanced-primary");
        const printerHeading = printer.getByRole("heading", { name: "Printere", exact: true });
        const openPrinters = printer.getByRole("button", { name: /^Åpne printere/ });
        const printerCard = printer.locator(".fm-control-room");
        const chart = page.getByTestId("dashboard-consumption-panel");
        const stock = page.getByRole("region", { name: "Lav beholdning" });
        const activity = page.getByRole("region", { name: "Nylig aktivitet" });
        const loans = activity.getByRole("button", { name: /^Utlån/ });
        const panels = [
          printer, chart, stock, activity, activity.locator(".surface-card"),
          activity.getByRole("heading", { name: "Nylig aktivitet" }), loans,
        ];
        await Promise.all(panels.map(panel => panel.waitFor()));
        await page.evaluate(() => document.fonts.ready);
        const [control, graph, low, recent, card, heading, action] = await Promise.all(panels.map(bounds));
        assert.ok(Math.abs(graph.left - control.left) <= 2 && Math.abs(graph.right - control.right) <= 2, "chart spans the control room width");
        assert.ok(graph.top >= control.bottom && graph.top - control.bottom < 50, "chart follows the printer directly");
        assert.ok(low.top >= graph.bottom && recent.top >= graph.bottom, `both cards follow chart bottom ${graph.bottom}; got stock ${low.top} and activity ${recent.top}`);
        if (width === 1200) {
          assert.ok(low.right <= recent.left && Math.abs(low.top - recent.top) <= 2, "stock and activity share a row");
        } else {
          assert.ok(recent.top >= low.bottom && Math.abs(low.left - recent.left) <= 2, "activity stacks below stock");
        }
        assert.ok(heading.bottom <= card.top && action.bottom <= card.top, "activity header and loan action appear above the card");
        const [title, openAction, printerBox] = await Promise.all([printerHeading, openPrinters, printerCard].map(bounds));
        assert.ok(title.bottom <= printerBox.top && openAction.bottom <= printerBox.top, "printer heading and action are outside and above the card");
        assert.ok(Math.abs(title.left - printerBox.left) <= 2 && Math.abs(openAction.right - printerBox.right) <= 2,
          "printer heading and action align with opposite edges of the card");
        assert.ok(Math.abs((title.top + title.bottom) - (openAction.top + openAction.bottom)) <= 4, "printer heading and action share a row");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, `dashboard-${width}.png`), fullPage: true });
        const bars = chart.getByRole("listitem");
        assert.equal(await bars.count(), 12);
        await bars.last().press("ArrowLeft");
        assert.ok(await bars.nth(10).evaluate(node => node === document.activeElement));
        await chart.getByText("20 g", { exact: true }).waitFor();
        await page.keyboard.press("Home");
        assert.ok(await bars.first().evaluate(node => node === document.activeElement));
        await page.keyboard.press("End");
        assert.ok(await bars.last().evaluate(node => node === document.activeElement));
        await openPrinters.click();
        await page.getByRole("heading", { name: "Printere", exact: true, level: 1 }).waitFor();
        const nav = page.getByRole("navigation");
        assert.equal(await nav.getByRole("button", { name: "Printere", exact: true }).getAttribute("aria-current"), "page");
        await nav.getByRole("button", { name: "Oversikt", exact: true }).click();
        await loans.click();
        await page.locator('#inventory-loans-tab[aria-pressed="true"]').waitFor();
        await page.locator("#inventory-loans-panel").waitFor();

        for (const name of ["Oversikt", "Lager", "Printere", "Prosjekter", "Statistikk", "Innstillinger"]) {
          const tab = nav.getByRole("button", { name, exact: true });
          await tab.click();
          const heading = page.getByRole("heading", { name, level: 1, exact: true });
          await heading.waitFor({ state: "attached" });
          assert.equal(await tab.getAttribute("aria-current"), "page");
          if (name === "Statistikk") {
            await page.locator("#statistics-view-consumption").waitFor();
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "statistics fits the viewport");
            if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, `statistics-${width}.png`), fullPage: true });
          }
          assert.ok(await nav.locator(".app-nav-list").evaluate(list => list.scrollWidth <= list.clientWidth + 1),
            "all six destinations fit without horizontal scrolling");
          const clipped = await heading.evaluate(node => {
            const box = node.closest(".sr-only")?.getBoundingClientRect();
            return !!box && box.height <= 1 && box.width <= 1;
          });
          assert.ok(clipped, `${name} keeps its accessible title outside the visual layout`);
        }
      } finally { await page.close(); }
    });
  }

  await t.test("model and camera fit a four-slot printer at compact and tall desktop heights", async () => {
    const live = structuredClone(fixture);
    const { printer_id, config } = live.printerSettings.bambu_live_integrations[0];
    Object.assign(config, { tls_trust_state: "TRUSTED", media_available: true });
    Object.assign(config.observed_state, {
      last_seen_at: now.toISOString(), job_activity_at: now.toISOString(), subtask_name: "QA Benchy",
      job_details: { current_layer: 36, total_layers: 65, gcode_file: "QA Benchy.gcode", plate_index: 1, planned_weight_g: 8.22 },
    });
    const printer = live.printerRows.find(row => row.printer.id === printer_id)!;
    const fourth = printer.slots.find(slot => slot.slot_index === 4)!;
    Object.assign(fourth, { spool_id: "sample-fourth-roll", spool_material: "PLA", spool_color_name: "Beige", spool_hex_color: "#dfc7aa" });
    const page = await browser.newPage({ locale: "nb-NO", colorScheme: "dark" });
    try {
      await installTauriFixtureBridge(page, live, [], (data, command, payload) => {
        if (command !== "get_printer_media") return resolveUiBrowserPerformanceInvoke(data, command, payload);
        return { status: "ready", label: payload.kind === "plate" ? "QA Benchy" : "QA camera", captured_at: now.toISOString(),
          data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1S8AAAAASUVORK5CYII=" };
      });
      await page.goto(server.resolvedUrls!.local[0] + "?bfm_locale=nb");
      const media = page.locator(".fm-monitor");
      const card = page.locator(".fm-control-room");
      const slots = card.locator(".fm-filament-slots li");
      // A tall, narrower desktop also exercises 16:9 before either height cap is reached.
      for (const [width, height, expectedStage] of [[390, 720, 180], [1024, 720, 180], [1100, 1000, "16:9"], [1200, 720, 192], [1440, 850, 304]] as const) {
        await page.setViewportSize({ width, height });
        for (const [button, image] of [["Modell", "QA Benchy"], ["Kamera", "QA camera"]]) {
          await media.getByRole("button", { name: button, exact: true }).click();
          await media.getByRole("img", { name: image, exact: true }).waitFor();
          await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
          const stage = await bounds(media.locator(".fm-monitor-stage"));
          const context = `${button} at ${width}×${height}`;
          const expectedHeight = expectedStage === "16:9" ? (stage.right - stage.left) * 9 / 16 : expectedStage;
          assert.ok(Math.abs(stage.bottom - stage.top - expectedHeight) <= 1, context + " media height");
          assert.equal(await slots.count(), 4, context + " loaded AMS slots");
          if (width === 390 || width === 1200) {
            const enlarge = media.locator(".fm-enlarge");
            await enlarge.click();
            const viewer = page.getByRole("dialog", { name: button, exact: true });
            await viewer.getByRole("img", { name: image, exact: true }).waitFor();
            assert.ok(await viewer.evaluate(el => el.scrollWidth <= el.clientWidth + 1), context + " viewer fits");
            await page.keyboard.press("Escape");
            await viewer.waitFor({ state: "hidden" });
            assert.ok(await enlarge.evaluate(el => el === document.activeElement));
          }
          if (width >= 1024) {
            assert.ok((await bounds(card)).bottom <= height, context + " complete printer card fits");
            for (const slot of await slots.all()) assert.ok((await bounds(slot)).bottom <= height, context + " visible AMS slot");
          }
        }
      }
    } finally { await page.close(); }
  });
});
