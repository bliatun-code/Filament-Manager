import assert from "node:assert/strict";
import test from "node:test";
import { productionAnalysis, tagAnalysis } from "./project_analysis";
import type { WasteSource } from "./project_history";

const local = (month: number) => new Date(2026, month - 1, 1).toISOString();
const range = { start_at_utc: local(11), end_at_utc: local(13) };
function print(id: string, month: number, grams: number, defect = false): WasteSource["prints"][number] {
  return { index: 3, position: 0, at: Date.parse(local(month)), defect: defect ? "color" : undefined,
    run: { id, printer: "P1S", finished: local(month), grams, seconds: 1200, estimated: false,
      cost: { NOK: grams / 4 }, filaments: ["PLA Red", "PLA Red", "PETG White"] } };
}

test("production groups by local month, uses half-open periods and weights the whole range by grams", () => {
  const red = print("red", 12, 5, true);
  const data = productionAnalysis([print("a", 10, 200), print("b", 11, 40), print("red", 12, 5), red, red,
    print("black", 12, 5), print("future", 13, 300)], range);
  assert.equal(data.total.count, 3);
  assert.equal(data.share, 0.1);
  assert.deepEqual(data.months.map(row => [row.month, row.share]), [[Date.parse(local(12)), 0.5], [Date.parse(local(11)), 0]]);
  assert.equal(data.waste.seconds, 1200);
  assert.equal(data.waste.costs.get("NOK"), 1.25);
  assert.deepEqual(data.filaments, [["PETG White", 1], ["PLA Red", 1]]);
});

test("unweighed manual jobs and older links preserve unknown values without inventing a filament", () => {
  const manual = { ...print("manual", 11, 2, true), run: undefined };
  const failed = print("failed", 12, 5);
  failed.run = { ...failed.run!, failed: true, filaments: undefined, cost: { EUR: 0.5 } };
  const data = productionAnalysis([manual, failed, print("repeat", 12, 5)], range);
  assert.equal(data.total.weighed, 2);
  assert.equal(data.waste.count, 2);
  assert.equal(data.unknown, 2);
  assert.equal(productionAnalysis([manual, print("known", 11, 5)], range).share, null);
  assert.equal(productionAnalysis([{ ...manual, defect: undefined }, failed], range).share, null);
  assert.equal(data.months[1].share, null);
  assert.deepEqual(data.filaments, []);
  assert.deepEqual([...data.total.costs], [["EUR", 0.5], ["NOK", 1.25]]);
  assert.equal(productionAnalysis([], range).share, null);
});

test("tags credit sets on the last required plate and restrict usage to the period", () => {
  const batch = { tags: ["🎄 Jul", "Gaver"], perSet: new Map([[1, 1], [3, 2]]) };
  const attempt = (id: string, month: number, index: number, defect = false) =>
    ({ ...print(id, month, 8, defect), index, batch });
  const prints = [attempt("first", 10, 1), attempt("a", 10, 3), attempt("b", 10, 3),
    attempt("second", 10, 1), attempt("c", 10, 3), attempt("red", 11, 3, true),
    attempt("black", 12, 3), attempt("extra", 12, 1), attempt("later", 13, 3)];
  assert.equal(tagAnalysis(prints.slice(0, 6), range)[0].sets, 0);
  const rows = tagAnalysis(prints, range);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.sets, 1);
    assert.equal(row.total.count, 3);
    assert.equal(row.waste.count, 1);
    assert.equal(row.total.grams, 24);
    assert.equal(row.total.seconds, 3600);
    assert.equal(row.total.costs.get("NOK"), 6);
  }
  assert.equal(productionAnalysis(prints, range).total.count, 3);
});

test("tag counts isolate runs, merge casing and deduplicate printer jobs", () => {
  const batch = { tags: ["Gaver"], perSet: new Map([[1, 1], [3, 1]]) };
  const other = { ...batch, tags: ["gaver"] };
  const manual = { ...print("manual", 11, 2), run: undefined, index: 1, batch };
  const prints = [manual, manual, { ...print("a", 11, 8), batch: other },
    { ...print("a", 11, 8, true), batch }, { ...print("b", 12, 8), batch: other }];
  const rows = tagAnalysis(prints, range);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sets, 0);
  assert.equal(rows[0].total.count, 4);
  assert.equal(rows[0].total.weighed, 2);
  assert.equal(rows[0].waste.count, 1);
  assert.deepEqual(tagAnalysis([print("untagged", 12, 3), { ...print("early", 10, 1), batch }], range), []);
});

test("project wheel counts local days, groups runs by model and keeps namesakes apart", () => {
  const model = { digest: "one", name: "Shoes" };
  const batch = { model, tags: ["Christmas"], perSet: new Map([[3, 1]]) };
  const first = { ...print("a", 12, 5), batch };
  const second = { ...print("b", 12, 6, true), batch: { ...batch } };
  const manual = { ...first, at: new Date(2026, 11, 2).getTime(), run: undefined,
    batch: { ...batch, model: { ...model, digest: "two" }, tags: [] } };
  const prints = [first, first, second, manual];
  const [month] = productionAnalysis(prints, range).months;
  assert.equal(month.days, 2);
  assert.deepEqual(month.projects, [{ ...model, count: 2 }, { ...model, digest: "two", count: 1 }]);
  const tagged = tagAnalysis(prints, range)[0].months[0];
  assert.equal(tagged.days, 1);
  assert.equal(tagged.waste.count, 1);
  assert.deepEqual(tagged.projects, [{ ...model, count: 2 }]);
});
