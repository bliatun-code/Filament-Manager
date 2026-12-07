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
        await openPrinters.click();
        await page.getByRole("heading", { name: "Printere", exact: true, level: 1 }).waitFor();
        const nav = page.getByRole("navigation");
        assert.equal(await nav.getByRole("button", { name: "Printere", exact: true }).getAttribute("aria-current"), "page");
        await nav.getByRole("button", { name: "Oversikt", exact: true }).click();
        await loans.click();
        await page.locator('#inventory-loans-tab[aria-pressed="true"]').waitFor();
        await page.locator("#inventory-loans-panel").waitFor();

        for (const name of ["Oversikt", "Lager", "Printere", "Statistikk", "Innstillinger"]) {
          const tab = nav.getByRole("button", { name, exact: true });
          await tab.click();
          const heading = page.getByRole("heading", { name, level: 1, exact: true });
          await heading.waitFor({ state: "attached" });
          assert.equal(await tab.getAttribute("aria-current"), "page");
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
          if (width >= 1024) {
            assert.ok((await bounds(card)).bottom <= height, context + " complete printer card fits");
            for (const slot of await slots.all()) assert.ok((await bounds(slot)).bottom <= height, context + " visible AMS slot");
          }
        }
      }
    } finally { await page.close(); }
  });
});
