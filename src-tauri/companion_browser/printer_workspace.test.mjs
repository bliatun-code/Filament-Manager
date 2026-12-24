import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createInitialCompanionState } from "./session_state.js";
import { escapeHtml } from "./formatters.js";
import {
  formatPrinterSlotLabel,
  renderPrinterBoard,
  schedulePrinterJobExpiry,
  renderPrinterPickerTaskSheetBody,
  renderPrinterWeightTaskSheetBody,
} from "./printer_workspace.js";

const printerWorkspaceSource = readFileSync(
  new URL("./printer_workspace.js", import.meta.url),
  "utf8",
);

function createPrinterRow(overrides = {}) {
  return {
    printer: {
      id: "printer-1",
      name: "X1C",
      model: "Bambu X1 Carbon",
      ...overrides.printer,
    },
    slots: overrides.slots ?? [
      {
        slot_id: "slot-1",
        ams_id: "ams_1",
        slot_index: 1,
        spool_id: null,
        spool_remaining_g: null,
      },
      {
        slot_id: "slot-2",
        ams_id: "ams_1",
        slot_index: 2,
        spool_id: "spool-1",
        spool_material: "PLA",
        spool_filament_name: "Basic",
        spool_color_name: "White",
        spool_remaining_g: 720,
      },
    ],
    usage: {
      total_jobs: 42,
      successful_jobs: 39,
      failed_jobs: 3,
      total_used_g: 1280,
      ...overrides.usage,
    },
  };
}

function createSelectedSpool(overrides = {}) {
  return {
    spool: {
      id: "spool-1",
      remaining_g: 720,
      status: "IN_STOCK",
      ...overrides.spool,
    },
    master: {
      material: "PLA",
      filament_name: "Basic",
      color_name: "White",
      vendor: "Bambu",
      hex_color: "#ffffff",
      ...overrides.master,
    },
    location_name: overrides.location_name ?? null,
    home_location_name: overrides.home_location_name ?? null,
  };
}

function renderBoard(overrides = {}) {
  const state = {
    ...createInitialCompanionState(),
    activeRootFlow: "printers",
    activePrinterId: "printer-1",
    printers: [createPrinterRow()],
    ...overrides.state,
  };

  return renderPrinterBoard({
    state,
    activePrinter: overrides.activePrinter ?? state.printers[0],
    printerSpoolOptions: overrides.printerSpoolOptions ?? [createSelectedSpool()],
    selectedSpool:
      Object.prototype.hasOwnProperty.call(overrides, "selectedSpool")
        ? overrides.selectedSpool
        : createSelectedSpool(),
    selectedAssignment: overrides.selectedAssignment ?? null,
    selectedSpoolCanLoad: overrides.selectedSpoolCanLoad ?? true,
    escapeHtml,
    formatGrams: (value) => `${value ?? 0} g`,
  });
}

test("printer job shows fresh plate data and escapes material-looking filenames", () => {
  const job = {
    last_seen_at: new Date().toISOString(), name: "Bracket <PETG>",
    gcode_file: "PETG&parts.gcode.3mf", plate_index: 2, current_layer: 0, total_layers: 120,
  };
  const board = (patch) => renderBoard({
    activePrinter: { ...createPrinterRow(), active_job: { ...job, ...patch } },
  });
  const html = board({});
  assert.match(html, /Bracket &lt;PETG&gt;/);
  assert.match(html, /G-code file<\/dt><dd>PETG&amp;parts.gcode.3mf/);
  assert.match(html, /Build plate<\/dt><dd>2/);
  assert.match(html, /Layer<\/dt><dd>0 \/ 120/);
  assert.match(board({current_layer: null}), /Total layers<\/dt><dd>120/);
  assert.doesNotMatch(board({current_layer: 132}), /Layer<\/dt>|Total layers<\/dt>/);
  assert.doesNotMatch(board({last_seen_at: "2000-01-01T12:00:00Z"}), /printer-active-job/);
  assert.doesNotMatch(renderBoard(), /printer-active-job/);
});

test("a visible job expires without refreshing the page or rebuilding an open form", (context) => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const removed = [];
  const card = (label, delay) => ({
    dataset: { jobExpiresAt: String(now + delay) },
    remove: () => removed.push(label),
  });
  const oldTimer = schedulePrinterJobExpiry({ querySelector: () => card("old", 100) }, null);
  schedulePrinterJobExpiry({ querySelector: () => card("new", 300) }, oldTimer);
  context.mock.timers.tick(299);
  assert.deepEqual(removed, []);
  context.mock.timers.tick(1);
  assert.deepEqual(removed, ["new"]);
});

test("printer workspace routes empty and info states through shared companion cards", () => {
  assert.match(printerWorkspaceSource, /renderCompanionStateCard/);
  assert.doesNotMatch(printerWorkspaceSource, /<div class="(?:empty-card|info-card)"/);

  const missingSlotHtml = renderPrinterPickerTaskSheetBody({
    state: createInitialCompanionState(),
    printerSpoolOptions: [],
    escapeHtml: (value) => String(value ?? ""),
    formatGrams: (value) => `${value ?? 0} g`,
  });
  const missingPrinterHtml = renderBoard({ activePrinter: false });

  assert.match(missingSlotHtml, /class="info-card">Choose a slot first\./);
  assert.match(missingPrinterHtml, /class="empty-card">Choose a printer\./);
});

test("printer workspace uses human slot labels when ams ids are raw internal values", () => {
  assert.equal(
    formatPrinterSlotLabel({
      ams_id: "ams_1773326181381",
      slot_index: 1,
    }),
    "Slot 1",
  );
});

test("printer workspace labels prusa mmu printers as MMU3 channels", () => {
  assert.equal(
    formatPrinterSlotLabel(
      {
        ams_id: "printer_1_ams_1",
        slot_index: 2,
      },
      "en",
      "Prusa MK4S",
    ),
    "MMU3 · Channel 2",
  );
});

