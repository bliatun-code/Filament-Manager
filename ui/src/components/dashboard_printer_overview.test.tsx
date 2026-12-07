import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nContext, type I18nContextValue } from "../lib/i18n";
import { formatMessage } from "../../../src-tauri/companion_browser/message_format.js";
import type { BambuLiveIntegrationSettings, PrinterOverviewRow } from "../lib/tauri_client";
import { sanitizeDashboardBambuLiveIntegrations } from "../lib/dashboard_overview_data";
import type { DashboardPrinterOverviewProps } from "./dashboard_printer_overview";

registerHooks({
  load(url, context, nextLoad) {
    if ((url.endsWith(".svg") || url.endsWith(".png"))) return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    return nextLoad(url, context);
  },
});
const { DashboardPrinterOverview } = await import("./dashboard_printer_overview");
const { PrinterOverviewCardHeader } = await import("./printer_overview_card_header");
(globalThis as typeof globalThis & { React: typeof React }).React = React;
const i18n: I18nContextValue = {
  locale: "en",
  setLocale: () => {},
  t: (_key, fallback = "", params = {}) => formatMessage(fallback, params, "en"),
};
const printer: PrinterOverviewRow = {
  printer: { id: "bambu", name: "Atlas", model: "Bambu Lab P1S", created_at: "", updated_at: "" },
  usage: { total_jobs: 10, successful_jobs: 9, failed_jobs: 1, total_used_g: 500 },
  slots: [{ slot_id: "slot", ams_id: "ams", slot_index: 1, spool_id: "spool", spool_material: "PETG", spool_filament_name: "PETG HF", spool_color_name: "Deep Blue", spool_hex_color: "#2563EB" }],
};
const config: BambuLiveIntegrationSettings = {
  enabled: true,
  tls_trust_state: "TRUSTED",
  observed_state: { online: true, mqtt_connected: true, last_seen_at: new Date().toISOString(), gcode_state: "RUNNING", subtask_name: "Tool tray.3mf", progress_percent: 64, remaining_minutes: 18, nozzle_temp_c: 218, trays: [] },
};
function render(overrides: Partial<DashboardPrinterOverviewProps> = {}) {
  return renderToStaticMarkup(
    <I18nContext.Provider value={i18n}>
      <DashboardPrinterOverview printers={[printer]} bambuLiveIntegrations={{ bambu: config }} resolvedTheme="light" {...overrides} />
    </I18nContext.Provider>,
  );
}

