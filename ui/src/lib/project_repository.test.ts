import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createHash } from "node:crypto";
import { paletteStorageKey } from "./inventory_palette_library";
import { planKey, readJournal, saveChanges } from "./inventory_plate_plan";
import { preserveRoundPlans, roundPlan, saveRoundNote, readRoundNote, startRound } from "./project_rounds";
import { singleSet } from "./inventory_plate_targets";
import { replaceModel } from "./inventory_plate_revision";
import { autoCopy, setAutoCopy, checkedOriginal, saveModelFavorite, isModelFavorite, type SavedModel } from "./project_library";
import { ProjectRepository, albumData, encodeSource, decodeSource } from "./project_repository";
import { subscribeJournal } from "./project_preferences";

const target = { expected_library_id: "lib", base_url: "https://host.test", target_generation: 11 };
const scope = paletteStorageKey("lib", true, target.base_url, 11)!;
const id = "a".repeat(64);
const model = JSON.stringify({ archived: false, saved: 1, project: { digest: id, filename: "Snow.3mf", plates: [] } });

test("paired desktop keeps Host revision order and restores album, notes and favorite without local writes", async () => {
  let revision = 0;
  let preferences = "";
  const album = albumData({ scope, digest: id, revision: 1, images: ["png"], cover: 0 });
  const client = new ProjectRepository(scope, target, async (to, request) => {
    assert.deepEqual(to, target);
    if (request.op === "save") {
      const entry = request.entries[0];
      assert.equal(entry.expected, revision);
      if (entry.preferences) preferences = JSON.stringify(entry.preferences);
      return { rows: [], revisions: { [id]: ++revision }, original: null, more: false };
    }
    return { rows: [], revisions: {}, original: null, more: false };
  });
  await client.save([{ id, model, album }]);
  client.bind();
  const key = planKey(scope, id)!;
  assert.ok(saveRoundNote(key, 1, "Print seven", undefined));
  assert.ok(saveModelFavorite(key, true));
  await client.refresh();
  assert.equal(revision, 3);
  const local = paletteStorageKey("lib", false, null, 1)!;
  const host = new ProjectRepository(local, { ...target, base_url: null }, async () => ({
    rows: [{ id, revision, preferences, model, album, has_original: true, deleted: false }],
    revisions: {}, original: null, more: false,
  }));
  await host.refresh();
  host.bind();
  assert.equal(host.models.get(id)?.scope, local);
  assert.equal(host.albums.get(id)?.images[0], "png");
  assert.equal(host.albums.get(id)?.scope, local);
  assert.ok(isModelFavorite(planKey(local, id)));
  assert.equal(readRoundNote(planKey(local, id), 1), "Print seven");
  assert.equal(isModelFavorite(planKey(paletteStorageKey("lib", true, target.base_url, 12), id)), false);
});

test("replacing a 3MF in an open legacy reprint saves the old plan and new model in one Host write", async () => {
  const key = planKey(scope, id)!;
  const before = { digest: id, filename: "Snow.3mf", printer: "P1S", plates: [
    { index: 1, parts: 7, grams: 104.82, seconds: 8513, materials: [], image: null, name: null },
  ] };
  const after = { ...before, digest: "b".repeat(64), printer: "P3C",
    plates: [{ ...before.plates[0], parts: 3, grams: null, seconds: null }] };
  let writes = 0;
  const client = new ProjectRepository(scope, target, async (to, request) => {
    assert.deepEqual(to, target);
    if (request.op !== "save") throw new Error("Unexpected operation");
    const [patch] = request.entries;
    if (writes === 2) {
      assert.equal(request.entries.length, 1);
      assert.equal(patch.expected, 2);
      assert.ok(patch.preferences?.["plates:" + id + ":profile"]);
      assert.equal(JSON.parse(patch.model!).project.modelDigest, after.digest);
    }
    return { rows: [], revisions: { [id]: ++writes }, original: null, more: false };
  });
  await client.save([{ id, model: JSON.stringify({ archived: false, saved: 1, project: before }) }]);
  client.bind();
  await client.updatePreferences(scope, storage => {
    assert.ok(saveChanges(key, 1, [{ at: 10, stage: "completed" }], storage));
    assert.ok(startRound(key, 0, storage));
  });
  const next = replaceModel(scope, before, after)!;
  assert.ok(next);
  const patch = { id, model: JSON.stringify({ archived: false, saved: 2, project: next }) };
  await assert.rejects(client.updatePreferences(scope, storage => {
    storage.setItem(scope + ":projects", "other");
  }, undefined, patch));
  assert.equal(writes, 2);
  await client.updatePreferences(scope, storage => {
    assert.ok(preserveRoundPlans(key, before, storage));
  }, undefined, patch);
  assert.equal(writes, 3);
  const archived = roundPlan(client.models.get(id)!.project, key, 0, singleSet);
  assert.equal(archived.targetGrams, 104.82);
  assert.equal(archived.project.plates[0].parts, 7);
  assert.equal(archived.savedProfile, null);
  assert.equal(readJournal(key, [1])[1].length, 1);
});

