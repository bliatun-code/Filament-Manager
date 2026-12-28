import assert from "node:assert/strict";
import test from "node:test";

import { groupInventorySpools, type InventorySpool } from "./inventory_list_model";
import { defaultInventorySort, sortInventoryGroups, sortInventorySpools, type InventorySort } from "./inventory_sort";

// The latest change comes first, as the Host sends the rows. The Rust test for
// StockSort uses the same rolls, so both sides must agree on the order.
const rolls = ([
  ["b1", "Blue", 700, null], ["c1", "Coral", null, "Zulu"], ["d1", "Dune", 50, "Zulu"],
  ["a2", "Amber", 400, "Zulu"], ["a1", "Amber", 500, "Shelf"],
] as const).map(([id, colorName, remainingGrams, location]): InventorySpool => ({
  id, masterId: colorName, vendor: "V", material: "PLA", filamentName: "Basic", colorName,
  initialWeightGrams: 1000, remainingGrams, location, status: "IN_STOCK", ownershipType: "OWNED",
}));

test("each choice orders cards and rows, with unknown values last", () => {
  const expected: Record<InventorySort, [string[], string[]]> = {
    NAME: [["Amber", "Blue", "Coral", "Dune"], ["a2", "a1", "b1", "c1", "d1"]],
    RECENT: [["Blue", "Coral", "Dune", "Amber"], ["b1", "c1", "d1", "a2", "a1"]],
    LEAST: [["Dune", "Blue", "Amber", "Coral"], ["d1", "a2", "a1", "b1", "c1"]],
    MOST: [["Amber", "Blue", "Dune", "Coral"], ["b1", "a1", "a2", "d1", "c1"]],
    LOCATION: [["Amber", "Coral", "Dune", "Blue"], ["a1", "a2", "c1", "d1", "b1"]],
  };
  for (const [sort, [cards, rows]] of Object.entries(expected) as [InventorySort, [string[], string[]]][]) {
    assert.deepEqual(sortInventoryGroups(groupInventorySpools(rolls), sort).map(group => group.colorName), cards, sort);
    assert.deepEqual(sortInventorySpools(rolls, sort).map(roll => roll.id), rows, sort);
  }
});

test("cards start by name and the list by the latest change", () => {
  assert.equal(defaultInventorySort("CARDS"), "NAME");
  assert.equal(defaultInventorySort("LIST"), "RECENT");
});
