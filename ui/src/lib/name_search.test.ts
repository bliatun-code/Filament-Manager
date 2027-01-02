import assert from "node:assert/strict";
import test from "node:test";
import { nameSearch } from "./name_search";

function find(names: string[], query: string) {
  return names.filter(nameSearch(query, names));
}

test("the text as typed never brings up names that only share letters with it", () => {
  const boxes = ["Box A", "Box B", "Dry Box 1", "Dry Box 12"];
  assert.deepEqual(find(boxes, "  BOX   B "), ["Box B"]);
  assert.deepEqual(find(boxes, "box 1"), ["Dry Box 1", "Dry Box 12"]);
  // A number in the printer name does not make every drawer match.
  const projects = ["drawer_1.3mf P1S", "drawer_2.3mf P1S"];
  assert.deepEqual(find(projects, "Drawer 1"), ["drawer_1.3mf P1S"]);
  assert.deepEqual(find(projects, "drawer_2"), ["drawer_2.3mf P1S"]);
});

test("words match in any order only when the typed text occurs nowhere, and every word is required", () => {
  const models = ["Bambu Lab A1", "Bambu Lab P1S", "Prusa CORE One"];
  assert.deepEqual(find(models, "bambu p1s"), ["Bambu Lab P1S"]);
  assert.deepEqual(find(models, "one prusa"), ["Prusa CORE One"]);
  assert.deepEqual(find(models, "prusa p1s"), []);
});

test("an empty search keeps every name, also in an empty list", () => {
  assert.deepEqual(find(["A", ""], " \t "), ["A", ""]);
  assert.equal(nameSearch("", [])("A"), true);
  assert.equal(nameSearch("b", [])("A"), false);
});
