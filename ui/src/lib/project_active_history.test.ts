import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, readJournal } from "./inventory_plate_plan";
import type { LibrarySyncPageState } from "./library_sync_state";
import { syncPrintHistory } from "./project_active_history";
import { historyDigest, unplannedRuns } from "./project_capture";
import { projectSummary } from "./project_library";
import { saveProjectName } from "./project_name";
import { ProjectRepository } from "./project_repository";
import type { PrinterSettingsSnapshot, ProjectRun } from "./tauri_printer_client";

const scope = paletteStorageKey("library", false, null, 3)!;
const source: LibrarySyncPageState = {
  clientReadOnly: false, clientHostWritePaired: false, clientHostDeviceName: null, clientHostBaseUrl: null,
  clientLibraryId: "library", clientTargetGeneration: 3,
};
const printer = { id: "p", name: "North" };
const now = new Date().toISOString();
const started = new Date(Date.now() - 60000).toISOString();
const run: ProjectRun = { id: "attempt-1", name: "Snow", file: null, plate: 1, success: true, grams: 51, finished: now };
function live(name = "Snow", id = run.id, printer_id = "p"): PrinterSettingsSnapshot {
  return { printers: [], printer_models: [], project_runs: [],
    bambu_live_integrations: [{ printer_id, config: { enabled: true, tls_trust_state: "TRUSTED", observed_state: {
      online: true, mqtt_connected: true, last_seen_at: now, job_activity_at: now, gcode_state: "RUNNING",
      subtask_name: name, progress_percent: 24, trays: [], job_details: { plate_index: 1, gcode_file: "plate_1.gcode" },
    } } }], active_project_run: { id, name, file: null, plate: 1, started, seen: now } };
}

function library(t: TestContext) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let enabled = true;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => key === scope + ":auto-history" ? JSON.stringify({ version: 1, value: { enabled } }) : null,
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  let lost = false;
  let writes = 0;
  const db = new ProjectRepository(scope, { base_url: null, expected_library_id: "library", target_generation: 3 },
    async (_, request) => {
      assert.equal(request.op, "save");
      assert.equal(request.entries.length, 1);
      const { id, expected } = request.entries[0];
      writes++;
      if (lost) throw new Error("Lost receipt");
      assert.equal(expected, db.versions.get(id) ?? 0);
      return { rows: [], more: false, original: null, revisions: { [id]: writes } };
    });
  db.bind();
  const sync = (snapshot: PrinterSettingsSnapshot, target = printer) =>
    syncPrintHistory(db, scope, source, target, async id => { assert.equal(id, target.id); return snapshot; });
  return { db, sync, writes: () => writes, disable: () => { enabled = false; }, lose: () => { lost = true; } };
}

test("a planned Color Studio export is reserved even before the printer supplies a weight or a reliable plate file", async t => {
  const { db, sync, writes } = library(t);
  const digest = "a".repeat(64);
  const name = "Gingerbread - CS-" + digest.slice(0, 12);
  db.models.set(digest, { scope, saved: Date.now(), archived: false, project: {
    digest, filename: name + ".3mf", printer: "P3C",
    plates: [{ index: 1, name: "Icing", grams: 88, seconds: null, image: null, materials: [] }],
  } });
  for (const job of [name, name + "_plate_1", name + "_Icing"]) {
    assert.equal(await sync(live(job)), undefined);
    assert.deepEqual(unplannedRuns([...db.models.values()], [{ ...run, name: job, planned_grams: 93 }]), []);
  }
  const other = live();
  other.active_project_run!.file = name + ".gcode.3mf";
  await sync(other);
  assert.equal(writes(), 0);
});

test("creation requires fresh trusted local observations, a real job identity and opt-in", async t => {
  const { db, sync, writes, disable } = library(t);
  const snapshot = live();
  const config = snapshot.bambu_live_integrations[0].config;
  const observed = config.observed_state!;
  const unexpected = async () => assert.fail("unexpected printer read");
  await syncPrintHistory(db, scope, { ...source, clientReadOnly: true }, printer, unexpected);
  await syncPrintHistory(db, scope, { ...source, clientTargetGeneration: 4 }, printer, unexpected);
  await syncPrintHistory(db, "other", source, printer, unexpected);
  for (const name of ["", "plate_1.gcode", "flowrate_cali"]) await sync(live(name));
  config.tls_trust_state = "CHANGED";
  await sync(snapshot);
  config.tls_trust_state = "TRUSTED";
  observed.online = false;
  await sync(snapshot);
  observed.online = true;
  observed.job_activity_at = "2000-01-01T00:00:00Z";
  await sync(snapshot);
  observed.job_activity_at = now;
  observed.subtask_name = "Other";
  await sync(snapshot);
  disable();
  await sync(live());
  assert.equal(writes(), 0);
});

