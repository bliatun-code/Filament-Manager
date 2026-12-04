import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import tailwindcss from "@tailwindcss/vite";

async function buildHarness() {
  const requireFromUi = createRequire(new URL("../../package.json", import.meta.url));
  const [{ build }, { default: react }] = await Promise.all([
    import(pathToFileURL(requireFromUi.resolve("vite")).href),
    import(pathToFileURL(requireFromUi.resolve("@vitejs/plugin-react")).href),
  ]);
  const entry = fileURLToPath(new URL("./__dashboard_printer_overview_lifecycle__.jsx", import.meta.url));
  const file = (relative: string) => JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)));
  const source = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { DashboardPrinterOverview } from ${file("./dashboard_printer_overview.tsx")};
    import { PrinterOverviewCardHeader } from ${file("./printer_overview_card_header.tsx")};
    import ${file("../index.css")};
    import { I18nContext } from ${file("../lib/i18n.ts")};
    import { formatMessage } from ${file("../../../src-tauri/companion_browser/message_format.js")};
    const i18n={locale:"en",setLocale:()=>{},t:(_key,fallback="",params={})=>formatMessage(fallback,params,"en")};
    const root=createRoot(document.getElementById("root"));
    const printer={printer:{id:"printer",name:"Atlas",model:"Bambu Lab P1S"},usage:{},slots:[]};
    const config={enabled:true,tls_trust_state:"TRUSTED",observed_state:{online:true,mqtt_connected:true,last_seen_at:new Date().toISOString(),gcode_state:"RUNNING",progress_percent:64,job_details:{gcode_file:"fixture.gcode",plate_index:1,current_layer:32,total_layers:50},trays:[]}};
    const calls=[];
    function render(overrides={}) {
      flushSync(()=>root.render(<I18nContext.Provider value={i18n}><DashboardPrinterOverview
        printers={[printer]} bambuLiveIntegrations={{printer:config}} resolvedTheme="light"
        onOpenPrinters={()=>calls.push("printers")} onOpenBambuLiveSettings={id=>calls.push(id)} {...overrides}/></I18nContext.Provider>));
    }
    window.cardsUI={render,calls:()=>calls,unmount:()=>flushSync(()=>root.unmount()),
      narrowJob:(header,name)=>{
        const live={...config,observed_state:{...config.observed_state,subtask_name:"Support bracket",job_details:{gcode_file:name,plate_index:2,current_layer:32,total_layers:50}}};
        if (!header) return render({bambuLiveIntegrations:{printer:live}});
        flushSync(()=>root.render(<I18nContext.Provider value={i18n}><div className="printers-balanced-page"><article className="printer-balanced-card">
          <PrinterOverviewCardHeader printer={printer} hasMultiMaterial={false} liveConnectionIndicator={null} liveConfig={live} resolvedTheme="light"/>
        </article></div></I18nContext.Provider>));
      },
      hidden:value=>Object.defineProperty(document,"hidden",{configurable:true,value}),
      visibility:()=>document.dispatchEvent(new Event("visibilitychange")),
      untrusted:()=>render({bambuLiveIntegrations:{printer:{...config,tls_trust_state:"CHANGED"}}})};
    render();
  `;
  const result = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, logLevel: "error",
    plugins: [{ name: "dashboard-printer-lifecycle", enforce: "pre", resolveId: (id: string) => id === entry ? entry : null, load: (id: string) => id === entry ? source : null }, tailwindcss(), react()],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, formats: ["iife"], name: "DashboardPrinterLifecycle" } },
  });
  const output = (Array.isArray(result) ? result : [result]).flatMap((result) => result.output);
  const script = output.find((file) => file.type === "chunk" && file.isEntry)?.code;
  assert.ok(script);
  const css = output.filter((file) => file.type === "asset" && file.fileName.endsWith(".css")).map((file) => file.source).join("\n");
  return `<html><head><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
}