test("queued studio plans cannot overwrite a model registered by an earlier save", async () => {
  let writes = 0;
  const client = new ProjectRepository(scope, target, async (to, request) => {
    assert.deepEqual(to, target);
    assert.equal(request.op, "save");
    assert.equal(request.entries[0].expected, 0);
    return { rows: [], revisions: { [id]: ++writes }, original: null, more: false };
  });
  const first = client.save([{ id, model }], false, 0);
  const duplicate = client.save([{ id, model: model.replace("Snow", "Ice") }], false, 0);
  await first;
  await assert.rejects(duplicate, /Project changed/);
  assert.equal(writes, 1);
  assert.equal(client.models.get(id)?.project.filename, "Snow.3mf");
  assert.equal(client.saveState, "saved");
});

test("lost acknowledgment stops the queue and never replays or falls back to local storage", async () => {
  let attempts = 0;
  const client = new ProjectRepository(scope, target, async () => { attempts++; throw new Error("unconfirmed"); });
  const first = client.save([{ id, model }]);
  const next = client.save([{ id, remove: true }]);
  await assert.rejects(first);
  await assert.rejects(next);
  await assert.rejects(client.refresh());
  assert.equal(attempts, 1);
  assert.equal(client.models.size, 0);
});

test("a remote update cannot silently advance the revision of an open editor", async () => {
  let rev = 0;
  const client = new ProjectRepository(scope, target, async () => ({
    rows: [{ id, revision: ++rev, preferences: null, model, album: null, has_original: false, deleted: false }],
    revisions: {}, original: null, more: false,
  }));
  await client.refresh();
  const release = client.edit();
  await assert.rejects(client.refresh());
  assert.equal(client.versions.get(id), 1);
  await assert.rejects(client.save([{ id, model }]));
  release();
});

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7aSykAAAAASUVORK5CYII=";

function capturedHistory(failed = false) {
  const at = Date.parse("2026-12-23T14:00:00Z");
  const plate = { index: failed ? 3 : 1, name: null, image: null, grams: null, seconds: null, materials: [] };
  const project = { digest: id, filename: "Snow.3mf", printer: "North", historyRun: "job",
    historyPrinterId: "p1", historyName: "Snow", plates: [plate] };
  const initial = { archived: false, saved: at - 1000, project: { ...project, historyActive: true } };
  const final = { archived: false, saved: at, project: { ...project,
    plates: [{ ...plate, index: 3, image: png, grams: 12, seconds: 850,
      materials: [{ id: 1, color: "#ffffff", grams: 12, material: "PLA" }] }] } };
  const event = { at, stage: failed ? "planned" : "completed", run: {
    id: "job", printerId: "p1", printer: failed ? "Renamed printer" : "North", finished: new Date(at).toISOString(),
    grams: 12, failed: failed || undefined,
  } };
  const key = "plates:" + id + ":";
  const before: Record<string, string> = { [key + "name"]: "My project" };
  const after = { ...before };
  const result = { id, revision: 2, has_original: false, deleted: false, album: null as string | null };
  const entries = [event];
  const client = new ProjectRepository(scope, target, async (_, request) => {
    assert.equal(request.op, "changes");
    const rows = [
      { id, revision: 1, deleted: false, has_original: false, album: null,
        model: JSON.stringify(initial), preferences: JSON.stringify(before) },
      { ...result, model: JSON.stringify(final), preferences: JSON.stringify({
        ...after, [key + "3"]: JSON.stringify({ version: 1, value: entries }),
      }) },
    ];
    return { rows: rows.slice(request.after, request.after + 1), more: false, revisions: {}, original: null };
  });
  return { client, initial, final, event, entries, key, before, after, result };
}