test("pause, lost connection and a different attempt never close a card; opting out still lets the exact job finish", async t => {
  const { db, sync, writes, disable } = library(t);
  const snapshot = live();
  const digest = await historyDigest(run.id);
  const key = planKey(scope, digest)!;
  assert.deepEqual(await sync(snapshot), { digest, printerId: "p", printer: "North", plate: 1, phase: "printing", progress: 24 });
  const observed = snapshot.bambu_live_integrations[0].config.observed_state!;
  observed.gcode_state = "PAUSE";
  assert.equal((await sync(snapshot))?.phase, "paused");
  observed.mqtt_connected = false;
  await sync(snapshot);
  observed.mqtt_connected = true;
  observed.gcode_state = "IDLE";
  snapshot.active_project_run = null;
  snapshot.project_runs = [{ ...run, id: "another", success: false }];
  await sync(snapshot);
  assert.equal(writes(), 1);
  assert.equal(projectSummary(db.models.get(digest)!).status, "active");
  await db.updatePreferences(scope, storage => { assert.ok(saveProjectName(key, "Snowflake", storage)); });
  disable();
  snapshot.project_runs = [run];
  await sync(snapshot);
  await sync(snapshot);
  assert.equal(writes(), 3);
  assert.equal(db.models.size, 1);
  const summary = projectSummary(db.models.get(digest)!);
  assert.equal(summary.status, "completed");
  assert.equal(summary.displayName, "Snowflake");
  assert.equal(readJournal(key, [1])[1][0].run?.grams, 51);
  assert.deepEqual(unplannedRuns([...db.models.values()], [run]), []);
});

test("same name on two printers and a retry keep separate results, including status-only cancellations", async t => {
  const { db, sync, writes } = library(t);
  const second = { id: "s", name: "South" };
  await sync(live());
  await sync(live("Snow", "attempt-2", "s"), second);
  const next = live("Snow", "retry");
  next.closed_project_runs = [{ id: run.id, success: false, finished: now }];
  await sync(next);
  await sync(next);
  const first = await historyDigest(run.id);
  assert.equal(projectSummary(db.models.get(first)!).status, "failed");
  const [entry] = readJournal(planKey(scope, first), [1])[1];
  assert.equal(entry.run?.failed, true);
  assert.equal(entry.run?.grams, null);
  for (const id of ["attempt-2", "retry"]) assert.equal(projectSummary(db.models.get(await historyDigest(id))!).status, "active");
  assert.equal(writes(), 4);
});

test("an unknown save receipt blocks further automatic writes", async t => {
  const { sync, writes, lose } = library(t);
  lose();
  await assert.rejects(sync(live()), /Lost receipt/);
  await sync(live());
  assert.equal(writes(), 1);
});

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7aSykAAAAASUVORK5CYII=";
const sha = "d".repeat(64);
const artwork = {
  label: run.id, status: "ready" as const, captured_at: now, data_url: "data:image/png;base64," + png,
  plate: { file_name: "Snow.3mf", content_sha256: sha, plate_index: 1, prediction_seconds: 120,
    weight_g: 51, objects: [], filaments: [] },
};

test("show the exact tray preview first, then the original cover without replacing the card or a custom name", async t => {
  const { db, sync, writes } = library(t);
  const snapshot = live();
  const digest = await historyDigest(run.id);
  const key = planKey(scope, digest)!;
  const fetch = async () => snapshot;
  snapshot.bambu_live_integrations[0].config.media_available = true;
  await sync(snapshot);
  const created = db.models.get(digest)!.saved;
  await db.updatePreferences(scope, storage => { assert.ok(saveProjectName(key, "Snowball", storage)); });
  snapshot.active_project_run!.artwork_digest = sha;
  const accept = async (picture: typeof artwork & { cover?: string }) =>
    syncPrintHistory(db, scope, source, printer, fetch, async (_library, device, attempt) => {
      assert.equal(device, printer.id);
      assert.equal(attempt, run.id);
      return picture;
    });
  await accept({ ...artwork, label: "previous-attempt" });
  await accept({ ...artwork, plate: { ...artwork.plate, content_sha256: "c".repeat(64) } });
  await accept({ ...artwork, plate: { ...artwork.plate, plate_index: 2 } });
  assert.equal(writes(), 2);
  await accept(artwork);
  const row = () => db.models.get(digest)!;
  assert.equal(row().project.plates[0].image, png);
  assert.ok(!row().project.cover);
  snapshot.active_project_run!.has_design = true;
  await accept({ ...artwork, cover: png });
  await accept({ ...artwork, cover: png });
  assert.equal(row().saved, created);
  assert.equal(row().project.cover, png);
  assert.equal(projectSummary(row()).displayName, "Snowball");
  assert.equal(projectSummary(row()).status, "active");
  assert.deepEqual(readJournal(key, [1])[1], []);
  assert.equal(writes(), 4);
  snapshot.active_project_run = null;
  snapshot.project_runs = [run];
  await syncPrintHistory(db, scope, source, printer, fetch, async () => undefined);
  assert.equal(row().project.cover, png);
  assert.equal(row().project.plates[0].image, png);
  assert.equal(projectSummary(row()).status, "completed");
  assert.equal(readJournal(key, [1])[1].length, 1);
  assert.equal(writes(), 5);
});

test("same-named attempts cannot exchange pictures and disabled media never invokes Downloads", async t => {
  const { db, writes } = library(t);
  const snapshot = live();
  const fetch = async () => snapshot;
  snapshot.active_project_run!.artwork_digest = sha;
  let reads = 0;
  const sync = () => syncPrintHistory(db, scope, source, printer, fetch, async () => { reads++; return artwork; });
  await sync();
  assert.equal(reads, 0);
  snapshot.active_project_run!.id = "another";
  snapshot.bambu_live_integrations[0].config.media_available = true;
  await sync();
  assert.equal(reads, 1);
  assert.equal(writes(), 2);
  assert.equal(db.models.size, 2);
  for (const row of db.models.values()) assert.equal(row.project.plates[0].image, null);
});