test("printer workspace labels prusa xl slots as toolheads", () => {
  assert.equal(
    formatPrinterSlotLabel(
      {
        ams_id: "printer_1_ams_1",
        slot_index: 3,
      },
      "nb",
      "Prusa XL (Dual Toolhead)",
    ),
    "Verktøyhode 3",
  );
});

test("only estimated assignments show the automatic choice beside the clear action", () => {
  const printer = createPrinterRow();
  const slot = printer.slots[1];
  const render = () => renderBoard({ state: { printers: [printer] } });
  assert.doesNotMatch(render(), /Auto-selected/);
  slot.live_can_correct_estimated_assignment = true;
  assert.match(render(), /slot-card-subtitle">Auto-selected · /);
  assert.match(render(), /Clear slot/);
  slot.spool_rfid_tag = "registered";
  assert.doesNotMatch(render(), /Auto-selected/);
  slot.spool_rfid_tag = null;
  slot.live_matched_inventory_mode = "exact_rfid";
  assert.doesNotMatch(render(), /Auto-selected/);
});

test("printer workspace keeps the board focused on slots instead of readiness banners", () => {
  const html = renderBoard();

  assert.doesNotMatch(html, /Ready on X1C/);
  assert.doesNotMatch(html, /Change slot filament/);
  assert.match(html, /Load filament/);
  assert.match(html, /Update weight/);
  assert.match(html, /Clear slot/);
  assert.match(html, /primary-button slot-button slot-button-primary/);
  assert.doesNotMatch(html, /swatch-action-button slot-button/);
  assert.match(html, /slot-card-loaded/);
  assert.match(html, /slot-card-empty/);
});

test("printer workspace gives loaded slot cards a filament tint even without explicit hex colors", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-2",
          ams_id: "ams_1",
          slot_index: 2,
          spool_id: "spool-1",
          spool_material: "ABS",
          spool_filament_name: "Basic",
          spool_color_name: "Green",
          spool_hex_color: "",
          spool_remaining_g: 720,
        },
      ],
    }),
  });

  assert.match(html, /slot-card-loaded swatch-surface/);
  assert.match(html, /--swatch-rgb:/);
});

test("printer workspace keeps a gray slot tint while its weight action stays visibly enabled", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-4",
          ams_id: "ams_1",
          slot_index: 4,
          spool_id: "spool-gray",
          spool_material: "PETG",
          spool_filament_name: "PETG Basic",
          spool_color_name: "Gray(30107)",
          spool_hex_color: "#9B9EA0",
          spool_remaining_g: 730,
        },
      ],
    }),
  });
  const updateButton = html.match(
    /<button[^>]*data-action="start-printer-weight-update"[^>]*data-printer-task-mode="update"[^>]*>[\s\S]*?Update weight<\/button>/,
  )?.[0];

  assert.match(html, /slot-card slot-card-loaded swatch-surface swatch-card-surface/);
  assert.match(html, /--swatch-rgb:155 158 160/);
  assert.match(html, /PETG Basic · Gray \(30107\)/);
  assert.doesNotMatch(html, /Gray\(30107\)/);
  assert.ok(updateButton);
  assert.match(updateButton, /class="primary-button slot-button slot-button-primary"/);
  assert.doesNotMatch(updateButton, /swatch-action-button|style=|disabled/);
});

test("the loaded roll's Update weight and Clear buttons stay disabled until the Host operation completes", () => {
  const activePrinter = createPrinterRow({ slots: [{
    slot_id: "slot-4", ams_id: "ams_1", slot_index: 4, spool_id: "spool-gray",
    spool_material: "PLA", spool_color_name: "Gray", spool_remaining_g: 730,
  }] });
  for (const busy of [true, false]) {
    const html = renderBoard({ activePrinter, state: { busy } });
    for (const mode of ["update", "clear"]) {
      const button = html.match(new RegExp(`<button\\b[^>]*data-printer-task-mode="${mode}"[^>]*>`))?.[0];
      assert.ok(button, mode);
      assert.equal(/\bdisabled\b/.test(button), busy, mode);
    }
  }
});

test("printer workspace ignores a stale filament color on a truly empty external slot", () => {
  const html = renderBoard({
    state: {
      locale: "nb",
    },
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "printer_1773326181381_ext_slot_1",
          ams_id: "external",
          slot_index: 1,
          spool_id: null,
          live_loaded: false,
          live_color_hex: "#D45D84",
          live_filament_type: "",
          live_filament_name: "",
          live_tray_uuid: null,
          live_match_status: null,
        },
      ],
    }),
  });

  assert.match(html, /EXT-spor/);
  assert.match(html, /slot-card slot-card-empty/);
  assert.match(html, />Tom<\/span>/);
  assert.doesNotMatch(html, /swatch-surface|swatch-dot|#D45D84|--swatch-rgb:212 93 132/);
});

