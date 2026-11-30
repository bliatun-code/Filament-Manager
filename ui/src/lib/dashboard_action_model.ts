import { parseDateTimeMs } from "./date_time";
import type { DashboardBambuLiveAttention } from "./dashboard_bambu_live_attention";
import { isSpoolLowStock, resolveSpoolStockGrams } from "./inventory_domain";
import {
  isLoanOverdue,
  normalizeLoanExpectedReturnDate,
} from "./loan_due_state";
import type { NormalizedLoanDetailsRow } from "./loan_row_normalization";
import { resolveSpoolLowStockThreshold } from "./low_stock_policy";
import type { NormalizedSpoolWithMasterRow } from "./spool_row_normalization";
import type { DashboardStockGroup, WishlistItemRow, WishlistPurchaseTarget } from "./tauri_client";

const DAY_MS = 24 * 60 * 60 * 1_000;

export type DashboardActionAge =
  | {
      basis: "EXPECTED_RETURN_AT";
      elapsedDays: number;
      value: string;
    }
  | {
      basis: "UPDATED_AT" | "CREATED_AT";
      elapsedDays: number;
      value: string;
    }
  | {
      basis: "DETECTED_NOW";
      elapsedDays: null;
      value: null;
    };

export const DASHBOARD_PURCHASE_CLIENT_PAIRING_REQUIRED =
  "Pair this desktop client with its host before adding a purchase.";
export const DASHBOARD_PURCHASE_HOST_TARGET_REQUIRED =
  "Host connection details are missing for this purchase action.";
export const DASHBOARD_PURCHASE_TARGET_CHANGED = "The library changed. Refresh the dashboard.";

export type DashboardPurchaseCandidate = {
  colorName: string;
  filamentName: string;
  masterId: string | null;
  material: string;
  productKey: string;
  vendor: string;
};

export type DashboardOpenPurchaseDuplicate = {
  itemId: string;
  match: "MASTER_ID" | "IDENTITY";
  status: "WISHLIST" | "ON_ORDER";
};

export type DashboardLowStockAction = {
  age: DashboardActionAge;
  candidate: DashboardPurchaseCandidate;
  purchaseTarget?: WishlistPurchaseTarget;
  duplicate: DashboardOpenPurchaseDuplicate | null;
  id: string;
  kind: "LOW_STOCK";
  lowestRemainingG: number;
  spoolCount: number;
  thresholdG: number;
};

export type DashboardOverdueLoanAction = {
  age: Extract<DashboardActionAge, { basis: "EXPECTED_RETURN_AT" }>;
  borrowerName: string;
  colorName: string;
  filamentName: string;
  id: string;
  kind: "OVERDUE_LOAN";
  loanId: string;
  material: string;
  spoolId: string;
};

export type DashboardOnOrderAction = {
  age: DashboardActionAge;
  colorName: string;
  filamentName: string;
  id: string;
  itemId: string;
  kind: "ON_ORDER";
  material: string;
  quantity: number;
  vendor: string;
};

export type DashboardBambuTrustAction = {
  age: Extract<DashboardActionAge, { basis: "DETECTED_NOW" }>;
  id: string;
  kind: "BAMBU_TRUST";
  printerId: string;
  printerName: string;
  trustState: DashboardBambuLiveAttention["trustState"];
};

export type DashboardActionItem =
  | DashboardLowStockAction
  | DashboardOverdueLoanAction
  | DashboardOnOrderAction
  | DashboardBambuTrustAction;

export function normalizeDashboardProductToken(value?: string | null): string {
  return (value ?? "").trim().replace(/\s+/gu, " ").toUpperCase();
}

function normalizedMasterId(value?: string | null): string | null {
  const masterId = (value ?? "").trim();
  return masterId || null;
}

export function dashboardProductIdentityKey(
  product: Pick<
    DashboardPurchaseCandidate,
    "vendor" | "material" | "filamentName" | "colorName"
  >,
): string {
  return [product.vendor, product.material, product.filamentName, product.colorName]
    .map(normalizeDashboardProductToken)
    .join("\u001f");
}

export function dashboardPurchaseCandidateKey(
  candidate: Pick<
    DashboardPurchaseCandidate,
    "masterId" | "vendor" | "material" | "filamentName" | "colorName"
  >,
): string {
  const masterId = normalizedMasterId(candidate.masterId);
  return masterId
    ? `master:${masterId}`
    : `product:${dashboardProductIdentityKey(candidate)}`;
}

function openWishlistStatus(raw: string): "WISHLIST" | "ON_ORDER" | null {
  const status = raw.trim().toUpperCase();
  return status === "WISHLIST" || status === "ON_ORDER" ? status : null;
}

function compareOpenWishlistRows(left: WishlistItemRow, right: WishlistItemRow): number {
  const leftStatus = openWishlistStatus(left.status);
  const rightStatus = openWishlistStatus(right.status);
  const statusOrder = (status: "WISHLIST" | "ON_ORDER" | null) =>
    status === "ON_ORDER" ? 0 : 1;
  return (
    statusOrder(leftStatus) - statusOrder(rightStatus) ||
    left.id.localeCompare(right.id)
  );
}

