import assert from "node:assert/strict";
import test from "node:test";
import { formatSpoolReference } from "./display_format";
import type { InventorySpool } from "./inventory_list_model";
import { complementaryShades, emptyShade, nearestShades, printFinish, stockShades } from "./inventory_color_map";
import { paletteIdeas } from "./inventory_palette_ideas";

function roll(hexColor: string, overrides: Partial<InventorySpool> = {}): InventorySpool {
  return { id: hexColor, masterId: "m", material: "PLA", vendor: "QA", filamentName: "Basic",
    colorName: "Blue", ownershipType: "OWNED", status: "IN_STOCK", initialWeightGrams: 1000,
    remainingGrams: 150, hexColor, ...overrides };
}

test("print finishes use product and material terms, including the combined Silk Metal series", () => {
  for (const [filamentName, expected] of [
    ["PLA Silk+", "silk"], ["PLA-Silk Magic", "silk"], ["SilkPLA", "silk"], ["PLA silke", "silk"],
    ["PLA Matte", "matte"], ["PETG-Matte Refilament", "matte"], ["PLA_MATT", "matte"],
    ["PLA Metal", "metallic"], ["Metal Silver", "metallic"], ["PETG-METALLIC", "metallic"],
    ["PLA-Silk Metal", "silk-metal"], ["PLA Silk Multi-Color", "silk"],
    ["PLA Basic", "standard"], ["Silver", "standard"], ["Matter", "standard"], ["Metallica", "standard"],
  ]) {
    assert.equal(printFinish(roll("#fff", { filamentName, vendor: "Silk", colorName: "Matte Metallic" })),
      expected, filamentName);
  }
  assert.equal(printFinish(roll("#fff", { material: "PLA Metallisk" })), "metallic");
});

test("one swatch retains its colour, total and distinct on-hand finishes across filters", () => {
  const rows = [
    roll("#abc", { filamentName: "PLA Silk+" }),
    roll("#AABBCC", { material: "PETG", filamentName: "PETG-Matte" }),
    roll("#abc", { filamentName: "eSilk-PLA", remainingGrams: 100 }),
    roll("#abc", { filamentName: "PLA Metal", status: "EMPTY" }),
  ];
  const groups = stockShades(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, "#AABBCC");
  assert.equal(groups[0].grams, 400);
  assert.deepEqual(groups[0].finishes, ["matte", "silk"]);
  assert.deepEqual(stockShades([...rows].reverse())[0].finishes, groups[0].finishes);
  assert.deepEqual(stockShades(rows, "silk")[0].finishes, ["silk"]);
  assert.deepEqual(stockShades(rows, "", "PETG")[0].finishes, ["matte"]);
  assert.deepEqual(emptyShade("#AABBCC").finishes, []);
  assert.deepEqual(stockShades([roll("invalid", { filamentName: "Silk" })])[0].finishes, []);
  const multi = stockShades([roll("multi(#abc,#def)", { filamentName: "PLA-Silk Magic" })])[0];
  assert.deepEqual(multi.finishes, ["silk"]);
  assert.equal(multi.point, null);
});

test("map combines exact swatches across on-hand products and respects material and search", () => {
  const rows = [roll("#03f"), roll("0033FF", { material: "PETG", status: "ASSIGNED", remainingGrams: 25 }),
    roll("#0033ff", { status: "BORROWED" }), roll("#000", { status: "EMPTY" }), roll("#fff", { status: "LOST" })];
  const groups = stockShades(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].grams, 175);
  assert.equal(groups[0].rolls.length, 2);
  assert.equal(stockShades(rows, "  blue ", "PLA")[0].grams, 150);
  assert.equal(stockShades(rows, "0033ff", "PETG")[0].grams, 25);
  assert.deepEqual(stockShades(rows, "Green"), []);
  // Words may come from different fields and in any order, but all must match.
  assert.equal(stockShades(rows, "blue  QA pla")[0].grams, 150);
  assert.equal(stockShades(rows, "petg #0033ff")[0].grams, 25);
  assert.deepEqual(stockShades(rows, "blue green"), []);
});

