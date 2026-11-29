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
  const entry = fileURLToPath(new URL("./__add_printer_workflow__.jsx", import.meta.url));
  const file = (relative: string) => JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)));
  const source = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { useAddPrinterWorkflow } from ${file("./use_add_printer_workflow.ts")};
    import { I18nContext } from ${file("../lib/i18n.ts")};
    const writes = [];
    const paired = location.search === "?paired";
    let generation = 1;
    let deferInspection = false;
    const inspections = [];
    const reviews = [];
    let retainedSubmit;
    let flow;
    window.__TAURI__ = { invoke: async (command, payload) => {
      if (command === "inspect_bambu_live_tls_identity") {
        if (deferInspection) return new Promise(resolve => inspections.push(resolve));
        return { certificate_sha256: "cert", spki_sha256: "key" };
      }
      writes.push(command);
      reviews.push(payload.review);
      if (command === "create_library_sync_host_printer") {
        if (payload.input.onboarding_generation !== generation) throw Error("wrong generation");
        return false;
      }
      if (command === "save_bambu_live_integration") throw Error("reply lost");
    }};
    function Harness() {
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);
      const [info, setInfo] = React.useState(null);
      flow = useAddPrinterWorkflow({
        busy, tauri: true, clientReadOnly: paired, clientHostBaseUrl: paired ? "http://host" : null,
        clientLibraryId: "library", clientTargetGeneration: generation, canUseClientHostWrite: () => true, ensureLocalWriteAllowed: () => true,
        reloadData: async () => { writes.push("reload"); }, setBusy, setError, setInfo,
      });
      return <><output id="modal">{String(flow.showAddPrinterModal)}</output><output id="info">{info}</output>
        <output id="pin">{flow.newBambuLiveTlsSpkiFingerprint}</output><output id="busy">{String(busy)}</output><output id="error">{error}</output><output id="cleared">{String(!flow.newBambuLiveAccessCode)}</output></>;
    }
    const root = createRoot(document.getElementById("root"));
    const render = () => flushSync(() => root.render(<I18nContext.Provider value={{t: (_key, fallback) => fallback}}>
      <Harness />
    </I18nContext.Provider>));
    render();
    window.onboard = {
      preparePaired: () => {
        flushSync(() => flow.openAddPrinterModalForVisualQa({showBambuLiveStep:true}));
        flushSync(() => flow.setNewBambuLiveEnabled(false));
        retainedSubmit = flow.handleAddPrinter;
      },
      staleSubmit: () => retainedSubmit(),
      cycle: () => { generation += 2; render(); },
      writes, reviews, inspections,
      delay: () => { deferInspection = true; },
      inspect: () => flow.handleInspectBambuLiveIdentity(),
      host: (value) => flushSync(() => flow.changeBambuLiveHost(value)),
      finish: (idx) => inspections[idx]({certificate_sha256:"cert"+idx,spki_sha256:"key"+idx}),
      close: () => flushSync(() => flow.closeAddPrinterModal()),
      prepare: async () => {
        flushSync(() => {
          flow.openAddPrinterModalForVisualQa({showBambuLiveStep:true});
          flow.changeBambuLiveHost("synthetic");
          flow.changeBambuLivePrinterSerial("serial");
          flow.setNewBambuLiveAccessCode("test");
        });
        await flow.handleInspectBambuLiveIdentity();
      },
      submitTwice: async () => {
        flushSync(() => flow.setNewBambuLiveTlsTrustAction("TRUST_CURRENT"));
        const submit = flow.handleAddPrinter;
        await Promise.all([submit(), submit()]);
        return writes;
      },
    };
  `;
  const result = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, logLevel: "error",
    plugins: [{ name: "add-printer-workflow", enforce: "pre", resolveId: (id: string) => id === entry ? entry : null, load: (id: string) => id === entry ? source : null }, react()],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, formats: ["iife"], name: "AddPrinterWorkflow" } },
  });
  const output = (Array.isArray(result) ? result : [result]).flatMap((result) => result.output);
  const script = output.find((file) => file.type === "chunk" && file.isEntry)?.code;
  assert.ok(script);
  return `<html><body><div id="root"></div><script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
}


