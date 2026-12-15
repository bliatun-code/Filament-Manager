import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";

test("project navigation keeps a short library readable and calendar browsing read-only", async t => {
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
  const attempts: string[] = [];
  const saved = Date.UTC(2026, 2, 29, 12);
  const rows = ["Blue clips", "Holder for the middle shelf", "Spacers"].map((name, i) => {
    const id = String(i + 1).repeat(64);
    const project = {
      digest: id, filename: name + ".3mf", printer: "Bambu Lab P1S",
      plates: [{ index: 1, grams: 20, seconds: 900, parts: 1, materials: [{ id: 1, material: "PLA", color: "#224477", grams: 20 }] }],
    };
    const log = [{ stage: "completed", at: saved, copy: true, defect: null }];
    return { id, revision: i + 1, model: JSON.stringify({ project, saved, archived: false }),
      preferences: JSON.stringify({ ["plates:" + id + ":1"]: JSON.stringify({ version: 1, value: log }) }),
      album: null, has_original: false, deleted: false };
  });
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    if (command === "get_project_capture") return false;
    if (command === "project_library_exchange") {
      const { request } = payload as { request: { op: string; after: number } };
      if (request.op !== "changes") attempts.push(request.op);
      return { rows: rows.filter(row => row.revision > request.after), trash_supported: true, more: false, revisions: {}, original: null };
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
