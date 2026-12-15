import { stockShades } from "./inventory_color_map";
import { loadInventorySpools } from "./inventory_data_source";
import { isOutboundLoanDirection } from "./inventory_domain";
import { loadActiveLoanRowsSnapshot } from "./loan_data_source";
import type { LibrarySyncPageState } from "./library_sync_state";

export async function loadStock(source: LibrarySyncPageState) {
  const [stock, loans] = await Promise.all([loadInventorySpools(source), loadActiveLoanRowsSnapshot(source)]);
  if (stock.source !== "LIVE" || loans.source !== "LIVE") throw new Error("Unavailable inventory");
  const loaned = new Set(loans.rows.filter(row => isOutboundLoanDirection(row.loan.loan_direction)).map(row => row.loan.spool_id));
  return { spools: stock.rows, loaned, colors: new Map(stockShades(stock.rows.filter(s => !loaned.has(s.id))).map(s => [s.key, s])) };
}
