import { formatLocaleDateTime } from "../../../src-tauri/companion_browser/locale_format.js";
import { filterBySearchTerms } from "../../../src-tauri/companion_browser/search_terms.js";
import { parseDateTime } from "./date_time";
import { formatSpoolReference } from "./display_format";
import type { Locale } from "./i18n_types";
import {
  isLoanDirection,
  normalizeLoanDirection,
  type LoanDirection,
} from "./inventory_domain";
import type { NormalizedLoanDetailsRow } from "./loan_row_normalization";
import type { NumberDisplayLocale } from "./number_display";
import { isLoanCurrentlyActive, isLoanReturned } from "./loan_state";
import { resolveSpoolTareWeight } from "./spool_weight";
import {
  formatGrams as formatWeightGrams,
  type EmptyWeightDisplay,
} from "./weight_display";
export { formatDateTime } from "./date_time";
export { normalizeLoanDirection, type LoanDirection };

export type LoanFilter = "ALL" | "ACTIVE" | "RETURNED";
export type LoanDirectionFilter = "ALL" | LoanDirection;
export type LoanDisplayRow = NormalizedLoanDetailsRow;

export function formatGrams(
  value?: number | null,
  empty: EmptyWeightDisplay = "zero",
  locale: NumberDisplayLocale = "en",
): string {
  return formatWeightGrams(value, empty, locale);
}

function resolveLoanTareWeight(loan: LoanDisplayRow): number {
  return resolveSpoolTareWeight(loan.spool_tare_weight_g, loan.vendor);
}

export function toMeasuredTotalWeight(
  loan: LoanDisplayRow,
  filamentGrams?: number | null,
): number {
  return Math.max(0, filamentGrams ?? 0) + resolveLoanTareWeight(loan);
}

export function toReturnedFilamentWeight(
  loan: LoanDisplayRow,
  measuredTotalGrams: number,
): number {
  return Math.max(0, measuredTotalGrams - resolveLoanTareWeight(loan));
}

function normalizeLoanToken(value?: string | null): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function compactLoanTitle(loan: LoanDisplayRow, unknownLabel: string): string {
  const material = normalizeLoanToken(loan.material);
  const filament = normalizeLoanToken(loan.filament_name);
  const color = normalizeLoanToken(loan.color_name);

  if (color) {
    if (filament) {
      const filamentLower = filament.toLowerCase();
      const colorLower = color.toLowerCase();
      const materialLower = material?.toLowerCase() ?? null;
      if (
        colorLower === filamentLower ||
        colorLower.startsWith(`${filamentLower} `) ||
        colorLower.startsWith(`${filamentLower}·`) ||
        (materialLower != null &&
          (colorLower === materialLower ||
            colorLower.startsWith(`${materialLower} `) ||
            colorLower.startsWith(`${materialLower}·`)))
      ) {
        return color;
      }
      if (filamentLower === materialLower) {
        return color;
      }
      return `${filament} · ${color}`;
    }
    return color;
  }

  if (filament) {
    return filament;
  }

  if (material) {
    return material;
  }

  return unknownLabel;
}

/** Loan times are stored in UTC. Show them in local time with the year, as in the loan list. */
export function formatLoanTimestamp(raw: string | null | undefined, locale: Locale): string {
  const value = (raw ?? "").trim();
  const time = parseDateTime(value);
  return time ? formatLocaleDateTime(time, locale, { dateStyle: "medium", timeStyle: "short" }) : value || "—";
}

export { formatSpoolReference as formatLoanReference };

export function filterLoans(
  loans: LoanDisplayRow[],
  directionFilter: LoanDirectionFilter,
  filter: LoanFilter,
  search: string,
): LoanDisplayRow[] {
  const rows = loans.filter((row) => {
    if (directionFilter !== "ALL" && !isLoanDirection(row.loan.loan_direction, directionFilter)) {
      return false;
    }
    return filter === "ALL" || (filter === "ACTIVE" ? isLoanCurrentlyActive(row) : isLoanReturned(row));
  });
  return filterBySearchTerms(rows, search, (row) => [
    row.loan.borrower_name,
    row.loan.counterparty_name,
    row.loan.counterparty_contact,
    row.material,
    row.filament_name,
    row.color_name,
    row.vendor,
    row.loan.spool_id,
    formatSpoolReference(row.loan.spool_id),
    row.loan.lent_note,
    row.loan.return_note,
  ]);
}
