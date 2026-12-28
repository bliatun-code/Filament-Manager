import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import AxeBuilder from "@axe-core/playwright";

async function buildPrintersPreview() {
 const built=await build({root:fileURLToPath(new URL("../../",import.meta.url)),configFile:false,logLevel:"error",define:{"process.env.NODE_ENV":JSON.stringify("production")},plugins:[tailwindcss(),react()],build:{write:false,minify:false,cssCodeSplit:false,lib:{entry:fileURLToPath(new URL("../../test-fixtures/printers_balanced_workspace_entry.tsx",import.meta.url)),formats:["iife"],name:"PrintersPreview"}}});
 const output=(Array.isArray(built)?built:[built]).flatMap(r=>r.output);
 const script=output.find(o=>o.type==="chunk"&&o.isEntry);assert.ok(script?.type==="chunk");
 const css=output.filter(o=>o.type==="asset"&&o.fileName.endsWith(".css")).map(o=>o.source).join("\n");
 const out=resolve("release-artifacts/visual-qa/printers-balanced");await mkdir(out,{recursive:true});
 return { script, css, out };
}

test("Update weight on an assigned printer row submits one same-roll scale correction", async () => {
 const {script, css} = await buildPrintersPreview();
 const browser = await chromium.launch();
 try {
  for (const client of [false, true]) {
   const page = await browser.newPage({viewport: {width: 1440, height: 1050}});
   try {
    await page.route("http://printers-preview.local/**", route => route.fulfill({
     contentType: "text/html", body: '<html lang="en"><body><div id="root"></div></body></html>',
    }));
    await page.goto("http://printers-preview.local/");
    await page.addStyleTag({content: css});
    await page.addScriptTag({content: script.code});
    await page.evaluate(client => (window as unknown as {PrintersPreview: {
     mountPrintersWorkspace: (locale: string, theme: string, mode: string, client: boolean) => Promise<void>;
    }}).PrintersPreview.mountPrintersWorkspace("en", "dark", "normal", client), client);

    const row = page.getByRole("table", {name: "Brutus"}).locator("tbody").filter({
     has: page.getByRole("rowheader", {name: /Slot 2$/}),
    });
    await row.getByRole("button", {name: "Update weight", exact: true}).click();
    const dialog = page.getByRole("dialog", {name: "Update weight"});
    const gross = dialog.getByRole("spinbutton");
    assert.equal(await gross.inputValue(), "760");  // 560 g filament + 200 g tare.
    await gross.fill("700");
    await dialog.getByRole("button", {name: "Save", exact: true}).click();
    await dialog.waitFor({state: "hidden"});
    const writes = await page.evaluate(() => (window as unknown as {
      printerWrites: {command:string; payload:{input:Record<string,unknown>}}[];
    }).printerWrites);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].command, client ? "operate_library_sync_host_printer_slot" : "operate_printer_slot");
    assert.deepEqual(writes[0].payload.input.operation ?? writes[0].payload.input, {
     printer_id: "brutus", slot_id: "brutus-slot-2", expected_current_spool_id: "spool_029379",
     target_spool_id: "spool_029379", outgoing_measured_total_g: null, incoming_measured_total_g: 700,
    });
   } finally { await page.close(); }
  }
 } finally { await browser.close(); }
});

