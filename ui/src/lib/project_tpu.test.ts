import assert from "node:assert/strict";
import test from "node:test";
import { productionTargets, singleSet } from "./inventory_plate_targets";
import { projectMaterialType, WIDE_TPU } from "./project_filament";
import { projectMaterials, type MaterialStock } from "./project_materials";
import { plateOrder } from "./project_order";
import { inventorySlotOptions } from "./use_inventory_printer_slots";
import type { PrinterAmsSlotRow } from "./tauri_printer_client";
import type { ProjectPreview } from "./tauri_project_client";

type Material = ProjectPreview["plates"][number]["materials"][number];
const black = "#000000";
const abs = { id: "abs", material: "ABS", filamentName: "ABS", remainingGrams: 590 };
const ams = { id: "ams", material: "TPU", filamentName: "TPU for AMS", remainingGrams: 810 };
const soft = { id: "soft", material: "TPU", filamentName: "TPU 95A HF", remainingGrams: 150 };
const wide = { id: "wide", material: "TPU", filamentName: "TPU 75A (2.85mm)", remainingGrams: 250 };
const blackAms = { id: 4, color: black, material: "TPU-AMS", grams: 23.76 };
const blackTpu = { ...blackAms, id: 2, material: "TPU" };
const blackWide = { ...blackTpu, id: 3, diameterMm: 2.85 };
function slot(id: string, liveFilamentType: string, liveTrayInfoIdx: string) {
  return { slotId: id, printerId: "printer", liveLoaded: true, liveExactMatch: true, liveColorHex: black,
    liveMatchedInventorySpoolId: id, liveMqttConnected: true, livePrinterLastSeenAt: new Date().toISOString(),
    liveFilamentType, liveTrayInfoIdx };
}
function supply(materials: Material[], rolls = [abs, ams, soft, wide], overrides: Partial<MaterialStock> = {}) {
  const plate = { index: 1, name: null, image: null, seconds: 4319, materials,
    grams: materials.reduce((sum, m) => sum + (m.grams ?? 0), 0) };
  const plan = productionTargets([plate], {}, null, singleSet);
  const data = projectMaterials([plate], plan, {
    colors: new Map([[black, { rolls }]]), printerId: "printer", reservations: new Map(),
    assigned: new Map([["abs", slot("abs", "ABS", "GFB00")], ["ams", slot("ams", "TPU-AMS", "GFU02")]]),
    ...overrides,
  });
  return { ...data.byPlate.get(1)!, totals: data.totals, order: plateOrder(plan, data, []) };
}

function configuredTpu(printerModel: string, amsId: string, overrides: Partial<PrinterAmsSlotRow> = {}) {
  const now = new Date().toISOString();
  return inventorySlotOptions([{
    printer: { id: "printer", model: printerModel, name: "Printer", created_at: now, updated_at: now },
    usage: { total_jobs: 0, successful_jobs: 0, failed_jobs: 0, total_used_g: 0 },
    slots: [{
      slot_id: "slot", slot_index: 1, ams_id: amsId, spool_id: soft.id, live_loaded: true,
      live_matched_inventory_mode: "configured_metadata", live_match_status: "clear_match",
      live_matched_inventory_spool_id: soft.id, live_mqtt_connected: true, live_printer_last_seen_at: now,
      live_last_metadata_seen_at: now, live_filament_type: "TPU", live_color_hex: "000000FF",
      live_tray_info_idx: "GFU99", ...overrides,
    }],
  }])[0];
}

test("common product labels agree with Bambu profiles without using softness alone as diameter", () => {
  for (const material of ["TPU-AMS", "TPU for AMS", "Bambu Lab TPU for AMS", "Generic TPU for AMS (1.75 mm)"]) {
    assert.equal(projectMaterialType({ material }), "TPU-AMS");
  }
  for (const material of ["TPU", "Generic TPU", "Bambu TPU 95A HF", "TPU-85A"]) {
    assert.equal(projectMaterialType({ material }), "TPU");
  }
  assert.equal(projectMaterialType({ ...soft, filamentName: "TPU 75A" }), "TPU");
  assert.equal(projectMaterialType({ ...soft, vendor: "Bambu Lab", filamentName: "TPU-75A" }), WIDE_TPU);
  assert.equal(projectMaterialType({ material: "Generic TPU(2,85mm)" }), WIDE_TPU);
  for (const filamentName of ["TPU for AMS unavailable", "TPU for AMS (2.85 mm)", "TPU 95A HF"]) {
    assert.equal(projectMaterialType({ material: "TPU", profileId: "GFU02", filamentName }), "");
  }
});