type PurchaseIdentity = Omit<DashboardPurchaseCandidate, "productKey">;

function indexOpenPurchases(wishlist: WishlistItemRow[]) {
  const byMaster = new Map<string, DashboardOpenPurchaseDuplicate>();
  const byIdentity = new Map<string, DashboardOpenPurchaseDuplicate>();
  const openRows = wishlist
    .filter((item) => openWishlistStatus(item.status) !== null)
    .sort(compareOpenWishlistRows);
  for (const item of openRows) {
    const status = openWishlistStatus(item.status)!;
    const masterId = normalizedMasterId(item.master_id);
    if (masterId && !byMaster.has(masterId)) {
      byMaster.set(masterId, { itemId: item.id, match: "MASTER_ID", status });
    }
    const identity = dashboardProductIdentityKey({
      colorName: item.color_name,
      filamentName: item.filament_name,
      material: item.material,
      vendor: item.vendor,
    });
    if (!byIdentity.has(identity)) {
      byIdentity.set(identity, { itemId: item.id, match: "IDENTITY", status });
    }
  }
  return (candidate: PurchaseIdentity): DashboardOpenPurchaseDuplicate | null => {
    const masterId = normalizedMasterId(candidate.masterId);
    return (masterId ? byMaster.get(masterId) : undefined)
      ?? byIdentity.get(dashboardProductIdentityKey(candidate))
      ?? null;
  };
}

export function findOpenPurchaseDuplicate(candidate: PurchaseIdentity, wishlist: WishlistItemRow[]) {
  return indexOpenPurchases(wishlist)(candidate);
}

function calendarDayNumber(value: string): number | null {
  const normalized = normalizeLoanExpectedReturnDate(value);
  if (!normalized) {
    return null;
  }
  const [year, month, day] = normalized.split("-").map(Number);
  return Math.trunc(Date.UTC(year!, month! - 1, day!) / DAY_MS);
}

function calendarElapsedDays(earlier: string, later: string): number {
  const earlierDay = calendarDayNumber(earlier);
  const laterDay = calendarDayNumber(later);
  if (earlierDay == null || laterDay == null) {
    return 0;
  }
  return Math.max(0, laterDay - earlierDay);
}

function timestampAge(
  updatedAt: string,
  createdAt: string,
  now: Date,
): DashboardActionAge {
  const updatedMs = parseDateTimeMs(updatedAt);
  if (updatedMs != null) {
    return {
      basis: "UPDATED_AT",
      elapsedDays: Math.max(0, Math.floor((now.getTime() - updatedMs) / DAY_MS)),
      value: updatedAt,
    };
  }
  const createdMs = parseDateTimeMs(createdAt);
  if (createdMs != null) {
    return {
      basis: "CREATED_AT",
      elapsedDays: Math.max(0, Math.floor((now.getTime() - createdMs) / DAY_MS)),
      value: createdAt,
    };
  }
  return { basis: "DETECTED_NOW", elapsedDays: null, value: null };
}

type LowStockGroup = {
  candidate: DashboardPurchaseCandidate;
  lowestRemainingG: number;
  spoolCount: number;
  thresholdG: number;
};

function* lowStockRolls(spoolRows: NormalizedSpoolWithMasterRow[]): Iterable<DashboardStockGroup> {
  for (const row of spoolRows) {
    const thresholdG = resolveSpoolLowStockThreshold(row).thresholdGrams;
    const remainingG = resolveSpoolStockGrams({
      currentWeightGrams: row.spool.current_weight_g,
      initialWeightGrams: row.spool.initial_weight_g,
      remainingGrams: row.spool.remaining_g,
      status: row.spool.normalized_status,
    });
    if (
      remainingG === null ||
      !isSpoolLowStock(
        { remainingGrams: remainingG, status: row.spool.normalized_status },
        thresholdG,
      )
    ) {
      continue;
    }
    yield {
      masterId: row.spool.master_id || row.master.id,
      vendor: row.master.vendor,
      material: row.master.material,
      filamentName: row.master.filament_name,
      colorName: row.master.color_name,
      lowestRemainingG: remainingG,
      spoolCount: 1,
      thresholdG,
    };
  }
}