test("AMS runout keeps the recorded roll and distinguishes the live refill on desktop and mobile", async () => {
 const {script, css, out} = await buildPrintersPreview();
 const browser = await chromium.launch();
 try {
  for (const width of [1440, 390]) {
   const page = await browser.newPage({viewport: {width, height: 1050}});
   try {
    await page.route("http://printers-preview.local/**", route => route.fulfill({
     contentType: "text/html", body: '<html lang="en"><head><title>AMS runout</title></head><body><div id="root"></div></body></html>',
    }));
    await page.goto("http://printers-preview.local/");
    await page.addStyleTag({content: css});
    await page.addScriptTag({content: script.code});
    await page.evaluate(() => (window as unknown as {PrintersPreview: {
     mountPrintersWorkspace: (locale: string, theme: string, mode: string, client: boolean) => Promise<void>;
    }}).PrintersPreview.mountPrintersWorkspace("en", "dark", "runout", false));

    const printer = page.getByRole("table", {name: "Brutus"});
    const usedUp = printer.locator("tbody").filter({has: page.getByRole("rowheader", {name: /Slot 2$/})});
    const refill = printer.locator("tbody").filter({has: page.getByRole("rowheader", {name: /Slot 3$/})});
    await usedUp.waitFor();
    assert.match(await usedUp.locator(".printer-reference-cell").innerText(), /#aa0002\s+RFID registered\s+AMS · Empty \/ unknown/);
    assert.match(await refill.locator(".printer-reference-cell").innerText(), /#aa0003\s+Live RFID/);
    assert.equal(await usedUp.locator(".printer-weight-cell").innerText(), "0 g");
    assert.equal(await refill.locator(".printer-weight-cell").innerText(), "930 g");
    assert.match(await usedUp.locator(".printer-filament-title").innerText(), /PLA Tough\+.*White/);
    assert.equal(await usedUp.locator(".printer-filament-title").innerText(), await refill.locator(".printer-filament-title").innerText());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await page.locator(".printer-balanced-card").first().screenshot({path: resolve(out, `ams-runout-${width}.png`)});

    await usedUp.locator("summary").click();
    await usedUp.getByRole("button", {name: "Remove current roll from this slot"}).click();
    await page.waitForFunction(() => (window as unknown as {printerWrites: unknown[]}).printerWrites.length === 1);
    assert.equal(await page.getByRole("dialog").count(), 0);
    const [write] = await page.evaluate(() => (window as unknown as {printerWrites: {payload: {input: unknown}}[]}).printerWrites);
    assert.deepEqual(write.payload.input, {
      printer_id: "brutus", slot_id: "brutus-slot-2", expected_current_spool_id: "spool_aa0002",
      target_spool_id: null, outgoing_measured_total_g: null, incoming_measured_total_g: null,
    });
    assert.equal(await refill.locator(".printer-weight-cell").innerText(), "930 g");
   } finally { await page.close(); }
  }
 } finally { await browser.close(); }
});

// The complete 21-locale screenshot/axe matrix needs headroom on shared CI runners.
// Individual interactions still fail within the eight-second page timeout below.
test("balanced printers show all slots, rank manual candidates and change assignments without weighing", {timeout:600_000}, async testContext => {
 const {script, css, out} = await buildPrintersPreview();
 const browser=await chromium.launch();
 try {
  for(const locale of ["nb","en","de","cs-CZ","da-DK","es","fi-FI","fr","hu-HU","it-IT","ja-JP","ko-KR","nl-NL","pl-PL","pt-BR","ru-RU","sv-SE","tr-TR","uk-UA","zh-CN","zh-TW"]) for(const width of [1440,390]) for(const theme of ["dark","light"]) {
   const context=await browser.newContext({viewport:{width,height:1050}});const page=await context.newPage();page.setDefaultTimeout(8000);
   const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
   try {
    await page.route("http://printers-preview.local/**",r=>r.fulfill({contentType:"text/html",body:'<html><head><title>Printers QA</title></head><body><div id="root"></div></body></html>'}));
    await page.goto("http://printers-preview.local/");await page.addStyleTag({content:css});await page.addScriptTag({content:script.code});
    await page.evaluate(async ({locale,theme})=>{
      await (window as unknown as {PrintersPreview:{mountPrintersWorkspace:(locale:string,theme:string)=>Promise<void>}}).PrintersPreview.mountPrintersWorkspace(locale,theme);document.documentElement.lang=locale;
    },{locale,theme});
    // A shared runner can pause for many seconds. Say whether the page failed or was only slow.
    await page.locator(".printer-slot-row").first().waitFor({timeout:60_000}).catch(cause=>{
     throw new Error(`Printers did not appear: ${locale}, ${width}px, ${theme}. Page errors: ${errors.join("; ")||"none"}`,{cause});
    });
    assert.equal(await page.locator(".printer-slot-row").count(),11);
    const references = page.locator(".printer-roll-reference");
    assert.ok(await references.count() > 0);
    assert.ok(await references.evaluateAll(nodes => nodes.every(node => {
      const cell = node.parentElement!.getBoundingClientRect();
      const reference = node.getBoundingClientRect();
      return reference.right <= cell.right + 1 && reference.left >= cell.left - 1;
    })), "roll references fit next to their remaining weights");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    const axe=await new AxeBuilder({page}).include("main").withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();assert.deepEqual(axe.violations.map(v=>({id:v.id,targets:v.nodes.map(n=>[n.target,n.failureSummary])})),[]);
    await page.screenshot({path:resolve(out,`${locale}-${width}-${theme}.png`),fullPage:true});
    assert.deepEqual(errors,[]);
    testContext.diagnostic(`Printers: ${locale}, ${width}px, ${theme} passed`);
   } catch (error) {
    testContext.diagnostic(JSON.stringify({ workspace: "Printers", locale, width, theme, pageErrors: errors, body: await page.locator("body").innerText().catch(() => "unavailable") }));
    throw error;
   } finally {await context.close();}
  }
  for(const mode of ["manual","replace","estimated"]) for(const client of [true,false]) {
   const page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(8000);
   try {
    await page.route("http://printers-preview.local/**",r=>r.fulfill({contentType:"text/html",body:'<html><head><title>Printer workflow QA</title></head><body><div id="root"></div></body></html>'}));
    await page.goto("http://printers-preview.local/");await page.addStyleTag({content:css});await page.addScriptTag({content:script.code});
    await page.evaluate(({mode,client})=>(window as unknown as {PrintersPreview:{mountPrintersWorkspace:(locale:string,theme:string,mode:string,client:boolean)=>Promise<void>}}).PrintersPreview.mountPrintersWorkspace("en","dark",mode,client),{mode,client});
    const slots=page.getByRole("table",{name:"Brutus"}).locator(".printer-slot-rowgroup");
    const row=slots.filter({has:page.getByRole("rowheader",{name:/Slot 1$/})});
    if (mode === "estimated") {
      await row.getByText("Auto-selected").waitFor();
      assert.equal(await slots.getByText("Auto-selected").count(), 1);
      await row.getByRole("button", { name: /^Replace roll/ }).click();
      await page.getByRole("dialog").getByRole("button", { name: /Remove current roll/ }).click();
      await row.getByText("Auto-selected").waitFor({ state: "detached" });
      const writes = await page.evaluate(() => (window as unknown as {
        printerWrites: { command: string; payload: { input: Record<string, unknown> } }[];
      }).printerWrites);
      assert.equal(writes.length, 1);
      assert.equal(writes[0].command, client ? "operate_library_sync_host_printer_slot" : "operate_printer_slot");
      const input = writes[0].payload.input;
      const operation = (input.operation ?? input) as Record<string, unknown>;
      assert.equal(operation.expected_current_spool_id, "spool_z-used");
      assert.equal(operation.target_spool_id, null);
      assert.equal(operation.outgoing_measured_total_g, null);
    } else if(mode==="manual") {
      await row.locator("summary").click();
      const candidates=row.locator(".printer-candidate-list > div");assert.equal(await candidates.count(),2);
      assert.match(await candidates.first().innerText(),/824 g/);assert.match(await candidates.last().innerText(),/1,000 g/);
      await page.screenshot({path:resolve(out,`manual-candidates-${client?"client":"host"}.png`),fullPage:true});
      await candidates.first().getByRole("button",{name:"Select roll",exact:true}).click();
      assert.equal(await page.getByRole("dialog").count(),0);
      await page.waitForFunction(()=>(window as unknown as {printerWrites:unknown[]}).printerWrites.length===1);
      const writes=await page.evaluate(()=>(window as unknown as {printerWrites:{payload:{input:Record<string,unknown>}}[]}).printerWrites);
      const operation=(writes[0].payload.input.operation ?? writes[0].payload.input) as Record<string,unknown>;
      assert.equal(operation.target_spool_id,"spool_z-used");
      assert.equal(operation.incoming_measured_total_g,null);
      assert.equal(operation.outgoing_measured_total_g,null);
    } else {
      await row.getByRole("button",{name:/^Link observed roll/}).click();
      const review=page.getByRole("dialog");
      assert.match(await review.innerText(),/UNKNOWN-BAMBU/);
      const linkActions=review.getByRole("button",{name:"Save RFID",exact:true});
      assert.equal(await linkActions.count(),2);
      for (const action of await linkActions.all()) assert.ok(await action.isDisabled());
      assert.deepEqual(await page.evaluate(()=>(window as unknown as {printerWrites:unknown[]}).printerWrites),[]);
      await review.getByRole("button",{name:"Close",exact:true}).click();

      const assigned=slots.filter({has:page.getByRole("rowheader",{name:/Slot 2$/})});
      await assigned.getByRole("button",{name:/^Replace roll/}).click();
      await page.getByRole("dialog").getByRole("button",{name:/#3fc0da/}).click();
      await page.getByRole("dialog").waitFor({state: "hidden"});
      assert.equal(await page.getByRole("spinbutton").count(), 0);
      await page.waitForFunction(()=>(window as unknown as {printerWrites:unknown[]}).printerWrites.length===1);
      const writes=await page.evaluate(()=>(window as unknown as {printerWrites:{command:string;payload:{input:Record<string,unknown>}}[]}).printerWrites);
      assert.equal(writes[0].command,client?"operate_library_sync_host_printer_slot":"operate_printer_slot");
      const operation=(writes[0].payload.input.operation ?? writes[0].payload.input) as Record<string,unknown>;
      assert.equal(operation.expected_current_spool_id,"spool_029379");
      assert.equal(operation.target_spool_id,"spool_3fc0da");
      assert.equal(operation.outgoing_measured_total_g,null);
      assert.equal(operation.incoming_measured_total_g,null);
      await page.waitForFunction(()=>document.querySelectorAll('[role="dialog"]').length===0);
    }
   } finally {await page.close();}
  }
  const visibility = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  try {
   await visibility.route("http://printers-preview.local/**", (route) => route.fulfill({
    contentType: "text/html",
    body: '<html lang="en"><head><title>Printer slot visibility</title></head><body><div id="root"></div></body></html>',
   }));
   const mountWorkspace = async () => {
    await visibility.addStyleTag({ content: css });
    await visibility.addScriptTag({ content: script.code });
    await visibility.evaluate(() => (
     window as unknown as {
      PrintersPreview: { mountPrintersWorkspace: (locale: string, theme: string) => Promise<void> };
     }
    ).PrintersPreview.mountPrintersWorkspace("en", "dark"));
   };
   const firstPrinter = visibility.locator(".printer-balanced-card").first();
   const brutus = visibility.getByRole("table", { name: "Brutus" });
   const prusan = visibility.getByRole("table", { name: "Prusan" });

   await visibility.goto("http://printers-preview.local/");
   await mountWorkspace();
   await brutus.waitFor();
   await prusan.waitFor();
   await firstPrinter.getByRole("button", { name: "Hide slots" }).click();
   await brutus.waitFor({ state: "hidden" });
   await prusan.waitFor();

   await visibility.reload();
   await mountWorkspace();
   const showSlots = firstPrinter.getByRole("button", { name: "Show slots" });
   assert.equal(await showSlots.getAttribute("aria-expanded"), "false");
   assert.equal(await brutus.count(), 0);
   await prusan.waitFor();
   await showSlots.click();
   await brutus.waitFor();
   assert.deepEqual(await visibility.evaluate(() => JSON.parse(
    localStorage.getItem("bfm-printer-slot-visibility:brutus") ?? "null",
   )), { version: 1, value: "expanded" });

   await visibility.reload();
   await mountWorkspace();
   await brutus.waitFor();
   await prusan.waitFor();
  } finally {
   await visibility.close();
  }
  const review=await browser.newPage({viewport:{width:1440,height:1100}});
  try {
   await review.route("http://printers-preview.local/**",r=>r.fulfill({contentType:"text/html",body:'<html lang="nb"><head><title>Printere</title></head><body><div id="root"></div></body></html>'}));
   await review.goto("http://printers-preview.local/");await review.addStyleTag({content:css});await review.addScriptTag({content:script.code});
   await review.evaluate(()=>(window as unknown as {PrintersPreview:{mountPrintersWorkspace:(locale:string,theme:string,mode:string)=>Promise<void>}}).PrintersPreview.mountPrintersWorkspace("nb","dark","manual"));
   await review.locator(".printer-slot-rowgroup").first().locator("summary").click();
   await review.locator(".printer-balanced-card").first().screenshot({path:resolve(out,"nb-kandidater-824-for-1000.png")});
  }finally{await review.close();}
 }finally{await browser.close();}
});

test("integrated AMS cards keep physical positions and reach every slot without a printer write", async () => {
  const { script, css } = await buildPrintersPreview();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route("http://printers-preview.local/**", route => route.fulfill({
      contentType: "text/html", body: '<html lang="en"><body><div id="root"></div></body></html>',
    }));
    await page.goto("http://printers-preview.local/");
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script.code });
    await page.evaluate(() => (window as unknown as { PrintersPreview: {
      mountPrintersWorkspace: (locale: string, theme: string, mode: string, client: boolean) => Promise<void>;
    } }).PrintersPreview.mountPrintersWorkspace("en", "dark", "integrated", true));
    await page.locator(".ams-map").first().waitFor();
    assert.equal(await page.locator(".ams-map").count(), 2);
    const writes = () => page.evaluate(() => (window as unknown as { printerWrites: unknown[] }).printerWrites.length);
    const before = await writes();
    for (const [model, count, type] of [["P3C", 7, "AMS 3P"], ["H3C", 9, "AMS 3H"]] as const) {
      const map = page.locator('.ams-map[data-capacity="' + count + '"]');
      const card = page.locator(".printer-balanced-card").filter({ has: map });
      assert.ok((await map.innerText()).includes(type));
      assert.equal(await map.locator('[data-ams-slot="2"][data-empty]').count(), 1);
      assert.equal(await map.locator("li").count(), count);
      for (const width of [390, 1200]) {
        await page.setViewportSize({ width, height: 840 });
        const boxes = await map.locator("li").evaluateAll(nodes => nodes.map(node => {
          const rect = node.getBoundingClientRect();
          return { n: Number(node.dataset.amsSlot), x: rect.x, y: rect.y, right: rect.right, width: rect.width };
        }).sort((a, b) => a.n - b.n));
        for (const [i, box] of boxes.entries()) {
          assert.ok(box.x >= 0 && box.right <= width && box.width > 32);
          assert.equal(box.y, boxes[i % 2].y);
          if (i) assert.ok(box.x > boxes[i - 1].x);
          if (i >= 2) assert.ok(box.x >= boxes[i - 2].right);
        }
        assert.ok(boxes[0].y > boxes[1].y);
      }
      await card.getByRole("button", { name: "Hide slots" }).click();
      assert.equal(await card.locator("table").count(), 0);
      for (const position of [count, 2, 1]) {
        await map.locator('[data-ams-slot="' + position + '"] button').click();
        await page.waitForFunction(id => document.activeElement?.getAttribute("data-slot-id") === id,
          model + "-slot-" + position, { timeout: 2500 });
      }
      assert.equal(await card.locator("tbody .printer-slot-row").count(), count + 1);
    }
    assert.equal(await writes(), before);
  } finally {
    await browser.close();
  }
});
