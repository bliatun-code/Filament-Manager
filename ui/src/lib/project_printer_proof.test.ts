import assert from "node:assert/strict";
import test from "node:test";
import { failedPrinterProof, printerProof, runningSlice } from "./project_printer_proof";
import { matchLiveProject } from "./project_monitor";
import type { BambuLiveJobDetails, BambuLiveObservedState } from "./tauri_printer_client";
import type { SelectedProject } from "./tauri_project_client";

const model = "123456789abc" + "a".repeat(52);
const name = "gingerbread - CS-" + model.slice(0, 12);
const archive = name + ".gcode.3mf";
const profile = "Bambu Lab P3C";
const colors = ["#9D432C", "#FFFFFF", "#C12E1F"];
const weights = [60.10, 23.59, 8.89];
const filaments = colors.map((color, i) => ({ filament_id: i + 1, color, material: "PLA", used_g: weights[i] }));
const plate = {
  plate_index: 1, file_name: archive, prediction_seconds: 12154, content_sha256: "b".repeat(64),
  weight_g: 92.58, objects: [{ name: "private object" }], filaments,
};
const base = {
  index: 1, parts: 1, name: null, exportKey: "c".repeat(64), image: null, grams: null, seconds: null,
  materials: colors.map((color, i) => ({ id: i + 1, material: "PLA", color, grams: null })),
};
const project: SelectedProject = {
  digest: model, filename: name + ".3mf", plates: [base], printer: "Bambu Lab P1S 0.4 nozzle",
};
const slots = [2, 0, 1].map(tray_index => ({ kind: "ams" as const, tray_index, ams_index: 33 }));
const trays = slots.map(({ tray_index, ams_index }, i) => ({
  tray_index, ams_index, loaded: true, color_hex: colors[i], filament_type: "PLA", last_metadata_seen_at: null,
}));
const mapping = { source: "mapping" as const, slots };
const job = { plate_index: 1, gcode_file: archive, total_layers: 400, print_plate: plate, tray_mapping: mapping };
const observed: BambuLiveObservedState = {
  online: true, mqtt_connected: true, gcode_state: "RUNNING", subtask_name: name, trays, job_details: job,
};
const check = (change: Partial<BambuLiveJobDetails>) =>
  printerProof(project, 1, profile, { ...observed, job_details: { ...job, ...change } });

test("a missing plate packet can only reuse the identical open archive and must recheck live trays", () => {
  const now = Date.now();
  const run = { id: "second", started: new Date(now - 600000).toISOString(), seen: new Date(now).toISOString(),
    name, file: "plate_1.gcode", plate: 1, artwork_digest: plate.content_sha256 };
  const first = runningSlice(run, observed);
  assert.equal(first?.plate, plate);
  const brief = { ...observed, job_details: { ...job, planned_weight_g: plate.weight_g, print_plate: null } };
  // A conflicted ledger can withhold artwork even when the current printer
  // packet still carries the entire archive. Only that direct proof survives.
  const conflicted = { ...run, artwork_digest: undefined };
  assert.equal(runningSlice(conflicted, observed), undefined);
  assert.equal(printerProof(project, 1, profile, observed)?.estimate.digest, plate.content_sha256);
  assert.equal(printerProof(project, 1, profile, brief), undefined);
  assert.equal(runningSlice(run, brief), undefined);
  const recovered = runningSlice(run, brief, first);
  assert.equal(recovered?.plate, plate);
  for (const change of [
    { id: "third" }, { started: run.seen }, { seen: new Date(now - 200000).toISOString() },
    { file: "plate_2.gcode" }, { name: "different" }, { artwork_digest: undefined },
    { artwork_digest: "f".repeat(64) }, { plate: 2 },
  ]) assert.equal(runningSlice({ ...run, ...change }, brief, first), undefined);
  assert.equal(runningSlice(null, brief, first), undefined);
  assert.equal(runningSlice(run, { ...brief, gcode_state: "PREPARE" }, first), undefined);
  assert.equal(runningSlice(run, { ...brief, job_details: { ...brief.job_details, planned_weight_g: 77 } }, first), undefined);
  const refreshed = { ...brief, job_details: { ...brief.job_details, print_plate: recovered?.plate } };
  assert.ok(printerProof(project, 1, profile, refreshed));
  assert.equal(printerProof(project, 1, profile, { ...refreshed, trays: trays.slice(1) }), undefined);
});

