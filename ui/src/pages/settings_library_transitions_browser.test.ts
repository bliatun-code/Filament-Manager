import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

test("Settings binds each step of a library change to its reviewed generation", async () => {
  const require = createRequire(new URL("../../package.json", import.meta.url));
  const { build } = await import(pathToFileURL(require.resolve("vite")).href);
  const entry = fileURLToPath(new URL("./__library_transition_harness__.js", import.meta.url));
  const source = `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {flushSync} from "react-dom";
    import {useSettingsLibrarySyncActions} from "./use_settings_library_sync_actions";
    const a = {mode:"HOST", library_id:"a", target_generation:1, device_name:"Desk", host_base_url:null};
    const b = {...a,mode:"CLIENT",library_id:"b",target_generation:2,host_base_url:"http://host.local"};
    let initial=a, mounted=true, actions, state, replace, calls=[], pending=[];
    window.__TAURI__={invoke:(command,payload)=>defer(command,payload)};
    function defer(command,payload) {
      calls.push({command,payload});
      return new Promise(resolve=>pending.push(resolve));
    }
    function Harness() {
      const [settings,setSettings]=React.useState(initial);
      const [busy,setBusy]=React.useState(false);
      const [info,setInfo]=React.useState(null);
      const [error,setError]=React.useState(null);
      replace=setSettings;
      state={settings,busy,info,error};
      const noop=()=>{};
      const labels=()=>({clientPaired:"Paired",deviceNameSaved:"Renamed"});
      actions=useSettingsLibrarySyncActions({
        tauri:true, librarySyncBusy:busy, librarySyncSettings:settings, librarySyncDeviceNameDraft:"Workshop",
        librarySyncPairingDraft:"http://host.local/companion?pairing=sample", librarySyncHostBaseUrlDraft:"http://host.local",
        librarySyncModeDraft:settings.mode, settingsClientHostBaseUrl:settings.host_base_url,
        trustedLanInterfaces:[],trustedLanSelectedInterfaceOption:null,trustedLanStatus:null,
        setLibrarySyncSettings:setSettings,setLibrarySyncBusy:setBusy,setInfo,setError,
        librarySyncActionMessageLabels:labels, librarySyncPairingMessageLabels:labels, librarySyncErrorMessageLabels:labels,
        trustedLanValidationMessageLabels:labels,trustedLanConfigMessageLabels:labels,
        persistTrustedLanConfig:(enabled,msg,iface,reviewed)=>defer("lan",{enabled,reviewed}),
        setLibrarySyncDeviceNameDraft:noop,setLibrarySyncDeviceNameSaveBusy:noop,setLibrarySyncHostBaseUrlDraft:noop,
        setLibrarySyncModeDraft:noop,setLibrarySyncPairingDraft:noop,setLibrarySyncSnapshot:noop,setLibrarySyncSnapshotBusy:noop,
        setLibrarySyncValidation:noop,setLibrarySyncValidationBusy:noop,setTrustedLanEnabledDraft:noop,
        setTrustedLanInterfaceAddressDraft:noop,showTransientInfo:noop,
      });
      return null;
    }
    const root=createRoot(document.getElementById("root"));
    function render(){flushSync(()=>root.render(mounted?React.createElement(Harness):null));}
    window.qa={a,b,state:()=>state,calls:()=>calls,run:name=>{void actions[name]()},
      complete:value=>pending.shift()(value),change:target=>flushSync(()=>replace(target)),
      reset:()=>{mounted=false;render();pending=[];calls=[];mounted=true;render();}};
    render();
  `;
  const built = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile:false, logLevel:"error",
    define:{"process.env.NODE_ENV":JSON.stringify("production")},
    plugins:[{name:"library-transition-test", resolveId:(id:string)=>id===entry?entry:null, load:(id:string)=>id===entry?source:null}],
    build:{write:false,lib:{entry,formats:["iife"],name:"LibraryTransitionTest"}},
  });
  const script = (Array.isArray(built) ? built : [built]).flatMap(result => result.output)
    .find(output => output.type === "chunk" && output.isEntry)?.code;
  assert.ok(script);
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.route("http://localhost/**", route=>route.fulfill({contentType:"text/html", body:'<div id="root"></div>'}));
    await page.goto("http://localhost/");
    await page.addScriptTag({content:script});
    const validation = {ok:true, library_id:"b", base_url:"http://host.local", device_name:"Host"};
    await page.evaluate("qa.run('handlePairLibrarySyncHost');qa.run('handlePairLibrarySyncHost')");
    await page.waitForFunction("qa.calls().length===1");
    await page.evaluate("qa.change(qa.b);qa.change({...qa.a,target_generation:3})");
    await page.evaluate(`qa.complete(${JSON.stringify(validation)})`);
    assert.equal(await page.evaluate("qa.calls().length"),1);
    assert.equal(await page.evaluate("qa.state().busy"),false);

    await page.evaluate("qa.reset();qa.run('handlePairLibrarySyncHost')");
    await page.waitForFunction("qa.calls().length===1");
    await page.evaluate(`qa.complete(${JSON.stringify(validation)})`);
    await page.waitForFunction("qa.calls()[1]?.command==='lan'");
    await page.evaluate("qa.complete(true)");
    await page.waitForFunction("qa.calls()[2]?.command==='save_library_sync_settings'");
    await page.evaluate("qa.complete(qa.b)");
    await page.waitForFunction("qa.calls()[3]?.command==='pair_library_sync_host' && qa.state().settings===qa.b");
    assert.deepEqual(await page.evaluate("qa.calls().slice(2).map(c=>c.payload.review.target_generation)"),[1,2]);
    await page.evaluate("qa.complete({...qa.b,client_auth_paired:true})");
    await page.waitForFunction("qa.state().info==='Paired' && !qa.state().busy");

    for (const action of ["handleSaveLibrarySyncDeviceName","handleClearLibrarySyncClientAuth","handleRenewLibrarySyncClientAuth"]) {
      await page.evaluate("qa.reset()");
      await page.evaluate(`qa.run("${action}");qa.run("${action}")`);
      await page.waitForFunction("qa.calls().length===1");
      await page.evaluate("qa.change(qa.b);qa.change({...qa.a,target_generation:3});qa.complete('old result')");
      assert.equal(await page.evaluate("qa.state().settings.target_generation"),3);
      assert.equal(await page.evaluate("qa.state().info"),null);
      assert.equal(await page.evaluate("qa.state().busy"),false);
    }
  } finally {
    await browser.close();
  }
});
