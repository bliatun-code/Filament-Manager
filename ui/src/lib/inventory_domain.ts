import { LOW_STOCK_GRAMS } from "./inventory_constants";
import {
  isCanonicalSpoolStatus,
  type LoanDirection,
  type LoanStatus,
  type OwnershipType,
  type SpoolStatus,
} from "./shared_contracts.generated";

export type RemovedSpoolStatus = Extract<SpoolStatus, "MISSING" | "DELETED">;
export type ActiveSpoolStatus = Exclude<SpoolStatus, RemovedSpoolStatus>;
export type { LoanDirection, LoanStatus, OwnershipType, SpoolStatus };

const LEGACY_REMOVED_SPOOL_STATUS_TOKENS = new Set(["MISSING", "DELETED"]);

function normalizeDomainToken(value?: string | null): string {
  return (value ?? "").trim().toUpperCase().replace(/[-\s]+/g, "_");
}

export function parseSpoolStatus(raw?: string | null): SpoolStatus | null {
  const status = normalizeDomainToken(raw);
  if (status === "IN_USE" || status === "ASSIGNED") {
    return "ASSIGNED";
  }
  if (status === "LOANED_OUT" || status === "LOANED") {
    return "BORROWED";
  }
  if (isCanonicalSpoolStatus(status)) {
    return status;
  }
  return null;
}

export function normalizeSpoolStatus(raw?: string | null): SpoolStatus {
  const status = parseSpoolStatus(raw);
  if (status) {
    return status;
  }
  return "IN_STOCK";
}

export function isSpoolStatusOnHand(raw?: string | null): boolean {
  const status = parseSpoolStatus(raw);
  return status === "IN_STOCK" || status === "ASSIGNED";
}

export function isSpoolStatusAssigned(raw?: string | null): boolean {
  return parseSpoolStatus(raw) === "ASSIGNED";
}

export function isSpoolStatusLoanable(raw?: string | null): boolean {
  return parseSpoolStatus(raw) === "IN_STOCK";
}

export function isSpoolStatusEmptyOrLost(raw?: string | null): boolean {
  const status = parseSpoolStatus(raw);
  return status === "EMPTY" || status === "LOST";
}

export function isSpoolStatusEmpty(raw?: string | null): boolean {
  return parseSpoolStatus(raw) === "EMPTY";
}

export function isSpoolStatusDeleted(raw?: string | null): boolean {
  return parseSpoolStatus(raw) === "DELETED";
}

export function isSpoolStatusUnavailableForSlot(raw?: string | null): boolean {
  const status = parseSpoolStatus(raw);
  return (
    status === "EMPTY" ||
    status === "LOST" ||
    status === "BORROWED" ||
    status === "MISSING" ||
    status === "DELETED" ||
    LEGACY_REMOVED_SPOOL_STATUS_TOKENS.has(normalizeDomainToken(raw))
  );
}

export function isSpoolStatusRfidMatchable(raw?: string | null): boolean {
  const status = parseSpoolStatus(raw);
  return (
    status !== "LOST" &&
    status !== "BORROWED" &&
    !LEGACY_REMOVED_SPOOL_STATUS_TOKENS.has(normalizeDomainToken(raw))
  );
}

export function isSpoolStatusMetadataMatchable(raw?: string | null): boolean {
  return isSpoolStatusRfidMatchable(raw) && parseSpoolStatus(raw) !== "EMPTY";
}

export type SpoolStockLevelInput = {
  status?: string | null;
  remainingGrams?: number | null;
  currentWeightGrams?: number | null;
  initialWeightGrams?: number | null;
};

export function resolveSpoolStockGrams(input: SpoolStockLevelInput): number | null {
  // A zero nominal capacity supplies no estimate. A zero weight reading does.
  const raw =
    input.remainingGrams ?? input.currentWeightGrams ?? (input.initialWeightGrams || null);
  return raw != null && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

export function isSpoolLowStock(
  input: SpoolStockLevelInput,
  thresholdGrams = LOW_STOCK_GRAMS,
): boolean {
  const remaining = resolveSpoolStockGrams(input);
  return (
    isSpoolStatusOnHand(input.status) &&
    remaining !== null &&
    remaining <= Math.max(0, thresholdGrams)
  );
}

export function isSpoolStockHealthy(
  input: SpoolStockLevelInput,
  thresholdGrams = LOW_STOCK_GRAMS,
): boolean {
  const remaining = resolveSpoolStockGrams(input);
  return (
    isSpoolStatusOnHand(input.status) &&
    remaining !== null &&
    remaining > Math.max(0, thresholdGrams)
  );
}

export function normalizeOwnershipType(raw?: string | null): OwnershipType {
  return normalizeDomainToken(raw) === "BORROWED_IN" ? "BORROWED_IN" : "OWNED";
}

export function isBorrowedInOwnership(raw?: string | null): boolean {
  return normalizeOwnershipType(raw) === "BORROWED_IN";
}

export function normalizeLoanDirection(raw?: string | null): LoanDirection {
  const direction = normalizeDomainToken(raw);
  if (direction === "INBOUND" || direction === "IN_BOUND") {
    return "INBOUND";
  }
  return "OUTBOUND";
}

export function isLoanDirection(
  raw: string | null | undefined,
  expected: LoanDirection,
): boolean {
  return normalizeLoanDirection(raw) === expected;
}

export function isInboundLoanDirection(raw?: string | null): boolean {
  return isLoanDirection(raw, "INBOUND");
}

export function isOutboundLoanDirection(raw?: string | null): boolean {
  return isLoanDirection(raw, "OUTBOUND");
}

export function normalizeLoanStatus(
  raw?: string | null,
  returnedAt?: string | null,
): LoanStatus {
  const status = normalizeDomainToken(raw);
  if (status === "RETURNED" || (returnedAt ?? "").trim().length > 0) {
    return "RETURNED";
  }
  if (status === "LOST" || status === "CANCELLED") {
    return status;
  }
  return "ACTIVE";
}