function historyEvents(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const received: unknown[] = [];
  events.addEventListener("fm-history-added", e => received.push((e as CustomEvent).detail));
  return received;
}

test("an open Client receives the Host's completed or interrupted capture with its journal once", async t => {
  const received = historyEvents(t);
  for (const failed of [false, true]) {
    const { client, initial, final, entries } = capturedHistory(failed);
    Object.assign(final.project, { cover: png });
    if (failed) {
      Object.assign(initial.project, { cover: png });
      Object.assign(initial.project.plates[0], { image: png });
    }
    await client.refresh();
    client.bind();
    const release = client.edit();
    const journals: unknown[] = [];
    const unsubscribe = subscribeJournal(scope, () => journals.push(readJournal(planKey(scope, id), [3])[3]));
    assert.equal(await client.refresh(), true);
    assert.equal(await client.refresh(), false);
    assert.equal(client.versions.get(id), 2);
    assert.equal(client.saveState, "saved");
    assert.deepEqual(client.models.get(id), { ...final, scope });
    assert.deepEqual(received.splice(0), [[{ ...final, scope }]]);
    assert.deepEqual(journals, [JSON.parse(JSON.stringify(entries))]);
    unsubscribe();
    release();
  }
});

function historyPreview(passive = false, local = false) {
  const { initial, final, entries, before, key, result } = capturedHistory();
  const previous: Omit<SavedModel, "scope"> = passive ? final : initial;
  if (passive) before[key + "3"] = JSON.stringify({ version: 1, value: entries });
  const next = structuredClone(previous);
  next.project.cover = png;
  const after = { ...before };
  const client = new ProjectRepository(scope, local ? { ...target, base_url: null } : target, async (_, request) => {
    assert.equal(request.op, "changes");
    const rows = [
      { id, revision: 1, deleted: false, has_original: false, album: null,
        model: JSON.stringify(previous), preferences: JSON.stringify(before) },
      { ...result, model: JSON.stringify(next), preferences: JSON.stringify(after) },
    ];
    return { rows: rows.slice(request.after, request.after + 1), more: false, revisions: {}, original: null };
  });
  return { client, previous, next, key, before, after, result };
}

test("an open Client receives only the added capture images without a journal refresh", async t => {
  const received = historyEvents(t);
  let journals = 0;
  t.after(subscribeJournal(scope, () => { journals++; }));
  for (const kind of ["cover", "plate", "both", "passive"]) {
    const { client, next } = historyPreview(kind === "passive");
    if (kind === "plate") delete next.project.cover;
    if (kind === "plate" || kind === "both") Object.assign(next.project.plates[0], { image: png, index: 3 });
    await client.refresh();
    const release = client.edit();
    assert.equal(await client.refresh(), true, kind);
    assert.equal(await client.refresh(), false);
    assert.deepEqual(received.splice(0), [[{ ...next, scope }]]);
    assert.deepEqual(client.models.get(id), { ...next, scope });
    assert.equal(client.saveState, "saved");
    assert.equal(client.versions.get(id), 2);
    release();
  }
  assert.equal(journals, 0);
});

