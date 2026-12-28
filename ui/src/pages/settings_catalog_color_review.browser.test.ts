import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright";
import { build } from "vite";

const output = resolve("release-artifacts/visual-qa/settings-catalog-color-review");
type Call = { command: string; payload?: Record<string, unknown> };
type TestWindow = {
  colorCalls: Call[];
  answerColors: (index: number, value: unknown, failed?: boolean) => void;
  lastCatalogAction?: string;
  CatalogSettingsPreview: { mountCatalogSettingsPreview: (locale: string, theme: string) => Promise<void> };
};

// Text, because the test runner adds helpers to functions that the page lacks.
const fakeTauri = `
  const answers = [];
  window.colorCalls = [];
  window.answerColors = (index, value, failed) => answers[index][failed ? "reject" : "resolve"](value);
  window.__TAURI__ = { invoke: (command, payload) => {
    if (!command.includes("edited_catalog_colors")) return Promise.resolve(null);
    window.colorCalls.push(payload ? { command, payload } : { command });
    return new Promise((resolve, reject) => answers.push({ resolve, reject }));
  } };
`;

async function buildFixture() {
  const built = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false, logLevel: "error",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, plugins: [tailwindcss(), react()],
    build: {
      write: false, minify: false, cssCodeSplit: false,
      lib: {
        entry: fileURLToPath(new URL("../../test-fixtures/settings_catalog_balanced_browser_entry.tsx", import.meta.url)),
        formats: ["iife"], name: "CatalogSettingsPreview",
      },
    },
  });
  const files = (Array.isArray(built) ? built : [built]).flatMap(result => "output" in result ? result.output : []);
  const script = files.find(file => file.type === "chunk" && file.isEntry);
  assert.ok(script?.type === "chunk");
  const css = files.flatMap(file => file.type === "asset" && file.fileName.endsWith(".css") ? [String(file.source)] : []).join("\n");
  return { css, script: script.code };
}

const saved_at = "2026-08-27 22:28:39";
const old = {
  vendor: "eSUN", hex_color: "#F97316", product_url: "https://old.example/products/a-rather-long-product-page-address",
  default_weight: 750, is_discontinued: false,
};
const base = { material: "PLA", filament_name: "PLA+", saved_at, current: old };
const rows = [
  { ...base, master_id: "color", color_name: "Orange A", released: { ...old, hex_color: "#FF6A13", product_url: "https://new.example" } },
  { ...base, master_id: "weight", color_name: "Orange with a very long color name that must wrap", released: { ...old, default_weight: 1000, is_discontinued: true } },
  { ...base, master_id: "removed", color_name: "Orange C", released: null },
  { ...base, master_id: "later", color_name: "Orange D", released: old },
];

