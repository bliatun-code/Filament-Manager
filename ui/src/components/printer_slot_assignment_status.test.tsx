import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nContext, type I18nContextValue } from "../lib/i18n";
import { derivePrinterSlotDisplayState } from "../lib/printer_slot_display";
import type {
  BambuLiveIntegrationSettings,
  BambuLiveObservedTray,
  MasterCatalogRow,
  PrinterAmsSlotRow,
  PrinterOverviewRow,
  SpoolWithMasterRow,
} from "../lib/tauri_client";
import { PrinterSlotAssignmentStatus } from "./printer_slot_assignment_status";
import { PrinterSlotCard } from "./printer_slot_card";
import { buildSlotSwapDraft } from "../lib/printer_slot_model";
import { formatMessage } from "../../../src-tauri/companion_browser/message_format.js";

const t: I18nContextValue["t"] = (_key, fallback = "", params = {}) =>
  formatMessage(fallback, params, "en");

const i18nValue: I18nContextValue = {
  locale: "en",
  setLocale: () => {},
  t,
};

(globalThis as typeof globalThis & { React: typeof React }).React = React;

function renderSlotRow(
  saved: PrinterAmsSlotRow, observed: BambuLiveObservedTray | null, rows: SpoolWithMasterRow[],
  source: "LIVE" | "CACHED" = "LIVE", open = false,
  settingsAt = new Date().toISOString(),
) {
  const config = liveConfig();
  config.observed_state = {...config.observed_state!, last_seen_at: settingsAt, trays: observed ? [observed] : []};
  const lookup = (id?: string | null) => rows.find(row => row.spool.id === id) ?? null;
  const noop = () => {};
  return renderToStaticMarkup(<I18nContext.Provider value={i18nValue}><table><PrinterSlotCard
    printer={printerOverview(saved)} slot={saved} busy={false} tauri={true} clientReadOnly={source === "CACHED"} clientPrinterSource={source}
    resolvedTheme="light" bambuLiveIntegrations={{"printer-1":config}} catalogMasters={[]} spools={rows}
    openDropdownSlotId={open ? saved.slot_id : null} requestPickerSpools={noop} spoolPickerNotice={null} setOpenDropdownSlotId={noop}
    allowedSpoolsForSlot={() => rows} findAllowedSpoolForSlot={(_id, target) => lookup(target)} getSlotDraft={buildSlotSwapDraft}
    setSlotDraft={noop} findSpoolById={lookup} assignPrinterSlotRoll={noop} clearPrinterSlot={noop}
    openRfidOverrideDialog={noop} registerLiveRfidCandidate={noop} createLiveBambuCatalogSpool={noop} openWeightPromptForDraft={noop}
  /></table></I18nContext.Provider>);
}

