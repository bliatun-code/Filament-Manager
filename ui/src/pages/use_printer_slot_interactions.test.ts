import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { chromium, type Page } from "playwright";

async function buildPrinterWeightHarness() {
  const requireUi = createRequire(new URL("../../package.json", import.meta.url));
  const [{ build }, { default: react }] = await Promise.all([
    import(pathToFileURL(requireUi.resolve("vite")).href),
    import(pathToFileURL(requireUi.resolve("@vitejs/plugin-react")).href),
  ]);
  const entry = fileURLToPath(new URL("./__printer_weight_harness__.jsx", import.meta.url));
  const file = (relative: string) => JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)));
  const source = `
    import React, { useCallback, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { usePrinterSlotInteractions } from ${file("./use_printer_slot_interactions.ts")};
    import { IncomingWeightModal } from ${file("../components/incoming_weight_modal.tsx")};
    import { PrinterSlotCard } from ${file("../components/printer_slot_card.tsx")};
    import { SlotCatalogOnboardingModal } from ${file("../components/slot_catalog_onboarding_modal.tsx")};
    import { I18nContext } from ${file("../lib/i18n.ts")};
    const slot = id => ({ slot_id: "slot-1", ams_id: "ams-1", slot_index: 1,
      spool_id: id, spool_remaining_g: id ? 500 : null, spool_material: "PLA",
      spool_filament_name: "Basic", spool_color_name: id });
    const spools = ["A", "B", "C"].map(id => ({
      spool: { id, remaining_g: 500, spool_tare_weight_g: 200,
        status: "IN_STOCK", normalized_status: "IN_STOCK" },
      master: { id: "master-" + id, vendor: "Generic", material: "PLA",
        filament_name: "Basic", color_name: id },
    }));
    const writes = [], reads = [], feedback = [], observedAt = new Date().toISOString();
    let workflow, snapshot, currentSlot, retained, settled = 0;
    let options = { current: "A", host: null, library: "library-A", generation: 1,
      ready: true, tauri: true, ams: false, confirmed: false, cached: false };
    window.__TAURI__ = { invoke: (command, payload) => {
      if (command === "register_library_sync_host_existing_spool_rfid" && options.preflightFailure) return Promise.resolve({ preflight_error: "common.internal" });
      if (command === "register_library_sync_host_existing_spool_rfid" && !options.modernRfid) return Promise.resolve(null);
      if (command === "supports_library_sync_host_ams_registration") return Promise.resolve(!options.legacy);
      if (!["register_library_sync_host_existing_spool_rfid","register_existing_spool_rfid","create_catalog_spool_batch","create_library_sync_host_catalog_spool_batch","create_library_sync_host_spool","operate_printer_slot", "operate_library_sync_host_printer_slot", "accept_bambu_live_weight_estimate","accept_library_sync_host_bambu_live_weight_estimate",
        "update_library_sync_host_spool_rfid_tag", "assign_library_sync_host_printer_slot"].includes(command)) {
        return Promise.reject(new Error("Unexpected non-atomic write: " + command));
      }
      return new Promise((resolve, reject) => writes.push({ command, payload, resolve, reject }));
    } };
    const reloadData = () => new Promise((resolve, reject) => reads.push({ resolve, reject }));
    const allow = () => true, t = (key, fallback = "") => fallback;
    const i18n = { locale: "en", setLocale: () => {}, t };
    const save = (count = 1) => {
      const confirm = workflow.confirmIncomingWeightDialog;
      for (let index = 0; index < count; index += 1) {
        Promise.resolve(confirm()).finally(() => { settled += 1; });
      }
    };
    const accept = () => {
      Promise.resolve(workflow.acceptIncomingAmsWeightEstimate()).finally(() => { settled += 1; });
    };
    function Harness({ current, host, library, generation, ready, tauri, ams, confirmed, cached, compact, rfid }) {
      const [busy, setBusy] = useState(false), [error, setError] = useState(null),
        [info, setInfo] = useState(null);
      const trackBusy = useCallback(value => { feedback.push(["busy", value]); setBusy(value); }, []);
      const trackError = useCallback(value => { feedback.push(["error", value]); setError(value); }, []);
      const trackInfo = useCallback(value => { feedback.push(["info", value]); setInfo(value); }, []);
      currentSlot = slot(current);
      if (rfid) Object.assign(currentSlot, { live_loaded: true, live_observed_rfid_tag: "TAG" });
      if (compact) Object.assign(currentSlot, {
        spool_status: "ASSIGNED", spool_remaining_g: 312,
        assigned_spool_details: { master_id: "master-A", vendor: "eSUN", default_weight: 1000,
          initial_weight_g: 800, spool_tare_weight_g: 147, low_stock_threshold_g: 340 },
      });
      for (const row of spools) row.spool.remaining_g = confirmed && row.spool.id === current ? 400 : 500;
      if (confirmed) Object.assign(currentSlot,{spool_remaining_g:400,live_can_unload_without_weighing:true});
      const integrations = ams ? { "printer-1": { enabled: true, observed_state: {
        online: true, mqtt_connected: true, trays: [{ tray_index: 0, loaded: true, observed_rfid_tag: rfid ? "TAG" : null,
          match_status: "clear_match", matched_inventory_mode: "exact_rfid",
          matched_inventory_spool_id: current, remaining_grams: 400,
          remaining_percent: 40, tray_weight_g: 1000 }],
      } } } : {};
      if (ams) Object.assign(currentSlot, { live_loaded: true, live_match_status: "clear_match",
        live_matched_inventory_mode: "exact_rfid", live_matched_inventory_spool_id: current,
        live_remaining_grams: 400, live_remaining_percent: 40, live_tray_weight_g: 1000,
        live_weight_seen_at: observedAt, live_last_identity_seen_at: observedAt });
      const testPrinter = {printer:{id:"printer-1",model:"Bambu Lab P1S",name:"P1S"}, slots:[currentSlot]};
      const catalogWhite = {id:"tough-white", vendor:"Bambu Lab", material:"PLA", filament_name:"PLA Tough+",
        color_name:"White",hex_color:"#F7F7F7",default_weight:1000};
      const catalogBlue = {...catalogWhite,id:"silk-cobalt",filament_name:"PLA Silk+",color_name:"Cobalt",hex_color:"#0028A0"};
      const linkRows = [
        {...spools[0],master:catalogWhite},
        {...spools[1],spool:{...spools[1].spool,rfid_tag:options.claimed ? "tag-white" : "OTHER-WHITE"},master:catalogWhite},
        {...spools[2],master:{...catalogWhite,color_name:"Orange",hex_color:"#F37431"}},
      ];
      if (options.linkPicker) {
        Object.assign(currentSlot,{ams_id:"printer-1_ams_1",slot_index:3,spool_rfid_tag:current === "B" ? "OTHER-WHITE" : null,
          live_cache_cleared_at:options.clearedAt});
        integrations["printer-1"]={enabled:true,observed_state:{online:true,mqtt_connected:true,trays:[{
          ams_index:0,tray_index:2,loaded:true,observed_rfid_tag:options.tag ?? "TAG-WHITE", match_status:"unknown_rfid",
          filament_type:"PLA",filament_name:"PLA Tough+",color_hex:"#FFFFFF",last_identity_seen_at:options.identityAt ?? observedAt,
          last_empty_seen_at:options.emptyAt,
          last_weight_seen_at:observedAt,remaining_grams:980, remaining_percent:98,tray_weight_g:1000,
        }]}};
      }
      if (options.supportSample) {
        const tray = integrations["printer-1"].observed_state.trays[0];
        Object.assign(tray, {ams_index:33, tray_index:3, filament_type:"PLA-S",
          filament_name:"Support for PLA", tray_weight_g:250, remaining_percent:24,
          remaining_grams:247, last_weight_seen_at:observedAt, last_identity_seen_at:observedAt});
        Object.assign(currentSlot, {ams_id:"printer-1_ams_34", slot_index:4, live_loaded:true,
          live_tray_weight_g:250, live_remaining_percent:24, live_remaining_grams:247,
          live_weight_is_direct:true, live_weight_seen_at:observedAt, live_last_identity_seen_at:observedAt});
        testPrinter.printer.model = "Bambu Lab P3C";
        linkRows[0].master = {...catalogWhite,material:"Support for PLA",filament_name:"Support for PLA",hex_color:"#FFFFFF"};
        Object.assign(catalogWhite,{material:"Support for PLA",filament_name:"Support for PLA (New Version)",
          default_weight:500,hex_color:"#F5F5F5"});
      }
      const rows = options.linkPicker ? linkRows : spools;
      workflow = usePrinterSlotInteractions({
        bambuLiveIntegrations: integrations, busy, canUseClientHostWrite: allow,
        clientHostBaseUrl: host ? "http://" + host : null,
        clientLibraryId: library, clientPrinterSource: cached ? "CACHED" : "LIVE",
        clientReadOnly: Boolean(host), clientTargetGeneration: generation,
        ensureLocalWriteAllowed: allow, librarySyncReady: ready, locale: "en",
        printers: [{ printer: { id: "printer-1", model: "P1S", name: "QA" }, slots: [currentSlot] }],
        reloadData, setBusy: trackBusy, setError: trackError, setInfo: trackInfo,
        spools: compact ? [] : rows, tauri, t,
      });
      snapshot = () => ({ busy, error, info, options: workflow.allowedSpoolsForSlot(current).length, currentRoll: workflow.findSpoolById(current)?.spool.id, catalogOpen: Boolean(workflow.slotCatalogOnboardingPrompt), recovery: workflow.catalogRecovery, rfidPrompt: workflow.rfidOverridePrompt?.spool.spool.id ?? null, prompt: workflow.incomingWeightPrompt });
      return <I18nContext.Provider value={i18n}>
        {options.linkPicker && <table><PrinterSlotCard {...workflow} printer={testPrinter} slot={currentSlot} busy={busy}
          tauri={tauri} clientReadOnly={Boolean(host)} clientPrinterSource={cached ? "CACHED" : "LIVE"} resolvedTheme="light"
          bambuLiveIntegrations={integrations} catalogMasters={options.noCatalog ? [] : options.noSuggestion ? [catalogBlue] : [catalogWhite,catalogBlue]} requestPickerSpools={allow}
          spools={rows} spoolPickerNotice={null} refreshObservedSlot={() => window.printerWeight.render({current:null})} /></table>}
        {options.linkPicker && workflow.slotCatalogOnboardingPrompt && <SlotCatalogOnboardingModal busy={busy} locale="en"
          prompt={workflow.slotCatalogOnboardingPrompt} currentSlot={currentSlot} currentLiveTray={integrations["printer-1"].observed_state.trays[0]}
          onClose={workflow.closeCatalogDialog} onSave={workflow.handleCreateLiveBambuCatalogSpool}
          onBorrowedFromContactChange={allow} onBorrowedFromNameChange={allow} onBorrowedInNoteChange={allow}
          onInitialWeightChange={allow} onLocationChange={allow} onOwnershipTypeChange={allow} />}
        <button onClick={() => workflow.clearPrinterSlot("printer-1", currentSlot)}>Unload</button>
        <button onClick={() => workflow.openWeightPromptForDraft({id:"printer-1"}, currentSlot)}>Update weight</button>
        <button onClick={() => workflow.assignPrinterSlotRoll("printer-1", currentSlot, spools[2])}>Load C</button>
        {workflow.incomingWeightPrompt && <IncomingWeightModal
          amsEstimateAvailable={workflow.liveAmsWeightAvailable} busy={busy} error={error} prompt={workflow.incomingWeightPrompt}
          incomingWeightValue={workflow.incomingWeightValue}
          onIncomingWeightChange={workflow.setIncomingWeightValue}
          onCancel={workflow.cancelIncomingWeightDialog} onSave={() => save()} onAcceptAmsEstimate={accept} />}
      </I18nContext.Provider>;
    }
    const root = createRoot(document.getElementById("root"));
    window.printerWeight = {
      render: patch => { options = { ...options, ...patch }; flushSync(() => root.render(<Harness {...options} />)); },
      reset: () => flushSync(() => workflow.resetPrinterInteractionState()),
      unmount: () => flushSync(() => root.unmount()), save, accept,
      openCatalog: () => flushSync(() => workflow.createLiveBambuCatalogSpool(
        {printer:{id:"printer-1"}}, currentSlot, {loaded:true, observed_rfid_tag:"TAG"},
        { id:"master", filament_name:"PLA", color_name:"Blue", default_weight:750 })),
      captureCatalog: () => { retained = workflow.handleCreateLiveBambuCatalogSpool; },
      saveCatalog: (twice = false) => {
        const save = retained;
        save().finally(() => { settled += 1; });
        if (twice) save().finally(() => { settled += 1; });
      },
      completeBatch: index => writes[index].resolve({batch_id:(writes[index].payload.input.batch ?? writes[index].payload.input).batch_id,spool_ids:["committed"]}),
      openRfid: () => flushSync(() => workflow.openRfidOverrideDialog(
        {printer:{id:"printer-1"}}, currentSlot, {loaded:true, observed_rfid_tag:"TAG"})),
      captureRfid: () => {
        const reviewed = workflow, reviewedSlot = currentSlot;
        const candidate = { ...spools[0], master: { ...spools[0].master, vendor: "Bambu Lab" } };
        retained = { manual: reviewed.handleSaveOverrideRfid, candidate: () =>
          reviewed.registerLiveRfidCandidate({printer:{id:"printer-1"}}, reviewedSlot,
            {loaded:true, observed_rfid_tag:"TAG"}, candidate) };
      },
      submitRfid: action => { retained[action]().finally(() => { settled += 1; }); },
      retain: () => {
        const old = workflow, oldSlot = currentSlot;
        retained = { unload: () => old.clearPrinterSlot("printer-1", oldSlot),
          incoming: () => old.assignPrinterSlotRoll("printer-1", oldSlot, spools[2]),
          cancel: old.cancelIncomingWeightDialog };
      },
      unloadTwice: () => {
        const clear = workflow.clearPrinterSlot;
        clear("printer-1", currentSlot); clear("printer-1", currentSlot);
      },
      invokeRetained: action => flushSync(() => retained[action]()),
      completeWrite: (index,value) => writes[index].resolve(value),
      rejectWrite: (index, code = "printers.slot_operation_stale") =>
        writes[index].reject(JSON.stringify({ code, safe_detail: "private diagnostic text", diagnostic_id: "internal-id" })),
      completeRead: index => reads[index].resolve(),
      rejectRead: index => reads[index].reject(new Error("Refresh failed")),
      snapshot: () => ({ ...snapshot(), writes: writes.map(({ command, payload }) => ({ command, payload })),
        reads: reads.length, feedback: [...feedback], settled }),
    };
    window.printerWeight.render({});
  `;
  const result = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false,
    logLevel: "error", define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [{ name: "printer-weight-harness", resolveId: (id: string) => id === entry ? entry : null,
      load: (id: string) => id === entry ? source : null }, react()],
    build: { write: false, minify: false, emptyOutDir: false,
      lib: { entry, formats: ["iife"], name: "PrinterWeightHarness" } },
  });
  const script = (Array.isArray(result) ? result : [result]).flatMap(result => result.output)
    .find(output => output.type === "chunk" && output.isEntry)?.code;
  assert.ok(script);
  return script;
}

