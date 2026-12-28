import type { InventoryViewMode } from "./inventory_page_preferences";
import type { InventorySpool, SpoolGroup } from "./inventory_list_model";

/** The same names and rules as StockSort in the shared database query. */
export const inventorySorts = ["NAME", "RECENT", "LEAST", "MOST", "LOCATION"] as const;
export type InventorySort = (typeof inventorySorts)[number];

export function isInventorySort(value: unknown): value is InventorySort {
  return inventorySorts.includes(value as InventorySort);
}

export function defaultInventorySort(view: InventoryViewMode): InventorySort {
  return view === "CARDS" ? "NAME" : "RECENT";
}

type SortKeys = {
  name: readonly [string, string, string];
  grams: number | null;
  place: string;
};

function compareKeys(left: SortKeys, right: SortKeys, sort: InventorySort): number {
  if (sort === "LEAST" || sort === "MOST") {
    // Unknown weights come last in both directions.
    if ((left.grams === null) !== (right.grams === null)) return left.grams === null ? 1 : -1;
    const difference = (left.grams ?? 0) - (right.grams ?? 0);
    if (difference) return sort === "LEAST" ? difference : -difference;
  }
  if (sort === "LOCATION") {
    if (!left.place !== !right.place) return left.place ? -1 : 1;
    const difference = left.place.localeCompare(right.place);
    if (difference) return difference;
  }
  for (let index = 0; index < left.name.length; index += 1) {
    const difference = left.name[index].localeCompare(right.name[index]);
    if (difference) return difference;
  }
  return 0;
}

function sortByKeys<Item>(items: readonly Item[], sort: InventorySort, keys: (item: Item) => SortKeys): Item[] {
  // Rows arrive with the latest change first, and the sort is stable.
  if (sort === "RECENT") return [...items];
  return items
    .map(item => ({ item, keys: keys(item) }))
    .sort((left, right) => compareKeys(left.keys, right.keys, sort))
    .map(({ item }) => item);
}

export function sortInventorySpools(spools: readonly InventorySpool[], sort: InventorySort): InventorySpool[] {
  return sortByKeys(spools, sort, spool => ({
    name: [spool.material, spool.filamentName, spool.colorName],
    grams: spool.remainingGrams ?? null,
    place: spool.location?.trim() ?? "",
  }));
}

export function sortInventoryGroups(groups: readonly SpoolGroup[], sort: InventorySort): SpoolGroup[] {
  return sortByKeys(groups, sort, group => ({
    name: [group.material, group.filamentName, group.colorName],
    grams: group.rolls.some(roll => roll.remainingGrams != null) ? group.totalRemaining : null,
    place: group.rolls.map(roll => roll.location?.trim() ?? "").filter(Boolean)
      .sort((left, right) => left.localeCompare(right))[0] ?? "",
  }));
}