test("a pause can only corroborate the exact open execution, never prove a new feed or successful copy", () => {
  const now = Date.now();
  const seen = new Date(now).toISOString();
  const stale = new Date(now - 120000).toISOString();
  const run = { id: "paused", started: new Date(now - 600000).toISOString(), seen,
    name, file: null, plate: 1, artwork_digest: plate.content_sha256 };
  const prior = runningSlice(run, observed)!;
  const pause = { ...observed, gcode_state: "PAUSE", last_seen_at: seen, job_activity_at: seen };
  assert.equal(runningSlice(run, pause), undefined);
  assert.equal(runningSlice(run, pause, prior)?.plate, plate);
  const brief = { ...pause, gcode_state: "PAUSED", job_details: { ...job, print_plate: null, planned_weight_g: plate.weight_g } };
  assert.equal(runningSlice(run, brief, prior)?.plate, plate);
  for (const change of [
    { id: "next" }, { started: seen }, { seen: stale }, { file: "another.gcode.3mf" },
    { plate: 2 }, { artwork_digest: undefined }, { artwork_digest: "d".repeat(64) },
  ]) assert.equal(runningSlice({ ...run, ...change }, pause, prior), undefined);
  for (const change of [
    { mqtt_connected: false }, { online: false }, { last_seen_at: stale }, { job_activity_at: null },
    { job_details: { ...job, planned_weight_g: 1 } }, { subtask_name: "another job" },
  ]) assert.equal(runningSlice(run, { ...pause, ...change }, prior), undefined);
  assert.equal(printerProof(project, 1, profile, pause), undefined);
  assert.equal(failedPrinterProof(project, 1, profile, pause, prior), undefined);
});

test("P3C observes the exact unsliced P1S Studio design and its three physical colors without metadata clocks", () => {
  const proof = check({});
  assert.deepEqual(proof?.estimate, { model, profile, index: 1, digest: plate.content_sha256, exportKey: base.exportKey,
    grams: 92.58, seconds: 12154, layers: 400, materials: weights.map((grams, i) => ({ id: i + 1, grams })) });
  assert.equal(proof?.file, archive);
  assert.doesNotMatch(JSON.stringify(proof), /private object|objects|trays|slots|data_url/);
  assert.deepEqual(check({ gcode_file: "plate_1.gcode" }), proof);
  assert.deepEqual(check({ gcode_file: archive.toUpperCase(), print_plate: { ...plate, filaments: filaments.toReversed() } }), proof);
  assert.deepEqual(printerProof({ ...project, modelDigest: model, digest: "e".repeat(64) }, 1, profile, observed), proof);
  assert.ok(check({ print_plate: { ...plate, weight_g: 92.59 } }));
});

test("a fourth support preset needs its own matching AMS tray even when the model already uses white PLA", () => {
  const support = { filament_id: 4, material: "PLA-S", profile_id: "GFS02", color: "#FFFFFF", used_g: 1.45 };
  const tray = { ...trays[1], tray_index: 3, tray_info_idx: "GFS02" };
  const mapped = [...slots, { ...slots[0], tray_index: 3 }];
  const verify = (line = support, physical = tray, targets = mapped, parts = filaments) =>
    printerProof(project, 1, profile, { ...observed, trays: [...trays, physical],
      job_details: { ...job, tray_mapping: { ...mapping, slots: targets },
        print_plate: { ...plate, weight_g: 94.03, filaments: [line, ...parts] } } });
  const proof = verify();
  assert.deepEqual(proof?.estimate.materials, [...weights.map((grams, i) => ({ id: i + 1, grams })),
    { id: 4, grams: 1.45, support: { material: "PLA-S", profileId: "GFS02", color: "#FFFFFF" } }]);
  assert.equal(proof?.estimate.grams, 94.03);
  assert.deepEqual(verify({ ...support, material: "PLA" }), proof);
  assert.ok(verify({ ...support, material: "PLA", profile_id: "GFS05" }, { ...tray, tray_info_idx: "GFS05" }));
  for (const change of [
    { material: "PLA", profile_id: "GFA00" }, { material: "PLA-S", profile_id: "" },
    { profile_id: "GFS05" }, { filament_id: 2 }, { used_g: 1.35 },
  ]) assert.equal(verify({ ...support, ...change }), undefined);
  assert.equal(verify(support, { ...tray, tray_info_idx: "GFA00" }), undefined);
  assert.equal(verify(support, { ...tray, color_hex: "#EEEEEE" }), undefined);
  assert.equal(verify(support, tray, [...slots, slots[1]]), undefined);
  assert.equal(verify(support, tray, slots), undefined);
  assert.equal(verify(support, tray, mapped, [{ ...filaments[0], color: "#FFFFFF" }, ...filaments.slice(1)]), undefined);
  assert.equal(verify(support, tray, mapped, [{ ...filaments[0], filament_id: 5 }, ...filaments.slice(1)]), undefined);
});

test("a Studio plate suffix must identify the observed plate independently", () => {
  const named = { ...project, plates: [{ ...base, name: "Roof" }, { ...base, index: 2, name: "Wall" }] };
  const verify = (suffix: string) => {
    const task = name + suffix;
    const file = task + ".gcode.3mf";
    return printerProof(named, 1, profile, { ...observed, subtask_name: task,
      job_details: { ...job, gcode_file: file, print_plate: { ...plate, file_name: file } } });
  };
  assert.ok(verify("_Roof"));
  assert.ok(verify("_plate_1"));
  assert.equal(verify("_Wall"), undefined);
  assert.equal(verify("_plate_2"), undefined);
  assert.equal(verify("_copy"), undefined);
});