async function openMeasuredWeight(page: Page) {
  await page.getByRole("button", { name: "Update weight", exact: true }).click();
  await page.getByRole("spinbutton").fill("600");
}

async function save(page: Page, expectedWrites: number) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForFunction(`printerWeight.snapshot().writes.length === ${expectedWrites}`);
}

async function complete(page: Page, index = 0) {
  await page.evaluate(`printerWeight.completeWrite(${index})`);
  await page.waitForFunction(`printerWeight.snapshot().reads === ${index + 1}`);
  await page.evaluate(`printerWeight.completeRead(${index})`);
  await page.waitForFunction("!printerWeight.snapshot().busy");
}

const clearOperation = {
  printer_id: "printer-1", slot_id: "slot-1", expected_current_spool_id: "A",
  target_spool_id: null, outgoing_measured_total_g: null, incoming_measured_total_g: null,
};

test("rendered printer weight operations keep the original roll and session", async context => {
  const script = await buildPrinterWeightHarness();
  const browser = await chromium.launch({ headless: true });
  try {
    async function scenario(name: string, run: (page: Page) => Promise<void>) {
      await context.test(name, async () => {
        const page = await browser.newPage();
        page.setDefaultTimeout(5_000);
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        try {
          await page.route("http://localhost/printer", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
          await page.goto("http://localhost/printer");
          await page.addScriptTag({ content: script });
          await run(page);
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });
    }

    const rfidCommand = "update_library_sync_host_spool_rfid_tag";
    const assignmentCommand = "assign_library_sync_host_printer_slot";
    const switchAwayAndBack = async (page: Page) => {
      await page.evaluate("printerWeight.render({host:'b',generation:2})");
      await page.evaluate("printerWeight.render({host:'a',generation:3})");
    };
    const startRfid = async (page: Page, action: "manual" | "candidate") => {
      await page.evaluate(`printerWeight.render({rfid:true, host:'a', current:${action === "manual" ? "'A'" : "null"}})`);
      if (action === "manual") await page.evaluate("printerWeight.openRfid()");
      await page.evaluate("printerWeight.captureRfid()");
    };

    async function openFieldPicker(page: Page, patch: Record<string, unknown> = {}) {
      await page.evaluate(options => (window as unknown as {printerWeight:{render(data:unknown):void}}).printerWeight.render(options), {
        current:null, linkPicker:true, modernRfid:true, ...patch,
      });
      await page.getByRole("button",{name:/^Link observed roll/}).click();
      return page.getByRole("dialog");
    }
    async function reportSameTag(page: Page, fields: Record<string, string>) {
      await page.evaluate(fields => (window as unknown as {printerWeight:{render(data:unknown):void}}).printerWeight.render(fields), fields);
    }
    const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    for (const action of ["existing", "catalog"]) {
      await scenario(`normal re-observations keep the reviewed reading in the ${action} registration`, async page => {
        const first = secondsAgo(90);
        const picker = await openFieldPicker(page, {identityAt:first});
        await reportSameTag(page, {identityAt:secondsAgo(60)});
        if (action === "catalog") {
          await picker.getByRole("button", {name:"Bambu catalog"}).click();
          await picker.getByRole("button", {name:"Add + save RFID", exact:true}).click();
          await reportSameTag(page, {identityAt:secondsAgo(30)});
        }
        const saveLabel = action === "catalog" ? "Add + save RFID" : "Save RFID";
        await page.getByRole("dialog").getByRole("button", {name:saveLabel, exact:true}).click();
        await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
        const [write] = (await page.evaluate("printerWeight.snapshot()")).writes;
        const observation = action === "catalog" ? write.payload.input.ams_assignment : write.payload.input.observation;
        assert.equal(observation.rfid_tag, "TAG-WHITE");
        assert.equal(observation.observed_at, first);
      });
    }
    await scenario("a manual clear invalidates both open picker actions even after the same tag returns, reopening reviews its new reading", async page => {
      const picker = await openFieldPicker(page, {identityAt:secondsAgo(90)});
      const latest = secondsAgo(30);
      await reportSameTag(page, {clearedAt:secondsAgo(60), identityAt:latest});
      assert.match(await picker.innerText(), /Reopen the slot action/);
      assert.equal(await picker.getByRole("button", {name:"Save RFID", exact:true}).count(), 0);
      assert.equal(await picker.getByRole("button", {name:"Add + save RFID", exact:true}).count(), 0);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, 0);
      await picker.getByRole("button", {name:"Close", exact:true}).click();
      await page.getByRole("button", {name:/^Link observed roll/}).click();
      await picker.getByRole("button", {name:"Save RFID", exact:true}).click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const [write] = (await page.evaluate("printerWeight.snapshot()")).writes;
      assert.equal(write.payload.input.observation.observed_at, latest);
    });
    await scenario("a physical removal invalidates the catalog confirmation even if the same tag is already back", async page => {
      const picker = await openFieldPicker(page, {identityAt:secondsAgo(90)});
      await picker.getByRole("button", {name:"Bambu catalog"}).click();
      await picker.getByRole("button", {name:"Add + save RFID", exact:true}).click();
      await reportSameTag(page, {emptyAt:secondsAgo(60), identityAt:secondsAgo(30)});
      const modal = page.getByRole("dialog");
      assert.match(await modal.innerText(), /Reopen the slot action/);
      assert.equal(await modal.getByRole("button", {name:"Add + save RFID", exact:true}).isEnabled(), false);
      await page.evaluate("printerWeight.captureCatalog(); printerWeight.saveCatalog()");
      await page.waitForFunction("printerWeight.snapshot().settled === 1");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, 0);
    });
    await scenario("A3 picker filters color-near untagged Tough+ rolls and sends one atomic Host link without an outgoing weight write", async page => {
      const picker = await openFieldPicker(page, {host:"a"});
      assert.equal(await picker.getByRole("button",{name:"Save RFID",exact:true}).count(),1);
      assert.doesNotMatch(await picker.innerText(),/Orange|#B\b|#C\b|Empty slot/);
      assert.match(await picker.innerText(),/PLA Tough\+.*White/s);
      await picker.getByRole("button",{name:"Save RFID",exact:true}).click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const [write] = (await page.evaluate("printerWeight.snapshot()")).writes;
      assert.equal(write.command,"register_library_sync_host_existing_spool_rfid");
      const registration=write.payload.input.batch;
      assert.equal(registration.spool_id,"A");
      assert.equal(registration.assign_empty_slot,true);
      assert.equal(registration.observation.rfid_tag,"TAG-WHITE");
    });
    await scenario("P3C support search links an existing roll and keeps catalog creation separate", async page => {
      const picker = await openFieldPicker(page, {host:"a", supportSample:true});
      assert.match(await picker.innerText(), /Support for PLA.*White.*#A.*500 g/s);
      assert.doesNotMatch(await picker.innerText(), /Add \+ save RFID|New Version/);
      const search = picker.getByRole("searchbox", {name:"Search available rolls"});
      await search.fill("New Version");
      assert.match(await picker.innerText(), /No results/);
      assert.equal(await picker.getByRole("button", {name:"Add + save RFID"}).count(), 0);
      await search.fill("#A");
      await picker.getByRole("button", {name:"Bambu catalog"}).click();
      assert.match(await picker.innerText(), /Add spool to inventory.*New Version.*#F5F5F5/s);
      assert.equal(await picker.getByRole("button", {name:"Save RFID",exact:true}).count(), 0);
      await picker.getByRole("button", {name:/^Inventory/}).click();
      assert.equal(await search.inputValue(), "#A");
      await picker.getByRole("button",{name:"Save RFID",exact:true}).click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const [write] = (await page.evaluate("printerWeight.snapshot()")).writes;
      assert.equal(write.command, "register_library_sync_host_existing_spool_rfid");
      assert.equal(write.payload.input.batch.spool_id, "A");
    });
    await scenario("P3C catalog review distinguishes 500 g in the catalog from a 250 g sample with 247 g remaining", async page => {
      const picker = await openFieldPicker(page, {host:"a", supportSample:true});
      await picker.getByRole("button", {name:"Bambu catalog"}).click();
      await picker.getByRole("button",{name:"Add + save RFID",exact:true}).click();
      const modal = page.getByRole("dialog");
      assert.match(await modal.innerText(), /Bambu catalog · 500 g/);
      assert.match(await modal.innerText(), /AMS estimate: 247 g \/ 250 g · 98\.8%/);
      assert.equal(await modal.getByRole("spinbutton").inputValue(), "250");
      await modal.getByRole("button",{name:"Add + save RFID",exact:true}).click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const [write] = (await page.evaluate("printerWeight.snapshot()")).writes;
      assert.equal(write.command, "create_library_sync_host_catalog_spool_batch");
      assert.equal(write.payload.input.batch.initial_weight_g, 250);
    });
    await scenario("A3 catalog action opens a prefilled registration and commits creation, RFID and slot together", async page => {
      const picker = await openFieldPicker(page);
      await picker.getByRole("button", {name:"Bambu catalog"}).click();
      await picker.getByRole("button",{name:"Add + save RFID",exact:true}).click();
      const modal=page.getByRole("dialog");
      assert.match(await modal.innerText(),/PLA Tough\+/);
      assert.match(await modal.innerText(),/TAG-WHITE/);
      assert.match(await modal.innerText(),/980 g/);
      assert.equal(await modal.getByRole("spinbutton").inputValue(),"1000");
      await modal.getByRole("button",{name:"Add + save RFID",exact:true}).click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const [write]=(await page.evaluate("printerWeight.snapshot()")).writes;
      assert.equal(write.command,"create_catalog_spool_batch");
      assert.deepEqual(write.payload.input.master_ids,["tough-white"]);
      assert.equal(write.payload.input.initial_weight_g,1000);
      assert.equal(write.payload.input.ams_assignment.rfid_tag,"TAG-WHITE");
    });
    for (const noSuggestion of [true,false]) {
      await scenario(`browse or search the actual Bambu catalog for a different explicitly selected product (no suggestion: ${noSuggestion})`, async page => {
        const picker=await openFieldPicker(page,{noSuggestion});
        await picker.getByRole("button", {name:"Bambu catalog"}).click();
        if (!noSuggestion) {
          assert.doesNotMatch(await picker.innerText(),/Cobalt/);
          await picker.getByRole("button",{name:"Show all",exact:true}).click();
        }
        assert.match(await picker.innerText(),/Cobalt/);
        await picker.getByRole("searchbox").fill("Cobalt");
        await picker.getByRole("button",{name:"Add + save RFID",exact:true}).click();
        const modal=page.getByRole("dialog");
        assert.match(await modal.innerText(),/Cobalt/);
        assert.match(await modal.innerText(),/TAG-WHITE/);
        await modal.getByRole("button",{name:"Add + save RFID",exact:true}).click();
        await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
        const [write]=(await page.evaluate("printerWeight.snapshot()")).writes;
        assert.deepEqual(write.payload.input.master_ids,["silk-cobalt"]);
        assert.equal(write.payload.input.ams_assignment.rfid_tag,"TAG-WHITE");
      });
    }
    await scenario("unknown RFID picker refreshes an occupied slot and invalidates an open review when the observed tag changes", async page => {
      const picker=await openFieldPicker(page,{current:"B"});
      assert.equal(await picker.getByRole("button",{name:"Save RFID",exact:true}).isEnabled(),false);
      await picker.getByRole("button",{name:"Refresh",exact:true}).click();
      assert.match(await picker.getByRole("status").innerText(), /Reopen the slot action/);
      assert.equal(await picker.getByRole("button",{name:"Save RFID",exact:true}).count(),0);
      await picker.getByRole("button",{name:"Close",exact:true}).click();
      await page.getByRole("button",{name:/^Link observed roll/}).click();
      assert.equal(await picker.getByRole("button",{name:"Save RFID",exact:true}).isEnabled(),true);
      await page.evaluate("printerWeight.render({tag:'NEXT-TAG'})");
      assert.equal(await picker.getByRole("button",{name:"Save RFID",exact:true}).count(),0);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length,0);
    });
    await scenario("picker registration on a legacy Host sends no non-atomic write", async page => {
      const picker=await openFieldPicker(page,{host:"a",legacy:true,modernRfid:false});
      await picker.getByRole("button",{name:"Save RFID",exact:true}).click();
      await page.waitForFunction("!printerWeight.snapshot().busy && printerWeight.snapshot().error");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length,0);
      await picker.getByRole("button", {name:"Bambu catalog"}).click();
      await picker.getByRole("button",{name:"Add + save RFID",exact:true}).click();
      await page.getByRole("dialog").getByRole("button",{name:"Add + save RFID",exact:true}).click();
      await page.waitForFunction("!printerWeight.snapshot().busy && printerWeight.snapshot().error");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length,0);
    });
    await scenario("a tag claimed under different casing blocks a duplicate and a missing catalog product has no create action", async page => {
      const picker=await openFieldPicker(page,{claimed:true});
      assert.match(await picker.innerText(),/RFID registered/);
      assert.equal(await picker.getByRole("button",{name:"Save RFID",exact:true}).isEnabled(),false);
      await picker.getByRole("button", {name:"Bambu catalog"}).click();
      assert.equal(await picker.getByRole("button",{name:"Add + save RFID",exact:true}).isEnabled(),false);
      await page.evaluate("printerWeight.render({claimed:false,noCatalog:true})");
      assert.match(await picker.innerText(),/No results/);
      assert.equal(await picker.getByRole("button",{name:"Add + save RFID",exact:true}).count(),0);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length,0);
    });

    async function openCatalog(page: Page, legacy = false) {
      // Use a real storage origin so recovery survives a dialog remount.
      await page.route("http://localhost/ams-test", route => route.fulfill({contentType:"text/html", body:'<div id="root"></div>'}));
      await page.goto("http://localhost/ams-test");
      await page.addScriptTag({content:script});
      await page.evaluate(`printerWeight.render({host:'a',current:null,rfid:true,legacy:${legacy}}); printerWeight.openCatalog(); printerWeight.captureCatalog()`);
    }
    await scenario("AMS double click sends once and a lost response retries the immutable batch", async page => {
      await openCatalog(page);
      await page.evaluate("printerWeight.saveCatalog(true)");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      await page.evaluate("printerWeight.rejectWrite(0,'common.internal')");
      await page.waitForFunction("printerWeight.snapshot().settled === 2");
      await page.evaluate("printerWeight.reset(); printerWeight.openCatalog(); printerWeight.captureCatalog(); printerWeight.saveCatalog()");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 2");
      const state = await page.evaluate("printerWeight.snapshot()");
      assert.deepEqual(state.writes[1],state.writes[0]);
      assert.equal(state.writes[0].command,"create_library_sync_host_catalog_spool_batch");
      await page.evaluate("printerWeight.completeBatch(1)");
      await page.waitForFunction("printerWeight.snapshot().reads === 1");
      await page.evaluate("printerWeight.completeRead(0)");
      await page.waitForFunction("!printerWeight.snapshot().busy");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).catalogOpen,false);
    });
    await scenario("local AMS registration uses the reviewed library and a single batch", async page => {
      await openCatalog(page);
      await page.evaluate("printerWeight.render({host:null,generation:2,ams:true});printerWeight.openCatalog();printerWeight.captureCatalog();printerWeight.saveCatalog(true)");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const { writes } = await page.evaluate("printerWeight.snapshot()");
      assert.equal(writes[0].command, "create_catalog_spool_batch");
      assert.equal(writes[0].payload.expectedLibraryId, "library-A");
      assert.equal(writes[0].payload.expectedTargetGeneration, 2);
      await page.evaluate("printerWeight.completeBatch(0)");
      await page.waitForFunction("printerWeight.snapshot().reads === 1");
    });
    await scenario("an older Host completes creation, RFID and assignment in order", async page => {
      await openCatalog(page, true);
      await page.evaluate("printerWeight.saveCatalog()");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      await page.evaluate("printerWeight.completeWrite(0, 'legacy-spool')");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 2");
      await page.evaluate("printerWeight.completeWrite(1)");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 3");
      await page.evaluate("printerWeight.completeWrite(2)");
      await page.waitForFunction("printerWeight.snapshot().reads === 1");
      const { writes } = await page.evaluate("printerWeight.snapshot()");
      assert.deepEqual(writes.map((w: { command: string }) => w.command),
        ["create_library_sync_host_spool", "update_library_sync_host_spool_rfid_tag", "assign_library_sync_host_printer_slot"]);
    });
    await scenario("AMS ignores A–B–A before confirmation and after an in-flight commit", async page => {
      await openCatalog(page);
      await switchAwayAndBack(page);
      await page.evaluate("printerWeight.saveCatalog()");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length,0);
      await page.evaluate("printerWeight.openCatalog(); printerWeight.captureCatalog(); printerWeight.saveCatalog()");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      await page.evaluate("printerWeight.render({host:'b',generation:4});printerWeight.render({host:'a',generation:5});printerWeight.openCatalog();printerWeight.completeBatch(0)");
      await page.waitForFunction("printerWeight.snapshot().settled === 2");
      const state = await page.evaluate("printerWeight.snapshot()");
      assert.equal(state.reads,0);
      assert.equal(state.catalogOpen,true);
      assert.equal(state.info,null);
    });
    await scenario("an older Host with an uncertain create cannot receive a second create", async page => {
      await openCatalog(page,true);
      await page.evaluate("printerWeight.saveCatalog(true)");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      await page.evaluate("printerWeight.rejectWrite(0,'common.internal')");
      await page.waitForFunction("printerWeight.snapshot().settled === 2");
      await page.evaluate("printerWeight.reset(); printerWeight.openCatalog(); printerWeight.captureCatalog(); printerWeight.saveCatalog()");
      await page.waitForFunction("printerWeight.snapshot().settled === 3");
      const state = await page.evaluate("printerWeight.snapshot()");
      assert.equal(state.recovery.legacy,true);
      assert.deepEqual(state.writes.map((w:{command:string})=>w.command),["create_library_sync_host_spool"]);
    });
    await scenario("an offline capability check can reconnect to an older Host and save", async page => {
      await startRfid(page, "manual");
      await page.evaluate("printerWeight.render({preflightFailure:true});printerWeight.submitRfid('manual')");
      await page.waitForFunction("printerWeight.snapshot().settled === 1");
      await page.evaluate("printerWeight.render({preflightFailure:false});printerWeight.submitRfid('manual')");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes[0].command, rfidCommand);
    });
    await scenario("local manual confirmation only updates the assigned spool", async page => {
      await page.evaluate("printerWeight.render({rfid:true,host:null,current:'A'});printerWeight.openRfid();printerWeight.captureRfid();printerWeight.submitRfid('manual')");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const { command, payload } = (await page.evaluate("printerWeight.snapshot()")).writes[0];
      assert.equal(command, "register_existing_spool_rfid");
      assert.equal(payload.input.assign_empty_slot, false);
      assert.equal(payload.expectedTargetGeneration, 1);
      await page.evaluate(`printerWeight.completeWrite(0,{batch_id:${JSON.stringify(payload.input.request_id)},spool_ids:["A"]})`);
      await page.waitForFunction("printerWeight.snapshot().reads === 1");
    });
    for (const action of ["manual", "candidate"] as const) {
      await scenario(action + " uses one atomic RFID write and recovers the same request after a lost reply", async page => {
        await startRfid(page, action);
        await page.evaluate("printerWeight.render({modernRfid:true})");
        await page.evaluate(`printerWeight.submitRfid('${action}');printerWeight.submitRfid('${action}')`);
        await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
        await page.evaluate("printerWeight.rejectWrite(0,'common.internal')");
        await page.waitForFunction("printerWeight.snapshot().settled === 2");
        await startRfid(page, action);
        await page.evaluate(`printerWeight.submitRfid('${action}')`);
        await page.waitForFunction("printerWeight.snapshot().writes.length === 2");
        const { writes } = await page.evaluate("printerWeight.snapshot()");
        assert.deepEqual(writes[0], writes[1]);
        assert.equal(writes[0].command, "register_library_sync_host_existing_spool_rfid");
        const request = writes[0].payload.input.batch;
        assert.equal(request.assign_empty_slot, action === "candidate");
        assert.equal(request.spool_id, "A");
        await switchAwayAndBack(page);
        await page.evaluate(`printerWeight.completeWrite(1,{batch_id:${JSON.stringify(request.request_id)},spool_ids:["A"]})`);
        await page.waitForFunction("printerWeight.snapshot().settled === 3");
        const state = await page.evaluate("printerWeight.snapshot()");
        assert.equal(state.reads,0);
        assert.equal(state.info,null);
      });
      await scenario(action + " ignores confirmation retained across A–B–A", async page => {
        await startRfid(page, action);
        await switchAwayAndBack(page);
        await page.evaluate(`printerWeight.submitRfid('${action}')`);
        await page.waitForFunction("printerWeight.snapshot().settled === 1");
        const state = await page.evaluate("printerWeight.snapshot()");
        assert.deepEqual(state.writes, []);
        assert.equal(state.reads, 0);
      });
      await scenario(action + " cannot change the new dialog when an old refresh settles", async page => {
        await startRfid(page, action);
        await page.evaluate(`printerWeight.submitRfid('${action}')`);
        await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
        await page.evaluate("printerWeight.completeWrite(0)");
        if (action === "candidate") {
          await page.waitForFunction("printerWeight.snapshot().writes.length === 2");
          await page.evaluate("printerWeight.completeWrite(1)");
        }
        await page.waitForFunction("printerWeight.snapshot().reads === 1");
        const original = await page.evaluate("printerWeight.snapshot()");
        assert.deepEqual(original.writes.map((w: {command:string}) => w.command),
          action === "candidate" ? [rfidCommand, assignmentCommand] : [rfidCommand]);
        for (const write of original.writes) {
          assert.equal(write.payload.input.expected_target_generation, 1);
          assert.equal(write.payload.input.spool_id, "A");
        }
        await switchAwayAndBack(page);
        await page.evaluate("printerWeight.render({current:'B'}); printerWeight.openRfid(); printerWeight.captureRfid(); printerWeight.submitRfid('manual')");
        await page.waitForFunction("printerWeight.snapshot().busy");
        await page.evaluate(action === "manual" ? "printerWeight.completeRead(0)" : "printerWeight.rejectRead(0)");
        await page.waitForFunction("printerWeight.snapshot().settled === 1");
        const current = await page.evaluate("printerWeight.snapshot()");
        assert.equal(current.rfidPrompt, "B");
        assert.equal(current.busy, true);
        assert.equal(current.info, null);
        assert.equal(current.error, null);
        assert.equal(current.writes.at(-1).payload.input.expected_target_generation, 3);
      });
    }
    await scenario("A–B–A after RFID prevents a suggested AMS assignment", async page => {
      await startRfid(page, "candidate");
      await page.evaluate("printerWeight.submitRfid('candidate')");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      await switchAwayAndBack(page);
      await page.evaluate("printerWeight.completeWrite(0)");
      await page.waitForFunction("printerWeight.snapshot().settled === 1");
      const state = await page.evaluate("printerWeight.snapshot()");
      assert.deepEqual(state.writes.map((w: {command:string}) => w.command), [rfidCommand]);
      assert.equal(state.reads, 0);
      assert.equal(state.info, null);
    });

    await scenario("compact manual assignments preserve the weight dialog without supplying replacement candidates", async page => {
      for (const cached of [false, true]) {
        await page.evaluate(`printerWeight.render({ compact: true, host: 'printer-a', cached: ${cached} })`);
        assert.equal((await page.evaluate("printerWeight.snapshot()")).options, 0);
        await page.getByRole("button", { name: "Update weight", exact: true }).click();
        assert.equal(await page.getByRole("spinbutton").inputValue(), "459");
        assert.equal((await page.evaluate("printerWeight.snapshot()")).prompt.targetSpoolId, "A");
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
      }
    });

    await scenario("an observed tray cannot use a manual assignment in place of unavailable inventory", async page => {
      await page.evaluate("printerWeight.render({ compact: true, ams: true, cached: true, host: 'printer-a' })");
      const state = await page.evaluate("printerWeight.snapshot()");
      assert.equal(state.currentRoll, undefined);
      assert.equal(state.options, 0);
    });

    await scenario("a silent slot replacement rejects the old measured roll without writes", async page => {
      await openMeasuredWeight(page);
      await page.evaluate("printerWeight.render({ current: 'B' })");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      const state = await page.evaluate("printerWeight.snapshot()");
      assert.equal(state.prompt.expectedCurrentSpoolId, "A");
      assert.match(state.error, /roll in this slot changed/);
      assert.deepEqual(state.writes, []);
      assert.equal(await page.getByRole("dialog").count(), 1);
      assert.match(await page.getByRole("dialog").getByRole("alert").innerText(), /roll in this slot changed/);
      assert.equal(await page.getByRole("spinbutton").inputValue(), "600");
    });

    await scenario("a rejected unload can be retried explicitly with the reviewed source and no weights", async page => {
      const unload = page.getByRole("button", { name: "Unload", exact: true });
      await unload.click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      assert.equal(await page.getByRole("dialog").count(), 0);
      await page.evaluate("printerWeight.rejectWrite(0)");
      await page.waitForFunction("!printerWeight.snapshot().busy");
      assert.match((await page.evaluate("printerWeight.snapshot()")).error, /roll in this slot changed/);
      await unload.click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 2");
      const { writes } = await page.evaluate("printerWeight.snapshot()");
      assert.deepEqual(writes, [0, 1].map(() => ({
        command: "operate_printer_slot",
        payload: { expectedLibraryId: "library-A", expectedTargetGeneration: 1, input: clearOperation },
      })));
      await page.evaluate("printerWeight.completeWrite(1)");
      await page.waitForFunction("printerWeight.snapshot().reads === 1");
      await page.evaluate("printerWeight.completeRead(0)");
      await page.waitForFunction("!printerWeight.snapshot().busy");
    });

    await scenario("validation stays visible in the dialog and fresh prompts clear obsolete feedback", async page => {
      await openMeasuredWeight(page);
      await page.getByRole("spinbutton").fill("");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      assert.match(await page.getByRole("dialog").getByRole("alert").innerText(), /Weight value is invalid/);
      assert.deepEqual((await page.evaluate("printerWeight.snapshot()")).writes, []);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("button", { name: "Update weight", exact: true }).click();
      assert.equal(await page.getByRole("dialog").getByRole("alert").count(), 0);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).error, null);
      await page.getByRole("spinbutton").fill("");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      assert.match(await page.getByRole("dialog").getByRole("alert").innerText(), /Weight value is invalid/);
      assert.equal(await page.getByRole("spinbutton").inputValue(), "");
    });

    await scenario("an unsupported Host shows a safe actionable error beside the retained weights", async page => {
      await page.evaluate("printerWeight.render({ host: 'old-host' })");
      await openMeasuredWeight(page);
      await save(page, 1);
      await page.evaluate("printerWeight.rejectWrite(0, 'printers.slot_operation_host_unsupported')");
      await page.waitForFunction("!printerWeight.snapshot().busy");
      const message = await page.getByRole("dialog").getByRole("alert").innerText();
      assert.equal(message, "Upgrade the Host before changing printer slots or their weights. No changes were sent.");
      assert.doesNotMatch(message, /printers\.|private diagnostic|internal-id/);
      assert.equal(await page.getByRole("spinbutton").inputValue(), "600");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).reads, 0);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, 1);
    });

    await scenario("same-roll updates retry absolute measurements and stay completed after a refresh failure", async page => {
      await page.evaluate("printerWeight.render({ compact: true })");
      await page.getByRole("button", { name: "Update weight", exact: true }).click();
      await page.getByRole("spinbutton").fill("600");
      await save(page, 1);
      await page.evaluate("printerWeight.rejectWrite(0, 'common.invalid_request')");
      await page.waitForFunction("!printerWeight.snapshot().busy");
      await save(page, 2);
      const operation = { ...clearOperation, target_spool_id: "A", outgoing_measured_total_g: null,
        incoming_measured_total_g: 600 };
      assert.deepEqual((await page.evaluate("printerWeight.snapshot()")).writes,
        [0, 1].map(() => ({ command: "operate_printer_slot", payload: { expectedLibraryId: "library-A", expectedTargetGeneration: 1, input: operation } })));
      await page.evaluate("printerWeight.completeWrite(1)");
      await page.waitForFunction("printerWeight.snapshot().reads === 1");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.equal(await page.getByRole("dialog").count(), 0);
      await page.evaluate("printerWeight.rejectRead(0)");
      await page.waitForFunction("!printerWeight.snapshot().busy");
      const state = await page.evaluate("printerWeight.snapshot()");
      assert.equal(state.prompt, null);
      assert.equal(state.info, "Printer slot updated.");
      assert.equal(state.error, "Failed to load printer overview.");
      await page.evaluate("printerWeight.save()");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, 2);
    });

    await scenario("same-turn submissions share one synchronous write lock", async page => {
      await openMeasuredWeight(page);
      await page.evaluate("printerWeight.save(2)");
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      await page.waitForFunction("printerWeight.snapshot().busy");
      assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);
      await complete(page);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, 1);
    });

    await scenario("P3C direct grams in the weight dialog are net grams even above the automatic threshold", async page => {
      await page.evaluate("printerWeight.render({ams:true,supportSample:true,host:'a'})");
      await page.getByRole("button", { name: "Update weight", exact: true }).click();
      const estimate = page.getByTestId("printer-ams-weight-estimate");
      assert.match(await estimate.innerText(), /98\.8%/);
      assert.match(await estimate.innerText(), /500 g → 247 g/);
      assert.match(await estimate.innerText(), /250 g/);
      await estimate.getByRole("button", { name:"Use AMS estimate" }).click();
      await page.waitForFunction("printerWeight.snapshot().writes.length === 1");
      const [write] = (await page.evaluate("printerWeight.snapshot()")).writes;
      assert.equal(write.command, "accept_library_sync_host_bambu_live_weight_estimate");
      assert.equal(write.payload.input.expected_remaining_grams, 247);
      assert.equal(write.payload.input.expected_current_grams, 500);
    });

    for (const host of [null, "host-A"]) await scenario(`AMS acceptance and manual Save share the same reviewed target and lock on ${host ?? "local"}`, async page => {
      await page.evaluate(`printerWeight.render({ ams: true, host: ${JSON.stringify(host)}, generation: 5 })`);
      await page.getByRole("button", { name: "Update weight", exact: true }).click();
      await page.getByRole("button", { name: "Use AMS estimate", exact: true }).waitFor();
      await page.evaluate("printerWeight.accept(); printerWeight.accept(); printerWeight.save()");
      await page.waitForFunction("printerWeight.snapshot().busy");
      const { writes } = await page.evaluate("printerWeight.snapshot()");
      assert.equal(writes.length, 1);
      assert.equal(writes[0].command, host ? "accept_library_sync_host_bambu_live_weight_estimate" : "accept_bambu_live_weight_estimate");
      const payload = writes[0].payload;
      assert.equal(host ? payload.input.expected_target_generation : payload.expectedTargetGeneration, 5);
      assert.equal(host ? payload.input.expected_library_id : payload.expectedLibraryId, "library-A");
      assert.equal(writes[0].payload.input.spool_id, "A");
      assert.equal(writes[0].payload.input.expected_remaining_grams, 400);
      await complete(page);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).info,
        "Weight updated from the current AMS estimate.");
    });

    for (const host of [null, "host-A"]) {
      await scenario(`assign, replace and unload write once without weighing on ${host ?? "local"}`, async page => {
        const actions = [
          { current: null, button: "Load C", target: "C", ams: false, confirmed: false, cached: false },
          { current: "A", button: "Load C", target: "C", ams: true, confirmed: false, cached: false },
          { current: "A", button: "Unload", target: null, ams: true, confirmed: true, cached: false },
          { current: "C", button: "Unload", target: null, ams: true, confirmed: true, cached: true },
        ];
        for (const [index, action] of actions.entries()) {
          await page.evaluate(settings => {
            (window as unknown as { printerWeight: { render(patch: unknown): void } }).printerWeight.render(settings);
          }, { ...action, host });
          await page.getByRole("button", { name: action.button, exact: true }).click();
          await page.waitForFunction(`printerWeight.snapshot().writes.length === ${index + 1}`);
          assert.equal(await page.getByRole("dialog").count(), 0);
          const write = (await page.evaluate("printerWeight.snapshot()")).writes[index];
          assert.equal(write.command, host ? "operate_library_sync_host_printer_slot" : "operate_printer_slot");
          assert.deepEqual(host ? write.payload.input.operation : write.payload.input, {
            ...clearOperation, expected_current_spool_id: action.current, target_spool_id: action.target,
          });
          await complete(page, index);
        }
        await page.evaluate("printerWeight.render({current:'C'})");
        await page.getByRole("button", { name: "Load C", exact: true }).click();
        assert.equal(await page.getByRole("dialog").count(), 0);
        assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, actions.length);
      });
    }

    await scenario("two direct unload actions in the same turn share the write lock", async page => {
      await page.evaluate("printerWeight.unloadTwice()");
      await page.waitForFunction("printerWeight.snapshot().busy");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, 1);
      assert.equal(await page.getByRole("dialog").count(), 0);
      await complete(page);
    });

    for (const [name, patch] of Object.entries({
      Host: { host: "host-B" }, library: { library: "library-B" },
      generation: { generation: 2 }, role: { host: null },
      readiness: { ready: false }, runtime: { tauri: false },
    })) {
      await scenario(`${name} changes invalidate pending writes and close the old prompt`, async page => {
        await page.evaluate("printerWeight.render({ host: 'host-A' })");
        await openMeasuredWeight(page);
        await save(page, 1);
        assert.deepEqual((await page.evaluate("printerWeight.snapshot()")).writes[0], {
          command: "operate_library_sync_host_printer_slot", payload: { input: {
            base_url: "http://host-A", expected_library_id: "library-A", expected_target_generation: 1,
            operation: { ...clearOperation, target_spool_id: "A", incoming_measured_total_g: 600 },
          } },
        });
        await page.evaluate(patch => {
          const api = (window as unknown as { printerWeight: { render: (patch: unknown) => void } }).printerWeight;
          api.render(patch);
        }, patch);
        assert.equal(await page.getByRole("dialog").count(), 0);
        const before = await page.evaluate("printerWeight.snapshot()");
        assert.equal(before.busy, false);
        await page.evaluate("printerWeight.completeWrite(0)");
        await page.waitForFunction("printerWeight.snapshot().settled === 1");
        const after = await page.evaluate("printerWeight.snapshot()");
        assert.deepEqual(after.feedback, before.feedback);
        assert.equal(after.reads, 0);
      });
    }

    await scenario("old success and failure cannot close or unlock a reopened dialog", async page => {
      await openMeasuredWeight(page);
      await save(page, 1);
      await page.evaluate("printerWeight.reset()");
      await page.evaluate("printerWeight.render({ current: 'C' })");
      await openMeasuredWeight(page);
      await save(page, 2);
      await page.evaluate("printerWeight.completeWrite(0)");
      await page.waitForFunction("printerWeight.snapshot().settled === 1");
      let state = await page.evaluate("printerWeight.snapshot()");
      assert.equal(state.busy, true);
      assert.equal(state.prompt.targetSpoolId, "C");
      assert.equal(state.reads, 0);
      assert.equal(state.info, null);
      await page.evaluate("printerWeight.reset()");
      await openMeasuredWeight(page);
      await page.evaluate("printerWeight.rejectWrite(1)");
      await page.waitForFunction("printerWeight.snapshot().settled === 2");
      state = await page.evaluate("printerWeight.snapshot()");
      assert.equal(state.prompt.targetSpoolId, "C");
      assert.equal(state.error, null);
      assert.equal(state.busy, false);
    });

    await scenario("retained openers cannot cross scopes and an old Cancel cannot close a new dialog", async page => {
      await openMeasuredWeight(page);
      await page.evaluate("printerWeight.retain()");
      await page.evaluate("printerWeight.render({ host: 'host-B' })");
      await page.evaluate("printerWeight.render({ host: null })");
      await page.evaluate("printerWeight.invokeRetained('unload'); printerWeight.invokeRetained('incoming')");
      assert.equal(await page.getByRole("dialog").count(), 0);
      assert.equal((await page.evaluate("printerWeight.snapshot()")).writes.length, 0);
      await page.evaluate("printerWeight.render({ current: 'C' })");
      await openMeasuredWeight(page);
      await page.evaluate("printerWeight.invokeRetained('cancel')");
      assert.equal((await page.evaluate("printerWeight.snapshot()")).prompt.targetSpoolId, "C");
      assert.equal(await page.getByRole("dialog").count(), 1);
    });

    await scenario("late refresh failure after a new session does not replace its feedback", async page => {
      await openMeasuredWeight(page);
      await save(page, 1);
      await page.evaluate("printerWeight.completeWrite(0)");
      await page.waitForFunction("printerWeight.snapshot().reads === 1");
      await page.evaluate("printerWeight.render({ generation: 2 })");
      await openMeasuredWeight(page);
      const before = await page.evaluate("printerWeight.snapshot()");
      await page.evaluate("printerWeight.rejectRead(0)");
      await page.waitForFunction("printerWeight.snapshot().settled === 1");
      const after = await page.evaluate("printerWeight.snapshot()");
      assert.deepEqual(after.feedback, before.feedback);
      assert.equal(after.prompt.expectedCurrentSpoolId, "A");
    });

    await scenario("unmount suppresses refreshes and shared-state callbacks from a pending write", async page => {
      await openMeasuredWeight(page);
      await save(page, 1);
      await page.evaluate("printerWeight.unmount()");
      const before = await page.evaluate("printerWeight.snapshot()");
      await page.evaluate("printerWeight.completeWrite(0)");
      await page.waitForFunction("printerWeight.snapshot().settled === 1");
      const after = await page.evaluate("printerWeight.snapshot()");
      assert.deepEqual(after.feedback, before.feedback);
      assert.equal(after.reads, 0);
    });
  } finally { await browser.close(); }
});
