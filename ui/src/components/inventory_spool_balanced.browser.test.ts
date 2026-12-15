import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import AxeBuilder from "@axe-core/playwright";

async function checkDialogAccessibility(page: Page, frame: string) {
  const a11y = await new AxeBuilder({ page }).include(".inventory-balanced-dialog").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  assert.deepEqual(a11y.violations.map(v => ({ frame, id: v.id, nodes: v.nodes.map(n => n.target) })), []);
}

test("balanced roll dialog preserves weight, properties, labels and guarded actions without filament tint", { timeout: 120_000 }, async () => {
  const built = await build({ root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false, logLevel: "error", define: { "process.env.NODE_ENV": JSON.stringify("production") }, plugins: [tailwindcss(), react()], build: { write: false, minify: false, cssCodeSplit: false, lib: { entry: fileURLToPath(new URL("../../test-fixtures/inventory_spool_balanced_browser_entry.tsx", import.meta.url)), formats: ["iife"], name: "BalancedSpoolPreview" } } });
  const output = (Array.isArray(built) ? built : [built]).flatMap(r => r.output);
  const script = output.find(o => o.type === "chunk" && o.isEntry); assert.ok(script?.type === "chunk");
  const css = output.filter(o => o.type === "asset" && o.fileName.endsWith(".css")).map(o => o.source).join("\n");
  const out = resolve("release-artifacts/visual-qa/inventory-spool-balanced"); await mkdir(out, { recursive: true });
  const browser = await chromium.launch({ args: ["--disable-gpu"] });
  try {
    for (const locale of ["nb", "en", "de"]) for (const width of [1440, 390]) for (const theme of ["dark", "light"]) {
      const context = await browser.newContext({ viewport: { width, height: 1100 } }); const page = await context.newPage(); page.setDefaultTimeout(10_000);
      const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
      try {
        await page.route("http://spool-preview.local/**", r => r.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
        await page.goto("http://spool-preview.local/"); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: script.code });
        // Hold the first frame in both themes so axe catches transient contrast loss even on fast machines.
        const pauseEntry = locale === "nb" && width === 1440
          ? await page.addStyleTag({ content: ".inventory-balanced-dialog { animation-play-state: paused !important; }" })
          : null;
        await page.evaluate(async args => { await (window as unknown as { BalancedSpoolPreview: { mountBalancedSpoolPreview: (locale: string, theme: string) => Promise<void> } }).BalancedSpoolPreview.mountBalancedSpoolPreview(args.locale, args.theme); }, { locale, theme });
        const dialog = page.locator(".inventory-balanced-dialog"); try { await dialog.waitFor(); } catch (error) { throw new Error(JSON.stringify({errors,body:await page.locator("body").innerText()}),{cause:error}); }
        if (pauseEntry) {
          await checkDialogAccessibility(page, `${theme} opening`);
          await pauseEntry.evaluate(style => style.remove());
        }
        await dialog.evaluate(async el => { await Promise.allSettled(el.getAnimations().map(animation => animation.finished)); });
        assert.equal(await dialog.locator("details[open]").count(), 0);
        assert.equal(await dialog.locator(".inventory-balanced-weight-summary strong").innerText(), "520 g");
        assert.equal(await dialog.locator(".inventory-detail-roll").count(), 1);
        assert.equal(await dialog.locator(".inventory-detail-gauge .inventory-remaining-fill").evaluate(node => (node as HTMLElement).style.width), "52%");
        const backgrounds = await dialog.locator(".inventory-balanced-section").evaluateAll(nodes => nodes.map(n => getComputedStyle(n).backgroundImage)); assert.ok(backgrounds.every(b => b === "none"));
        await checkDialogAccessibility(page, `${locale} ${width} ${theme} settled`);
        const geometry = await dialog.evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth, buttons: [...el.querySelectorAll("button")].filter(b => b.clientWidth > 0 && b.scrollWidth > b.clientWidth + 2).map(b => b.textContent) })); assert.ok(geometry.scroll <= geometry.width + 2, JSON.stringify(geometry)); assert.deepEqual(geometry.buttons, []);
        await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
        await page.screenshot({ path: resolve(out, `${locale}-${width}-${theme}.png`), fullPage: true });
        if (locale === "nb" && theme === "dark") {
          await dialog.getByRole("button", { name: "Bruk og historikk" }).click();
          const chart = dialog.locator("#inventory-detail-activity [role=slider]");
          await chart.waitFor();
          await chart.press("End");
          assert.equal(await dialog.evaluate(el => el.scrollTop), 0);
          assert.ok(await dialog.evaluate(el => {
            const footer = el.querySelector(".app-modal-footer-surface")!.getBoundingClientRect();
            return Math.abs(el.getBoundingClientRect().bottom - footer.bottom) < 3;
          }));
          assert.ok(await chart.evaluate(el => el.closest("#inventory-detail-activity")!.querySelector("dl")!.getBoundingClientRect().bottom <=
            document.querySelector(".app-modal-footer-surface")!.getBoundingClientRect().top));
          await page.screenshot({path:resolve(out, `nb-chart-${width}.png`)});
          const accessibility = await new AxeBuilder({ page }).include("#inventory-detail-activity").analyze();
          assert.deepEqual(accessibility.violations.map(v => v.id), []);
        }
        if (locale === "en" && width === 1440 && theme === "dark") {
          const weight = dialog.getByRole("spinbutton", { name: "Measured total weight (g)", exact: true });
          const update = dialog.getByRole("button", { name: "Update weight", exact: true });
          await weight.fill(""); assert.equal(await update.isDisabled(), true); await weight.fill("770");
          const tare = dialog.getByRole("spinbutton", { name: "Empty spool weight (g)", exact: true }); await tare.fill("300"); assert.equal(await update.isDisabled(), true);
          await dialog.getByRole("button", { name: "Save roll changes", exact: true }).click();
          await page.waitForFunction(() => document.querySelector<HTMLInputElement>(".inventory-balanced-weight-input input[type=number]")?.value === "820");
          await weight.fill("800");
          await update.click();
          await page.waitForFunction(() => document.querySelector(".inventory-balanced-weight-summary strong")?.textContent === "500 g");
          assert.equal(await dialog.locator(".inventory-detail-gauge .inventory-remaining-fill").evaluate(node => (node as HTMLElement).style.width), "50%");
          await page.evaluate(() => (window as unknown as { setFilamentBusy: (busy: boolean) => void }).setFilamentBusy(true)); await page.waitForFunction(() => document.querySelector(".inventory-balanced-weight-input")?.hasAttribute("disabled")); assert.equal(await update.isDisabled(), true);
          await page.evaluate(() => (window as unknown as { setFilamentBusy: (busy: boolean) => void }).setFilamentBusy(false));
          // Label builder must open from the toolbar while the inline QR disclosure stays closed.
          await dialog.getByRole("button", { name: "Print label", exact: true }).first().click();
          await page.getByRole("dialog").last().getByText("Create label image", { exact: true }).waitFor(); assert.equal(await page.getByRole("dialog").count(), 2);
          await page.getByRole("dialog").last().getByRole("button", { name: "Close", exact: true }).click();
          const reference = dialog.locator("details").filter({ has: page.locator("summary", { hasText: "RFID ·" }) }).first(); await reference.locator("summary").first().click(); await reference.getByRole("button", { name: "RFID", exact: true }).click();
          assert.equal(await page.evaluate(() => (window as unknown as { lastFilamentAction: string }).lastFilamentAction), "rfid");
          const catalog = dialog.locator("details").filter({ has: page.locator("summary", { hasText: "Catalog details" }) }).first(); await catalog.locator("summary").first().click(); await catalog.getByRole("button", { name: "Unlock metadata", exact: true }).click();
          await catalog.getByRole("textbox", { name: "Vendor", exact: true }).waitFor();
          const activity = dialog.locator(".inventory-balanced-activity > details");
          await dialog.getByRole("button", { name: "Usage and history" }).click();
          await page.locator("#inventory-roll-history-list").waitFor();
          const chart = activity.getByRole("slider", { name: "Roll usage chart" });
          await chart.waitFor();
          assert.match(await chart.getAttribute("aria-valuetext") ?? "", /520 g/);
          await chart.press("ArrowLeft");
          assert.match(await chart.getAttribute("aria-valuetext") ?? "", /1,000 g/);
          await chart.press("End");
          assert.equal(await chart.getAttribute("aria-valuenow"), "2");
          await chart.click({position:{x:8,y:55}});
          assert.equal(await chart.getAttribute("aria-valuenow"), "1");
          await page.screenshot({path:resolve(out,"en-chart-dark.png")});
          const danger = page.locator("#inventory-danger-zone-panel"); await danger.locator("summary").click(); await danger.getByRole("button", { name: "Mark as used up (empty)", exact: true }).click(); await page.locator("#inventory-mark-empty-confirmation").waitFor();
          assert.notEqual(await page.evaluate(() => (window as unknown as { lastFilamentAction: string }).lastFilamentAction), "empty-confirmed");
          await page.locator("#inventory-mark-empty-confirmation").getByRole("button", { name: "Cancel", exact: true }).click();
          await dialog.getByRole("combobox", { name: "Ownership type", exact: true }).selectOption("BORROWED_IN");
          const owner = dialog.getByRole("textbox", { name: "Owner name (required)", exact: true }); await owner.fill("QA Owner");
          await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
          await page.getByRole("button", { name: "Keep editing", exact: true }).click(); assert.equal(await owner.inputValue(), "QA Owner");
          await dialog.locator(".inventory-balanced-purchase-more > summary").click();
          const expandedA11y = await new AxeBuilder({page}).include(".inventory-balanced-dialog").withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
          assert.deepEqual(expandedA11y.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[]);
          await dialog.locator("[data-inventory-detail-scroll]").evaluate(el=>{el.scrollTop=0;});
          await page.screenshot({path:resolve(out,"en-expanded-1440-dark.png"),fullPage:true});
        }
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
    for (const scenario of ["offline", "loaned", "loading", "empty"]) {
      const context = await browser.newContext({ viewport: { width: 390, height: 1000 } }); const page = await context.newPage();
      try {
        await page.route("http://spool-preview.local/**", r => r.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
        await page.goto(`http://spool-preview.local/?${scenario}=1`); await page.addStyleTag({content:css}); await page.addScriptTag({content:script.code});
        await page.evaluate(async () => { await (window as unknown as { BalancedSpoolPreview: { mountBalancedSpoolPreview: (locale: string, theme: string) => Promise<void> } }).BalancedSpoolPreview.mountBalancedSpoolPreview("en", "dark"); });
        const dialog = page.locator(".inventory-balanced-dialog"); await dialog.waitFor();
        if (scenario !== "loaned") {
          const activity = dialog.locator(".inventory-balanced-activity");
          await activity.locator("summary").click();
          if (scenario === "offline") {
            await activity.getByRole("button", { name: "Refresh" }).click();
            assert.equal(await page.evaluate(() => Reflect.get(window, "lastFilamentAction")), "refresh");
            assert.equal(await activity.getByText(/The request could not be completed/).count(), 1);
          } else if (scenario === "loading") {
            await activity.getByRole("status").filter({hasText:/Loading history/}).waitFor();
          } else {
            await activity.getByText(/No weight samples/).waitFor();
            await activity.getByText(/No history events/).waitFor();
          }
          if (scenario !== "empty") assert.doesNotMatch(await activity.innerText(), /No history|No weight samples|0 events/);
          await activity.evaluate(node => node.scrollIntoView({block: "center"}));
          assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
          await activity.screenshot({path:resolve(out,`en-${scenario}-activity.png`)});
          if (scenario !== "offline") continue;
          await activity.locator("summary").click();
          await dialog.locator("[data-inventory-detail-scroll]").evaluate(node => { node.scrollTop = 0; });
        }
        assert.equal(await dialog.getByRole("button",{name:"Update weight",exact:true}).isDisabled(),true);
        assert.equal(await dialog.getByRole("combobox",{name:"Ownership type",exact:true}).isDisabled(),true);
        if (scenario === "offline") assert.equal(await dialog.getByRole("button",{name:"Print label",exact:true}).first().isDisabled(),true);
        await page.screenshot({path:resolve(out,`en-${scenario}-390.png`),fullPage:true});
      } finally {await context.close();}
    }
  } finally { await browser.close(); }
});
