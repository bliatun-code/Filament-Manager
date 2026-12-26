import assert from "node:assert/strict";
import test from "node:test";
import { calendarYear, printCalendar, projectYear } from "./print_year";
import { planKey, saveChanges, type Change } from "./inventory_plate_plan";
import { replaceModel } from "./inventory_plate_revision";
import { journalKey, startRound } from "./project_rounds";
import type { SavedModel } from "./project_library";
import type { StatisticsPeriodReport } from "./tauri_client";

test("print calendar groups local leap days and combines identical colors without inventing missing colors", () => {
  const feb = new Date(2024, 1, 29, 0, 5).getTime() / 1000;
  const report = { print_activity: { jobs: [[feb, 2], [feb + 3600, 1], [new Date(2025,0,1).getTime()/1000,1]] },
    filament_consumption: ["#aa0000", "#AA0000", "#123456", "invalid"].map(hex_color => ({ hex_color, used_grams: 20 })) } as StatisticsPeriodReport;
  const data = printCalendar(2024, report);
  assert.deepEqual(data.topColor, { hex: "#AA0000", grams: 40, name: "#AA0000" });
  report.filament_consumption[0].color_name = "Cherry";
  assert.equal(printCalendar(2024, report).topColor?.name, "Cherry");
  report.filament_consumption[1].color_name = "Red";
  assert.equal(printCalendar(2024, report).topColor?.name, "#AA0000");
  assert.equal(printCalendar(2024, { ...report, filament_consumption: [] }).topColor, undefined);
  assert.equal(data.days, 1);
  assert.equal(data.count, 3);
  assert.equal(data.months[1].days[28], 3);
  assert.equal(data.months[0].offset, 0);
  assert.deepEqual(data.colors, [["#AA0000", 40], ["#123456", 20]]);
  assert.equal(Date.parse(calendarYear(2024).end_at_utc), new Date(2025, 0, 1).getTime());
});

test("round completion follows final required plate, parts exclude rejected copies and missing counts stay unknown", () => {
  const model: SavedModel = { scope: "library", saved: 1, archived: true, project: {
    filename:"Test.3mf", digest:"a".repeat(64), printer:null,
    plates:[1,2].map(index => ({ index, parts:index === 1 ? 4 : undefined, name:null, image:null, seconds:null, grams:null, materials:[] })),
  }};
  const data = new Map<string,string>();
  const storage = { getItem: (k:string) => data.get(k) ?? null, setItem: (k:string,v:string) => data.set(k,v) };
  const key = planKey(model.scope, model.project.digest)!;
  const job = (id: string, year: number): Change => ({ stage:"completed", at: 1, run: {
    id, finished:new Date(year, 2, 3).toISOString(), printer:"P1S", grams:10,
  }});
  saveChanges(key, 1, [job("first",2025), job("extra",2027)], storage);
  saveChanges(key, 2, [job("last",2026)], storage);
  startRound(key, 0, storage);
  saveChanges(journalKey(key,1), 1, [{ ...job("red",2026), defect:"color" }, job("black",2026)], storage);
  assert.equal(projectYear([model], 2025, storage).completed, 0);
  assert.equal(projectYear([model], 2027, storage).completed, 0);
  const tile = { digest: model.project.digest, name: "Test", count: 2, image: undefined,
    card: model.project.digest + ":" + new Date(2026, 2, 1).getTime() };
  assert.deepEqual(projectYear([model], 2026, storage), {
    completed:1, largest:tile, tiles:[tile], known:1, plates:2, parts:4,
  });
  assert.deepEqual(projectYear([model], 2024, storage).tiles, []);
  const other = { ...model, project: { ...model.project, digest: "b".repeat(64), filename: "Sample.3mf", cover: "image" } };
  const otherKey = planKey(model.scope, other.project.digest)!;
  saveChanges(otherKey, 1, [job("first", 2025), job("sample", 2026), { ...job("bad", 2026), defect: "color" }], storage);
  const result = projectYear([other, model], 2026, storage);
  assert.deepEqual(result.tiles.map(t => [t.name, t.count, t.image]), [["Test", 2, undefined], ["Sample", 1, "image"]]);
  assert.equal(result.largest, result.tiles[0]);
});

test("year totals count the parts on each run's own plates after a printer change", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
  const model: SavedModel = { scope: "library", saved: 1, archived: false, project: {
    filename: "Test.3mf", digest: "a".repeat(64), printer: "P1S",
    plates: [{ index: 1, parts: 7, name: null, image: null, seconds: null, grams: null, materials: [] }],
  } };
  const key = planKey(model.scope, model.project.digest)!;
  const done: Change = { stage: "completed", at: new Date(2026, 2, 1).getTime() };
  assert.ok(saveChanges(key, 1, [done], storage));
  assert.ok(startRound(key, 0, storage, model.project));
  const project = replaceModel(model.scope, model.project, {
    ...model.project, digest: "b".repeat(64), printer: "P3C", plates: [{ ...model.project.plates[0], parts: 3 }],
  }, storage)!;
  const reprint = { ...model, project };
  assert.equal(projectYear([reprint], 2026, storage).parts, 7);
  assert.ok(saveChanges(journalKey(key, 1), 1, [{ ...done, at: done.at + 1000 }], storage));
  const { completed, plates, known, parts } = projectYear([reprint], 2026, storage);
  assert.deepEqual({ completed, plates, known, parts }, { completed: 1, plates: 2, known: 2, parts: 10 });
});
