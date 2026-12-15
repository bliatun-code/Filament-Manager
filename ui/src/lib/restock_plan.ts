import { matchRestockPurchases, readOpenPurchases } from "./restock_purchases";
import { isBorrowedInOwnership, isSpoolStatusOnHand } from "./inventory_domain";
import { normalizeSwatchValue } from "./color_utils";
import { getLibrarySyncPageStatus, type LibrarySyncPageStatus } from "./tauri_library_sync_client";
import type { FilamentConsumptionRow, SpoolWithMasterRow } from "./tauri_client";
import { getStockCardPage } from "./tauri_stock_cards_client";
import { loadScopedStatisticsReport, sameStatisticsTarget, statisticsRevisionSource } from "./statistics_data_source";
import { fetchLibraryDomainRevisionsForSource } from "./library_domain_revisions";
import { resolveStatisticsPeriodPreset } from "./statistics_period_model";

type Product = Pick<FilamentConsumptionRow, "material" | "filament_name" | "color_name" | "hex_color" | "vendor">;

// Reports group by product attributes across printers. Never substitute a similar color or brand.
function productKey(product: Product) {
  const color = normalizeSwatchValue(product.hex_color, { uppercase: true }) ?? product.hex_color ?? "";
  return JSON.stringify([product.vendor || "Unknown", product.material || "Unknown",
    product.filament_name || "Unknown", product.color_name || "Unknown", color]);
}

export function buildRestockPlan(usage: readonly FilamentConsumptionRow[], stock: readonly SpoolWithMasterRow[]) {
  const groups = new Map<string, { product: Product; used: number; grams: number | null; masterIds: Set<string> }>();
  for (const row of usage) {
    if (row.ownership_type !== "OWNED" || !Number.isFinite(row.used_grams) || row.used_grams <= 0) continue;
    const key = productKey(row);
    const missingIdentity = [row.material, row.filament_name, row.color_name, row.vendor].every(v => !v || v === "Unknown");
    const group = groups.get(key) ?? { product: row, masterIds: new Set<string>(), used: 0, grams: missingIdentity ? null : 0 };
    group.used += row.used_grams;
    groups.set(key, group);
  }
  for (const { master, spool } of stock) {
    if (!isSpoolStatusOnHand(spool.status) || isBorrowedInOwnership(spool.ownership_type)) continue;
    const group = groups.get(productKey(master));
    if (!group || group.grams === null) continue;
    if (master.id?.trim()) group.masterIds.add(master.id.trim());
    const weight = spool.remaining_g;
    group.grams = weight == null || !Number.isFinite(weight) || weight < 0 ? null : group.grams + weight;
  }
  return Array.from(groups, ([key, { product, used, grams, masterIds }]) => ({
    key, product, used, grams, masterIds,
    days: grams === null ? null : 30 * grams / used,
    shortage: grams === null ? null : Math.max(0, used - grams),
  })).sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || b.used - a.used || a.key.localeCompare(b.key));
}

export async function readRestockPlan(target: LibrarySyncPageStatus, signal: AbortSignal, dependencies = {
  status: getLibrarySyncPageStatus, revisions: fetchLibraryDomainRevisionsForSource,
  report: loadScopedStatisticsReport, page: getStockCardPage, purchases: readOpenPurchases,
}) {
  const source = statisticsRevisionSource(target);
  if (!source || !target.library_id || target.target_generation == null ||
      !sameStatisticsTarget(target, await dependencies.status())) return null;
  const readTarget = {
    base_url: target.mode === "CLIENT" ? target.host_base_url! : null,
    expected_library_id: target.library_id, target_generation: target.target_generation,
  };
  const range = resolveStatisticsPeriodPreset("30_DAYS");
  const before = await dependencies.revisions(source);
  if (!before || signal.aborted) return null;
  const report = await dependencies.report(target, range.period, "summary");
  // The reporting query caps its grouped rows. A truncated sample could understate demand.
  if (!report || report.filament_consumption.length >= 2000 || signal.aborted) return null;
  const stock: SpoolWithMasterRow[] = [];
  const ids = new Set<string>();
  let count: number | undefined;
  do {
    if (signal.aborted) return null;
    const page = await dependencies.page(readTarget, stock.length, undefined, "", {
      ownership: "OWNED", list_rows: true, low_stock: false, include_options: false,
    });
    if (!page || page.revisions[0] !== before.inventory || page.revisions[1] !== before.catalog) return null;
    count ??= page.visible;
    if (!Number.isSafeInteger(count) || count !== page.visible || (!page.cards.length && count > 0)) return null;
    for (const card of page.cards) {
      if (card.rows.length !== 1) return null;
      const row = card.rows[0];
      if (ids.has(row.spool.id)) return null;
      ids.add(row.spool.id);
      stock.push(row);
    }
  } while (stock.length < count);
  const purchases = await dependencies.purchases(readTarget, signal).catch(() => null);
  const after = await dependencies.revisions(source);
  if (stock.length !== count || !after || before.inventory !== after.inventory || before.catalog !== after.catalog ||
      before.jobs !== after.jobs || before.loans !== after.loans || signal.aborted ||
      !sameStatisticsTarget(target, await dependencies.status())) return null;
  const queue = before.wishlist === after.wishlist ? purchases : null;
  return {
    range, items: matchRestockPurchases(buildRestockPlan(report.filament_consumption, stock), queue),
    purchaseTarget: queue ? { mode: target.mode, library_id: target.library_id,
      host_base_url: target.host_base_url ?? null, target_generation: target.target_generation } : null,
  };
}