function buildLowStockActions(
  stock: Iterable<DashboardStockGroup>,
  wishlist: WishlistItemRow[],
  purchaseTarget?: WishlistPurchaseTarget,
): DashboardLowStockAction[] {
  const groups = new Map<string, LowStockGroup>();
  for (const { masterId, vendor, material, filamentName, colorName, lowestRemainingG, spoolCount, thresholdG } of stock) {
    const product = { masterId: normalizedMasterId(masterId), vendor, material, filamentName, colorName };
    const productKey = dashboardPurchaseCandidateKey(product);
    const existing = groups.get(productKey);
    if (existing) {
      existing.lowestRemainingG = Math.min(existing.lowestRemainingG, lowestRemainingG);
      existing.spoolCount += spoolCount;
      existing.thresholdG = Math.max(existing.thresholdG, thresholdG);
    } else {
      groups.set(productKey, { candidate: { ...product, productKey }, lowestRemainingG, spoolCount, thresholdG });
    }
  }
  if (!groups.size) return [];
  const findDuplicate = indexOpenPurchases(wishlist);
  return [...groups.values()]
    .flatMap((group): DashboardLowStockAction[] => {
      if (findDuplicate(group.candidate)) {
        return [];
      }
      return [{
        age: { basis: "DETECTED_NOW", elapsedDays: null, value: null },
        candidate: group.candidate,
        purchaseTarget,
        duplicate: null,
        id: `low-stock:${group.candidate.productKey}`,
        kind: "LOW_STOCK",
        lowestRemainingG: group.lowestRemainingG,
        spoolCount: group.spoolCount,
        thresholdG: group.thresholdG,
      }];
    })
    .sort(
      (left, right) =>
        left.lowestRemainingG - right.lowestRemainingG ||
        left.candidate.productKey.localeCompare(right.candidate.productKey),
    );
}

function buildOverdueLoanActions(
  loans: NormalizedLoanDetailsRow[],
  today: string,
): DashboardOverdueLoanAction[] {
  return loans
    .filter((loan) => isLoanOverdue(loan, today))
    .map((row): DashboardOverdueLoanAction => {
      const expectedReturnAt = normalizeLoanExpectedReturnDate(
        row.loan.expected_return_at,
      )!;
      return {
        age: {
          basis: "EXPECTED_RETURN_AT",
          elapsedDays: calendarElapsedDays(expectedReturnAt, today),
          value: expectedReturnAt,
        },
        borrowerName:
          row.loan.counterparty_name?.trim() || row.loan.borrower_name.trim(),
        colorName: row.color_name?.trim() ?? "",
        filamentName: row.filament_name?.trim() || row.loan.spool_id,
        id: `overdue-loan:${row.loan.id}`,
        kind: "OVERDUE_LOAN",
        loanId: row.loan.id,
        material: row.material?.trim() ?? "",
        spoolId: row.loan.spool_id,
      };
    })
    .sort(
      (left, right) =>
        left.age.value.localeCompare(right.age.value) ||
        left.loanId.localeCompare(right.loanId),
    );
}

function buildOnOrderActions(
  wishlist: WishlistItemRow[],
  now: Date,
): DashboardOnOrderAction[] {
  return wishlist
    .filter((item) => openWishlistStatus(item.status) === "ON_ORDER")
    .map((item): DashboardOnOrderAction => ({
      age: timestampAge(item.updated_at, item.created_at, now),
      colorName: item.color_name,
      filamentName: item.filament_name,
      id: `on-order:${item.id}`,
      itemId: item.id,
      kind: "ON_ORDER",
      material: item.material,
      quantity: Math.max(1, Math.trunc(item.quantity || 1)),
      vendor: item.vendor,
    }))
    .sort((left, right) => {
      const leftMs = left.age.value ? parseDateTimeMs(left.age.value) : null;
      const rightMs = right.age.value ? parseDateTimeMs(right.age.value) : null;
      return (
        (leftMs ?? Number.POSITIVE_INFINITY) -
          (rightMs ?? Number.POSITIVE_INFINITY) ||
        left.itemId.localeCompare(right.itemId)
      );
    });
}

function buildBambuTrustActions(
  attention: DashboardBambuLiveAttention[],
): DashboardBambuTrustAction[] {
  return [...attention]
    .sort(
      (left, right) =>
        left.printerName.localeCompare(right.printerName) ||
        left.printerId.localeCompare(right.printerId),
    )
    .map((item) => ({
      age: { basis: "DETECTED_NOW", elapsedDays: null, value: null },
      id: `bambu-trust:${item.printerId}`,
      kind: "BAMBU_TRUST",
      printerId: item.printerId,
      printerName: item.printerName,
      trustState: item.trustState,
    }));
}

export function buildDashboardActionItems(params: {
  stockGroups?: DashboardStockGroup[];
  purchaseTarget?: WishlistPurchaseTarget;
  bambuLiveAttention: DashboardBambuLiveAttention[];
  loans: NormalizedLoanDetailsRow[];
  now: Date;
  spoolRows: NormalizedSpoolWithMasterRow[];
  today: string;
  wishlist: WishlistItemRow[];
}): DashboardActionItem[] {
  return [
    ...buildOverdueLoanActions(params.loans, params.today),
    ...buildLowStockActions(params.stockGroups ?? lowStockRolls(params.spoolRows), params.wishlist, params.purchaseTarget),
    ...buildOnOrderActions(params.wishlist, params.now),
    ...buildBambuTrustActions(params.bambuLiveAttention),
  ];
}