test("a tray reporting no filament shows its saved assignment and weight until cleared", () => {
  const tray = {
    slot_id: "slot-2",
    ams_id: "ams_1",
    slot_index: 2,
    live_loaded: false,
    live_match_status: "unknown_from_printer",
    live_filament_name: "Stale tray material",
    live_color_hex: "#EFEFEF",
  };
  const assigned = renderBoard({
    activePrinter: createPrinterRow({ slots: [{
      ...tray,
      spool_id: "spool-aa0002",
      spool_material: "PLA",
      spool_filament_name: "Tough+",
      spool_color_name: "White",
      spool_remaining_g: 0,
    }] }),
  });
  assert.match(assigned, /Assigned · #aa0002/);
  assert.match(assigned, />0 g</);
  assert.match(assigned, />Not loaded</);
  assert.match(assigned, /data-slot-loaded="false"/);
  assert.match(assigned, /0 loaded · 0 open/);
  assert.doesNotMatch(assigned, /Stale tray material|Showing last known identity/);

  const cleared = renderBoard({ activePrinter: createPrinterRow({ slots: [{ ...tray, spool_id: null }] }) });
  assert.match(cleared, />Empty</);
  assert.match(cleared, /0 loaded · 1 open/);
  assert.match(cleared, /Load a spool here/);
  assert.doesNotMatch(cleared, /Stale tray material|No clear inventory match|>Live<|slot-card-loaded/);
});

test("a blank Studio profile opens the unassigned slot while the AMS still senses filament", () => {
  const html = renderBoard({ activePrinter: createPrinterRow({ slots: [{
    slot_id: "slot-2", ams_id: "ams_1", slot_index: 2, spool_id: null,
    live_mqtt_connected: true, live_loaded: true, live_match_status: "profile_cleared",
  }] }) });
  assert.match(html, /0 loaded · 1 open/);
  assert.match(html, /Load a spool here/);
  assert.doesNotMatch(html, /Live filament detected|slot-card-loaded/);
});

test("printer workspace shows a live badge when host live data is present", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_mqtt_connected: true,
        },
      ],
    }),
  });

  assert.match(html, /printer-live-dot/);
  assert.match(html, /Live ·/);
  assert.doesNotMatch(html, /printer-live-strip/);
  assert.match(html, /0 loaded · 1 open/);
});

