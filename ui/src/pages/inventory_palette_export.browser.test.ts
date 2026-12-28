import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build } from "vite";

test("Inventory exports all on-hand colors once and discards reads from a previous library generation", async context => {
  const bundle = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false, logLevel: "error",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: { write: false, lib: { entry: fileURLToPath(new URL("../../test-fixtures/inventory_palette_export.tsx", import.meta.url)),
      formats: ["iife"], name: "Palette" } },
  });
  const chunk = (Array.isArray(bundle) ? bundle : [bundle]).flatMap(result => result.output)
    .find(output => output.type === "chunk" && output.isEntry);
  assert.ok(chunk?.type === "chunk");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    const makeRow = (vendor: string, color_name: string, hex_color: string) => ({
      spool: { id: color_name, status: "ASSIGNED" },
      master: { vendor, material: "PLA", filament_name: "PLA", color_name, hex_color },
    });
    const rows = [makeRow("eSUN", "Copper", "#972B13"), makeRow("Polymaker", "Sky", "#447ACC")];
    const requests: { base_url: string; expected_library_id: string; target_generation: number }[] = [];
    const writes: unknown[] = [];
    let activeGeneration = 1;
    let verifyCount = 0;
    let read = Promise.withResolvers<typeof rows>();
    await page.exposeFunction("paletteInvoke", async (cmd: string, args: { input?: typeof requests[number]; palettes?: unknown }) => {
      switch (cmd) {
        case "fetch_library_sync_spool_snapshot":
          assert.ok(args.input);
          requests.push(args.input);
          return { rows: await read.promise, captured_at: "now" };
        case "get_library_sync_page_status":
          verifyCount++;
          return { mode: "CLIENT", host_base_url: "http://host", library_id: "library", target_generation: activeGeneration };
        case "export_inventory_color_palettes":
          writes.push(args.palettes);
          return "/exports/brand-palettes";
        default: throw new Error("Unexpected command: " + cmd);
      }
    });
    await page.setContent('<div id="root"></div>');
    await page.evaluate("window.__TAURI__ = {invoke: window.paletteInvoke}");
    await page.addScriptTag({ content: chunk.code });
    await page.evaluate("Palette.mount(1)");
    await page.getByRole("searchbox").fill("Copper");
    const menu = page.getByRole("button", { name: "More", exact: true });
    const button = page.getByRole("menuitem", { name: "Export color palette to Bambu Studio" });
    const exportPalettes = async () => {
      await menu.click();
      await button.click();
    };
    await menu.click();
    await button.evaluate(element => {
      (element as HTMLButtonElement).click();
      (element as HTMLButtonElement).click();
    });
    await context.waitFor(() => assert.equal(requests.length, 1));
    assert.equal(await button.count(), 0, "choosing an action closes the menu");
    assert.equal(await menu.evaluate(element => element === document.activeElement), true);
    await menu.click();
    assert.equal(await button.isDisabled(), true);
    await page.keyboard.press("Escape");
    assert.equal(await button.count(), 0);
    read.resolve(rows);
    await page.waitForFunction(() => document.querySelector("output")?.textContent?.includes("/exports/brand-palettes"));
    assert.deepEqual(writes, [[
      { brand: "eSUN", colors: [{ name: "PLA · Copper", hex: "#972B13" }] },
      { brand: "Polymaker", colors: [{ name: "PLA · Sky", hex: "#447ACC" }] },
    ]]);
    assert.deepEqual(requests, [{ base_url: "http://host", expected_library_id: "library", target_generation: 1 }]);

    read = Promise.withResolvers<typeof rows>();
    await exportPalettes();
    read.resolve([]);
    await page.waitForFunction(() => document.querySelector("output")?.textContent?.includes("No spools"));
    assert.equal(writes.length, 1);

    // The owning UI can change before the backend has observed the change. Late results
    // must not open the native export or clear a newer request's busy state or feedback.
    const oldRead = read = Promise.withResolvers<typeof rows>();
    await exportPalettes();
    await context.waitFor(() => assert.equal(requests.length, 3));
    await page.evaluate("Palette.mount(2)");
    read = Promise.withResolvers<typeof rows>();
    await exportPalettes();
    await context.waitFor(() => assert.equal(requests.at(-1)?.target_generation, 2));
    oldRead.resolve(rows);
    await context.waitFor(() => assert.equal(verifyCount, 3));
    activeGeneration = 2;
    read.resolve([]);
    await page.waitForFunction(() => document.querySelector("output")?.textContent?.includes("No spools"));
    await menu.click();
    assert.equal(await button.isEnabled(), true);
    assert.equal(writes.length, 1);
  } finally {
    await browser.close();
  }
});