test("a lost Live reply closes the add dialog and reports the saved printer once", async () => {
  const html = await buildHarness();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route("http://localhost/onboard", route => route.fulfill({contentType: "text/html", body: html}));
    await page.goto("http://localhost/onboard");
    await page.evaluate("onboard.prepare()");
    await page.waitForFunction("document.querySelector('#modal').textContent === 'true'");
    assert.deepEqual(await page.evaluate("onboard.submitTwice()"), ["create_printer", "save_bambu_live_integration", "reload"]);
    await page.waitForFunction("document.querySelector('#modal').textContent === 'false'");
    assert.deepEqual(await page.evaluate("onboard.reviews"), [
      { library_id: "library", target_generation: 1 }, { library_id: "library", target_generation: 1 },
    ]);
    assert.match(await page.locator("#info").innerText(), /Added printer.*Atlas QA/);
    assert.match(await page.locator("#error").innerText(), /Settings.*3D printers.*Bambu Live/);
    assert.equal(await page.locator("#cleared").innerText(), "true");
  } finally {
    await browser.close();
  }
});

test("paired onboarding closes an unresolved create and discards a stale submit", async () => {
  const html = await buildHarness();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route("http://localhost/onboard?paired", route => route.fulfill({contentType: "text/html", body: html}));
    await page.goto("http://localhost/onboard?paired");
    await page.evaluate("onboard.preparePaired(); onboard.cycle(); onboard.staleSubmit()");
    assert.deepEqual(await page.evaluate("onboard.writes"), []);
    await page.evaluate("onboard.preparePaired(); onboard.submitTwice()");
    await page.waitForFunction("document.querySelector('#modal').textContent === 'false'");
    await page.evaluate("onboard.staleSubmit()");
    assert.deepEqual(await page.evaluate("onboard.writes"), ["create_library_sync_host_printer", "reload"]);
    assert.match(await page.locator("#error").innerText(), /Atlas QA.*Unknown.*Refresh/);
    assert.equal(await page.locator("#info").innerText(), "");
  } finally {
    await browser.close();
  }
});

test("reopening the same library discards the previous submit and clears the access code on close", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const html = await buildHarness();
    await page.route("http://localhost/onboard", route => route.fulfill({contentType: "text/html", body: html}));
    await page.goto("http://localhost/onboard");
    await page.evaluate("onboard.preparePaired(); onboard.close()");
    await page.evaluate("onboard.prepare()");
    const cleared = page.locator("#cleared");
    assert.equal(await cleared.innerText(), "false");
    await page.evaluate("onboard.staleSubmit()");
    assert.deepEqual(await page.evaluate("onboard.writes"), []);
    await page.evaluate("onboard.close()");
    assert.equal(await cleared.innerText(), "true");
  } finally {
    await browser.close();
  }
});

test("a superseded TLS inspection cannot change the reopened draft or finish its pending inspection", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const html = await buildHarness();
    await page.route("http://localhost/onboard", route => route.fulfill({contentType: "text/html", body: html}));
    await page.goto("http://localhost/onboard");
    await page.evaluate("onboard.delay(); void onboard.prepare(); void onboard.inspect()");
    await page.waitForFunction("onboard.inspections.length === 1");
    await page.evaluate('onboard.host("other"); onboard.host("synthetic"); void onboard.inspect()');
    await page.waitForFunction("onboard.inspections.length === 2");
    await page.evaluate("onboard.cycle(); void onboard.prepare()");
    await page.waitForFunction("onboard.inspections.length === 3");
    await page.evaluate("onboard.finish(0); onboard.finish(1)");
    assert.equal(await page.locator("#pin").innerText(), "");
    assert.equal(await page.locator("#busy").innerText(), "true");
    await page.evaluate("onboard.finish(2)");
    await page.waitForFunction("document.querySelector('#pin').textContent === 'key2'");
    assert.equal(await page.locator("#busy").innerText(), "false");
  } finally {
    await browser.close();
  }
});