test("a disconnected printer uses the saved assignment instead of a cached tray absence", () => {
  const html = renderBoard({ activePrinter: createPrinterRow({ slots: [{
    slot_id: "slot-2", ams_id: "ams_1", slot_index: 2,
    spool_id: "spool-aa0002", spool_remaining_g: 0,
    live_loaded: false, live_mqtt_connected: false, live_printer_last_seen_at: "2026-05-01T10:20:00Z",
  }] }) });
  assert.match(html, /Assigned · #aa0002/);
  assert.match(html, />0 g</);
  assert.match(html, /1 loaded · 0 open/);
  assert.doesNotMatch(html, />Not loaded<|printer-live-dot/);
});

test("an idle conflicting tray shows its observed roll, with the saved assignment identified separately", () => {
  const now = Date.now();
  const seen = new Date(now - 60_000).toISOString();
  const slot = {
    slot_id: "slot-a3", ams_id: "ams_1", slot_index: 3,
    spool_id: "spool-582558", spool_material: "ABS", spool_color_name: "Tangerine",
    spool_hex_color: "#FFC72C", spool_remaining_g: 510, live_mqtt_connected: true, live_loaded: true,
    live_match_status: "unknown_rfid", live_tray_uuid: "NEW-TAG", live_color_hex: "#FFFFFF",
    live_filament_type: "PLA", live_filament_name: "PLA Tough+", live_remaining_grams: 980,
    live_last_identity_seen_at: seen, live_weight_seen_at: seen,
  };
  const board = changes => renderBoard({ activePrinter: createPrinterRow({ slots: [{...slot, ...changes}] }) });
  assert.match(board({}), /PLA Tough\+/);
  assert.match(board({}), /AMS estimate · 980 g/);
  assert.match(board({}), /Assigned · ABS · Tangerine · #582558/);
  assert.doesNotMatch(board({}), /510 g|data-printer-task-mode="update"/);
  const earlier = new Date(now - 3_600_000).toISOString();
  const stale = board({live_last_identity_seen_at: earlier, live_weight_seen_at: earlier});
  assert.match(stale, /Showing last known identity/);
  assert.doesNotMatch(stale, /980 g/);
  const untagged = board({live_last_identity_seen_at: null, live_match_status: "no_clear_match",
    live_tray_uuid: null, live_filament_type: "PLA", live_color_hex: "#0EE2A0",
    live_last_metadata_seen_at: seen, live_filament_name: null, live_remaining_grams: null,
    live_candidate_spool_ids: ["mint"], spool_material: "PLA", spool_color_name: "Charcoal", spool_hex_color: "#212121"});
  assert.match(untagged, /Assigned · PLA · Charcoal · #582558/);
  assert.match(untagged, /data-action="start-printer-slot-assignment"[^>]*>[\s\S]*?Select a spool/);
  assert.doesNotMatch(untagged, /510 g|data-printer-task-mode="update"/);
  for (const restored of [board({live_mqtt_connected: false}), board({live_last_identity_seen_at: null}),
    board({rfid_override_tray_uuid: "NEW-TAG", rfid_override_color_hex: "#FFFFFF"})]) {
    assert.match(restored, /510 g/);
    assert.match(restored, /data-printer-task-mode="update"/);
  }
});

test("a fresh untagged A4 requests selection until the Host confirms the Copper roll", () => {
  const slot = {slot_id: "slot-a4", ams_id: "ams_1", slot_index: 4,
    live_loaded: true, live_mqtt_connected: true, live_match_status: "ambiguous", live_filament_type: "PLA",
    live_color_hex: "#F85E0B", live_last_metadata_seen_at: new Date().toISOString(),
    live_candidate_spool_ids: ["spool_646801", "spool_987654"]};
  const board = changes => renderBoard({activePrinter: createPrinterRow({slots: [{...slot, ...changes}]})});
  assert.match(board({}), /No clear inventory match/);
  assert.match(board({}), /Select a spool/);
  assert.doesNotMatch(board({}), /Assigned ·|943 g|Copper|Load filament/);
  const assigned = board({spool_id: "spool_646801", spool_material: "PLA", spool_hex_color: "#AA3D16",
    spool_filament_name: "PLA-Silk", spool_color_name: "Copper", spool_remaining_g: 943,
    live_match_status: "clear_match", live_matched_inventory_mode: "configured_metadata",
    live_matched_inventory_spool_id: "spool_646801", live_candidate_spool_ids: ["spool_987654"]});
  assert.match(assigned, /Copper/);
  assert.match(assigned, /Assigned · #646801/);
  assert.match(assigned, /943 g/);
  assert.doesNotMatch(assigned, /No clear inventory match|Select a spool|data-action="start-printer-slot-assignment"/);
});

test("manual clear requires a newer tray reading before showing live filament again", () => {
  const slot = {
    slot_id: "slot-2", ams_id: "ams_1", slot_index: 2, spool_id: null,
    live_loaded: true, live_mqtt_connected: true, live_filament_name: "Cached PLA",
    live_tray_uuid: "TEST-RFID", live_match_status: "unknown_rfid",
    live_cache_cleared_at: "2026-05-01 10:00:00",
    live_weight_seen_at: "2026-05-01T09:59:59Z",
    live_last_identity_seen_at: "2026-05-01T10:00:00Z",
    live_printer_last_seen_at: "2026-05-01T10:01:00Z",
  };
  const board = (updates) => renderBoard({ activePrinter: createPrinterRow({ slots: [{ ...slot, ...updates }] }) });
  const cleared = board({});
  assert.match(cleared, /0 loaded · 1 open/);
  assert.doesNotMatch(cleared, /Cached PLA|RFID not registered|add-live-catalog-spool/);
  const assigned = board({ spool_id: "spool-aa0002", spool_remaining_g: 0, live_loaded: false });
  assert.match(assigned, /Assigned · #aa0002/);
  assert.doesNotMatch(assigned, />Not loaded</);
  for (const field of ["live_weight_seen_at", "live_last_identity_seen_at"]) {
    const refreshed = board({ [field]: "2026-05-01T10:00:01Z" });
    assert.match(refreshed, /1 loaded · 0 open/);
    assert.match(refreshed, /Cached PLA/);
  }
});

test("active feeder is shown on its assigned roll and stays off empty slots", () => {
  const a2 = { slot_id: "a2", ams_id: "p1s_ams_1", slot_index: 2, spool_id: "abs-roll",
    spool_color_name: "Tangerine Yellow", spool_remaining_g: 460, live_loaded: true };
  const ext = { slot_id: "external", ams_id: "p1s_ext", slot_index: 1, spool_id: null };
  const cards = (slots) => renderBoard({ activePrinter: createPrinterRow({ slots }) })
    .match(/<article\b[^>]*class="[^"]*slot-card[^"]*"[\s\S]*?<\/article>/g);
  const internal = cards([{ ...a2, live_is_active: true }, { ...ext, live_is_active: false }]);
  assert.match(internal[0], /460 g · Active slot/);
  assert.doesNotMatch(internal[1], /Active slot/);
  const external = cards([{ ...a2, live_is_active: false },
    { ...ext, spool_id: "external-roll", spool_remaining_g: 300, live_is_active: true }]);
  assert.doesNotMatch(external[0], /Active slot/);
  assert.match(external[1], /300 g · Active slot/);
  const noFeed = cards([{ ...a2, live_is_active: false }, { ...ext, live_is_active: true }]);
  assert.ok(noFeed.every((card) => !card.includes("Active slot")));
});

test("printer workspace renders live telemetry from host MQTT snapshots", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: "spool-1",
          spool_material: "PLA",
          spool_filament_name: "Basic",
          spool_color_name: "Black",
          spool_remaining_g: 640,
          live_mqtt_connected: true,
          live_loaded: true,
          live_is_active: true,
          live_progress_percent: 17,
          live_remaining_minutes: 88,
          live_nozzle_temp_c: 220.2,
          live_bed_temp_c: 55.4,
          live_ams_humidity_index: 4,
          live_ams_temperature_c: 38.1,
        },
      ],
    }),
  });

  assert.match(html, /printer-live-strip/);
  assert.match(html, /Printing/);
  assert.match(html, /printer-live-progress[^>]*><span style="width:17%"/);
  assert.match(html, /17% · 1 h 28 min/);
  assert.match(html, /Nozzle/);
  assert.match(html, /220 °C/);
  assert.match(html, /Bed/);
  assert.match(html, /55 °C/);
  assert.match(html, /AMS/);
  assert.match(html, />B</);
  assert.match(html, /Dry/);
  assert.match(html, /38 °C/);
});

test("printer workspace hides impossible AMS air temperatures", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: "spool-1",
          spool_material: "PLA",
          spool_filament_name: "Basic",
          spool_color_name: "Black",
          spool_remaining_g: 640,
          live_mqtt_connected: true,
          live_loaded: true,
          live_is_active: true,
          live_nozzle_temp_c: 220.2,
          live_bed_temp_c: 55.4,
          live_ams_humidity_index: 4,
          live_ams_temperature_c: 134.7,
        },
      ],
    }),
  });

  assert.match(html, /printer-live-strip/);
  assert.match(html, />B</);
  assert.doesNotMatch(html, /135 °C/);
});

test("printer workspace does not show stale job timing when only a loaded slot remains active", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-4",
          ams_id: "ams_1",
          slot_index: 4,
          spool_id: "spool-4",
          spool_material: "PLA",
          spool_filament_name: "Basic",
          spool_color_name: "White",
          spool_remaining_g: 0,
          live_mqtt_connected: true,
          live_loaded: true,
          live_is_active: true,
          live_progress_percent: 41,
          live_remaining_minutes: 25,
          live_nozzle_temp_c: 44.2,
          live_bed_temp_c: 44.1,
        },
      ],
    }),
  });

  assert.match(html, /printer-live-strip/);
  assert.match(html, /Live/);
  assert.match(html, /44 °C/);
  assert.doesNotMatch(html, /Printing/);
  assert.doesNotMatch(html, /41%|printer-live-progress/);
  assert.doesNotMatch(html, /25 min/);
});

