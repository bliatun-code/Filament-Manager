import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

async function buildHarness() {
  const requireFromUi = createRequire(new URL("../../package.json", import.meta.url));
  const [{ build }, { default: react }] = await Promise.all([
    import(pathToFileURL(requireFromUi.resolve("vite")).href),
    import(pathToFileURL(requireFromUi.resolve("@vitejs/plugin-react")).href),
  ]);
  const entry = fileURLToPath(new URL("./__settings_printer_review__.jsx", import.meta.url));
  const file = (relative: string) => JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)));
  const source = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { useSettingsPrinterActions } from ${file("./use_settings_printer_actions.ts")};
    import { useSettingsPrinterEditDraft } from ${file("./use_settings_printer_edit_draft.ts")};
    import { I18nContext } from ${file("../lib/i18n.ts")};
    import { useSettingsBambuLiveDiscovery } from ${file("./use_settings_bambu_live_discovery.ts")};
    const interfaces = [{address:"192.168.0.1"}, {address:"192.168.1.1"}];
    let discovery, rejectWrite, reloads = 0;
    const responses = [];
    const row = {id:"same-id", name:"Printer", model:"P1S"};
    const writes = [];
    let flow, draft, retained, finish, completion, generation = 1, paired = false;
    window.__TAURI__ = {invoke: (cmd, args) => {
      writes.push({cmd,args});
      return new Promise((resolve,reject) => { rejectWrite = reject; responses.push(resolve); finish = () => resolve(true); });
    }};
    function Harness() {
      draft = useSettingsPrinterEditDraft();
      const [busy,setBusy] = React.useState(false);
      const [confirm,setConfirm] = React.useState(null);
      const [info,setInfo] = React.useState(null);
      const [error,setError] = React.useState(null);
      flow = useSettingsPrinterActions({...draft, busy,setBusy,setInfo,setError,
        confirmDeletePrinterId:confirm,setConfirmDeletePrinterId:setConfirm,
        printerOverview:[], printers:[row], bambuLiveIntegrations:{},
        settingsClientHostBaseUrl:paired?"http://host":null, settingsClientHostWritePaired:paired,
        settingsClientReadOnly:paired, settingsClientLibraryId:"library",settingsClientTargetGeneration:generation,
        reloadSettings:async()=>{reloads++;},settingsPrinterMessageLabels:()=>({updatedPrinter:"Updated",removedPrinter:"Removed",confirmDeleteTapAgain:"Confirm"}),tauri:true,
      });
      discovery = useSettingsBambuLiveDiscovery({...draft, busy, setBusy, setInfo, setError, interfaces,
        settingsClientReadOnly:paired, settingsClientLibraryId:"library", settingsClientTargetGeneration:generation,
        tauri:true, reloadSettings:async()=>{},
      });
      return <output>{JSON.stringify({editing:draft.editPrinterId, confirm, info, error, busy,
        host:draft.editBambuLiveHost, serial:draft.editBambuLivePrinterSerial, pin:draft.editBambuLiveTlsSpkiFingerprint,
        scanned:discovery.bambuDiscoveryHasScanned, scanning:discovery.bambuDiscoveryScanning,
        candidates:discovery.bambuDiscoveryCandidates.length,
      })}</output>;
    }
    const root = createRoot(document.getElementById("root"));
    const render = () => flushSync(() => root.render(<I18nContext.Provider value={{t:(key,fallback)=>fallback}}><Harness/></I18nContext.Provider>));
    render();
    window.printers = {
      trusted:() => flushSync(() => draft.startPrinterEdit({printer:row,printerOverview:[],
        bambuLiveIntegrations:{[row.id]:{host:"saved", printer_serial:"MATCH",tls_trust_state:"TRUSTED"}}})),
      recover:() => discovery.handleRecoverBambuLiveAddress(discovery.bambuDiscoveryCandidates[0]),
      scan:() => discovery.handleFindBambuPrinters(),
      network:(address) => flushSync(() => discovery.handleBambuDiscoveryInterfaceAddressChange(address)),
      fields:(host,serial) => flushSync(() => { draft.setEditBambuLiveHost(host); draft.setEditBambuLivePrinterSerial(serial); }),
      inspect:() => flow.handleInspectBambuLiveTlsIdentity(),
      respond:(index,result) => responses[index](result),
      rejectStale:async() => { rejectWrite(JSON.stringify({code:"printers.trust_review_changed"})); await completion; },
      reloads:() => reloads,
      writes, target:(g, client) => { generation=g; paired=client; render(); },
      edit:() => {
        flushSync(() => flow.handleStartEditPrinter(row));
        flushSync(() => draft.setEditPrinterName("New name"));
        retained = flow.handleSavePrinterReconfigure;
      },
      remove:() => {
        flushSync(() => flow.handleDeletePrinter(row));
        const action = flow.handleDeletePrinter;
        retained = () => action(row);
      },
      submit:() => { completion = Promise.all([retained(),retained()]); },
      finish:async() => { finish(); await completion; },
    };
  `;
  const result = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, logLevel: "error",
    plugins: [{ name: "settings-printer-review", enforce: "pre", resolveId: (id: string) => id === entry ? entry : null, load: (id: string) => id === entry ? source : null }, react()],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, formats: ["iife"], name: "SettingsPrinterActions" } },
  });
  const output = (Array.isArray(result) ? result : [result]).flatMap((result) => result.output);
  const script = output.find((file) => file.type === "chunk" && file.isEntry)?.code;
  assert.ok(script);
  return `<html><body><div id="root"></div><script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
}