test("an untagged assigned roll can use Generic TPU or a custom TPU profile in the correct slot", () => {
  for (const [model, unit] of [["Bambu Lab P3C", "p_ams_34"], ["Bambu Lab H3C", "p_ams_33"], ["Bambu Lab P1S", "p_ext"]]) {
    for (const profile of ["GFU99", "custom-tpu", null]) {
      const tray = configuredTpu(model, unit, { live_tray_info_idx: profile, live_tray_uuid: "00000000" });
      const match = supply([blackTpu], [ams, soft, wide], { assigned: new Map([[soft.id, tray]]) });
      assert.equal(match.state, "ready");
      assert.equal(match.lines[0].choice?.id, soft.id);
      assert.equal(match.lines[0].choice?.slot?.liveExactMatch, false);
      assert.equal(match.order.jobs[0].rolls[0].loaded, true);
    }
  }
  const tray = configuredTpu("Bambu Lab P1S", "p_ams_1");
  assert.equal(supply([blackTpu], [soft], { assigned: new Map([[soft.id, tray]]) }).state, "review");
});

test("a profile hint cannot replace an assignment, a tag, fresh evidence or the correct diameter", () => {
  const assigned = (changes: Partial<PrinterAmsSlotRow>) => new Map([[soft.id, configuredTpu("Bambu Lab P3C", "p_ams_34", changes)]]);
  for (const patch of [{ live_matched_inventory_mode: "inventory_metadata" }, { live_matched_inventory_mode: "ranked_metadata" },
    { live_match_status: "ambiguous" }, { live_match_status: "possible_match" }, { live_match_status: "unknown_rfid" },
    { live_observed_rfid_tag: "unexpected" }, { live_tray_uuid: "unknown-tag" }, { spool_rfid_tag: "expected-tag" },
    { live_last_metadata_seen_at: "2000-01-01T00:00:00Z" }, { live_last_metadata_seen_at: null },
    { live_filament_type: null }, { live_color_hex: null }, { live_color_hex: "#FFFFFF" }, { live_mqtt_connected: false },
    { live_loaded: false }, { live_matched_inventory_spool_id: "another" }, { spool_id: null },
    { live_tray_info_idx: "GFU06" }, { live_tray_info_idx: "GFU97" }, { live_tray_info_idx: "GFU98" }]) {
    assert.equal(supply([blackTpu], [soft], { assigned: assigned(patch) }).state, "review", JSON.stringify(patch));
  }
  const tagged = { ...soft, rfidTag: "expected" };
  assert.equal(supply([blackTpu], [tagged], { assigned: assigned({}) }).state, "review");
  const genericWide = configuredTpu("Bambu Lab H3C", "p_ams_33", {
    spool_id: wide.id, live_matched_inventory_spool_id: wide.id, live_tray_info_idx: "GFU97",
  });
  assert.equal(supply([blackWide], [wide], { assigned: new Map([[wide.id, genericWide]]) }).state, "ready");
});

test("a fresh exact tag stays first in the project and queue when an untagged roll also fits", () => {
  const tagged = { ...soft, id: "tagged", rfidTag: "registered" };
  const assigned = new Map<string, ReturnType<typeof configuredTpu>>();
  assigned.set(soft.id, configuredTpu("Bambu Lab P3C", "p_ams_34"));
  assigned.set(tagged.id, configuredTpu("Bambu Lab P3C", "p_ams_34", { slot_id: "other", slot_index: 2,
    live_matched_inventory_mode: "exact_rfid", live_matched_inventory_spool_id: tagged.id, spool_id: tagged.id,
    live_observed_rfid_tag: tagged.rfidTag, spool_rfid_tag: tagged.rfidTag, live_tray_info_idx: "GFU00" }));
  const result = supply([blackTpu], [soft, tagged], { assigned });
  assert.equal(result.lines[0].choice?.id, tagged.id);
  assert.equal(result.order.jobs[0].rolls[0].id, tagged.id);
});

test("a saved ABS and TPU-AMS plate finds both black RFID rolls by product and exact color", () => {
  const result = supply([{ id: 1, color: black, material: "ABS", grams: 7.57 }, blackAms]);
  assert.equal(result.state, "ready");
  assert.deepEqual(result.totals.map(l => [l.amount, l.available, l.shortage, l.choice?.id]),
    [[757, 59000, 0, "abs"], [2376, 81000, 0, "ams"]]);
  assert.equal(result.order.next, 1);
  assert.deepEqual(result.order.jobs[0].rolls.map(r => r.id), ["abs", "ams"]);
});

test("same-color ordinary TPU, TPU for AMS and 2.85 mm TPU never share a budget", () => {
  const result = supply([blackTpu, blackAms, blackWide]);
  assert.deepEqual(result.lines.map(l => [l.available, l.choice?.id]), [[15000, "soft"], [81000, "ams"], [25000, "wide"]]);
  for (const filamentName of ["TPU", "TPU 85A / TPU 90A", "TPU 95A HF", "TPU not for AMS", "TPU 75A (2,85 mm)", "TPU for AMS 2.85mm"]) {
    const result = supply([blackAms], [{ ...ams, filamentName }]);
    assert.equal(result.state, "missing", filamentName);
    assert.equal(result.lines[0].shortage, 2376);
  }
  assert.equal(supply([blackTpu], [ams, wide]).state, "missing");
  assert.equal(supply([blackWide], [ams, soft]).state, "missing");
  const reserved = supply([blackAms], undefined, { reservations: new Map([["ams", 787]]) });
  assert.equal(reserved.lines[0].shortage, 76);
  assert.equal(reserved.order.next, undefined);
});

