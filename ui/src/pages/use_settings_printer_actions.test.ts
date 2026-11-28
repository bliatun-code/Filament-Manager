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
    const row = {id:"same-id", name:"Printer", model:"P1S"};
    const writes = [];
    let flow, draft, retained, finish, completion, generation = 1, paired = false;
    window.__TAURI__ = {invoke: (cmd, args) => {
      writes.push({cmd,args});
      return new Promise(resolve => {finish = () => resolve(true);});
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
        reloadSettings:async()=>{},settingsPrinterMessageLabels:()=>({updatedPrinter:"Updated",removedPrinter:"Removed",confirmDeleteTapAgain:"Confirm"}),tauri:true,
      });
      return <output>{JSON.stringify({editing:draft.editPrinterId,confirm,info,error})}</output>;
    }
    const root = createRoot(document.getElementById("root"));
    const render = () => flushSync(() => root.render(<Harness/>));
    render();
    window.printers = {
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