test("a preview must not replace artwork, obscure draft changes or promote a reprint", async () => {
  const changes: Record<string, (data: ReturnType<typeof historyPreview>) => void> = {
    "local Host": () => {},
    "invalid cover": ({ next }) => { next.project.cover = "data:image/png;base64," + png; },
    "invalid plate": ({ next }) => { next.project.plates[0].image = png.slice(0, -4); },
    "replaced cover": ({ previous }) => { previous.project.cover = "previous"; },
    "removed plate": ({ previous }) => { previous.project.plates[0].image = png; },
    "another run": ({ next }) => { next.project.historyRun = "other"; },
    "another printer": ({ next }) => { next.project.historyPrinterId = "other"; },
    "another model": ({ next }) => { next.project.filename = "Ice.3mf"; },
    "new save date": ({ next }) => { next.saved++; },
    "new album": ({ result }) => { result.album = "{}"; },
    "changed title": ({ after, key }) => { after[key + "name"] = "Ice"; },
    "new weight": ({ next }) => { next.project.plates[0].grams = 5; },
    "known plate moved": ({ previous }) => { previous.project.plates[0].index = 2; },
    "index only": ({ next }) => { delete next.project.cover; next.project.plates[0].index = 3; },
    "passive wrong printer": ({ previous, next }) => { previous.project.historyPrinterId = next.project.historyPrinterId = "p2"; },
    "passive changed material": ({ next }) => { next.project.plates[0].materials[0].grams = 99; },
    "passive archived": ({ previous, next }) => { previous.archived = next.archived = true; },
    "passive enriched": ({ previous, next }) => { previous.project.enriched = next.project.enriched = true; },
    "passive new round": ({ key, before, after }) => { before[key + "rounds"] = after[key + "rounds"] = "[]"; },
    "passive missing receipt": ({ key, before, after }) => { delete before[key + "3"]; delete after[key + "3"]; },
    "passive added plate": ({ previous }) => { previous.project.plates[0].image = null; },
  };
  for (const [reason, change] of Object.entries(changes)) {
    const data = historyPreview(reason.startsWith("passive"), reason === "local Host");
    change(data);
    const { client } = data;
    await client.refresh();
    const release = client.edit();
    await assert.rejects(client.refresh(), /Project changed on another desktop/, reason);
    assert.equal(client.versions.get(id), 1, reason);
    assert.equal(client.saveState, "unconfirmed", reason);
    release();
  }
});

test("unrelated edits or a mismatched history receipt still block the open Client", async () => {
  const changes: Record<string, (data: ReturnType<typeof capturedHistory>) => void> = {
    "non-active project": ({ initial }) => { initial.project.historyActive = false; },
    "still active": ({ final }) => { Object.assign(final.project, { historyActive: true }); },
    "lost cover": ({ initial }) => { Object.assign(initial.project, { cover: png }); },
    "invalid new cover": ({ final }) => { Object.assign(final.project, { cover: "png" }); },
    "different model": ({ final }) => { final.project.digest = "b".repeat(64); },
    "new model revision": ({ final }) => { Object.assign(final.project, { modelDigest: id }); },
    "archive changed": ({ final }) => { final.archived = true; },
    "renamed": ({ final }) => { final.project.historyName = "Ice"; },
    "different file": ({ final }) => { final.project.filename = "Ice.3mf"; },
    "different printer": ({ final }) => { final.project.printer = "South"; },
    "file added": ({ result }) => { result.has_original = true; },
    "album added": ({ result }) => { result.album = "{}"; },
    "known plate reassigned": ({ initial }) => { initial.project.plates[0].index = 2; },
    "new plate revision": ({ final }) => { Object.assign(final.project.plates[0], { revision: id }); },
    "another plate": ({ final }) => { final.project.plates.push(final.project.plates[0]); },
    "different plate": ({ final }) => { final.project.plates[0].index = 2; },
    "changed title": ({ after, key }) => { after[key + "name"] = "Ice"; },
    "prior round": ({ before, after, key }) => { before[key + "rounds"] = after[key + "rounds"] = "[]"; },
    "prior journal": ({ before, after, key }) => { before[key + "1"] = after[key + "1"] = "[]"; },
    "multiple entries": ({ entries, event }) => { entries.push(event); },
    "wrong job": ({ event }) => { event.run.id = "other"; },
    "wrong printer": ({ event }) => { event.run.printerId = "p2"; },
    "wrong time": ({ event }) => { event.at++; },
    "changed finish": ({ event }) => { event.run.finished = new Date(event.at + 1).toISOString(); },
    "wrong outcome": ({ event }) => { event.run.failed = true; },
    "automatic link": ({ event }) => { Object.assign(event.run, { automatic: true }); },
    "added printer estimate": ({ event }) => { Object.assign(event.run, { printerEstimate: {} }); },
    "defect": ({ event }) => { Object.assign(event, { defect: "other" }); },
  };
  for (const [reason, change] of Object.entries(changes)) {
    const data = capturedHistory();
    change(data);
    const { client } = data;
    await client.refresh();
    const release = client.edit();
    await assert.rejects(client.refresh(), /Project changed on another desktop/, reason);
    assert.equal(client.versions.get(id), 1, reason);
    assert.equal(client.saveState, "unconfirmed", reason);
    release();
  }
});