test("P3C and H3C use exact RFID in their integrated AMS for both TPU diameters", () => {
  for (const [printerModel, amsId] of [["Bambu Lab P3C", "p_ams_34"], ["Bambu Lab H3C", "p_ams_33"]]) {
    const assigned = new Map([
      ["wide", { ...slot("wide", "TPU", "GFU06"), printerModel, amsId }],
      ["soft", { ...slot("soft", "TPU", "GFU00"), printerModel, amsId }],
    ]);
    for (const m of [blackWide, { ...blackTpu, profileId: "GFU06" }, { ...blackTpu, profileId: "GFU97" }]) {
      const result = supply([m, blackTpu], undefined, { assigned, printerModel });
      assert.equal(result.state, "ready", printerModel);
      assert.deepEqual(result.lines.map(line => [line.choice?.id, line.choice?.feedCheck, line.shortage]),
        [["wide", null, 0], ["soft", null, 0]]);
      assert.equal(result.order.next, 1);
    }
    assert.equal(supply([blackWide], [wide], { printerModel, assigned: new Map() }).state, "load");
    assigned.get("wide")!.liveMqttConnected = false;
    assert.equal(supply([blackWide], [wide], { printerModel, assigned }).state, "review");
  }
});

test("other printers require EXT for soft TPU and accept TPU for AMS in the AMS", () => {
  for (const printerModel of ["Bambu Lab P1S", "Bambu Lab A1", "Bambu Lab H2C", "Bambu Lab X1 Carbon"]) {
    const assigned = new Map([
      ["soft", { ...slot("soft", "TPU", "GFU00"), printerModel, amsId: "p_ams_1" }],
      ["ams", { ...slot("ams", "TPU-AMS", "GFU02"), printerModel, amsId: "p_ams_1" }],
    ]);
    const result = supply([blackTpu, blackAms], undefined, { printerModel, assigned });
    assert.equal(result.state, "review", printerModel);
    assert.equal(result.lines[0].choice?.feedCheck, "external");
    assert.equal(result.lines[1].state, "ready");
    assert.equal(result.order.next, undefined);
    assigned.get("soft")!.amsId = "p_ext";
    assert.equal(supply([blackTpu, blackAms], undefined, { printerModel, assigned }).state, "ready");
  }
});

test("EXT does not make a 2.85 mm spool compatible with the P1S", () => {
  const printerModel = "Bambu Lab P1S";
  const other = { ...slot("wide", "TPU", "GFU06"), printerModel: "Bambu Lab H3C", printerId: "other", amsId: "other_ams_33" };
  for (const assigned of [new Map(), new Map([["wide", other]]),
    new Map([["wide", { ...slot("wide", "TPU", "GFU06"), printerModel, amsId: "p_ext" }]])]) {
    const line = supply([blackWide], [wide], { printerModel, assigned }).lines[0];
    assert.equal(line.state, "review");
    assert.equal(line.choice?.feedCheck, "diameter");
    assert.equal(line.shortage, 0);
  }
  assert.equal(supply([{ ...blackTpu, profileId: "GFU06", diameterMm: 1.75 }], [wide, soft]).state, "review");
  assert.equal(supply([{ ...blackAms, diameterMm: 2.85 }]).state, "review");
});

test("the correct grade in inventory cannot override conflicting or stale live evidence", () => {
  assert.equal(supply([blackAms], [ams], { assigned: new Map() }).state, "load");
  const broad = { ...slot("ams", "TPU", "GFU02"), liveTrayInfoIdx: null };
  assert.equal(supply([blackAms], [ams], { assigned: new Map([[ams.id, broad]]) }).state, "review");
  for (const evidence of [{ liveTrayInfoIdx: "GFU02" }, { liveFilamentName: "TPU for AMS" }]) {
    assert.equal(supply([blackAms], [ams], { assigned: new Map([[ams.id, { ...broad, ...evidence }]]) }).state, "ready");
  }
  for (const change of [{ liveTrayInfoIdx: "GFU06" }, { liveTrayInfoIdx: "GFU00" }, { liveExactMatch: false },
    { liveMatchedInventorySpoolId: "soft" }, { liveColorHex: "#FFFFFF" }, { liveMqttConnected: false },
    { livePrinterLastSeenAt: "2000-01-01T00:00:00Z" }, { liveFilamentType: "ABS" }]) {
    const assigned = new Map([["ams", { ...slot("ams", "TPU-AMS", "GFU02"), ...change }]]);
    assert.equal(supply([blackAms], [ams], { assigned }).state, "review");
  }
});
