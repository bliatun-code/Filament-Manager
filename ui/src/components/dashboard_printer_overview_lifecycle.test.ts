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
    import { I18nContext, lookup } from ${file("../lib/i18n.ts")};
    import { nbDictionary } from ${file("../lib/i18n_locales/locales/nb.ts")};
    import { formatMessage } from ${file("../../../src-tauri/companion_browser/message_format.js")};
    const i18n={locale:"en",setLocale:()=>{},t:(_key,fallback="",params={})=>formatMessage(fallback,params,"en")};
    const nb={...i18n,locale:"nb",t:(key,fallback="",params={})=>formatMessage(lookup(nbDictionary,key)??fallback,params,"nb")};
    const root=createRoot(document.getElementById("root"));
    const printer={printer:{id:"printer",name:"Atlas",model:"Bambu Lab P1S"},usage:{},slots:[]};
    const config={enabled:true,tls_trust_state:"TRUSTED",observed_state:{online:true,mqtt_connected:true,last_seen_at:new Date().toISOString(),gcode_state:"RUNNING",progress_percent:64,job_details:{gcode_file:"fixture.gcode",plate_index:1,current_layer:32,total_layers:50},trays:[]}};
    const calls=[];
    function render(overrides={}, translations=i18n) {
      flushSync(()=>root.render(<I18nContext.Provider value={translations}><DashboardPrinterOverview
        printers={[printer]} bambuLiveIntegrations={{printer:config}} resolvedTheme="light"
        onOpenBambuLiveSettings={id=>calls.push(id)} {...overrides}/></I18nContext.Provider>));
    }
    const target={mode:"STANDALONE",library_id:"library-a",host_base_url:null,target_generation:1};
    const cameraCalls=[];
    const frames = [];
    let pendingPlate;
    let deferPlate = false;
    const unavailable = {status:"unavailable",data_url:null,label:null,captured_at:null};
    const image = label => ({status:"ready",data_url:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1S8AAAAASUVORK5CYII=",label,captured_at:"2026-12-06T12:05:12Z"});
    window.__TAURI__={invoke:async (command, options)=>{
      if (command !== "get_printer_media") throw Error("Unexpected command");
      cameraCalls.push(options);
      if (options.kind==="plate") return deferPlate ? new Promise(resolve=>{pendingPlate=resolve}) : unavailable;
      return new Promise(resolve=>{frames.push(resolve)});
    }};
    window.cardsUI={render,room:(overrides={})=>render({
      printers:[printer,{...printer,printer:{...printer.printer,id:"manual",name:"Nova",model:"Prusa MK4"}}],
      libraryTarget:target,bambuLiveIntegrations:{printer:{...config,media_available:true}},...overrides}),
      cameraCalls:()=>cameraCalls,
      finishFrame:(index=frames.length-1,label="Target camera frame",time)=>frames[index]({...image(label),...(time && {captured_at:time})}),
      client:(source,changes={})=>{
        const { printerId="printer", binding="bound", ...address }=changes;
        if (source==="client-offline") return flushSync(()=>root.render(<p>Offline</p>));
        const current={...printer,printer:{...printer.printer,id:printerId}};
        render({printers:[current],syncSource:source,libraryTarget:{...target, mode:"CLIENT",host_base_url:"http://host-a:4279",...address},
          bambuLiveIntegrations:source==="client-live"?{[printerId]:{...config,media_available:true,media_identity:{connection:binding}}}:{}});
      },
      history:(lastJob,syncSource)=>render({printers:[{...printer,usage:{last_job_at:lastJob}}],bambuLiveIntegrations:{},syncSource},nb),
      print:(name, details)=>{
        deferPlate=true;
        const observed={...config.observed_state,subtask_name:name,job_details:details};
        render({libraryTarget:target,bambuLiveIntegrations:{printer:{...config,media_available:true,observed_state:observed}}},nb);
      },
      hasPlateRequest:()=>Boolean(pendingPlate),
      finishPlate:(label,status="unavailable")=>{pendingPlate(label ? image(label) : {...unavailable,status});pendingPlate=undefined},
      calls:()=>calls,unmount:()=>flushSync(()=>root.unmount()),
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
    await context.test("Norwegian print history displays SQLite UTC and offset timestamps in Oslo time", async () => {
      const page = await browser.newPage({ locale:"nb-NO", timezoneId:"Europe/Oslo" });
      try {
        await page.setContent(html);
        for (const [timestamp, source] of [
          ["2026-12-07 05:06:44", "local"],
          ["2026-12-07 05:06:44", "client-cached"],
          ["2026-12-07T07:06:44+02:00", "client-live"],
        ]) {
          await page.evaluate(`cardsUI.history(${JSON.stringify(timestamp)},${JSON.stringify(source)})`);
          const time = page.getByRole("article", { name:"Atlas" }).locator("time");
          assert.equal(await time.getAttribute("datetime"), "2026-12-07T05:06:44.000Z");
          assert.match(await time.innerText(), /\b06:06\b/);
        }
      } finally { await page.close(); }
    });
    await context.test("switching from a JPEG camera to a P3C or H3C with the same ID shows only the plate", async () => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 720 } });
      page.setDefaultTimeout(6000);
      try {
        await page.setContent(html);
        await page.evaluate("cardsUI.room()");
        await page.getByRole("button", { name: "Open camera" }).click();
        await page.waitForFunction("cardsUI.cameraCalls().at(-1)?.kind === 'camera'");
        for (const model of ["P3C", "H3C"]) {
          await page.evaluate(`cardsUI.room({printers:[{printer:{id:"printer",name:"Atlas",model:"Bambu Lab ${model}"},usage:{},slots:[]}]})`);
          await page.waitForFunction("cardsUI.cameraCalls().at(-1)?.kind === 'plate'");
          await page.getByRole("region", { name: "Model image" }).waitFor();
          assert.equal(await page.getByRole("button", { name: /camera/i }).count(), 0);
          assert.equal(await page.getByLabel("Refresh interval").count(), 0);
        }
        await page.evaluate("cardsUI.finishFrame()");
        assert.equal(await page.getByAltText("Target camera frame").count(), 0);
        assert.equal(await page.evaluate("cardsUI.cameraCalls().filter(call=>call.kind==='camera').length"), 1);
      } finally { await page.close(); }
    });
    await context.test("selection survives reload per authority and only the visible selected camera requests frames", async () => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 720 } });
      try {
        await page.route("http://dashboard.test/**", route => route.fulfill({contentType: "text/html", body: html}));
        await page.goto("http://dashboard.test/");
        await page.evaluate("cardsUI.room()");
        await page.getByRole("button", {name:"Open camera"}).click();
        await page.waitForFunction("cardsUI.cameraCalls().some(call => call.kind === 'camera')");
        await page.getByRole("button", {name:/Nova/}).click();
        await page.evaluate("cardsUI.finishFrame()");
        assert.equal(await page.getByAltText("Target camera frame").count(), 0);
        assert.equal(await page.getByRole("button", {name:"Open camera"}).count(), 0);
        await page.reload();
        await page.evaluate("cardsUI.room()");
        assert.equal(await page.getByRole("article").getAttribute("aria-label"), "Nova");
        await page.evaluate("cardsUI.room({libraryTarget:{mode:'CLIENT',library_id:'library-a',host_base_url:'http://other-host:6289',target_generation:2},syncSource:'client-live'})");
        assert.equal(await page.getByRole("article").getAttribute("aria-label"), "Atlas");
        await page.getByRole("button", {name:"Open camera"}).click();
        await page.waitForFunction("cardsUI.cameraCalls().at(-1)?.kind === 'camera'");
        assert.equal(await page.evaluate("cardsUI.cameraCalls().at(-1).target.target_generation"), 2);
        await page.evaluate("cardsUI.finishFrame()");
        await page.getByAltText("Target camera frame").waitFor();
        await page.getByLabel("Refresh interval").selectOption("1000");
        await page.waitForFunction("cardsUI.cameraCalls().filter(call => call.kind === 'camera').length === 2");
        await page.evaluate("cardsUI.hidden(true);cardsUI.visibility();cardsUI.finishFrame()");
        await page.clock.install();
        await page.clock.runFor(12_000);
        assert.equal(await page.evaluate("cardsUI.cameraCalls().filter(call => call.kind === 'camera').length"), 2);
        await page.evaluate("cardsUI.hidden(false);cardsUI.visibility()");
        await page.waitForFunction("cardsUI.cameraCalls().filter(call => call.kind === 'camera').length === 3");
        await page.evaluate("cardsUI.finishFrame()");
        await page.clock.runFor(2_000);
        await page.waitForFunction("cardsUI.cameraCalls().filter(call => call.kind === 'camera').length === 4");
        await page.evaluate("cardsUI.room({syncSource:'client-cached'})");
        assert.equal(await page.locator(".fm-monitor").count(), 0);
      } finally { await page.close(); }
    });
    await context.test("a paired client resumes its 10-second camera after cache and offline without reusing frames or other targets' choices", async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(6_000);
      try {
        await page.clock.install();
        await page.setContent(html);
        const monitor = page.locator(".fm-monitor");
        const interval = monitor.getByLabel("Refresh interval");
        const camera = monitor.getByRole("button", { name:"Camera", exact:true });
        const count = () => page.evaluate<number>("cardsUI.cameraCalls().filter(c=>c.kind==='camera').length");
        const show = (source: string, target: Record<string, string | number> = {}) =>
          page.evaluate(`cardsUI.client(${JSON.stringify(source)},${JSON.stringify(target)})`);
        const waitForRequest = (n: number) => page.waitForFunction(`cardsUI.cameraCalls().filter(c=>c.kind==='camera').length===${n}`);
        const finish = (index: number, label: string, time: string) =>
          page.evaluate(`cardsUI.finishFrame(${index},${JSON.stringify(label)},${JSON.stringify(time)})`);
        const firstTime = "2026-12-06T12:00:00Z";
        const reconnectTime = "2026-12-06T12:03:00Z";
        await show("client-live");
        await camera.click();
        await waitForRequest(1);
        await interval.selectOption("10000");
        await waitForRequest(2);
        await finish(1, "Before disconnect", firstTime);
        await monitor.getByAltText("Before disconnect").waitFor();
        await page.clock.runFor(10_000);
        await waitForRequest(3);

        await show("client-cached");
        assert.equal(await monitor.count(), 0);
        await show("client-offline");
        await page.clock.runFor(25_000);
        assert.equal(await count(), 3);
        await show("client-live");
        await monitor.waitFor();
        assert.equal(await camera.getAttribute("aria-pressed"), "true");
        assert.equal(await interval.inputValue(), "10000");
        await waitForRequest(4);
        assert.equal(await monitor.locator("img").count(), 0);
        await finish(3, "After reconnect", reconnectTime);
        await monitor.getByAltText("After reconnect").waitFor();
        await finish(2, "Late old frame", firstTime);
        assert.equal(await monitor.getByAltText("Late old frame").count(), 0);
        assert.equal(await monitor.locator("time").getAttribute("datetime"), new Date(reconnectTime).toISOString());
        await page.clock.runFor(10_000);
        await waitForRequest(5);

        for (const scope of [{ printerId:"second" }, { binding:"replacement" }, { host_base_url:"http://host-b:4279" },
          { library_id:"library-b" }, { target_generation:2 }]) {
          const before = await count();
          await show("client-live", scope);
          await monitor.waitFor();
          assert.equal(await monitor.getByRole("button", {name:"Model",exact:true}).getAttribute("aria-pressed"), "true");
          assert.equal(await monitor.locator("img").count(), 0);
          await page.clock.runFor(10_000);
          assert.equal(await count(), before);
          await camera.click();
          await waitForRequest(before + 1);
          assert.equal(await interval.inputValue(), "0");
          await finish(before - 1, "Late frame for another target", firstTime);
          assert.equal(await monitor.locator("img").count(), 0);
        }
      } finally { await page.close(); }
    });
    await context.test("sparse MQTT reports retain the confirmed model; different jobs and plates replace it", async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(7_000);
      try {
        await page.clock.install();
        await page.setContent(html);
        const print = (name: string, details: Record<string, unknown>) =>
          page.evaluate(`cardsUI.print(${JSON.stringify(name)}, ${JSON.stringify(details)})`);
        const finishPlate = async (label?: string, status = "unavailable") => {
          await page.waitForFunction("cardsUI.hasPlateRequest()");
          await page.evaluate(`cardsUI.finishPlate(${JSON.stringify(label)},${JSON.stringify(status)})`);
        };
        const waiting = page.getByText("Venter på modellbildet …", {exact:true});
        const monitor = page.locator(".fm-monitor");
        const refresh = monitor.getByRole("button", {name:"Oppdater",exact:true});
        const firstFile = {gcode_file:"benchy.3mf",plate_index:1,current_layer:12,planned_weight_g:11.57};
        await print("Benchy", firstFile);
        await waiting.waitFor();
        await finishPlate();
        await refresh.waitFor();
        await page.waitForFunction("!document.querySelector('.fm-refresh').disabled");
        assert.equal(await waiting.count(), 1);
        await page.clock.runFor(5_000);
        await finishPlate("Benchy, plate 1");
        const first = monitor.getByAltText("Benchy, plate 1");
        await first.waitFor();
        const time = await monitor.locator("time").getAttribute("datetime");

        await print("Benchy", {current_layer:124});
        assert.equal(await first.count(), 1);
        if (await refresh.isEnabled()) await refresh.click();
        await finishPlate();
        await page.waitForFunction("!document.querySelector('.fm-refresh').disabled");
        assert.equal(await first.count(), 1);
        assert.equal(await monitor.locator("time").getAttribute("datetime"), time);
        assert.equal(await waiting.count(), 0);

        await print("Benchy", {...firstFile,plate_index:2});
        await waiting.waitFor();
        assert.equal(await first.count(), 0);
        await finishPlate("Benchy, plate 2");
        await monitor.getByAltText("Benchy, plate 2").waitFor();
        await print("Cube", {gcode_file:"cube.3mf",plate_index:2});
        await waiting.waitFor();
        assert.equal(await monitor.getByAltText("Benchy, plate 2").count(), 0);
        await finishPlate("Cube, plate 2");
        await monitor.getByAltText("Cube, plate 2").waitFor();

        await monitor.getByRole("button", {name:"Kamera",exact:true}).click();
        await page.waitForFunction("cardsUI.cameraCalls().at(-1)?.kind==='camera'");
        assert.equal(await monitor.getByAltText("Cube, plate 2").count(), 0);
        assert.equal(await waiting.count(), 0);
        await page.evaluate("cardsUI.finishFrame()");
        await monitor.getByAltText("Target camera frame").waitFor();
        await monitor.getByRole("button", {name:"Modell",exact:true}).click();
        assert.equal(await monitor.getByAltText("Target camera frame").count(), 0);
        await monitor.getByAltText("Cube, plate 2").waitFor();
        await finishPlate(undefined, "unsupported");
        await monitor.getByText("Utilgjengelig på denne skriveren", {exact:true}).waitFor();
        assert.equal(await monitor.locator("img").count(), 0);
        await refresh.click();
        await finishPlate(undefined, "disabled");
        await monitor.getByText("Modellbilde er ikke tilgjengelig", {exact:true}).waitFor();
        assert.equal(await waiting.count(), 0);
      } finally { await page.close(); }
    });
    await context.test("a cold model stays pending until the last of three retries is exhausted", async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(7_000);
      try {
        await page.clock.install();
        await page.setContent(html);
        await page.evaluate("cardsUI.print('Cold model',{gcode_file:'cold.3mf',plate_index:1})");
        const waiting = page.getByText("Venter på modellbildet …", {exact:true});
        const missing = page.getByText("Modellbilde er ikke tilgjengelig", {exact:true});
        await waiting.waitFor();
        for (const delay of [5_000,15_000,45_000]) {
          await page.waitForFunction("cardsUI.hasPlateRequest()");
          await page.evaluate("cardsUI.finishPlate()");
          await page.waitForFunction("!document.querySelector('.fm-refresh').disabled");
          assert.equal(await waiting.count(), 1);
          assert.equal(await missing.count(), 0);
          await page.clock.runFor(delay);
        }
        await page.waitForFunction("cardsUI.hasPlateRequest()");
        assert.equal(await waiting.count(), 1);
        await page.evaluate("cardsUI.finishPlate()");
        await missing.waitFor();
        assert.equal(await waiting.count(), 0);
        await page.clock.runFor(60_000);
        assert.equal(await page.evaluate("cardsUI.cameraCalls().filter(call=>call.kind==='plate').length"), 4);
      } finally { await page.close(); }
    });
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
