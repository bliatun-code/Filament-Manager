import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nContext, lookup, type I18nContextValue } from "../lib/i18n";
import { enDictionary } from "../lib/i18n_locales/locales/en";
import type { BambuLiveIntegrationSettings, PrinterAmsSlotRow, PrinterOverviewRow } from "../lib/tauri_client";
import { observedPrinterSlots } from "../lib/printer_slot_display";
import { PrinterSlotSummaryStrip } from "./printer_slot_summary_strip";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

test("collapsed slots use physical AMS evidence with its own clock, including untagged Host data, and keep cached setups separate", () => {
  const slot: PrinterAmsSlotRow = {slot_id:"s4", ams_id:"p_ams_1", slot_index:4, spool_id:"coal", spool_material:"PLA",
    spool_filament_name:"PLA Matte", spool_color_name:"Charcoal", spool_hex_color:"#303030"};
  const printer: PrinterOverviewRow = { printer:{id:"p",model:"Bambu Lab P1S",name:"P1S",created_at:"",updated_at:""},
    usage:{total_jobs:0,successful_jobs:0,failed_jobs:0,total_used_g:0},slots:[slot]};
  const now = new Date().toISOString();
  const config: BambuLiveIntegrationSettings = {enabled:true,observed_state:{mqtt_connected:true,online:true,last_seen_at:now,
    raw_payload_json:{_bfm_observed_fields:{ams_0_tray_3_metadata_at:now}}, trays:[{ams_index:0,tray_index:3,loaded:true,
        filament_type:"PLA",color_hex:"#0EE2A0",match_status:"no_clear_match"}]}};
  const strip = (source: "LIVE" | "CACHED") => renderToStaticMarkup(<I18nContext.Provider value={i18nValue}>
    <PrinterSlotSummaryStrip model={printer.printer.model} slots={[slot]} findSpoolById={() => null}
      observations={observedPrinterSlots(printer,{p:config},false,source)}/>
  </I18nContext.Provider>);
  assert.match(strip("LIVE"), /#0EE2A0 · AMS/);
  assert.match(strip("CACHED"), /PLA Matte · Charcoal/);
  config.observed_state!.raw_payload_json = {_bfm_observed_fields:{ams_0_tray_3_metadata_at:new Date(Date.now()-20*60_000).toISOString()}};
  assert.match(strip("LIVE"), /#0EE2A0 · Last live update/);
  config.observed_state!.raw_payload_json = {_bfm_observed_fields:{ams_0_tray_2_metadata_at:now}};
  assert.match(strip("LIVE"), /PLA Matte · Charcoal/);
});

const i18nValue: I18nContextValue = {
  locale: "en",
  setLocale: () => {},
  t: (key, fallback = "") => lookup(enDictionary, key) ?? fallback,
};

test("collapsed printer summary shows manually assigned filament without live data", () => {
  const slots: PrinterAmsSlotRow[] = [
    {
      slot_id: "mmu-slot-2",
      ams_id: "printer_mmu_1",
      slot_index: 2,
      spool_id: "spool-petg",
      spool_material: "PETG",
      spool_filament_name: "PETG HF",
      spool_color_name: "Signal Orange",
      spool_hex_color: "#F97316",
    },
    {
      slot_id: "mmu-slot-3",
      ams_id: "printer_mmu_1",
      slot_index: 3,
      spool_id: null,
    },
  ];

  const html = renderToStaticMarkup(
    <I18nContext.Provider value={i18nValue}>
      <PrinterSlotSummaryStrip
        model="Prusa MK4S with MMU3"
        slots={slots}
        findSpoolById={() => null}
      />
    </I18nContext.Provider>,
  );

  assert.match(html, /aria-label="Loaded slots"/);
  assert.match(html, /MMU3 · Channel 2/);
  assert.match(html, />PETG</);
  assert.match(html, /title="MMU3 · Channel 2 · PETG HF · Signal Orange"/);
  assert.match(html, /background:#F97316/);
  assert.doesNotMatch(html, /Channel 3/);
  assert.doesNotMatch(html, /live/i);
});

test("the P3C rack keeps two vacant positions and only shows fresh tools for the matching unit and slot", () => {
  const now = new Date().toISOString();
  const slots: PrinterAmsSlotRow[] = Array.from({ length: 7 }, (_, i) => ({
    slot_id: "slot-" + i, ams_id: "printer_ams_34", slot_index: i + 1,
    spool_id: i < 5 ? "roll-" + i : null, spool_material: "PLA", spool_hex_color: "#000000",
    live_mqtt_connected: true, live_printer_last_seen_at: now, live_loaded: i < 5,
    live_print_tool: {
      ams_index: 33, tray_index: i, status: i >= 5 ? "missing" : i === 0 ? "mounted" : "docked",
      diameter_mm: i < 5 ? 0.4 : null, wear: i < 5 ? 0 : null,
    },
  }));
  const rack = (showTools = true) => renderToStaticMarkup(
    <I18nContext.Provider value={i18nValue}>
      <PrinterSlotSummaryStrip detailed showTools={showTools} model="Bambu Lab P3C" slots={slots}
        findSpoolById={() => null} />
    </I18nContext.Provider>,
  );
  const html = rack();
  assert.match(html, />5 \/ 7</);
  assert.equal(html.match(/data-tool="docked"/g)?.length, 4);
  assert.equal(html.match(/data-tool="mounted"/g)?.length, 1);
  assert.equal(html.match(/data-tool="missing"/g)?.length, 2);
  assert.match(html, /Slot 6 · Empty slot · No PrintTool/);
  assert.match(html, /Slot 7 · Empty slot · No PrintTool/);
  assert.match(html, /PrintTool · Mounted · 0\.4\s*mm · Wear 0"/);
  assert.doesNotMatch(rack(false), /PrintTool|data-tool=/);
  slots[0].live_printer_last_seen_at = "2000-01-01T00:00:00Z";
  slots[1].live_print_tool!.ams_index = 32;
  slots[2].live_print_tool!.tray_index = 5;
  slots[3].live_mqtt_connected = false;
  const partial = rack();
  assert.doesNotMatch(partial, /Mounted/);
  assert.equal(partial.match(/data-tool="docked"/g)?.length, 1);
  assert.match(partial, />5 \/ 7</);
});

test("rack groups physical units, preserves unassigned positions and identifies the feeder", () => {
  const slots = [
    { slot_id: "c", ams_id: "p_ams_2", slot_index: 1, spool_id: "green" },
    { slot_id: "b", ams_id: "p_ams_1", slot_index: 2, spool_id: "yellow" },
    { slot_id: "a", ams_id: "p_ams_1", slot_index: 1, spool_id: null },
  ];
  const html = renderToStaticMarkup(
    <I18nContext.Provider value={i18nValue}>
      <PrinterSlotSummaryStrip detailed model="Bambu Lab P1S" slots={slots}
        activeSlotIds={new Set(["b"])} findSpoolById={() => null} />
    </I18nContext.Provider>,
  );
  assert.equal(html.match(/<ul /g)?.length, 2);
  assert.equal(html.match(/data-filament-spool=/g)?.length, 2);
  assert.equal(html.match(/data-feeding="true"/g)?.length, 1);
  assert.match(html, /AMS 1 · Slot 1 · Unassigned/);
  assert.ok(html.indexOf("Unassigned") < html.indexOf("In use"));
  assert.ok(html.indexOf("In use") < html.indexOf("AMS 2 · Slot 1"));
});