test("printer A3 presents observed Tough+ with its AMS weight and keeps both mismatched RFID rolls out of the linking workflow", () => {
  const now = new Date().toISOString();
  const orange = spoolRow("orange", {material:"ABS", filamentName:"ABS", colorName:"Tangerine Yellow", rfidTag:"orange-tag"});
  const white = spoolRow("white", {material:"PLA", filamentName:"PLA Tough+", colorName:"White", rfidTag:"other-white-tag"});
  const saved = slot({slot_index:3, spool_id:"orange", spool_remaining_g:510, spool_material:"ABS", spool_rfid_tag:"orange-tag"});
  const seen = unknownRfidTray({tray_index:2, filament_name:"PLA Tough+", color_hex:"#FFFFFF", tray_uuid:"live-white-tag",
    remaining_grams:980, last_identity_seen_at:now, last_weight_seen_at:now});
  const html = renderSlotRow(saved, seen, [orange,white]);
  const [primary, assignment] = html.split('<tr class="printer-observation-row">');
  assert.match(primary, /PLA Tough\+ · #FFFFFF/);
  assert.match(primary, /980 g/);
  assert.match(primary, /AMS estimate/);
  assert.match(primary, /Link observed roll/);
  assert.doesNotMatch(primary, /ABS|510 g|#orange|#white|Update weight|Save RFID/);
  assert.match(assignment, /Slot assignment.*Tangerine Yellow.*#orange/);
  const open = renderSlotRow(saved, seen, [orange,white],"LIVE",true);
  const popup = open.split('role="dialog"')[1].split("</td>")[0];
  assert.doesNotMatch(popup, /#orange|#white|Empty slot|Update weight/);
  assert.match(popup, /The roll in this slot changed/);

  const old = new Date(Date.now() - 15 * 60_000).toISOString();
  const stale = renderSlotRow(saved, {...seen, last_identity_seen_at:old, last_weight_seen_at:old}, [orange,white]);
  assert.match(stale, /Last live update/);
  assert.match(stale, /PLA Tough\+ · #FFFFFF/);
  assert.doesNotMatch(stale, /980 g|510 g|Link observed roll|Update weight/);
  const cached = renderSlotRow(saved, seen, [orange,white],"CACHED");
  assert.match(cached, /Slot assignment/);
  assert.doesNotMatch(cached, /#FFFFFF|980 g|Link observed roll/);
});

test("a configured PLA+ roll stays assigned when the AMS reports its PLA material family", () => {
  const plus = spoolRow("plus", {material:"PLA+", filamentName:"PLA+ Pro", colorName:"White", hexColor:"#FFFFFF"});
  const saved = slot({spool_id:"plus", spool_material:"PLA+", spool_remaining_g:620});
  const observed = unknownRfidTray({tray_uuid:null, last_identity_seen_at:null, last_metadata_seen_at:new Date().toISOString(),
    filament_type:"PLA", filament_name:null, color_hex:"#FFFFFF", match_status:"clear_match",
    matched_inventory_mode:"configured_metadata", matched_inventory_spool_id:"plus"});
  const html = renderSlotRow(saved, observed, [plus]);
  assert.match(html, /#plus/);
  assert.match(html, /620 g/);
  assert.match(html, /Replace roll/);
  assert.doesNotMatch(html, /Link observed roll|Slot assignment/);
});

test("A4 identifies an unassigned observed roll and separates both Copper candidates from the confirmed reference", () => {
  const rolls = ["spool_646801", "spool_987654"].map(id => spoolRow(id, {
    vendor: "eSUN", filamentName: "PLA-Silk", colorName: "Copper", hexColor: "#AA3D16",
  }));
  rolls[0].spool.remaining_g = 943;
  const saved = slot({slot_index: 4});
  const seen = unknownRfidTray({
    tray_index: 3, tray_uuid: null, last_identity_seen_at: null, last_metadata_seen_at: new Date().toISOString(),
    match_status: "ambiguous", filament_name: null, color_hex: "#F85E0B",
    candidate_spool_ids: rolls.map(row => row.spool.id),
  });
  const html = renderSlotRow(saved, seen, rolls);
  const [primary, suggestions] = html.split('<tr class="printer-observation-row">');
  assert.match(primary, /PLA · #F85E0B/);
  assert.match(primary, /Unassigned/);
  assert.match(primary, /printer-select-observed[^>]*><span>Select roll</);
  assert.doesNotMatch(primary, /Copper|943 g|#646801|#987654|Replace roll/);
  assert.match(suggestions, /Suggested rolls.*Copper.*#646801.*Copper.*#987654/);
  assert.doesNotMatch(suggestions, /Slot assignment/);
  const cached = renderSlotRow(saved, seen, rolls, "CACHED");
  assert.doesNotMatch(cached, /printer-select-observed|Suggested rolls|#F85E0B/);

  const assigned = renderSlotRow({...saved, spool_id: rolls[0].spool.id, spool_material: "PLA",
    spool_hex_color: "#AA3D16", spool_remaining_g: 943}, {...seen, match_status: "clear_match",
    matched_inventory_mode: "configured_metadata", matched_inventory_spool_id: rolls[0].spool.id,
    candidate_spool_ids: [rolls[1].spool.id]}, rolls);
  assert.match(assigned, /Copper/);
  assert.match(assigned, /#646801/);
  assert.match(assigned, /943 g/);
  assert.match(assigned, /Replace roll/);
  assert.doesNotMatch(assigned, /printer-select-observed|Suggested rolls|Select roll|Unassigned|#F85E0B|#987654/);
});

test("cleared A2 and A3 keep their own latest palette and suggestions in the closed printer table", () => {
  const now = new Date().toISOString();
  const earlier = new Date(Date.now() - 10_000).toISOString();
  const [khaki, peach, mint] = [
    ["395816","Light Khaki"],["493767","Peach Pink"],["025084","Mint Green"],
  ].map(([id,colorName]) => spoolRow(`spool_${id}`,{vendor:"eSUN",filamentName:"PLA+",colorName}));
  const rows = [khaki,peach,mint];
  for (const [index, color, ranked] of [
    [2,"#D3C5A3",[khaki,peach,mint]], [3,"#E29072",[peach,khaki,mint]],
  ] as const) {
    const ids = ranked.map(row => row.spool.id);
    const saved = slot({slot_index:index, spool_id:null, live_loaded:true, live_mqtt_connected:true,
      live_last_metadata_seen_at:now, live_printer_last_seen_at:now, live_filament_type:"PLA",
      live_color_hex:color, live_candidate_spool_ids:ids, live_match_status:"ambiguous"});
    const seen = unknownRfidTray({tray_index:index-1,tray_uuid:null,filament_name:null,
      last_identity_seen_at:null,last_metadata_seen_at:now,filament_type:"PLA",color_hex:color,
      match_status:"ambiguous",candidate_spool_ids:ids});
    const old = {...seen,color_hex:"#AA3D16",last_metadata_seen_at:earlier,candidate_spool_ids:["spool_646801"]};
    for (const html of [
      renderSlotRow(saved,seen,rows,"LIVE",false,now),
      renderSlotRow(saved,old,rows,"LIVE",false,earlier),
      renderSlotRow(saved,null,rows,"LIVE",false,now),
      renderSlotRow(saved,{...seen,filament_type:null,color_hex:null,last_metadata_seen_at:null,
        candidate_spool_ids:undefined},rows,"LIVE",false,now),
    ]) {
      const [primary,suggestions] = html.split('<tr class="printer-observation-row">');
      assert.ok(primary.includes(color));
      assert.match(primary,/Unassigned/);
      assert.match(primary,/Select roll/);
      assert.doesNotMatch(primary,/Light Khaki|Peach Pink|Mint Green|Update weight|Replace roll/);
      assert.match(suggestions,/Suggested rolls/);
      assert.deepEqual([...suggestions.matchAll(/#(\d{6})/g)].map(m=>m[1]),ids.map(id=>id.slice(6)));
      assert.doesNotMatch(html,/#646801|#AA3D16|role="dialog"/);
    }
    // The Host omits the candidate array entirely when the newer palette has zero matches.
    const noMatch = {...seen,match_status:"no_clear_match",candidate_spool_ids:undefined};
    const oldOverview = {...saved,live_printer_last_seen_at:earlier,live_last_metadata_seen_at:earlier,
      live_color_hex:"#AA3D16",live_candidate_spool_ids:["spool_646801"]};
    const noSuggestions = renderSlotRow(oldOverview,noMatch,rows,"LIVE",false,now);
    assert.ok(noSuggestions.includes(color));
    assert.match(noSuggestions,/Unassigned/);
    assert.doesNotMatch(noSuggestions,/Suggested rolls|#646801|#AA3D16/);
    const cleared = renderSlotRow({...saved,live_cache_cleared_at:now},seen,rows,"LIVE",true,now);
    assert.doesNotMatch(cleared,/Suggested rolls|Candidates|<span>Unassigned<\/span>/);
  }
});

test("Studio clear shows an open slot even when the other live read still carries an old palette", () => {
  const now = new Date().toISOString();
  const earlier = new Date(Date.now() - 30_000).toISOString();
  const previous = spoolRow("previous", { colorName: "Peach Pink" });
  const saved = slot({slot_index: 3, spool_id: null, live_loaded: true, live_mqtt_connected: true});
  const blank = unknownRfidTray({tray_index: 2, tray_uuid: null, filament_type: null, filament_name: null,
    color_hex: null, last_identity_seen_at: null, match_status: "profile_cleared"});
  const previousTray = {...blank, match_status: "ambiguous", color_hex: "#E29072", filament_type: "PLA",
    last_metadata_seen_at: earlier, candidate_spool_ids: [previous.spool.id]};
  const oldOverview = {...saved, live_match_status: "ambiguous", live_color_hex: "#E29072", live_filament_type: "PLA",
    live_last_metadata_seen_at: earlier, live_printer_last_seen_at: earlier, live_candidate_spool_ids: [previous.spool.id]};
  const newOverview = {...saved, live_match_status: "profile_cleared", live_printer_last_seen_at: now};
  for (const html of [
    renderSlotRow(oldOverview, blank, [previous], "LIVE", false, now),
    renderSlotRow(newOverview, previousTray, [previous], "LIVE", false, earlier),
    renderSlotRow(newOverview, null, [previous], "LIVE", false, now),
  ]) {
    assert.match(html, /Empty slot/);
    assert.match(html, /Select roll/);
    assert.doesNotMatch(html, /Suggested rolls|Peach Pink|#E29072|Update weight/);
  }
});

test("printer A4 distinguishes untagged Mint from Charcoal until assignment and then offers Replace on Mint", () => {
  const coal = spoolRow("coal", {colorName:"Charcoal", hexColor:"#303030"});
  const mint = spoolRow("mint", {vendor:"eSUN",filamentName:"PLA Matte",colorName:"Mint Green",hexColor:"#69C296"});
  mint.spool.remaining_g=626;
  const saved = slot({slot_index:4, spool_id:"coal", spool_remaining_g:490, spool_material:"PLA", spool_hex_color:"#303030"});
  const seen = unknownRfidTray({tray_index:3, tray_uuid:"00000000", last_identity_seen_at:null, last_metadata_seen_at:new Date().toISOString(),
    match_status:"no_clear_match", filament_name:null, color_hex:"#0EE2A0",candidate_spool_ids:["mint"]});
  const html = renderSlotRow(saved, seen, [coal,mint]);
  const [primary, assignment] = html.split('<tr class="printer-observation-row">');
  assert.match(primary, /PLA · #0EE2A0/);
  assert.doesNotMatch(primary, /Charcoal|490 g|626 g|Update weight|Save RFID/);
  assert.match(assignment, /Slot assignment.*Charcoal.*#coal.*Suggested rolls.*Mint Green.*#mint/);
  const corrected = renderSlotRow({...saved,spool_id:"mint",spool_remaining_g:626}, seen,[coal,mint]);
  assert.match(corrected, /Mint Green/);
  assert.match(corrected, /#mint/);
  assert.match(corrected, /626 g/);
  assert.match(corrected, /Replace roll/);
  assert.doesNotMatch(corrected,/Charcoal|Suggested rolls|Link observed roll/);
});

function slot(overrides: Partial<PrinterAmsSlotRow> = {}): PrinterAmsSlotRow {
  return {
    slot_id: "slot-1",
    ams_id: "printer_ams_1",
    slot_index: 1,
    ...overrides,
  };
}

function printerOverview(slotRow: PrinterAmsSlotRow): PrinterOverviewRow {
  return {
    printer: {
      id: "printer-1",
      model: "Bambu Lab X1 Carbon",
      name: "X1C",
      created_at: "2099-01-01T00:00:00Z",
      updated_at: "2099-01-01T00:00:00Z",
    },
    usage: {
      total_jobs: 0,
      successful_jobs: 0,
      failed_jobs: 0,
      total_used_g: 0,
    },
    slots: [slotRow],
  };
}

function liveConfig(): BambuLiveIntegrationSettings {
  return {
    enabled: true,
    observed_state: {
      online: true,
      mqtt_connected: true,
      last_seen_at: "2099-01-01T00:00:00Z",
      progress_percent: 34,
      active_ams_index: 0,
      active_tray_index: 0,
      trays: [],
    },
  };
}

function unknownRfidTray(
  overrides: Partial<BambuLiveObservedTray> = {},
): BambuLiveObservedTray {
  return {
    tray_index: 0,
    loaded: true,
    tray_uuid: "UNREGISTERED-BAMBU-RFID",
    match_status: "unknown_rfid",
    filament_type: "PLA",
    filament_name: "PLA Matte",
    color_hex: "#000000",
    last_identity_seen_at: "2099-01-01T00:00:00Z",
    ...overrides,
  };
}

function spoolRow(
  id: string,
  overrides: {
    vendor?: string;
    material?: string;
    filamentName?: string;
    colorName?: string;
    hexColor?: string;
    status?: string;
    rfidTag?: string | null;
    ownershipType?: string | null;
  } = {},
): SpoolWithMasterRow {
  return {
    spool: {
      id,
      master_id: `${id}-master`,
      status: overrides.status ?? "IN_STOCK",
      rfid_tag: overrides.rfidTag ?? null,
      ownership_type: overrides.ownershipType ?? "OWNED",
    },
    master: {
      id: `${id}-master`,
      vendor: overrides.vendor ?? "Bambu",
      material: overrides.material ?? "PLA",
      filament_name: overrides.filamentName ?? "PLA Matte",
      color_name: overrides.colorName ?? "Black",
      hex_color: overrides.hexColor ?? "#000000",
      default_weight: 1000,
    },
  };
}

function catalogRow(
  id: string,
  overrides: Partial<MasterCatalogRow> = {},
): MasterCatalogRow {
  return {
    id,
    vendor: overrides.vendor ?? "Bambu Lab",
    material: overrides.material ?? "PLA",
    filament_name: overrides.filament_name ?? "PLA Matte",
    color_name: overrides.color_name ?? "Black",
    hex_color: overrides.hex_color ?? "#000000",
    default_weight: overrides.default_weight ?? 1000,
    is_discontinued: overrides.is_discontinued ?? false,
    product_url: overrides.product_url ?? null,
    discontinued_at: overrides.discontinued_at ?? null,
  };
}

function renderStatus(options: {
  slotRow: PrinterAmsSlotRow;
  busy?: boolean;
  liveTray?: BambuLiveObservedTray;
  spools?: SpoolWithMasterRow[];
  catalogRows?: MasterCatalogRow[];
}) {
  const liveTray = options.liveTray ?? unknownRfidTray();
  const displayState = derivePrinterSlotDisplayState({
    slot: options.slotRow,
    liveConfig: liveConfig(),
    liveTray,
    spoolRows: options.spools ?? [],
    catalogRows: options.catalogRows ?? [],
    selectedTargetSpool: null,
    clientReadOnly: false,
    clientPrinterSource: "LIVE",
    locale: "en",
    t,
    findSpoolById: (spoolId) =>
      options.spools?.find((row) => row.spool.id === spoolId) ?? null,
  });

  return renderToStaticMarkup(
    React.createElement(
      I18nContext.Provider,
      { value: i18nValue },
      React.createElement(PrinterSlotAssignmentStatus, {
        printer: printerOverview(options.slotRow),
        slot: options.slotRow,
        busy: options.busy ?? false,
        displayState,
        clearSlot: () => {},
        openRfidOverrideDialog: () => {},
        registerLiveRfidCandidate: () => {},
        createLiveBambuCatalogSpool: () => {},
      }),
    ),
  );
}

test("PrinterSlotAssignmentStatus offers one-click RFID registration for one unknown RFID inventory candidate", () => {
  const html = renderStatus({
    slotRow: slot(),
    spools: [spoolRow("bambu-black")],
  });

  assert.match(
    html,
    /One inventory roll looks like this live Bambu roll\. Save RFID to bind it permanently\./,
  );
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /Save RFID/);
  assert.match(html, /focus-visible:border-sky-300/);
  assert.doesNotMatch(html, /Add \+ save RFID/);
});

test("PrinterSlotAssignmentStatus keeps one-click RFID registration for one borrowed-in candidate", () => {
  const html = renderStatus({
    slotRow: slot(),
    spools: [
      spoolRow("borrowed-bambu-black", {
        ownershipType: "BORROWED_IN",
      }),
    ],
  });

  assert.match(
    html,
    /One inventory roll looks like this live Bambu roll\. Save RFID to bind it permanently\./,
  );
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /Borrowed in/);
  assert.match(html, /Save RFID/);
  assert.doesNotMatch(html, /select first/);
  assert.doesNotMatch(html, /Add \+ save RFID/);
});

test("PrinterSlotAssignmentStatus lists multiple unknown RFID candidates with borrowed-in context", () => {
  const html = renderStatus({
    slotRow: slot(),
    spools: [
      spoolRow("bambu-black"),
      spoolRow("bambu-white", {
        colorName: "Black backup",
        hexColor: "#000000",
        ownershipType: "BORROWED_IN",
      }),
    ],
  });

  assert.match(html, /2 inventory rolls look like this live Bambu roll\./);
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /PLA Matte.*Black backup/);
  assert.match(html, /Borrowed in/);
  assert.match(html, /Save RFID/);
});

test("PrinterSlotAssignmentStatus requires selecting a different candidate before saving RFID", () => {
  const html = renderStatus({
    slotRow: slot({ spool_id: "loaded-other-spool" }),
    spools: [spoolRow("bambu-black")],
  });

  assert.match(html, /Current roll/);
  assert.match(html, /One inventory roll looks like this live Bambu roll/);
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /select first/);
  assert.doesNotMatch(html, /Save RFID/);
  assert.doesNotMatch(html, /Add \+ save RFID/);
});

test("PrinterSlotAssignmentStatus counts multiple RFID candidates before saving into occupied slots", () => {
  const html = renderStatus({
    slotRow: slot({ spool_id: "loaded-other-spool" }),
    spools: [
      spoolRow("bambu-black"),
      spoolRow("bambu-black-backup", { colorName: "Black backup" }),
    ],
  });

  assert.match(html, /Current roll/);
  assert.match(html, /2 inventory rolls look like this live Bambu roll\./);
  assert.match(html, /Select the correct roll before saving RFID\./);
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /PLA Matte.*Black backup/);
  assert.equal((html.match(/select first/g) ?? []).length, 2);
  assert.doesNotMatch(html, /One inventory roll looks like this live Bambu roll/);
  assert.doesNotMatch(html, /Save RFID/);
  assert.doesNotMatch(html, /Add \+ save RFID/);
});

test("PrinterSlotAssignmentStatus allows RFID registration when the candidate is already assigned", () => {
  const html = renderStatus({
    slotRow: slot({ spool_id: "bambu-black" }),
    spools: [spoolRow("bambu-black")],
  });

  assert.match(html, /Current roll/);
  assert.match(
    html,
    /Current assignment looks like this live Bambu roll\. Save RFID to bind it permanently\./,
  );
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /current/);
  assert.match(html, /Save RFID/);
  assert.doesNotMatch(html, /select first/);
  assert.doesNotMatch(html, /Add \+ save RFID/);
});

test("PrinterSlotAssignmentStatus offers catalog add and RFID save when inventory has no unknown RFID match", () => {
  const html = renderStatus({
    slotRow: slot(),
    catalogRows: [catalogRow("bambu-matte-black")],
  });

  assert.match(
    html,
    /Bambu catalog has one likely match\. Add it here to save the live RFID\./,
  );
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /Add \+ save RFID/);
  assert.doesNotMatch(html, /Save RFID/);
});

test("PrinterSlotAssignmentStatus offers catalog add from tray preset name", () => {
  const html = renderStatus({
    slotRow: slot(),
    liveTray: unknownRfidTray({
      filament_type: null,
      filament_name: null,
      tray_id_name: "Bambu PLA Matte @BBL P1S 0.4 nozzle",
      color_hex: "#000000",
    }),
    catalogRows: [catalogRow("bambu-matte-black")],
  });

  assert.match(
    html,
    /Bambu catalog has one likely match\. Add it here to save the live RFID\./,
  );
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /Add \+ save RFID/);
  assert.doesNotMatch(html, /Save RFID/);
});

test("PrinterSlotAssignmentStatus lists multiple catalog onboarding choices", () => {
  const html = renderStatus({
    slotRow: slot(),
    catalogRows: [
      catalogRow("bambu-matte-black"),
      catalogRow("bambu-basic-black", { filament_name: "PLA Basic" }),
      catalogRow("bambu-archived-black", {
        filament_name: "PLA Archived",
        is_discontinued: true,
      }),
      catalogRow("bambu-extra-black", { filament_name: "PLA Extra" }),
    ],
  });

  assert.match(html, /4 Bambu catalog entries look like this live roll\./);
  assert.match(html, /PLA Matte.*Black/);
  assert.match(html, /PLA Basic.*Black/);
  assert.match(html, /PLA Extra.*Black/);
  assert.doesNotMatch(html, /PLA Archived.*Black/);
  assert.doesNotMatch(html, /Discontinued/);
  assert.match(html, /More Bambu catalog candidates are available\./);
  assert.equal((html.match(/Add \+ save RFID/g) ?? []).length, 3);
});

test("PrinterSlotAssignmentStatus requires the occupied slot to be cleared before catalog onboarding for an occupied slot", () => {
  const html = renderStatus({
    slotRow: slot({ spool_id: "loaded-spool" }),
    catalogRows: [catalogRow("bambu-matte-black")],
  });

  assert.match(html, /Current roll/);
  assert.match(html, /Bambu catalog has one likely match/);
  assert.match(html, /<button[^>]*type="button"[^>]*>clear slot first<\/button>/);
  assert.doesNotMatch(html, /Add \+ save RFID/);
});

test("PrinterSlotAssignmentStatus disables the clear-slot shortcut while an operation is pending", () => {
  const html = renderStatus({
    slotRow: slot({ spool_id: "loaded-spool" }),
    catalogRows: [catalogRow("bambu-matte-black")],
    busy: true,
  });
  assert.match(html, /<button[^>]*disabled=""[^>]*>clear slot first<\/button>/);
  assert.doesNotMatch(html, /Add \+ save RFID/);
});

test("duplicate saved RFID shows both rolls without registration or selection actions", () => {
  const html = renderStatus({
    slotRow: slot({spool_id:"spool_551609", spool_rfid_tag:"SHARED-RFID"}),
    liveTray: unknownRfidTray({tray_uuid:"SHARED-RFID", match_status:"ambiguous"}),
    spools: [spoolRow("spool_551609",{rfidTag:"SHARED-RFID",status:"ASSIGNED"}), spoolRow("spool_984684",{rfidTag:"SHARED-RFID"})],
  });
  assert.match(html,/Multiple inventory rolls share this saved RFID/);
  assert.match(html,/#551609/); assert.match(html,/#984684/);
  assert.doesNotMatch(html,/Save RFID|Select roll|RFID is not registered|<button/);
});

test("a row offers to link the observed roll once", () => {
  const saved = spoolRow("saved", {material:"PLA", filamentName:"Basic", colorName:"Black"});
  const html = renderSlotRow(slot({spool_id:"saved", spool_material:"PLA", spool_remaining_g:820}),
    unknownRfidTray({last_identity_seen_at:new Date().toISOString()}), [saved]);
  assert.equal(html.match(/Link observed roll/g)?.length, 1);
});