test("Settings keeps edits and deletions on the reviewed library through submit and acknowledgment", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(await buildHarness());
    await page.evaluate("printers.edit(); printers.target(2,true); printers.target(3,false); printers.submit()");
    await page.evaluate("printers.remove(); printers.target(4,true); printers.target(5,false); printers.submit()");
    assert.deepEqual(await page.evaluate("printers.writes"), []);
    await page.evaluate("printers.edit(); printers.submit()");
    await page.waitForFunction("printers.writes.length === 1", null, {timeout: 5000});
    assert.deepEqual(await page.evaluate("printers.writes.map(w => [w.cmd,w.args.review])"), [
      ["update_printer_settings", {library_id:"library",target_generation:5}],
    ]);
    await page.evaluate("printers.target(6,true); printers.finish()");
    const state = () => page.locator("output").textContent().then(text => JSON.parse(text!));
    assert.equal((await state()).info, null);
    await page.evaluate("printers.edit(); printers.submit()");
    await page.waitForFunction("printers.writes.length === 2", null, {timeout: 5000});
    await page.evaluate("printers.finish()");
    await page.waitForFunction("document.querySelector('output').textContent.includes('Updated')", null, {timeout: 5000});
    await page.evaluate("printers.remove(); printers.submit()");
    await page.waitForFunction("printers.writes.length === 3", null, {timeout: 5000});
    await page.evaluate("printers.finish()");
    await page.waitForFunction("document.querySelector('output').textContent.includes('Removed')", null, {timeout: 5000});
    assert.deepEqual(await page.evaluate("printers.writes.slice(1).map(w => [w.cmd,w.args.input.expected_target_generation])"), [
      ["create_library_sync_host_printer",6], ["delete_library_sync_host_printer",6],
    ]);
  } finally { await browser.close(); }
});

test("Settings ignores superseded Bambu discovery and TLS results across interface, library and draft changes", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(await buildHarness());
    const state = () => page.locator("output").textContent().then(value => JSON.parse(value!));
    const calls = (count: number) => page.waitForFunction(expected =>
      (window as unknown as { printers: { writes: unknown[] } }).printers.writes.length === expected, count);
    await page.evaluate("printers.edit(); void printers.scan(); void printers.scan()");
    await calls(1);
    await page.evaluate(`printers.network("192.168.1.1"); void printers.scan()`);
    await calls(2);
    await page.evaluate(`printers.respond(0,[{host:"old",printer_serial:"OLD"}])`);
    assert.equal((await state()).scanning, true);
    assert.equal((await state()).host, "");
    await page.evaluate("printers.target(2,true); printers.target(3,false); printers.edit()");
    await page.evaluate(`printers.respond(1,[{host:"old",printer_serial:"OLD"}])`);
    assert.equal((await state()).scanned, false);
    assert.equal((await state()).candidates, 0);
    await page.evaluate("void printers.scan()");
    await calls(3);
    await page.evaluate(`printers.respond(2,[{host:"new",printer_serial:"NEW"}])`);
    await page.waitForFunction(`JSON.parse(document.querySelector("output").textContent).host === "new"`);
    await page.evaluate("void printers.inspect(); void printers.inspect()");
    await calls(4);
    await page.evaluate(`printers.fields("other","OTHER"); printers.fields("new","NEW");
      printers.respond(3,{certificate_sha256:"obsolete",spki_sha256:"obsolete"})`);
    assert.equal((await state()).pin, null);
    await page.evaluate("void printers.inspect()");
    await calls(5);
    await page.evaluate(`printers.respond(4,{certificate_sha256:"current",spki_sha256:"current"})`);
    await page.waitForFunction(`JSON.parse(document.querySelector("output").textContent).pin === "current"`);
  } finally {
    await browser.close();
  }
});

test("Manual address recovery dispatches once for the reviewed library and drops a late acknowledgment", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(await buildHarness());
    await page.evaluate("printers.trusted(); void printers.scan()");
    await page.waitForFunction("printers.writes.length === 1");
    await page.evaluate(`printers.respond(0,[{host:"candidate",printer_serial:"MATCH"}])`);
    await page.waitForFunction(`JSON.parse(document.querySelector("output").textContent).scanned`);
    await page.evaluate("void printers.recover(); void printers.recover()");
    await page.waitForFunction("printers.writes.length === 2");
    assert.deepEqual(await page.evaluate("printers.writes[1]"), {
      cmd: "recover_bambu_live_host",
      args: { input: { printer_id: "same-id", host: "candidate" }, review: { library_id: "library", target_generation: 1 } },
    });
    await page.evaluate(`printers.target(2,true); printers.target(3,false); printers.trusted();
      printers.respond(1,{host:"candidate",printer_serial:"MATCH",certificate_sha256:"c",spki_sha256:"p"})`);
    const state = JSON.parse((await page.locator("output").textContent())!);
    assert.equal(state.host, "saved");
    assert.equal(state.info, null);
    assert.equal(state.busy, false);
  } finally {
    await browser.close();
  }
});

test("a changed trust review reloads Settings and requires a fresh printer edit", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(await buildHarness());
    await page.evaluate("printers.edit(); printers.submit()");
    await page.waitForFunction("printers.writes.length === 1");
    await page.evaluate("printers.rejectStale()");
    await page.waitForFunction(`JSON.parse(document.querySelector("output").textContent).error === "Review live connection"`);
    const state = JSON.parse((await page.locator("output").textContent())!);
    assert.equal(state.editing, null);
    assert.equal(state.busy, false);
    assert.equal(await page.evaluate("printers.reloads()"), 1);
    await page.evaluate("printers.submit()");
    assert.equal(await page.evaluate("printers.writes.length"), 1);
  } finally {
    await browser.close();
  }
});
