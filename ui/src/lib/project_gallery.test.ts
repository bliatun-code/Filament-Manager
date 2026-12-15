import assert from "node:assert/strict";
import test from "node:test";
import { albumTimeline, galleryMonths, onThisDay, type GalleryRun } from "./project_gallery";

const project = { filename: "Santa.3mf", digest: "a".repeat(64), printer: null, plates: [] };
const row = { scope: "library", saved: 1, archived: false, project };
type Print = GalleryRun["history"]["prints"][number];
const jan = new Date(2026, 0, 1).getTime();
function copy(id: string, at: number, index = 3): Print {
  return { at, position: 0, index, defect: null, run: {
    id, printer: "P1S", finished: new Date(at).toISOString(), grams: 5, colors: ["#abcdef"],
  } };
}
function source(round: number, ...prints: Print[]): GalleryRun {
  return { project, row, past: round === 0, round, history: { prints } };
}

test("gallery groups approved copies by local month and model while retaining links to each round", () => {
  const old = copy("a", jan - 1);
  const same = copy("b", jan);
  const months = galleryMonths([source(1, copy("c", jan + 5), copy("d", jan + 8, 4)), source(0, old, same, same)]);
  assert.deepEqual(months.map(m => m.year), [2026, 2025]);
  assert.equal(months[0].cards.length, 1);
  const card = months[0].cards[0];
  assert.equal(card.count, 3);
  assert.equal(card.at, jan + 8);
  assert.equal(card.plates.get(3), 2);
  assert.equal(card.plates.get(4), 1);
  assert.equal(card.runs.get(0)?.past, true);
  assert.equal(card.runs.get(1)?.past, false);
  assert.deepEqual([...card.colors], ["#ABCDEF"]);
});

test("failed and rejected copies stay out of the gallery, manual copies retain their own dates", () => {
  const failed = copy("failed", jan);
  failed.run!.failed = true;
  const rejected = { ...copy("red", jan), defect: "color" as const };
  assert.deepEqual(galleryMonths([source(0, failed, rejected)]), []);
  const manual = { ...copy("manual", jan - 1), run: undefined };
  const months = galleryMonths([source(1, rejected, manual, manual)]);
  assert.equal(months.length, 1);
  assert.equal(months[0].year, 2025);
  assert.equal(months[0].cards[0].count, 2);
  assert.equal(months[0].cards[0].colors.size, 0);
});

test("album milestones follow accepted print dates in the filtered gallery and deduplicate shared sessions", () => {
  const first = copy("start", jan - 1);
  const manual = { ...copy("manual", jan), run: undefined };
  const other = { ...source(0, first), project: { ...project, digest: "b".repeat(64) } };
  const months = galleryMonths([other, source(1, first, manual, manual,
    ...Array.from({ length: 22 }, (_, i) => copy(String(i), jan + 22 - i)),
    { ...copy("reject", jan - 5), defect: "color" })]);
  const { prints, milestones } = albumTimeline(months);
  assert.equal(prints.length, 25);
  assert.deepEqual(milestones.map(m => [m.number, m.at]), [[1, jan - 1], [10, jan + 7], [25, jan + 22]]);
  assert.equal(milestones[2].card, months[0].cards[0]);
  assert.deepEqual(albumTimeline([months[0]]).milestones.map(m => m.number), [1, 10]);
  assert.deepEqual(albumTimeline([]).prints, []);
});

test("on this day only includes approved local anniversaries and links to the matching album month", () => {
  const past = new Date(2025, 0, 1).getTime();
  const earlier = { ...copy("manual", new Date(2023, 0, 1).getTime()), run: undefined };
  const failed = copy("failed", past);
  failed.run!.failed = true;
  const saved = copy("ok", past);
  const runs = [source(0, earlier, saved, failed, { ...copy("red", past), defect: "color" }),
    source(1, saved, copy("before", past - 1), copy("after", new Date(2025, 0, 2).getTime()),
      copy("now", jan), copy("future", new Date(2027, 0, 1).getTime()))];
  const matches = onThisDay(runs, new Date(jan));
  assert.deepEqual(matches.map(card => card.prints), [[saved], [earlier]]);
  assert.equal(matches[0].key, project.digest + ":" + past);
  assert.deepEqual(onThisDay(runs, new Date(2026, 0, 3)), []);
});

test("February 29 memories only return on leap days", () => {
  const runs = [source(0, copy("leap", new Date(2024, 1, 29, 23, 59).getTime()))];
  assert.equal(onThisDay(runs, new Date(2025, 1, 28)).length, 0);
  assert.equal(onThisDay(runs, new Date(2025, 2, 1)).length, 0);
  assert.equal(onThisDay(runs, new Date(2028, 1, 29)).length, 1);
});
