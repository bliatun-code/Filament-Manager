import assert from "node:assert/strict";
import test from "node:test";
import { ProjectRepository } from "./project_repository";
import { canRecover, checkedAgain, eligibleUsage, recordUsage, selectPreview, usageAttempt, usageKey, waitForUsage } from "./project_usage";

const host = "https://workshop.test";
const source = { clientReadOnly: true, clientHostWritePaired: true, clientHostDeviceName: "Workshop",
  clientHostBaseUrl: host, clientLibraryId: "library", clientTargetGeneration: 8 };
const target = { base_url: host, expected_library_id: "library", target_generation: 8 };
const db = new ProjectRepository("scope", target);
const context = { source, db };
const run = { id: "boat", name: "Boat v2.324", finished: "2026-01-24T12:30:00Z", file: null,
  plate: 1, success: true, grams: null, recovery_layers: 625 };
const job = { run, printerId: "p1", printer: "Aurora", project: "d".repeat(64) };
const plate = { plate_index: 1, file_name: "Boat v2.324.gcode.3mf", weight_g: 144.34, content_sha256: "f".repeat(64),
  prediction_seconds: 32400, objects: [], filaments: [66.03, 46.14, 8.78, 7.15, 16.23].map((used_g, i) =>
    ({ filament_id: i + 1, material: i === 4 ? "PLA-S" : "PLA", color: null, used_g })) };
const stored = { file: { plate, layers: 625 }, compare_printer: true };

test("only successful witnessed jobs without any prior usage qualify", () => {
  assert.ok(eligibleUsage(run));
  assert.ok(eligibleUsage({ ...run, grams: 0 }));
  for (const patch of [{ success: false }, { recovery_layers: 0 }, { recovery_layers: 1.2 }, { grams: 0.001 },
    { grams: NaN }, { planned_grams: 144.34 }, { id: " " }, { name: null }, { finished: "unknown" }, { plate: null }]) {
    assert.equal(eligibleUsage({ ...run, ...patch }), false);
  }
});

test("the job, printer and exact library target fence reads and confirmations", () => {
  assert.ok(canRecover(context));
  const key = usageKey(context, job);
  for (const patch of [{ clientHostWritePaired: false }, { clientReadOnly: false }, { clientTargetGeneration: null },
    { clientLibraryId: "moved" }, { clientTargetGeneration: 9 }, { clientHostBaseUrl: host + "/new" }]) {
    assert.equal(canRecover({ db, source: { ...source, ...patch } }), false);
  }
  assert.ok(canRecover({ db: new ProjectRepository("local", { ...target, base_url: null }),
    source: { ...source, clientReadOnly: false, clientHostBaseUrl: null, clientHostWritePaired: false } }));
  for (const changed of [{ target_generation: 10 }, { base_url: host + "/new" }, { expected_library_id: "other" }]) {
    assert.notEqual(usageKey({ source, db: new ProjectRepository("next", { ...target, ...changed }) }, job), key);
  }
  assert.notEqual(usageKey(context, { ...job, printerId: "p2" }), key);
  assert.notEqual(usageKey(context, { ...job, run: { ...run, id: "other" } }), key);
});

test("a matching name or weight is insufficient for unattended recovery", () => {
  assert.equal(selectPreview(run, stored)?.origin, "project");
  assert.equal(selectPreview(run, undefined, plate)?.origin, "printer");
  assert.equal(selectPreview(run, { ...stored, compare_printer: false }, plate)?.automatic, undefined);
  assert.equal(selectPreview(run, { file: { plate, layers: 626 }, compare_printer: true }, plate)?.automatic, undefined);
  assert.equal(selectPreview(run, stored, plate)?.automatic, true);
  assert.equal(selectPreview({ ...run, grams: 1 }, stored, plate), undefined);
  for (const patch of [{ content_sha256: "a".repeat(64) }, { filaments: plate.filaments.toReversed() }]) {
    assert.throws(() => selectPreview(run, stored, { ...plate, ...patch }), /Conflicting/);
  }
  for (const patch of [{ content_sha256: "bad" }, { file_name: "Other.gcode.3mf" }, { plate_index: 2 }, { weight_g: 129 },
    { filaments: [plate.filaments[0], plate.filaments[0]] }, { filaments: [] }]) {
    assert.equal(selectPreview(run, undefined, { ...plate, ...patch }), undefined);
  }
});

test("returning to an in-flight automatic confirmation waits for the Host without replaying an uncertain write", async t => {
  const calls: unknown[] = [];
  const gate = Promise.withResolvers<unknown>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI__: {
    invoke(command: string, payload: unknown) {
      calls.push({ command, payload });
      return gate.promise;
    },
  } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const preview = selectPreview(run, stored, plate)!;
  const active = () => true;
  const key = usageKey(context, job);
  await recordUsage(context, { ...job, project: undefined }, preview, true, active);
  await recordUsage(context, job, preview, true, () => false);
  await recordUsage(context, job, selectPreview(run, stored)!, true, active);
  assert.equal(calls.length, 0);
  const first = recordUsage(context, job, preview, true, active);
  const second = waitForUsage(key).then(() => usageAttempt(key));
  assert.equal(usageAttempt(key), "pending");
  checkedAgain(key);
  await recordUsage(context, job, preview, true, active);
  assert.equal(calls.length, 1);
  gate.resolve({ recorded_usage: "wrong-job" });
  assert.equal(await first, "unconfirmed");
  assert.equal(await second, "unconfirmed");
  await recordUsage(context, job, preview, false, active);
  checkedAgain(key);
  await recordUsage(context, job, preview, true, active);
  assert.equal(calls.length, 1);
});