test("dashboard live cards expire without data reloads and retain their navigation actions", async (context) => {
  const html = await buildHarness();
  const browser = await chromium.launch({ headless: true });
  try {
    await context.test("long print filenames wrap on both printer surfaces at mobile width", async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      try {
        const name = "bracket_".repeat(24) + ".gcode";
        await page.setContent(html);
        for (const header of [false, true]) {
          await page.evaluate(`cardsUI.narrowJob(${header},${JSON.stringify(name)})`);
          await page.getByText(name, { exact: true }).waitFor();
          await page.getByText("32 / 50", { exact: true }).waitFor();
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        }
      } finally { await page.close(); }
    });
    await context.test("visible observations expire through the local clock", async () => {
      const page = await browser.newPage();
      try {
        await page.clock.install({ time: new Date("2026-10-17T12:00:00Z") });
        await page.clock.pauseAt(new Date("2026-10-17T12:00:01Z"));
        await page.setContent(html);
        await page.getByRole("progressbar").waitFor({ state: "attached" });
        await page.getByText("fixture.gcode", { exact: true }).waitFor();
        await page.clock.runFor(330_000);
        await page.getByText("Live data is out of date", { exact: true }).waitFor();
        assert.equal(await page.getByRole("progressbar").count(), 0);
        assert.equal(await page.getByText("fixture.gcode", { exact: true }).count(), 0);
        await page.getByRole("button", { name: "Open printers" }).click();
        assert.deepEqual(await page.evaluate("cardsUI.calls()"), ["printers"]);
      } finally { await page.close(); }
    });
    await context.test("live client cards show Host progress, expire, and clear on cached fallback", async () => {
      const page = await browser.newPage();
      try {
        await page.clock.install({ time: new Date("2026-10-17T12:00:00Z") });
        await page.clock.pauseAt(new Date("2026-10-17T12:00:01Z"));
        await page.setContent(html);
        await page.evaluate("cardsUI.render({syncSource:'client-live'})");
        await page.getByRole("progressbar").waitFor({ state: "attached" });
        await page.getByText("Printing", { exact: true }).waitFor();
        await page.clock.runFor(330_000);
        await page.getByText("Live data is out of date", { exact: true }).waitFor();
        assert.equal(await page.getByRole("progressbar").count(), 0);
        await page.evaluate("cardsUI.render({syncSource:'client-cached'})");
        await page.getByText("Saved printer setup", { exact: true }).waitFor();
        assert.equal(await page.getByRole("progressbar").count(), 0);
        await page.evaluate("cardsUI.render({syncSource:'client-live',bambuLiveIntegrations:{}})");
        await page.getByText("Live status unavailable", { exact: true }).waitFor();
        assert.equal(await page.getByRole("progressbar").count(), 0);
      } finally { await page.close(); }
    });
    await context.test("hidden cards refresh freshness on visibility and trust actions target the actual printer", async () => {
      const page = await browser.newPage();
      try {
        await page.clock.install({ time: new Date("2026-10-17T12:00:00Z") });
        await page.clock.pauseAt(new Date("2026-10-17T12:00:01Z"));
        await page.setContent(html);
        await page.getByRole("progressbar").waitFor({ state: "attached" });
        await page.evaluate("cardsUI.hidden(true)");
        await page.clock.runFor(330_000);
        assert.equal(await page.getByRole("progressbar").count(), 1);
        await page.evaluate("cardsUI.hidden(false);cardsUI.visibility()");
        await page.getByText("Live data is out of date", { exact: true }).waitFor();
        await page.evaluate("cardsUI.untrusted()");
        await page.getByRole("button", { name: "Review live connection", exact: true }).click();
        assert.deepEqual(await page.evaluate("cardsUI.calls()"), ["printer"]);
        await page.evaluate("cardsUI.unmount()");
        await page.clock.runFor(60_000);
        assert.equal(await page.locator("#root").innerHTML(), "");
      } finally { await page.close(); }
    });
  } finally { await browser.close(); }
});
