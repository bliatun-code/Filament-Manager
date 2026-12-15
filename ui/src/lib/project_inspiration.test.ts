import assert from "node:assert/strict";
import test from "node:test";
import type { GalleryRun } from "./project_gallery";
import { printArtwork, projectPrints, type ProjectPrint } from "./project_prints";
import { inspirationDeck, inspirationSelection } from "./project_inspiration";

const today = new Date(2026, 11, 15);
const lastYear = new Date(2025, 11, 20).getTime();
function event(id: string, at = lastYear, color = "#abcdef"): ProjectPrint["print"] {
  return { index: 1, at, position: 0, defect: null,
    run: { id, printer: "P1S", grams: null, finished: new Date(at).toISOString(), colors: [color] } };
}
function source(id: string, ...prints: ProjectPrint["print"][]): GalleryRun {
  const project = { filename: id + ".3mf", digest: id.repeat(64), printer: "P1S", plates: [
    { index: 1, name: null, image: "plate", seconds: null, grams: null, materials: [] },
  ] };
  const row = { scope: "library", saved: 1, archived: false, project };
  return { project, row, past: false, round: 1, history: { prints } };
}

test("printer links are unique, prefer the authored project and respect explicit rejections in either order", () => {
  const plan = source("a", event("link"));
  const passive = source("b", event("link"));
  passive.project.historyRun = "link";
  assert.deepEqual(projectPrints([passive, plan]).map(e => e.item), [plan]);
  assert.deepEqual(projectPrints([plan, passive]).map(e => e.item), [plan]);
  passive.history.prints[0].defect = "color";
  for (const rows of [[plan, passive], [passive, plan]]) {
    assert.deepEqual(projectPrints(rows).map(e => e.item), [passive]);
    assert.deepEqual(inspirationDeck(rows, undefined, new Set(), today), []);
  }
});

test("one suggestion per project over all rounds, including archived and manual copies, never failed jobs", () => {
  const first = source("a", event("first"));
  first.past = true;
  first.round = 0;
  const manual = { ...event("manual", today.getTime()), run: undefined };
  const current = source("a", manual, manual, { ...event("bad"), at: Infinity });
  const failed = source("b", event("failure"));
  failed.history.prints[0].run!.failed = true;
  const rows = inspirationDeck([first, failed, current], undefined, new Set(), today);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].item, current);
  assert.equal(rows[0].count, 3);
  assert.equal(rows[0].days.size, 2);
  assert.equal(rows[0].seasonal, true);
  assert.deepEqual([...rows[0].colors], ["#ABCDEF"]);
  assert.equal(inspirationSelection(rows).next, undefined);
  assert.equal(inspirationDeck([first], undefined, new Set(), today)[0].item, first);
});

test("selected photo and crop are used for suggestions, actual plate image in the diary", () => {
  const a = source("a", event("first"));
  const digest = a.project.digest!;
  const albums = new Map([[digest, { digest, scope: a.row.scope, revision: 1,
    images: ["old", "crop"], cover: 1, crops: [null, null] }]]);
  assert.equal(printArtwork(a, albums, 1).image, "plate");
  assert.equal(printArtwork(a, albums, 2).image, "crop");
  assert.equal(inspirationDeck([a], albums, new Set([digest]), today)[0].image, "crop");
});

test("ideas rotate, retain selection by identity, and relate normalized tags before recorded colors", () => {
  const a = source("a", event("1"));
  a.tags = ["Jul"];
  const b = source("b", event("2"));
  const c = source("c", event("3", lastYear, "#124567"));
  c.tags = ["jul"];
  const deck = inspirationDeck([b, a, c], undefined, new Set(), today);
  const tomorrow = inspirationDeck([c, b, a], undefined, new Set(), new Date(2026, 11, 16));
  assert.notEqual(deck[0].id, tomorrow[0].id);
  assert.deepEqual(deck.map(i => i.id), inspirationDeck([c, b, a], undefined, new Set(), today).map(i => i.id));
  const { current, related } = inspirationSelection(deck, a.project.digest);
  assert.equal(current.id, a.project.digest);
  assert.equal(related[0].tag, "jul");
  assert.deepEqual(related[1].colors, ["#ABCDEF"]);
  assert.equal(inspirationSelection(deck, "removed").current, deck[0]);
  const seen = new Set<string>();
  let id: string | undefined;
  for (let i = 0; i < deck.length; i++) {
    const selection = inspirationSelection(deck, id);
    seen.add(selection.current.id);
    id = selection.next?.id;
  }
  assert.equal(seen.size, 3);
});

test("repeated captures don't take over suggestions, but remain distinct jobs in the calendar", () => {
  const rows = ["a", "b", "c"].map(id => {
    const item = source(id, event(id));
    item.project.filename = "Snowman_plate_1.3mf";
    item.project.historyRun = id;
    item.round = 0;
    return item;
  });
  assert.equal(projectPrints(rows).length, 3);
  const digest = rows[1].project.digest!;
  const deck = inspirationDeck(rows, undefined, new Set([digest]), today);
  assert.deepEqual(deck.map(idea => idea.id), [digest]);
  const generic = source("d", event("d"));
  generic.project.plates = [];
  generic.project.filename = "plate_1.3mf";
  generic.project.historyRun = "d";
  generic.round = 0;
  assert.equal(inspirationDeck([generic], undefined, new Set(), today).length, 0);
});

test("plans with no history inspire a new library without backfilling completed prints or misprints", () => {
  const plan = source("a");
  plan.project.plates[0].materials.push({ id: 1, color: "#abcdef", grams: 2, material: "PLA" });
  const past = source("b");
  past.row.archived = true;
  const rejected = source("c", { ...event("d"), defect: "other" });
  const active = source("d");
  active.status = "active";
  const waiting = source("e");
  waiting.status = "waiting";
  const deck = inspirationDeck([plan, past, rejected, active, waiting], undefined, new Set(), today);
  assert.equal(deck.length, 1);
  assert.equal(deck[0].count, 0);
  assert.equal(deck[0].days.size, 0);
  assert.deepEqual([...deck[0].colors], ["#ABCDEF"]);
  const printed = source("e", event("e"));
  assert.equal(inspirationDeck([plan, printed], undefined, new Set(), today)[0].item, printed);
});