test("dashboard and printer overview show the reported file, plate and layer only for a fresh job", () => {
  const detail = { gcode_file: "/cache/bracket_PETG.gcode", plate_index: 2, current_layer: 0, total_layers: 286 };
  function both(liveConfig: BambuLiveIntegrationSettings) {
    return [render({ bambuLiveIntegrations: { bambu: liveConfig } }), renderToStaticMarkup(
      <I18nContext.Provider value={i18n}>
        <PrinterOverviewCardHeader printer={printer} hasMultiMaterial liveConnectionIndicator={null}
          liveConfig={liveConfig} resolvedTheme="light" />
      </I18nContext.Provider>,
    )];
  }
  const observed = { ...config.observed_state!, job_details: detail };
  for (const html of both({ ...config, observed_state: observed })) {
    assert.match(html, /Tool tray\.3mf/);
    assert.match(html, /G-code file<\/dt><dd[^>]*>bracket_PETG\.gcode/);
    assert.match(html, /Build plate<\/dt><dd[^>]*>2/);
    assert.match(html, /Layer<\/dt><dd[^>]*>0 \/ 286/);
    assert.doesNotMatch(html, /\/cache\//);
  }
  for (const liveConfig of [
    { ...config, observed_state: { ...observed, gcode_state: "FINISH" } },
    { ...config, observed_state: { ...observed, mqtt_connected: false } },
    { ...config, observed_state: { ...observed, last_seen_at: "2000-01-01T00:00:00Z" } },
    { ...config, tls_trust_state: "CHANGED" as const, observed_state: observed },
    config,
  ]) {
    for (const html of both(liveConfig)) assert.doesNotMatch(html, /G-code file|Build plate|bracket_PETG|0 \/ 286/);
  }
  const partial = { ...observed, job_details: { total_layers: 75 } };
  for (const html of both({ ...config, observed_state: partial })) {
    assert.match(html, /Total layers<\/dt><dd[^>]*>75/);
    assert.doesNotMatch(html, /G-code file|Build plate/);
  }
  const heartbeat = { ...observed, job_activity_at: "2000-01-01T00:00:00Z" };
  for (const html of both({ ...config, observed_state: heartbeat })) {
    assert.match(html, /218°C/);
    assert.doesNotMatch(html, /Tool tray|bracket_PETG|Build plate|Printing|progressbar|64%/);
  }
});

test("the control room lists both printers and scopes all detail to the selected printer", () => {
  const prusa = { ...printer, printer: { ...printer.printer, id: "prusa", name: "Nova", model: "Prusa MK4S with MMU3" }, slots: [{ ...printer.slots[0], spool_color_name: "Signal Orange", spool_hex_color: "#F97316" }] };
  const html = render({ printers: [printer, prusa] });
  assert.match(html, /border-left-color:#00B140/);
  assert.match(html, /Nova/);
  assert.equal((html.match(/<article /g) ?? []).length, 1);
  assert.doesNotMatch(html, /border-left-color:#F97316/);
  assert.match(html, /background-color:var\(--app-theme-data-card-base\)/);
  assert.doesNotMatch(html, /background-image:linear-gradient/);
  assert.match(html, /background:#2563EB/);
  assert.doesNotMatch(html, /background:#F97316/);
  assert.match(html, /Deep Blue/);
  assert.doesNotMatch(html, /Signal Orange/);
  assert.match(html, />PETG</);
});

test("Dashboard displays the physical grey PLA slot from the sanitized local and Host overview", () => {
  const seen = new Date().toISOString();
  const grey = "#BCBCBC";
  const yellow = "#FFD429";
  const loaded = {
    ams_id: "bambu_ams_1", slot_index: 2, slot_id: "a2", spool_id: "yellow",
    spool_material: "ABS", spool_filament_name: "ABS", spool_color_name: "Tangerine Yellow", spool_hex_color: yellow,
    live_loaded: true, live_mqtt_connected: true, live_printer_last_seen_at: seen, live_last_metadata_seen_at: seen,
    live_filament_type: "PLA", live_filament_name: "ABS", live_color_hex: grey,
  };
  const [entry] = sanitizeDashboardBambuLiveIntegrations([{printer_id: "bambu", config: {
    ...config, observed_state: {...config.observed_state!, trays: [{
      ams_index: 0, tray_index: 1, loaded: true, filament_type: "PLA", color_hex: grey, last_metadata_seen_at: seen,
    }]},
  }}]);
  assert.deepEqual(entry.config.observed_state?.trays, []);
  const card = (slot: PrinterOverviewRow["slots"][number], syncSource: DashboardPrinterOverviewProps["syncSource"],
    liveConfig: BambuLiveIntegrationSettings = entry.config) =>
    render({printers:[{...printer,slots:[slot]}],syncSource,bambuLiveIntegrations:{bambu:liveConfig}});
  for (const source of ["local","client-live"] as const) {
    for (const spool_id of ["yellow",null]) {
      const html = card({...loaded,spool_id},source);
      assert.match(html, /Slot 2 · PLA · #BCBCBC · AMS/);
      assert.match(html, /background:#BCBCBC/);
      assert.doesNotMatch(html,/Tangerine Yellow|background:#FFD429|ABS · #BCBCBC/);
    }
    const disconnected = {...entry.config,observed_state:{...entry.config.observed_state!,mqtt_connected:false}};
    for (const html of [
      card(loaded,source,disconnected), card({...loaded,live_mqtt_connected:false},source),
      card(loaded,source,{...entry.config,tls_trust_state:"CHANGED"}),
      card({...loaded,live_cache_cleared_at:seen},source),
      card({...loaded,rfid_override_color_hex:grey},source),
    ]) {
      assert.match(html, /ABS · Tangerine Yellow/);
      assert.doesNotMatch(html, /#BCBCBC · AMS/);
    }
  }
  for (const source of ["client-cached","client-offline"] as const) {
    assert.match(card(loaded,source), /ABS · Tangerine Yellow/);
    assert.doesNotMatch(card({...loaded,spool_id:null},source), /Slot 2 · PLA|Tangerine Yellow|#BCBCBC/);
  }
});

test("compact dashboard printer cards show accessible real print progress and remaining time", () => {
  const html = render();
  assert.match(html, /role="progressbar" aria-label="Atlas · Print progress" aria-valuenow="64" aria-valuemin="0" aria-valuemax="100"/);
  assert.match(html, /width:64%;background-color:#00B140/);
  assert.match(html, /Tool tray\.3mf/);
  assert.match(html, />64%</);
  assert.match(html, /18 min remaining/);
  assert.match(html, /Nozzle.*218°C/);
});

test("Dashboard shows both unassigned AMS palettes without labeling a candidate as the loaded roll", () => {
  const seen = new Date().toISOString();
  const cleared = new Date(Date.now() - 10_000).toISOString();
  const slots = [
    {slot_index:2,live_color_hex:"#D3C5A3",live_candidate_spool_ids:["spool_395816","spool_493767","spool_025084"]},
    {slot_index:3,live_color_hex:"#E29072",live_candidate_spool_ids:["spool_493767","spool_395816","spool_025084"]},
  ].map(slot=>({...slot,slot_id:`bambu_slot_${slot.slot_index}`,ams_id:"bambu_ams_1",spool_id:null,
    live_cache_cleared_at:cleared,live_filament_type:"PLA",live_loaded:true,live_mqtt_connected:true,
    live_last_metadata_seen_at:seen,live_printer_last_seen_at:seen,live_match_status:"ambiguous"}));
  const [entry] = sanitizeDashboardBambuLiveIntegrations([{printer_id:"bambu",config}]);
  for (const source of ["local","client-live"] as const) {
    const html = render({printers:[{...printer,slots}],syncSource:source,bambuLiveIntegrations:{bambu:entry.config}});
    assert.match(html,/Slot 2 · PLA · #D3C5A3 · AMS/);
    assert.match(html,/Slot 3 · PLA · #E29072 · AMS/);
    assert.doesNotMatch(html,/395816|493767|025084|No rolls assigned/);
  }
});

test("printer and dashboard cards use the projected job fields after reopening", () => {
  const restored: BambuLiveIntegrationSettings = {
    ...config,
    observed_state: {
      online: true, mqtt_connected: true, last_seen_at: new Date().toISOString(), trays: [],
      nozzle_temp_c: 25.84, print_type: "cloud", gcode_state: null,
      progress_percent: null, remaining_minutes: null, subtask_name: null,
      raw_payload_json: { _bfm_job: { gcode_state: "PREPARE", progress_percent: 92, remaining_minutes: 2 } },
    },
  };
  for (const [phase, label] of [[null, "Idle"], ["RUNNING", "Printing"], ["PAUSE", "Paused"]] as const) {
    const liveConfig = { ...restored, observed_state: { ...restored.observed_state!, gcode_state: phase } };
    const header = renderToStaticMarkup(
      <I18nContext.Provider value={i18n}>
        <PrinterOverviewCardHeader printer={printer} liveConfig={liveConfig} hasMultiMaterial
          liveConnectionIndicator={null} resolvedTheme="light" />
      </I18nContext.Provider>,
    );
    for (const html of [header, render({ bambuLiveIntegrations: { bambu: liveConfig } })]) {
      assert.ok(html.includes(`>${label}<`));
      assert.match(html, /26°C/);
      assert.doesNotMatch(html, /Preparing|92%|2 min|role="progressbar"/);
    }
  }
});

test("manual Prusa and disconnected host cards never show fabricated current print progress", () => {
  const prusa = { ...printer, printer: { ...printer.printer, model: "Prusa MK4S" } };
  const manual = render({ printers: [prusa] });
  assert.match(manual, /Manual setup/);
  assert.doesNotMatch(manual, /progressbar|Tool tray|64%|Nozzle|remaining/);
  const cached = render({ syncSource: "client-cached" });
  assert.match(cached, /Saved printer setup/);
  assert.doesNotMatch(cached, /progressbar|Tool tray|64%|Nozzle|remaining/);
  assert.match(cached, /background:#2563EB/);
});

test("dashboard printer cards distinguish no assigned filament and offer trust review only when relevant", () => {
  const html = render({ printers: [{ ...printer, slots: [] }], bambuLiveIntegrations: { bambu: { ...config, tls_trust_state: "CHANGED" } }, onOpenBambuLiveSettings: () => {} });
  assert.match(html, /No rolls assigned/);
  assert.match(html, /<button[^>]*>Review live connection/);
  assert.doesNotMatch(html, /progressbar|Tool tray|64%/);
});

test("dark dashboard printer cards retain brand accent and surface color", () => {
  const html = render({ resolvedTheme: "dark" });
  assert.match(html, /border-left-color:#00B140/);
  assert.match(html, /background-color:var\(--app-theme-data-card-base\)/);
  assert.match(html, /background-image:none/);
});

test("printers without Live show the manual setup and no camera controls", () => {
  for (const syncSource of ["local", "client-live", "client-cached", "client-offline"] as const) {
    const html = render({ syncSource, printers: [{ ...printer, printer: { ...printer.printer, model: "Prusa MK4S" } }], bambuLiveIntegrations: {} });
    assert.match(html, /Manual setup/);
    assert.doesNotMatch(html, /Saved printer setup|Live status unavailable|Open camera/);
    assert.match(html, /Prusa MK4S/);
    assert.match(html, /Assigned filament/);
  }
  for (const syncSource of ["local", "client-live"] as const) {
    const html = render({ syncSource, bambuLiveIntegrations: { bambu: { enabled: false } } });
    assert.match(html, /Manual setup/);
    assert.doesNotMatch(html, /Open camera/);
  }
});

test("model and camera appear only for an enabled, trusted Live printer with media access at the current target", () => {
  const media = { ...config, media_available: true };
  const target = { library_id: "local", mode: "STANDALONE", target_generation: 4, host_base_url: null };
  const view = (live: BambuLiveIntegrationSettings, syncSource: DashboardPrinterOverviewProps["syncSource"] = "local") =>
    render({ bambuLiveIntegrations: { bambu: live }, syncSource, libraryTarget: target });
  assert.match(view(media), /Model and camera/);
  assert.match(view(media, "client-live"), /Model and camera/);
  for (const html of [view(config), view({...media, enabled: false}), view({...media, tls_trust_state: "CHANGED"}),
    view(media, "client-cached"), view(media, "client-offline"), render({ bambuLiveIntegrations: { bambu: media } })]) {
    assert.doesNotMatch(html, /Model and camera/);
  }
});
