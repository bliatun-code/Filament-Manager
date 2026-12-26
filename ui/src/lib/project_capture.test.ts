import assert from "node:assert/strict";
import test from "node:test";
import { historyModel, unplannedRuns } from "./project_capture";
import { planKey, saveChanges } from "./inventory_plate_plan";
import { projectSummary } from "./project_library";
import { startRound } from "./project_rounds";
import { projectMaterialType } from "./project_filament";

const run = {
  file: "Snow_plate_3.gcode.3mf", name: "Snow", id: "print1", finished: "2026-12-14T08:00:00Z",
  success: true, grams: 21, plate: null, seconds: 600, colors: ["#FFFFFF", "#000000"], cost: { NOK: 5 },
};

test("history keeps printer evidence, starts completed and can become a planned round", async () => {
  const { project, event, index } = (await historyModel(run, "P1S"))!;
  assert.equal(index, 3);
  assert.equal(project.filename, "Snow.gcode.3mf");
  assert.equal(project.plates[0].materials[0].grams, null);
  assert.equal(event.run?.cost?.NOK, 5);
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  const row = { scope: "local", archived: false, saved: event.at, project };
  const key = planKey(row.scope, project.digest)!;
  assert.ok(saveChanges(key, index, [event], storage));
  assert.equal(projectSummary(row, storage).status, "completed");
  assert.ok(startRound(key, 0, storage));
  assert.equal(projectSummary(row, storage).status, "planned");
  assert.equal(projectSummary(row, storage).rounds.length, 1);
});

test("exclude duplicates, planned matches and failures but retain distinct reprints", async () => {
  const { project } = (await historyModel(run, "P1S"))!;
  const second = { ...run, id: "print2" };
  const failed = { ...run, id: "print3", success: false };
  const row = { scope: "local", archived: false, saved: 1, project };
  assert.equal(await historyModel(failed, "P1S"), null);
  assert.equal(await historyModel({ ...run, finished: "" }, "P1S"), null);
  assert.deepEqual(unplannedRuns([row], [run, second, second, failed]), [second]);
  assert.deepEqual(unplannedRuns([{ ...row, project: { ...project, historyRun: undefined } }], [second]), []);
  assert.notEqual((await historyModel(second, "P1S"))?.project.digest, project.digest);
});

test("host snapshot enriches only the verified execution and keeps estimates separate from consumption", async () => {
  const job = { ...run, file: "plate_3.3mf", plate: 3, name: "0.2mm layer, 2 walls, 15% infill" };
  const media = {
    status: "ready" as const, label: job.id, data_url: "data:image/png;base64,AQID", captured_at: null,
    plate: { file_name: "plate_3.3mf", plate_index: 3, weight_g: 22, prediction_seconds: 700,
      objects: [{ name: "Snow_man.stl" }],
      filaments: [{ filament_id: 2, color: "#FFFFFF", material: "PLA", used_g: 22 }] },
  };
  const entry = (await historyModel(job, "Brutus", media))!;
  const preview = entry.project.plates[0];
  assert.equal(entry.project.historyName, "Snow_man.stl");
  assert.equal(preview.image, "AQID");
  assert.equal(preview.seconds, 700);
  assert.equal(preview.grams, 22);
  assert.deepEqual(preview.materials, [{ id: 2, color: "#FFFFFF", material: "PLA", grams: 22 }]);
  const tpu = await historyModel(job, "Printer", { ...media, plate: { ...media.plate,
    filaments: [{ ...media.plate.filaments[0], material: "TPU", profile_id: "GFU06" }] } });
  assert.equal(tpu?.project.plates[0].materials[0].profileId, "GFU06");
  const support = await historyModel(job, "Printer", { ...media, plate: { ...media.plate,
    filaments: [{ ...media.plate.filaments[0], profile_id: "GFS02" }] } });
  assert.equal(projectMaterialType(support!.project.plates[0].materials[0]), "PLA-S");
  assert.equal(entry.event.run?.grams, 21);
  assert.equal(entry.event.run?.seconds, 600);
  for (const other of [{ ...media, label: "another" }, { ...media, plate: { ...media.plate, plate_index: 1 } }]) {
    const result = (await historyModel(job, "Brutus", other))!;
    assert.equal(result.project.plates[0].image, null);
    assert.equal(result.project.plates[0].seconds, null);
    assert.equal(result.project.historyName, job.name);
  }
});

test("client capture only reads the selected Host and never configures its archive", async () => {
  const { enableCapture } = await import("./project_capture");
  const { paletteStorageKey } = await import("./inventory_palette_library");
  const { getPrinterMedia } = await import("./tauri_printer_media_client");
  const target = { mode: "CLIENT", library_id: "library", host_base_url: "https://example.test", target_generation: 7 };
  const calls: [string, unknown][] = [];
  const prefs = new Map<string, string>();
  const globals = ["window", "localStorage"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (k: string) => prefs.get(k) ?? null,
      setItem: (k: string, v: string) => prefs.set(k, v),
    } });
    Object.defineProperty(globalThis, "window", { configurable: true, value: {
      __TAURI__: { invoke: async (name: string, payload: unknown) => {
        calls.push([name, payload]);
        return name === "get_library_sync_page_status" ? target : {};
      } },
    } });
    const scope = paletteStorageKey("library", true, target.host_base_url, 7)!;
    assert.equal(await enableCapture(scope, true), true);
    assert.equal(await enableCapture(paletteStorageKey("library", true, target.host_base_url, 6)!, true), false);
    await getPrinterMedia("p", "history", "client-cached", target, "job");
    await getPrinterMedia("p", "history", "client-live", target, "job");
    assert.deepEqual(calls.map(([name]) => name), ["get_library_sync_page_status", "get_library_sync_page_status", "get_printer_media"]);
    assert.deepEqual(calls[2][1], { printerId: "p", kind: "history", runId: "job", target });
  } finally {
    for (const [key, previous] of globals) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("named plates stay out of automatic history while the user reviews an existing plan", async () => {
  const { project: base } = (await historyModel(run, "P1S"))!;
  const project = { ...base, historyRun: undefined, filename: "Demo.3mf",
    plates: [{ ...base.plates[0], name: "Roll clip", grams: 21.57 }] };
  const row = { scope: "local", saved: 1, archived: false, project };
  const job = { ...run, name: "Demo_Roll clip", file: "Demo_Roll clip.gcode.3mf", plate: 3 };
  const other = { ...job, name: "Demo_Roll clips", file: null, id: "another" };
  assert.deepEqual(unplannedRuns([row], [job, other]), [other]);
  assert.deepEqual(unplannedRuns([row], [{ ...job, planned_grams: 22 }]), []);
});