test("a queued Client write prevents matching Host history completions and image updates", async () => {
  for (const { client } of [capturedHistory(), historyPreview(), historyPreview(true)]) {
    await client.refresh();
    const release = client.edit();
    const read = client.refresh();
    const write = client.save([{ id, model }]);
    await assert.rejects(read, /Project changed on another desktop/);
    await assert.rejects(write, /Reload project library/);
    await assert.rejects(client.refresh(), /Reload project library/);
    assert.equal(client.saveState, "unconfirmed");
    assert.equal(client.versions.get(id), 1);
    release();
  }
});

test("3MF source round trips across base64 block boundaries and rejects corrupt data", async () => {
  const bytes = new Uint8Array(100001).map((_, i) => i % 251);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const raw = encodeSource("Snow.3mf", bytes.buffer);
  assert.deepEqual((await decodeSource(raw, digest)).bytes, bytes.buffer);
  await assert.rejects(decodeSource(raw, id));
});

test("legacy copies can add absent fields without replacing the Host journal or title", async () => {
  const prefix = "plates:" + id + ":";
  const host = { [prefix + "1"]: "host journal", [prefix + "name"]: "host title" };
  const client = new ProjectRepository(scope, target, async () => ({
    rows: [{ id, revision: 3, preferences: JSON.stringify(host), model, album: null, has_original: false, deleted: false }],
    revisions: {}, original: null, more: false,
  }));
  await client.refresh();
  assert.deepEqual(client.missingPreferences(id, {
    [prefix + "name"]: "old title", [prefix + "1"]: "old journal",
    [prefix + "tags"]: "client tags", [prefix + "round:1:1"]: "another journal",
  }), { ...host, [prefix + "tags"]: "client tags" });
  assert.equal(client.missingPreferences(id, host), undefined);
});

test("3MF copies default on, remember opt-out and isolate each pairing", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
  assert.equal(autoCopy(scope, storage), true);
  assert.ok(setAutoCopy(scope, false, storage));
  assert.equal(autoCopy(scope, { ...storage }), false);
  assert.equal(autoCopy(paletteStorageKey("lib", true, target.base_url, 12)!, storage), true);
  assert.equal(autoCopy(paletteStorageKey("lib", true, "https://other.test", 11)!, storage), true);
  assert.equal(autoCopy(paletteStorageKey("other", true, target.base_url, 11)!, storage), true);
  assert.ok(setAutoCopy(scope, true, storage));
  assert.equal(autoCopy(scope, storage), true);
  assert.equal(setAutoCopy(scope, false, null), false);
});

