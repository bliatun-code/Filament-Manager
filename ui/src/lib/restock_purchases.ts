import { dashboardProductIdentityKey, type DashboardPurchaseCandidate } from "./dashboard_action_model";
import type { LibraryReadTarget } from "./tauri_library_sync_client";
import { getPurchaseQueuePage, type WishlistItemRow } from "./tauri_wishlist_client";

export async function readOpenPurchases(target: LibraryReadTarget, signal: AbortSignal, read = getPurchaseQueuePage) {
  const rows: WishlistItemRow[] = [];
  const seen = new Set<string>();
  for (const status of ["ON_ORDER", "WISHLIST"] as const) {
    let offset = 0;
    let count: number | undefined;
    do {
      if (signal.aborted) return null;
      const page = await read(target, { status, offset, search: "" });
      if (!page || page.offset !== offset || !Number.isSafeInteger(page.matched)) return null;
      count ??= page.matched;
      if (count !== page.matched || (!page.rows.length && offset < count)) return null;
      for (const row of page.rows) {
        if (row.status !== status || seen.has(row.id) || !Number.isSafeInteger(row.quantity) || row.quantity < 1) return null;
        seen.add(row.id);
        rows.push(row);
      }
      offset += page.rows.length;
    } while (offset < count);
    if (offset !== count) return null;
  }
  return rows;
}

type ProductNames = Pick<WishlistItemRow, "material" | "vendor" | "filament_name" | "color_name">;
function identity(product: ProductNames) {
  return dashboardProductIdentityKey({
    vendor: product.vendor, material: product.material, filamentName: product.filament_name, colorName: product.color_name,
  });
}

export function matchRestockPurchases<T extends { key: string; product: ProductNames; masterIds: Set<string> }>(
  items: T[], purchases: WishlistItemRow[] | null,
) {
  const byMaster = new Map<string, string>();
  const byName = new Map<string, string | null>();
  const counts = new Map<string, { ordered: number; wished: number }>();
  for (const item of items) {
    for (const id of item.masterIds) byMaster.set(id, item.key);
    const name = identity(item.product);
    // The purchase queue has no swatch code. Never assign the same order to two shades.
    byName.set(name, byName.has(name) ? null : item.key);
  }
  for (const row of purchases ?? []) {
    const key = byMaster.get(row.master_id?.trim() ?? "") ?? byName.get(identity(row));
    if (!key) continue;
    const count = counts.get(key) ?? { ordered: 0, wished: 0 };
    if (row.status === "ON_ORDER") count.ordered += row.quantity;
    if (row.status === "WISHLIST") count.wished += row.quantity;
    counts.set(key, count);
  }
  return items.map(item => {
    const { product, masterIds } = item;
    const candidate: DashboardPurchaseCandidate = {
      vendor: product.vendor, material: product.material, filamentName: product.filament_name,
      colorName: product.color_name, masterId: masterIds.size === 1 ? [...masterIds][0] : null,
      productKey: item.key,
    };
    const ready = purchases && byName.get(identity(product)) &&
      [candidate.vendor, candidate.material, candidate.filamentName, candidate.colorName].every(v => v.trim() && v !== "Unknown");
    return { ...item, purchase: counts.get(item.key), candidate: ready ? candidate : null };
  });
}
