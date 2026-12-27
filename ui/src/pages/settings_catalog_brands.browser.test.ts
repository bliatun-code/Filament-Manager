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

const output = resolve("release-artifacts/visual-qa/settings-catalog-brands");
type Call = { command: string; payload: Record<string, unknown> };
type TestWindow = {
  brandCalls: Call[];
  answerBrand: (index: number, value: unknown, failed?: boolean) => void;
  lastCatalogAction?: string;
  CatalogSettingsPreview: { mountCatalogSettingsPreview: (locale: string, theme: string) => Promise<void> };
};

// Text, because the test runner adds helpers to functions that the page lacks.
const fakeTauri = `
  const answers = [];
  window.brandCalls = [];
  window.answerBrand = (index, value, failed) => answers[index][failed ? "reject" : "resolve"](value);
  window.__TAURI__ = { invoke: (command, payload) => {
    if (!command.includes("catalog_brand")) return Promise.resolve(null);
    window.brandCalls.push({ command, payload });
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

function brand(overrides: Record<string, unknown> = {}) {
  return {
    slug: "spectrum", name: "Spectrum", version: "7", new_count: 3, existing_count: 2, left_out_count: 1,
    catalog_limit: 5000, exceeds_catalog_limit: false,
    series: [
      { material: "PETG", filament_name: "Spectrum PETG Matt", colors: [
        { color_name: "Traffic White", hex_color: "#F1F0EA", default_weight: 1000 },
        { color_name: "Sunrise with a very long color name that must wrap", hex_color: "gradient(#FF0000,#FFD000)", default_weight: 250 },
      ] },
      { material: "PLA", filament_name: "Spectrum PLA Premium", colors: [
        { color_name: "Unknown", hex_color: null, default_weight: 1000 },
      ] },
    ],
    ...overrides,
  };
}

test("a brand is chosen, reviewed and added from catalog settings", { timeout: 180_000 }, async context => {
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
  const calls = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).brandCalls);
  const answer = async (page: Page, index: number, value: unknown, failed = false) => {
    await page.waitForFunction(count => (window as unknown as TestWindow).brandCalls.length > count, index);
    await page.evaluate(args => (window as unknown as TestWindow).answerBrand(args.index, args.value, args.failed),
      { index, value, failed });
  };
  const appError = (code: string) => JSON.stringify({ code, safe_detail: null, diagnostic_id: null });
  const panel = (page: Page) => page.locator(".settings-catalog-brands");
  const open = async (page: Page) => {
    await page.locator(".settings-catalog-sections button").nth(2).click();
    await answer(page, 0, [{ slug: "spectrum", name: "Spectrum" }, { slug: "sunlu", name: "SUNLU" }]);
    await panel(page).locator("select:enabled").waitFor();
  };

  try {
    await context.test("the preview is added once and the choice is reset", () => withPage({}, async page => {
      assert.deepEqual(await calls(page), [], "nothing is fetched before the section is opened");
      await open(page);
      const select = panel(page).getByLabel("Brand", { exact: true });
      await select.selectOption("spectrum");
      await answer(page, 1, brand());
      await panel(page).getByText("3 new colors", { exact: true }).waitFor();
      await panel(page).getByText("2 already in the catalog", { exact: true }).waitFor();
      await panel(page).getByText("1 color is not included because it is discontinued or not sold in 1.75 mm.").waitFor();
      await panel(page).getByText("250 g", { exact: true }).waitFor();
      assert.equal(await panel(page).getByText("1,000 g", { exact: true }).count(), 0);
      const add = panel(page).getByRole("button", { name: "Add 3 colors", exact: true });
      await add.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
      await answer(page, 2, { slug: "spectrum", name: "Spectrum", added_count: 3 });
      await panel(page).getByRole("status").getByText("3 colors from Spectrum were added to the catalog.").waitFor();
      assert.deepEqual((await calls(page)).slice(1), [
        { command: "preview_catalog_brand", payload: { slug: "spectrum" } },
        { command: "add_catalog_brand", payload: { slug: "spectrum", version: "7" } },
      ]);
      assert.equal(await page.evaluate(() => (window as unknown as TestWindow).lastCatalogAction), "brands-changed");
      assert.equal(await select.inputValue(), "");
      assert.equal(await select.evaluate(element => element === document.activeElement), true);
      assert.equal(await panel(page).getByRole("heading", { name: "Spectrum", exact: true }).count(), 0);
    }));

    await context.test("an uncertain answer from the Host is explained and not sent again", () =>
      withPage({ query: "client=1" }, async page => {
        await open(page);
        const select = panel(page).getByLabel("Brand", { exact: true });
        await select.selectOption("spectrum");
        await answer(page, 1, brand());
        await panel(page).getByRole("button", { name: "Add 3 colors", exact: true }).click();
        await answer(page, 2, appError("catalog.brands.unconfirmed"), true);
        await panel(page).getByRole("alert").getByText(/did not confirm/).waitFor();
        assert.equal(await panel(page).getByRole("button", { name: /^Add / }).count(), 0);
        const target = { base_url: "http://host.local", expected_library_id: "library-a", expected_target_generation: 3 };
        assert.deepEqual(await calls(page), [
          { command: "list_library_sync_host_catalog_brands", payload: { target } },
          { command: "preview_library_sync_host_catalog_brand", payload: { slug: "spectrum", target } },
          { command: "add_library_sync_host_catalog_brand", payload: { slug: "spectrum", version: "7", target } },
        ]);
        // The same brand can be chosen again and shows what is still missing.
        await select.selectOption("spectrum");
        await answer(page, 3, brand({ new_count: 0, existing_count: 5, left_out_count: 0, series: [] }));
        await panel(page).getByText("Your catalog already has all the colors from this brand.").waitFor();
        assert.equal(await panel(page).getByRole("alert").count(), 0);
      }));

    await context.test("only the latest choice is shown", () => withPage({}, async page => {
      await open(page);
      const select = panel(page).getByLabel("Brand", { exact: true });
      await select.selectOption("spectrum");
      await select.selectOption("sunlu");
      await select.selectOption("spectrum");
      await answer(page, 3, brand());
      await panel(page).getByRole("heading", { name: "Spectrum", exact: true }).waitFor();
      await answer(page, 2, brand({ slug: "sunlu", name: "SUNLU" }));
      await answer(page, 1, appError("catalog.brands.unavailable"), true);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await select.inputValue(), "spectrum");
      assert.equal(await panel(page).getByRole("alert").count(), 0);
      assert.equal(await panel(page).getByRole("heading", { name: "SUNLU", exact: true }).count(), 0);
      await panel(page).getByRole("button", { name: "Add 3 colors", exact: true }).waitFor();
    }));

    await context.test("a brand without colors or without room cannot be added", () => withPage({}, async page => {
      await open(page);
      const select = panel(page).getByLabel("Brand", { exact: true });
      await select.selectOption("spectrum");
      await answer(page, 1, brand({ new_count: 0, existing_count: 0, left_out_count: 0, series: [] }));
      await panel(page).getByText("The filament database has no colors for this brand yet.").waitFor();
      assert.equal(await panel(page).getByRole("button", { name: /^Add / }).count(), 0);
      await select.selectOption("sunlu");
      await answer(page, 2, brand({ slug: "sunlu", name: "SUNLU", exceeds_catalog_limit: true }));
      await panel(page).getByText(/can hold 5,000 filaments/).waitFor();
      assert.equal(await panel(page).getByRole("button", { name: "Add 3 colors", exact: true }).isDisabled(), true);
    }));

    await context.test("a brand list that failed can be fetched again", () => withPage({}, async page => {
      await page.locator(".settings-catalog-sections button").nth(2).click();
      await answer(page, 0, appError("catalog.brands.unavailable"), true);
      await panel(page).getByRole("alert").getByText(/could not be reached/).waitFor();
      await panel(page).getByRole("button", { name: "Refresh", exact: true }).click();
      await answer(page, 1, [{ slug: "spectrum", name: "Spectrum" }]);
      await panel(page).locator("select:enabled").waitFor();
      assert.equal(await panel(page).getByRole("alert").count(), 0);
    }));

    for (const locale of ["nb", "en", "de"]) for (const width of [1200, 390]) for (const theme of ["dark", "light"]) {
      await context.test(`fits and is accessible: ${locale} ${width} ${theme}`, () => withPage({ locale, width, theme }, async page => {
        await open(page);
        await panel(page).locator("select").selectOption("spectrum");
        await answer(page, 1, brand());
        await panel(page).getByRole("heading", { name: "Spectrum", exact: true }).waitFor();
        const geometry = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          clipped: [...document.querySelectorAll(".settings-catalog-brands *, .settings-catalog-sections button")]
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