test("3MF copy checks bytes, rejects sliced exports and only matches its saved revision", async () => {
  const bytes = "snowman";
  const digest = createHash("sha256").update(bytes).digest("hex");
  await assert.rejects(checkedOriginal(new File([bytes], "Snow.gcode.3mf"), digest));
  await assert.rejects(checkedOriginal(new File(["different"], "Snow.3mf"), digest));
  const original = await checkedOriginal(new File([bytes], "Snow.3mf"), digest);
  let revision = 0;
  const client = new ProjectRepository(scope, target, async (_, request) => ({
    rows: [], revisions: { [id]: ++revision }, original: request.op === "original" ? original : null, more: false,
  }));
  const changed = { ...JSON.parse(model), originalDigest: id, project: { ...JSON.parse(model).project, modelDigest: digest } };
  await client.save([{ id, model, original: "old" }]);
  assert.equal(client.hasCurrentOriginal(id), true);
  await client.save([{ id, model: JSON.stringify(changed) }]);
  assert.equal(client.hasCurrentOriginal(id), false);
  const saving = client.save([{ id, model: JSON.stringify({ ...changed, originalDigest: digest }), original }]);
  assert.equal(client.hasCurrentOriginal(id), false);
  await saving;
  assert.equal(client.hasCurrentOriginal(id), true);
  assert.equal((await client.source(id))?.name, "Snow.3mf");
});

test("a saved 3MF the library can no longer hand out can be added again", async () => {
  const bytes = "snowman";
  const digest = createHash("sha256").update(bytes).digest("hex");
  const original = await checkedOriginal(new File([bytes], "Snow.3mf"), digest);
  const saved = JSON.stringify({ ...JSON.parse(model), originalDigest: digest,
    project: { ...JSON.parse(model).project, modelDigest: digest } });
  let revision = 0;
  let damaged = true;
  let offline = true;
  const client = new ProjectRepository(scope, target, async (_, request) => {
    if (request.op === "original" && offline) throw new Error("offline");
    return { rows: [], revisions: { [id]: ++revision }, more: false,
      original: request.op === "original" && !damaged ? original : null };
  });
  await client.save([{ id, model: saved, original }]);
  await assert.rejects(client.source(id), /offline/);
  assert.equal(client.hasCurrentOriginal(id), true, "a lost connection says nothing about the file");
  offline = false;
  await assert.rejects(client.source(id), /Missing original/);
  assert.equal(client.hasCurrentOriginal(id), false);
  damaged = false;
  await client.save([{ id, model: saved, original }]);
  assert.equal(client.hasCurrentOriginal(id), true);
  assert.equal((await client.source(id))?.name, "Snow.3mf");
});

test("slice checks travel only with a single reviewed save to a capable Host", async () => {
  for (const supported of [true, false]) {
    const row = { id, revision: 1, preferences: null, model, album: null, has_original: false, deleted: false };
    const seen: string[] = [];
    const file = new File(["project-code"], "Snow.gcode.3mf");
    let reads = 0;
    const bytes = file.arrayBuffer.bind(file);
    file.arrayBuffer = () => { reads++; return bytes(); };
    const client = new ProjectRepository(scope, target, async (to, request) => {
      assert.deepEqual(to, target);
      const empty = { rows: [], more: false, revisions: {}, original: null };
      if (request.op === "changes") return { ...empty, rows: [row], usage_supported: supported };
      assert.ok(request.op === "save_sliced_project" || request.op === "save");
      seen.push(request.op);
      assert.deepEqual(request.entries, [{ id, expected: 1, preferences: { ["plates:" + id + ":estimates"]: "estimates" } }]);
      if (request.op === "save_sliced_project") {
        assert.deepEqual(JSON.parse(request.source), { name: file.name, bytes: btoa("project-code") });
      } else assert.equal("source" in request, false);
      return { ...empty, revisions: { [id]: 2 } };
    });
    await client.refresh();
    await assert.rejects(client.updatePreferences("other", () => {}, file));
    await client.updatePreferences(scope, storage => storage.setItem(planKey(scope, id)! + ":estimates", "estimates"), file);
    assert.deepEqual(seen, [supported ? "save_sliced_project" : "save"]);
    assert.equal(reads, Number(supported));
    assert.equal(client.files.has(id), false);
    assert.equal(client.saveState, "saved");
  }
});