test("a printed swatch reference finds one spool and clearing the search restores the colour total", () => {
  const white = roll("#FFFFFF", { id: "spool_stock123456", colorName: "White" });
  const rows = [white, { ...white, id: "spool_stock123457", remainingGrams: 151 }];
  assert.equal(formatSpoolReference(white.id), "#123456");
  const [match] = stockShades(rows, "123456", "PLA");
  assert.deepEqual(match.rolls, [white]);
  assert.equal(match.grams, 150);
  assert.equal(stockShades(rows, "", "PLA")[0].grams, 301);
});

test("incomplete weights and invalid color codes never become known totals or gray matches", () => {
  const groups = stockShades([roll("bad code"), roll("#CBD5E1"), roll("#cbd5e1", { remainingGrams: null })]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].grams, null);
  assert.equal(groups[1].point, null);
  assert.deepEqual(nearestShades(groups, groups[0]), []);
});

test("matches favor nearby solids and preserve composite swatches separately", () => {
  const groups = stockShades(["#00f", "#0000fe", "#fc0", "multi(#00f,#fc0)", "gradient(#00f,#fc0)"].map(code => roll(code)));
  const blue = groups.find(group => group.key === "#0000FF")!;
  assert.deepEqual(nearestShades(groups, blue).map(group => group.key), ["#0000FE", "#FFCC00"]);
  assert.deepEqual(nearestShades(groups, groups.at(-1)!), []);
});

test("complements use the opposite hue of the first solid and exclude existing colors", () => {
  const colors = stockShades(["#1464ce", "#ffb512", "#213765", "#888", "multi(#f00,#00f)"].map(key => roll(key)));
  const blue = colors.find(item => item.key === "#1464CE")!;
  const yellow = colors.find(item => item.key === "#FFB512")!;
  assert.deepEqual(complementaryShades(colors, [blue]), [yellow]);
  assert.deepEqual(complementaryShades(colors, [blue, yellow]), []);
  assert.deepEqual(complementaryShades(colors, []), []);
  for (const shade of colors.filter(item => !item.point || item.point.hue === 360)) {
    assert.deepEqual(complementaryShades(colors, [shade]), []);
  }
});

test("inspiration excludes unusable, unavailable and composite shades and honors filters", () => {
  const rows = [roll("#000"), roll("#fff", { remainingGrams: null, status: "ASSIGNED" }),
    roll("#111", { remainingGrams: 0 }), roll("#f00", { status: "BORROWED" }),
    roll("#ff0", { material: "PETG" }), roll("invalid"), roll("gradient(#f00,#0ff)")];
  const ideas = paletteIdeas(stockShades(rows, "", "PLA")).flat();
  assert.ok(ideas.length > 0);
  assert.ok(ideas.length <= 2);
  for (const idea of ideas) assert.deepEqual([...idea.colors].sort(), ["#000000", "#FFFFFF"]);
  assert.deepEqual(paletteIdeas(stockShades(rows, "", "PETG")), []);
  assert.deepEqual(paletteIdeas([]), []);
});

test("ideas match actual stock colors, keep their order and avoid duplicates across rounds", () => {
  const nature = ["#94CAE0", "#FFE1A6", "#568E72", "#183C36"];
  const stock = stockShades([...nature, "#FF00BB", "#00FFCC", "#EE8844", "#332244"].map(hex => roll(hex)));
  const rounds = paletteIdeas(stock);
  assert.ok(rounds.length > 1);
  assert.deepEqual(rounds[0][0], { style: "nature", colors: nature });
  assert.deepEqual(paletteIdeas(stock), rounds);
  const all = rounds.flat();
  assert.equal(new Set(all.map(item => item.colors.join())).size, all.length);
  for (const { colors } of all) {
    assert.equal(new Set(colors).size, 4);
    assert.ok(colors.every(key => stock.some(shade => shade.key === key)));
  }
});