test("earlier suggested colors are reviewed and released from catalog settings", { timeout: 180_000 }, async context => {
  const fixture = await buildFixture();
  await mkdir(output, { recursive: true });
  const browser: Browser = await chromium.launch({ args: ["--disable-gpu"] });

  async function withPage(
    options: { query?: string; width?: number; locale?: string; theme?: string },
    run: (page: Page) => Promise<void>,
  ) {
    const { query = "", width = 1200, locale = "en", theme = "dark" } = options;
    const browserContext = await browser.newContext({ viewport: { width, height: 1100 } });
    const page = await browserContext.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.addInitScript({ content: fakeTauri });
      await page.route("http://settings-preview.local/**", route =>
        route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
      await page.goto(`http://settings-preview.local/?${query}`);
      await page.addStyleTag({ content: fixture.css });
      await page.addScriptTag({ content: fixture.script });
      await page.evaluate(args => (window as unknown as TestWindow).CatalogSettingsPreview
        .mountCatalogSettingsPreview(args.locale, args.theme), { locale, theme });
      await page.locator(".settings-catalog-sections button").first().waitFor();
      await run(page);
      assert.deepEqual(errors, []);
    } finally {
      await browserContext.close();
    }
  }
  const calls = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).colorCalls);
  const answer = async (page: Page, index: number, value: unknown, failed = false) => {
    await page.waitForFunction(count => (window as unknown as TestWindow).colorCalls.length > count, index);
    await page.evaluate(args => (window as unknown as TestWindow).answerColors(args.index, args.value, args.failed),
      { index, value, failed });
  };
  const appError = (code: string) => JSON.stringify({ code, safe_detail: null, diagnostic_id: null });
  const panel = (page: Page) => page.locator(".settings-catalog-color-review");
  const openSection = (page: Page) => page.locator(".settings-catalog-sections button").nth(1).click();
  const list = (listed: unknown[], released_times: string[] = []) => ({ rows: listed, released_times });
  const openReview = async (page: Page) => {
    await openSection(page);
    await answer(page, 0, list(rows));
    await panel(page).locator("button[aria-expanded=false]").click();
  };
  const settle = (page: Page) => page.evaluate(() =>
    new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

  try {
    await context.test("only the chosen rows are released, once", () => withPage({}, async page => {
      assert.deepEqual(await calls(page), [], "nothing is fetched before the section is opened");
      await openReview(page);
      const item = (name: string) => panel(page).getByRole("listitem").filter({ hasText: name });
      await item("Orange A").getByText("New color", { exact: true }).waitFor();
      await item("Orange A").getByText("New product page", { exact: true }).waitFor();
      await item("very long").getByText("Weight: 750 g → 1,000 g", { exact: true }).waitFor();
      await item("very long").getByText("Discontinued", { exact: true }).waitFor();
      await item("Orange C").getByText("Will be removed from the catalog", { exact: true }).waitFor();
      await item("Orange D").getByText("No change until the next eSUN catalog update", { exact: true }).waitFor();

      const release = panel(page).getByRole("button", { name: /^Allow updates for/ });
      assert.equal(await panel(page).locator("input:checked").count(), 0, "nothing is chosen for the user");
      assert.equal(await release.isDisabled(), true);
      const all = panel(page).getByLabel("Select all", { exact: true });
      await all.check();
      assert.equal(await release.textContent(), "Allow updates for 4 filaments");
      await item("very long").getByRole("checkbox").uncheck();
      assert.equal(await all.evaluate((input: HTMLInputElement) => input.indeterminate), true);
      await release.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
      await answer(page, 1, { released_count: 2, skipped_count: 1 });
      await answer(page, 2, list([rows[1]], [saved_at]));

      const status = panel(page).getByRole("status");
      await status.getByText("The catalog can update 2 filaments again.").waitFor();
      await status.getByText(/^1 filament had changed since/).waitFor();
      await item("Orange A").waitFor({ state: "detached" });
      await item("very long").getByRole("checkbox").waitFor();
      assert.equal(await panel(page).getByRole("listitem").count(), 1, "the row that is left can still be chosen");
      assert.deepEqual(await calls(page), [
        { command: "list_edited_catalog_colors" },
        { command: "release_edited_catalog_colors", payload: { rows: [
          { master_id: "removed", saved_at }, { master_id: "color", saved_at }, { master_id: "later", saved_at },
        ] } },
        { command: "list_edited_catalog_colors" },
      ]);
      assert.equal(await page.evaluate(() => (window as unknown as TestWindow).lastCatalogAction), "colors-changed");
      assert.equal(await panel(page).evaluate(element => element === document.activeElement), true);
      assert.equal(await panel(page).locator("input:checked").count(), 0);
    }));

    await context.test("nothing is shown without rows to review", () => withPage({}, async page => {
      await openSection(page);
      await answer(page, 0, list([{ ...rows[0], current: { ...old, hex_color: "#010203" } }, rows[1]]));
      await settle(page);
      assert.equal(await panel(page).count(), 0);
    }));

    await context.test("an uncertain answer from the Host is explained and not sent again", () =>
      withPage({ query: "client=1" }, async page => {
        await openReview(page);
        await panel(page).getByLabel("Select all", { exact: true }).check();
        await panel(page).getByRole("button", { name: "Allow updates for 4 filaments", exact: true }).click();
        await answer(page, 1, appError("catalog.update.unconfirmed"), true);
        await panel(page).getByRole("alert").getByText(/did not confirm/).waitFor();
        assert.equal(await panel(page).getByRole("listitem").count(), 0);
        const target = { base_url: "http://host.local", expected_library_id: "library-a", expected_target_generation: 3 };
        const made = await calls(page);
        assert.deepEqual(made.map(call => call.command), [
          "list_library_sync_host_edited_catalog_colors", "release_library_sync_host_edited_catalog_colors",
        ]);
        assert.deepEqual(made.map(call => call.payload?.target), [target, target]);
        await panel(page).getByRole("button", { name: "Refresh", exact: true }).click();
        await answer(page, 2, list([]));
        await panel(page).waitFor({ state: "detached" });
      }));

    await context.test("an older Host is asked to update", () => withPage({ query: "client=1" }, async page => {
      await openSection(page);
      await answer(page, 0, appError("catalog.swatches.host_unsupported"), true);
      await panel(page).getByRole("alert").getByText(/^Update Filament Manager on the Host to review/).waitFor();
      assert.equal(await panel(page).getByRole("checkbox").count(), 0);
    }));

    for (const locale of ["nb", "en", "de"]) for (const width of [1200, 390]) for (const theme of ["dark", "light"]) {
      await context.test(`fits and is accessible: ${locale} ${width} ${theme}`, () => withPage({ locale, width, theme }, async page => {
        await openReview(page);
        await panel(page).getByRole("checkbox").first().check();
        const geometry = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          clipped: [...document.querySelectorAll(".settings-catalog-color-review *")]
            .filter(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 2)
            .map(element => element.textContent),
        }));
        assert.ok(geometry.scroll <= width + 2, JSON.stringify(geometry));
        assert.deepEqual(geometry.clipped, []);
        const accessibility = await new AxeBuilder({ page }).include(".settings-balanced-layout")
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        assert.deepEqual(accessibility.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(node => node.target) })), []);
        await page.screenshot({ path: resolve(output, `${locale}-${width}-${theme}.png`), fullPage: true });
      }));
    }
  } finally {
    await browser.close();
  }
});