test("printer workspace keeps the color dot for an actually observed unassigned live tray", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "Basic",
          live_color_hex: "#81FB80",
          live_match_status: "unknown_rfid",
          live_remaining_percent: 74,
        },
      ],
    }),
  });

  assert.match(html, /RFID not registered/);
  assert.match(html, /PLA · Basic/);
  assert.match(html, /74%/);
  assert.match(html, /slot-card-loaded swatch-surface/);
  assert.match(html, /--swatch-rgb:129 251 128/);
  assert.match(html, /<span class="swatch-dot" style="background:#81FB80"><\/span>/);
  const loadButton = html.match(
    /<button[^>]*data-action="start-printer-slot-assignment"[^>]*>[\s\S]*?Load filament<\/button>/,
  )?.[0];
  assert.ok(loadButton);
  assert.match(
    loadButton,
    /class="primary-button slot-button slot-button-primary slot-button-emphasis"/,
  );
  assert.doesNotMatch(loadButton, /swatch-action-button|style=|disabled/);
});

test("printer workspace suggests Bambu inventory candidates for unknown live RFID", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
          live_matched_inventory_spool_id: "spool-bambu",
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "spool-bambu",
          remaining_g: 940,
          status: "IN_STOCK",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Matte Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
      {
        spool: {
          id: "spool-esun",
          remaining_g: 940,
          status: "IN_STOCK",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA+HS",
          color_name: "Black",
          vendor: "eSUN",
          hex_color: "#000000",
        },
      },
      {
        spool: {
          id: "spool-deleted",
          remaining_g: 940,
          status: "DELETED",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
      {
        spool: {
          id: "spool-loaned-out",
          remaining_g: 940,
          status: "BORROWED",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
    ],
  });

  assert.match(
    html,
    /One inventory roll looks like this live Bambu roll\. Save RFID to bind it permanently\./,
  );
  assert.match(html, /PLA Matte · Matte Black/);
  assert.match(html, /data-action="save-live-rfid-candidate"/);
  assert.match(html, /data-slot-id="slot-1"/);
  assert.match(html, /data-spool-id="spool-bambu"/);
  assert.match(html, /data-rfid-tag="UNREGISTERED-RFID"/);
  assert.match(html, /Save RFID/);
  assert.doesNotMatch(html, /spool-esun/);
  assert.doesNotMatch(html, /spool-deleted/);
  assert.doesNotMatch(html, /spool-loaned-out/);
});

test("printer workspace marks borrowed-in Bambu candidates for unknown live RFID", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "spool-borrowed-in",
          remaining_g: 820,
          status: "IN_STOCK",
          rfid_tag: null,
          ownership_type: "BORROWED_IN",
          owner_name: "Ada",
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
    ],
  });

  assert.match(html, /data-spool-id="spool-borrowed-in"/);
  assert.match(html, /Borrowed-in · Ada/);
});

test("printer workspace explains multiple live RFID candidates in Norwegian", () => {
  const html = renderBoard({
    state: {
      ...createInitialCompanionState(),
      locale: "nb",
    },
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "spool-black",
          remaining_g: 820,
          status: "IN_STOCK",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
      {
        spool: {
          id: "spool-black-backup",
          remaining_g: 910,
          status: "IN_STOCK",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black backup",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
    ],
  });

  assert.match(
    html,
    /2 ruller i lageret ligner denne live Bambu-rullen\. Velg riktig rad for å lagre RFID\./,
  );
  assert.match(html, /Lagre RFID/);
});

test("printer workspace matches composite swatches for unknown live RFID candidates", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "multi-swatch-spool",
          remaining_g: 820,
          status: "IN_STOCK",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black/White",
          vendor: "Bambu",
          hex_color: "#FFFFFF;#000000",
        },
      },
    ],
  });

  assert.match(html, /data-spool-id="multi-swatch-spool"/);
  assert.match(html, /PLA Matte · Black\/White/);
  assert.match(html, /Save RFID/);
});

test("printer workspace does not show live RFID candidates that already have RFID", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "saved-rfid-spool",
          remaining_g: 820,
          status: "IN_STOCK",
          rfid_tag: "OLD-RFID",
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
    ],
  });

  assert.doesNotMatch(html, /slot-live-candidates/);
  assert.doesNotMatch(html, /saved-rfid-spool/);
  assert.doesNotMatch(html, /Save RFID/);
});

test("printer workspace does not show live RFID candidates for already assigned slots", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: "loaded-spool",
          spool_material: "PLA",
          spool_filament_name: "PLA Matte",
          spool_color_name: "White",
          spool_remaining_g: 640,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "candidate-spool",
          remaining_g: 820,
          status: "IN_STOCK",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
    ],
  });

  assert.match(html, /data-spool-id="loaded-spool"/);
  assert.doesNotMatch(html, /slot-live-candidates/);
  assert.doesNotMatch(html, /candidate-spool/);
});

test("printer workspace can save live RFID for the already assigned Bambu candidate", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: "loaded-spool",
          spool_material: "PLA",
          spool_filament_name: "PLA Matte",
          spool_color_name: "Black",
          spool_remaining_g: 640,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "loaded-spool",
          remaining_g: 640,
          status: "ASSIGNED",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
    ],
  });

  assert.match(html, /Current roll|Loaded/);
  assert.match(html, /slot-live-candidates/);
  assert.match(html, /data-spool-id="loaded-spool"/);
  assert.match(html, /data-rfid-tag="UNREGISTERED-RFID"/);
  assert.match(html, /Save RFID/);
});

