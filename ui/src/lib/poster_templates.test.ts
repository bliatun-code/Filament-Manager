import assert from "node:assert/strict";
import test from "node:test";
import { applyTemplate, posterTemplate, readTemplates, writeTemplates } from "./poster_templates";
import { selectedPoster } from "./poster_selection";
import { initialPoster, type PosterData } from "./year_poster";
import { reportFormats } from "./use_report_formats";
import type { projectPrints } from "./project_analysis";

const tiles = ["a", "b", "c"].map(name => ({
  digest: name.repeat(64), name, image: "private-image", count: 1, card: name,
}));

test("templates store scoped references, preserve order and never replay private photos or missing projects", () => {
  const rows = new Map<string, string>();
  const storage = { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, v: string) => rows.set(key, v) };
  const options = { ...initialPoster(tiles), selected: [tiles[2], tiles[0]], light: true, theme: 2, headline: "Winter",
    subset: true, cover: "secret", names: true, albums: new Map() };
  const template = posterTemplate(" Gifts ", options);
  assert.ok(writeTemplates("host-1", [template], storage));
  assert.doesNotMatch([...rows.values()][0], /secret|private-image|albums|names/);
  assert.deepEqual(readTemplates("host-2", storage), []);
  const [saved] = readTemplates("host-1", storage);
  assert.equal(saved.name, "Gifts");
  const restored = applyTemplate(saved, tiles);
  assert.deepEqual(restored.selected, options.selected);
  assert.equal(restored.names, false);
  assert.equal(restored.theme, 2);
  assert.equal(restored.subset, true);
  assert.deepEqual(applyTemplate(saved, [tiles[1]]).selected, []);
  assert.equal(writeTemplates("host-1", [{ ...saved, theme: 200 }], storage), false);
  assert.equal(writeTemplates("host-1", Array(100).fill(saved), storage), false);
  assert.deepEqual(readTemplates("host-1", storage), [saved]);
});

test("selected poster filters before deduplication, includes waste and separates partial totals and currencies", () => {
  const data: PosterData = { scope: "demo", year: 2026, title: "Year", tiles, colors: [["#123456", 890]],
    color: { label: "Annual", value: "Blue" }, facts: [], months: [] };
  type Print = Awaited<ReturnType<typeof projectPrints>>[number];
  function job(id: string, project: number, month: number): Print {
    const at = new Date(2026, month, 1).getTime();
    return { at, index: 1, position: 0, defect: null, batch: { model: tiles[project], tags: [], perSet: new Map() },
      run: { id, printer: "P1S", finished: new Date(at).toISOString(), seconds: 600, grams: 20,
        cost: { NOK: 5 }, estimated: false } };
  }
  const bad = job("a", 0, 0);
  bad.defect = "color";
  const failure = job("b", 0, 11);
  failure.run = { ...failure.run!, failed: true, cost: { EUR: 2 } };
  const manual = { ...job("manual", 0, 11), run: undefined };
  const i18n = { locale: "en" as const, t: (key: string, fallback?: string) => fallback ?? key };
  const result = selectedPoster(data, tiles.slice(0, 2), [
    job("unrelated", 2, 0), job("prev", 0, -1), job("next", 0, 12), job("a", 1, 0), bad, manual, failure,
  ], i18n, reportFormats(i18n));
  assert.deepEqual(result.facts.map(row => row.value), ["3", "2", "40 g", "20 min", "1", "2"]);
  assert.equal(result.facts[2].detail, "2/3 Jobs");
  assert.equal(result.cost?.detail, "2/3 Jobs");
  assert.match(result.cost!.value, /NOK/);
  assert.match(result.cost!.value, /EUR/);
  assert.equal(result.months[0].jobs, 1);
  assert.equal(result.months[11].jobs, 2);
  assert.equal(result.color, undefined);
  assert.deepEqual(result.colors, []);
  const unknown = selectedPoster(data, [tiles[0]], [manual], i18n, reportFormats(i18n));
  assert.equal(unknown.cost?.value, "—");
  assert.equal(unknown.facts[2].value, "—");
});