test("reject a renamed model, stale revision, wrong task, archive, part count or sliced metadata", () => {
  for (const change of [
    { filename: "gingerbread.3mf" }, { modelDigest: "d".repeat(64) }, { digest: model.slice(0, 12) },
    { plates: [base, base] }, { plates: [{ ...base, exportKey: null }] }, { plates: [{ ...base, parts: 2 }] },
  ]) assert.equal(printerProof({ ...project, ...change }, 1, profile, observed), undefined);
  for (const change of [{ subtask_name: "gingerbread" }, { subtask_name: null }, { gcode_state: "FINISH" }]) {
    assert.equal(printerProof(project, 1, profile, { ...observed, ...change }), undefined);
  }
  for (const change of [{ gcode_file: "plate_2.gcode" }, { gcode_file: "other.gcode.3mf" },
    { plate_index: null }, { total_layers: -2 }, { planned_weight_g: 90 }]) assert.equal(check(change), undefined);
  for (const change of [
    { content_sha256: "short" }, { file_name: "other.gcode.3mf" }, { prediction_seconds: 0 }, { plate_index: 2 },
    { weight_g: 0 }, { weight_g: 92.65 }, { objects: [] }, { filaments: filaments.slice(1) },
  ]) assert.equal(check({ print_plate: { ...plate, ...change } }), undefined);
  const task = name.replace("gingerbread", "auto_cali");
  const file = task + ".gcode.3mf";
  assert.equal(printerProof({ ...project, filename: task + ".3mf" }, 1, profile, {
    ...observed, subtask_name: task, job_details: { ...job, gcode_file: file, print_plate: { ...plate, file_name: file } },
  }), undefined);
});

test("reject three colors in one slot, wrong material, duplicate filament or ambiguous physical slot", () => {
  for (const change of [
    { color: colors[2] }, { material: "PETG" }, { filament_id: 2 }, { used_g: 0 }, { used_g: Infinity },
  ]) assert.equal(check({ print_plate: { ...plate, filaments: [{ ...filaments[0], ...change }, ...filaments.slice(1)] } }), undefined);
  for (const bad of [
    [slots[0], slots[0], slots[0]], slots.slice(1), [{ ...slots[0], kind: "unknown" as const }, ...slots.slice(1)],
    [{ ...slots[0], tray_index: 7 }, ...slots.slice(1)],
  ]) assert.equal(check({ tray_mapping: { ...mapping, slots: bad } }), undefined);
  assert.equal(check({ tray_mapping: null }), undefined);
  for (const bad of [[], [...trays, trays[1]], ...[{ loaded: false }, { filament_type: "PETG" },
    { color_hex: "#FF0000" }].map(change => [{ ...trays[0], ...change }, ...trays.slice(1)])]) {
    assert.equal(printerProof(project, 1, profile, { ...observed, trays: bad }), undefined);
  }
});

test("three colors routed to a single active feeder can prove waste but never a completed Studio copy", () => {
  const seen = new Date().toISOString();
  const session = { id: "running", started: new Date(Date.now() - 180000).toISOString(), seen,
    name, file: "plate_1.gcode", plate: 1, artwork_digest: plate.content_sha256 };
  const slot = { kind: "ams" as const, ams_index: 33, tray_index: 4 };
  const actual = { ...trays[0], tray_index: 4, color_hex: "#000000FF", last_metadata_seen_at: seen };
  const details = { ...job, tray_mapping: { ...mapping, slots: [slot, slot, slot] } };
  const sample = { ...observed, active_ams_index: 33, active_tray_index: 4, trays: [actual],
    last_seen_at: seen, job_activity_at: seen, job_details: details };
  const slice = runningSlice(session, sample)!;
  const conflict = { colors, ams: 34, slot: 5, liveColor: actual.color_hex };
  const telemetry = { state: "printing" as const, jobName: name, colorConflict: conflict,
    jobDetails: { ...details, current_layer: 35, planned_weight_g: 92.58 } };
  const row = { project, saved: 1, archived: false, scope: "library" };
  const match = matchLiveProject([row], telemetry, profile, sample, slice)!;
  assert.equal(match.proof, undefined);
  assert.equal(printerProof(project, 1, profile, sample), undefined);
  assert.equal(match.failure?.id, session.id);
  assert.equal(match.failure?.color, "#000000");
  assert.equal(match.failure?.slice.estimate.digest, plate.content_sha256);
  assert.equal(matchLiveProject([row], telemetry, profile, sample)?.failure, undefined);
  assert.equal(matchLiveProject([row, row], telemetry, profile, sample, slice), null);
  assert.equal(matchLiveProject([row], telemetry, profile, { ...sample, job_activity_at: null }, slice)?.failure, undefined);
  for (const patch of [
    { active_ams_index: 0 }, { active_tray_index: 3 }, { job_details: job },
    { trays: [actual, actual] }, { trays: [{ ...actual, loaded: false }] },
    { trays: [{ ...actual, filament_type: "PETG" }] }, { trays: [{ ...actual, last_metadata_seen_at: null }] },
    { job_details: { ...details, print_plate: { ...plate, content_sha256: "d".repeat(64) } } },
  ]) assert.equal(failedPrinterProof(project, 1, profile, { ...sample, ...patch }, slice), undefined);
});