test("printer workspace does not show live RFID candidates for unloaded slots", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: false,
          live_filament_type: "PLA",
          live_filament_name: "PLA Matte",
          live_color_hex: "#000000",
          live_match_status: "unknown_rfid",
          live_tray_uuid: "UNREGISTERED-RFID", live_mqtt_connected:true,
          live_last_identity_seen_at:new Date().toISOString(), live_printer_last_seen_at:new Date().toISOString(),
        },
      ],
    }),
    printerSpoolOptions: [
      {
        spool: {
          id: "candidate-spool",
          remaining_g: 820,
          status: "IN_STOCK",
          rfid_tag: null,
        },
        master: {
          material: "PLA",
          filament_name: "PLA Matte",
          color_name: "Black",
          vendor: "Bambu",
          hex_color: "#000000",
        },
      },
    ],
  });

  assert.doesNotMatch(html, /slot-live-candidates/);
  assert.doesNotMatch(html, /candidate-spool/);
  assert.doesNotMatch(html, /Save RFID/);
});

test("printer workspace hides implausible live remaining percentages", () => {
  const html = renderBoard({
    activePrinter: createPrinterRow({
      slots: [
        {
          slot_id: "slot-1",
          ams_id: "ams_1",
          slot_index: 1,
          spool_id: null,
          live_loaded: true,
          live_filament_type: "PLA",
          live_filament_name: "Basic",
          live_match_status: "loaded",
          live_remaining_percent: 105,
        },
      ],
    }),
  });

  assert.doesNotMatch(html, /105%/);
  assert.match(html, /1 loaded · 0 open/);
  assert.match(html, /PLA · Basic/);
  assert.match(html, /slot-card-loaded swatch-surface/);
});

test("printer workspace highlights the targeted empty slot without rendering an inline picker", () => {
  const html = renderBoard({
    state: {
      pendingPrinterSlotTarget: {
        printerId: "printer-1",
        printerName: "X1C",
        slotId: "slot-1",
        slotIndex: "1",
      },
    },
  });

  assert.doesNotMatch(html, /Change slot filament/);
  assert.match(html, /data-slot-targeted="true"/);
  assert.match(html, /Choose filament below\./);
});

test("printer workspace renders a direct load picker body for the targeted slot", () => {
  const html = renderPrinterPickerTaskSheetBody({
    state: {
      pendingPrinterSlotTarget: {
        printerId: "printer-1",
        printerName: "X1C",
        slotId: "slot-1",
        slotIndex: "1",
      },
      printerSpoolSearch: "",
    },
    printerSpoolOptions: [createSelectedSpool()],
    escapeHtml: (value) => String(value ?? ""),
    formatGrams: (value) => `${value ?? 0} g`,
  });

  assert.match(html, /1 ready to load/);
  assert.match(
    html,
    /<label class="search-field" for="companion-printer-spool-search">[\s\S]*?<span class="search-field-label visually-hidden">Search by material, color, vendor, or reference<\/span>[\s\S]*?<input[\s\S]*?id="companion-printer-spool-search"[\s\S]*?name="printer-spool-search"[\s\S]*?type="search"/,
  );
  assert.match(html, /data-action="assign-selected-spool"/);
  assert.match(html, /printer-picker-row/);
  assert.match(html, /Bambu · #1/);
  assert.doesNotMatch(html, /Tap to load/);
});

test("printer picker searches and displays location names instead of opaque ids", () => {
  const html = renderPrinterPickerTaskSheetBody({
    state: {
      locale: "en",
      pendingPrinterSlotTarget: {
        printerId: "printer-1",
        printerName: "X1C",
        slotId: "slot-1",
        slotIndex: "1",
      },
      printerSpoolSearch: "dry box",
    },
    printerSpoolOptions: [
      createSelectedSpool({
        spool: { location_id: "location_aaaaaaaa" },
        location_name: "Dry box",
      }),
    ],
    escapeHtml: (value) => String(value ?? ""),
    formatGrams: (value) => `${value ?? 0} g`,
  });

  assert.match(html, /data-action="assign-selected-spool"/);
  assert.match(html, /Dry box/);
  assert.doesNotMatch(html, />location_aaaaaaaa</);
});

test("printer workspace renders a dedicated weight task sheet body for loaded slots", () => {
  const activeTaskSheet = {
    type: "printer-weight",
    mode: "update",
    printerName: "Brutus",
    slotLabel: "AMS 1 · Spor 4",
    currentSpoolId: "spool-gray",
    currentSpoolTitle: "PETG Basic · Gray (30107)",
    currentVendor: "Bambu",
    currentReference: "#321751",
    currentLocationId: "Hylle 3",
    currentRemainingWeight: "730",
    currentMeasuredWeight: "980",
    currentTareWeight: "250",
    currentSwatchColor: "#9B9EA0",
  };
  const renderTaskSheet = (busy) =>
    renderPrinterWeightTaskSheetBody({
      state: {
        locale: "nb",
        busy,
      },
      activeTaskSheet,
      escapeHtml: (value) => String(value ?? ""),
      formatGrams: (value) => `${value ?? 0} g`,
    });
  const html = renderTaskSheet(false);
  const busyHtml = renderTaskSheet(true);
  const submitButton = html.match(/<button[^>]*type="submit"[^>]*>Lagre vekt<\/button>/)?.[0];
  const busySubmitButton = busyHtml.match(/<button[^>]*type="submit"[^>]*>Lagre vekt<\/button>/)?.[0];

  assert.match(html, /Målt totalvekt \(g\)/);
  assert.match(html, /data-action="printer-slot-operation-form"/);
  assert.match(html, /companion-selection-card swatch-surface detail-section-card printer-weight-summary/);
  assert.match(html, /--swatch-rgb:155 158 160/);
  assert.match(html, /companion-spool-visual/);
  assert.match(html, /printer-saved-weight[\s\S]*?730 g/);
  assert.match(html, /name="current-grams"[\s\S]*?value="980"/);
  assert.match(html, /980 g − 250 g = 730 g/);
  assert.match(html, /data-weight-input="current-grams"/);
  assert.doesNotMatch(html, /name="(?:outgoing|incoming)-grams"/);
  assert.ok(submitButton);
  assert.match(submitButton, /class="primary-button"/);
  assert.doesNotMatch(submitButton, /swatch-action-button|style=|disabled/);
  assert.ok(busySubmitButton);
  assert.match(busySubmitButton, /class="primary-button"/);
  assert.match(busySubmitButton, / disabled/);
  assert.doesNotMatch(busySubmitButton, /swatch-action-button|style=/);
});

test("printer workspace localizes slot labels in norwegian", () => {
  assert.equal(
    formatPrinterSlotLabel(
      {
        ams_id: "ams_1",
        slot_index: 3,
      },
      "nb",
    ),
    "AMS 1 · Spor 3",
  );
});

test('unlinked live spool uses a friendly observed name, not its internal profile code', () => {
 const observed={slot_id:'s',ams_id:'a',slot_index:1,spool_id:null,live_loaded:true,live_filament_type:'ABS',live_filament_name:'ABS',live_tray_id_name:'B00-K0',live_color_hex:'#000000',live_match_status:'unknown_rfid',live_tray_uuid:'test-tag',live_last_identity_seen_at:new Date().toISOString(),live_printer_last_seen_at:new Date().toISOString(),live_mqtt_connected:true};
 const html=renderBoard({state:{catalogMasters:[{vendor:'Bambu',material:'ABS',filament_name:'ABS',color_name:'Black (40101)',hex_color:'#000000'}]},activePrinter:createPrinterRow({slots:[observed]})});
 assert.match(html,/ABS · Black/);
 assert.match(html,/RFID not registered/);
 assert.match(html,/class="secondary-button slot-button"[^>]*data-action="add-live-catalog-spool"/);
 assert.doesNotMatch(html,/B00-K0/);
 const withoutCatalog=renderBoard({activePrinter:createPrinterRow({slots:[observed]})});
 assert.doesNotMatch(withoutCatalog,/B00-K0/);
});

test("replace lists ranked alternatives before other rolls and supports browsing the remaining inventory", () => {
  const printerSpoolOptions = Array.from({ length: 24 }, (_, i) =>
    createSelectedSpool({ spool: { id: "roll-" + i } }));
  const state = {
    locale: "en", pendingPrinterSlotTarget: { printerId: "p", slotId: "s" },
    printers: [{printer: {id: "p"}, slots: [{slot_id: "s", spool_id: "roll-23",
      live_candidate_spool_ids: ["roll-23", "roll-22", "roll-21"]}]}],
  };
  const render = () => renderPrinterPickerTaskSheetBody({state, printerSpoolOptions, escapeHtml, formatGrams: String});
  const html = render();
  const ids = Array.from(html.matchAll(/data-spool-id="([^"]+)"/g), m => m[1]);
  assert.deepEqual(ids.slice(0,3), ["roll-22","roll-21","roll-0"]);
  assert.equal(new Set(ids).size, 18);
  assert.ok(html.indexOf("Suggested rolls") < html.indexOf('data-spool-id="roll-22"'));
  assert.ok(html.indexOf("Other rolls") > html.indexOf('data-spool-id="roll-21"'));
  assert.match(html,/show-more-printer-picker/);
  assert.match(html, /24 ready to load/);
  assert.equal(printerSpoolOptions[0].spool.id, "roll-0");
  state.printerSpoolSearch = "WHITE   #oll-2 pla";
  const matches = render();
  assert.match(matches, /role="status">4 spools</);
  assert.deepEqual(Array.from(matches.matchAll(/data-spool-id="([^"]+)"/g), m => m[1]),
    ["roll-22", "roll-21", "roll-20", "roll-23"]);
  state.printerSpoolSearch = "";
  state.printerPickerRenderLimit = 54;
  assert.equal(Array.from(render().matchAll(/data-spool-id="/g)).length,24);
  state.printerSpoolSearch = "roll-0";
  assert.doesNotMatch(render(),/Suggested rolls/);
});

test("an expired unknown RFID stays in its review flow without offering a weight operation", () => {
  const at = new Date().toISOString();
  const base = {slot_id:"a3", spool_id:null, live_loaded:true, live_mqtt_connected:true,
    live_tray_uuid:"white-tag", live_last_identity_seen_at:at, live_printer_last_seen_at:at, live_match_status:"unknown_rfid"};
  for (const patch of [
    {live_last_identity_seen_at:"2000-01-01T00:00:00Z"},
    {live_printer_last_seen_at:"2000-01-01T00:00:00Z"},
    {live_mqtt_connected:false}, {live_cache_cleared_at:at},
    {live_last_identity_seen_at:new Date(Date.now()+30_000).toISOString()},
    {live_tray_uuid:null},
  ]) {
    const state={locale:"en",pendingPrinterSlotTarget:{printerId:"p",slotId:"a3"},
      printers:[{printer:{id:"p"},slots:[{...base,...patch}]}]};
    const html=renderPrinterPickerTaskSheetBody({state,printerSpoolOptions:[],escapeHtml,formatGrams:String});
    assert.match(html,/Refresh Companion data/);
    assert.doesNotMatch(html,/add-live-catalog-spool|save-live-rfid-candidate|printer-spool-search|start-printer-weight-update/);
  }
});

test("project summary expires independently and only shows safe roll colors", () => {
  const board = patch => renderBoard({
    activePrinter: { ...createPrinterRow(), active_job: { last_seen_at: new Date().toISOString(), name: "Demo_plate_2", plate_index: 2 },
      project: { expires_at: Date.now() + 50000, phase: "printing", covered: 1, required: 4, next: 3,
        rolls: [{ reference: "<roll>", color: "#aabbcc", load: true }, { reference: "bad", color: "#fff;display:none", load: false }],
        ...patch },
    },
  });
  assert.match(board({}), /Next plate · 3/);
  assert.match(board({}), /1\/4/);
  assert.match(board({}), /&lt;roll&gt;/);
  assert.doesNotMatch(board({}), /display:none/);
  assert.doesNotMatch(board({ expires_at: Date.now() - 1 }), /printer-project/);
  assert.doesNotMatch(board({ covered: 5 }), /printer-project/);
  assert.match(board({}), /Projects · Printing plate 2/);
  assert.match(board({ phase: "paused" }), /Plate 2 paused/);
  assert.match(board({ phase: "preparing" }), /Preparing plate 2/);
  const waiting = board({ next: null, hold: "current_print" });
  assert.match(waiting, /Next plate · Waiting for current print/);
  assert.doesNotMatch(waiting, /Possible match|review|Check upcoming plates|Next plate · 3/);
  assert.match(board({ next: null, hold: "review" }), /Check upcoming plates/);
  assert.doesNotMatch(board({ next: null }), /Check upcoming plates|Waiting for current print/);
  assert.doesNotMatch(board({ phase: "<unknown>", hold: "current_print" }), /<unknown>|Waiting for current print/);
});

test("AMS 3P shows fresh grams for an unknown sample and hides its kilogram-based percentage", () => {
  const seen = new Date().toISOString();
  const slot = {
    slot_id:"sample",ams_id:"printer_ams_34",slot_index:4,
    live_mqtt_connected:true,live_loaded:true,live_tray_uuid:"TEST",
    live_filament_type:"PLA-S",live_match_status:"unknown_rfid",
    live_last_identity_seen_at:seen,live_weight_seen_at:seen,live_weight_is_direct:true,
    live_remaining_grams:247,live_remaining_percent:24,live_tray_weight_g:250,
  };
  const board = () => renderBoard({activePrinter:createPrinterRow({
    printer:{model:"Bambu Lab P3C"}, slots:[slot],
  })});
  assert.match(board(), /AMS estimate · 247 g/);
  assert.doesNotMatch(board(), /24%/);
  slot.live_weight_seen_at = "2000-01-01T00:00:00Z";
  assert.doesNotMatch(board(), /247 g|24%/);
});

test("AMS 3P displays measured climate and tool details without assigning vacant positions", () => {
  const now = new Date().toISOString();
  const slots = Array.from({ length: 7 }, (_, i) => ({
    slot_id: "slot-" + i, ams_id: "printer_ams_34", slot_index: i + 1,
    spool_id: i < 5 ? "roll-" + i : null, spool_material: "PLA", spool_hex_color: "#000000",
    live_mqtt_connected: true, live_printer_last_seen_at: now, live_loaded: i < 5,
    live_ams_temperature_c: 29.4, live_ams_humidity_index: 2, live_ams_humidity_percent: 31,
    live_print_tool: {
      ams_index: 33, tray_index: i, status: i >= 5 ? "missing" : i === 4 ? "mounted" : "docked",
      diameter_mm: i < 5 ? 0.4 : null, wear: i < 5 ? 0 : null,
    },
  }));
  const activePrinter = createPrinterRow({ printer: { model: "Bambu Lab P3C" }, slots });
  const board = () => renderBoard({ activePrinter, state: { printers: [activePrinter], locale: "nb" } });
  const html = board();
  assert.match(html, /5 \/ 7/);
  assert.match(html, /29,4\s*°C/);
  assert.match(html, /31\s*%/);
  assert.match(html, /PrintTool · I skrivehodet · 0,4\s*mm · Slitasje 0/);
  assert.match(html, /PrintTool · Parkert/);
  for (const index of [6, 7]) assert.ok(html.includes('data-ams-slot="' + index + '" data-empty'));
  assert.match(html, /Ingen PrintTool/);
  for (const slot of slots) slot.live_printer_last_seen_at = "2000-01-01T00:00:00Z";
  assert.doesNotMatch(board(), /PrintTool|Slitasje/);
});

test("AMS 3P and 3H keep empty positions, separate EXT and target the original numbered cards", () => {
  for (const [code, unit, label, count] of [["P3C", 34, "AMS 3P", 7], ["H3C", 33, "AMS 3H", 9]]) {
    const slots = Array.from({ length: count }, (_, i) => ({
      slot_id: "slot-" + i, ams_id: "p_ams_" + unit, slot_index: i + 1,
      spool_id: i === 1 ? null : "roll-" + i, spool_material: "PLA", spool_hex_color: "#EE6699",
      spool_color_name: i === 3 ? '"><b>not markup</b>' : "Red",
    })).reverse();
    slots.push({ ams_id: "p_ext", slot_id: "ext", slot_index: 1, spool_id: "extra" });
    const activePrinter = createPrinterRow({ printer: { model: "Bambu Lab " + code }, slots });
    const html = renderBoard({ activePrinter, state: { printers: [activePrinter], locale: "nb" } });
    assert.ok(html.includes(label + " · Spor " + count));
    assert.ok(html.includes((count - 1) + " / " + count));
    assert.ok(!html.includes("<b>not markup</b>"));
    assert.ok(html.includes('data-ams-slot="2" data-empty'));
    const positions = Array.from(html.matchAll(/data-ams-slot="(\d+)"/g), m => Number(m[1]));
    assert.deepEqual(positions, count === 7 ? [2, 4, 6, 1, 3, 5, 7] : [2, 4, 6, 8, 1, 3, 5, 7, 9]);
    assert.equal((html.match(/data-ams-target="/g) ?? []).length, count);
    assert.ok(html.includes('data-ams-target="' + count + '"'));
  }
  assert.ok(!renderBoard().includes("ams-map"));
});
