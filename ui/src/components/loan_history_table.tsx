import { useState } from "react";
import { ArrowDownLeft, ArrowUpRight, CalendarClock, CheckCircle2, CircleAlert, Ellipsis, RotateCcw } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { compactLoanTitle, formatLoanReference, formatGrams, formatLoanTimestamp } from "../lib/loan_display";
import { isInboundLoan, isLoanCurrentlyActive } from "../lib/loan_state";
import { formatLoanExpectedReturnDate, loanDueState, localCalendarDate } from "../lib/loan_due_state";
import type { NormalizedLoanDetailsRow } from "../lib/loan_data_source";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { LoanHistoryCard } from "./loan_history_card";
import { neutralChipClass } from "../lib/chip_styles";
import { AppModal } from "./app_modal";
import { ModalHeader } from "./modal_chrome";

export function LoanHistoryTable({ loans, busy, onReturn, onOpenSpool }: {
  loans: NormalizedLoanDetailsRow[];
  busy: boolean;
  onReturn: (loan: NormalizedLoanDetailsRow) => void;
  onOpenSpool?: (spoolId: string) => void;
}) {
  const { t, locale } = useI18n();
  const today = localCalendarDate();
  const [historyId, setHistoryId] = useState<string | null>(null);
  const selected = loans.find(row => row.loan.id === historyId);
  const closeHistory = () => setHistoryId(null);
  const historyLabel = t("loans.history", "Loan history");
  return <>
    <div className="inventory-loan-table-wrap">
      <table className="inventory-loan-table">
        <caption className="sr-only">{historyLabel}</caption>
        <thead><tr>
          <th scope="col">{t("inventory.title", "Spools")}</th>
          <th scope="col">{t("loans.person", "Person")}</th>
          <th scope="col">{t("loans.lent", "Lent")}</th>
          <th scope="col">{t("loans.out", "Out")}</th>
          <th scope="col">{t("inventory.status", "Status")}</th>
          <th scope="col"><span className="sr-only">{t("common.actions", "Actions")}</span></th>
        </tr></thead>
        <tbody>{loans.map(loan => {
          const row = loan.loan;
          const title = compactLoanTitle(loan, t("common.unknown", "Unknown"));
          const inbound = isInboundLoan(loan);
          const active = isLoanCurrentlyActive(loan);
          const due = loanDueState(loan, today);
          const Direction = inbound ? ArrowDownLeft : ArrowUpRight;
          const urgent = due === "OVERDUE" || due === "DUE_TODAY";
          const StatusIcon = !active ? CheckCircle2 : due === "OVERDUE" ? CircleAlert : CalendarClock;
          const status = due === "OVERDUE" ? t("loans.overdue", "Overdue")
            : due === "DUE_TODAY" ? t("loans.dueToday", "Due today")
            : active ? t("common.active", "Active")
            : inbound ? t("loans.handedBack", "Handed back") : t("loans.returned", "Returned");
          const action = inbound ? t("loans.handBackAction", "Hand back") : t("loans.returnAction", "Return");
          const reference = formatLoanReference(row.spool_id);
          return <tr key={row.id}>
            <td><div className="inventory-loan-title">
              <InventorySwatchChip className="loan-swatch" swatchColor={loan.hex_color}/>
              <div><strong>{title}</strong>
                <span className="inventory-loan-secondary">{loan.vendor} · {loan.material} · {reference}</span>
              </div>
            </div></td>
            <td><strong>{row.counterparty_name ?? row.borrower_name}</strong>
              <span className="inventory-loan-secondary"><Direction size={14} aria-hidden="true" />
                {inbound ? t("loans.directionInbound", "Borrowed in") : t("loans.directionOutbound", "Loaned out")}
              </span>
            </td>
            <td><time dateTime={row.lent_at}>{formatLoanTimestamp(row.lent_at, locale)}</time>
              {active && row.expected_return_at ? <span className="inventory-loan-secondary">
                {t("loans.expectedReturn", "Expected return")}: {formatLoanExpectedReturnDate(row.expected_return_at, locale)}
              </span> : null}
              {!active && row.returned_at ? <span className="inventory-loan-secondary">
                {status}: {formatLoanTimestamp(row.returned_at, locale)}
              </span> : null}
            </td>
            <td className="whitespace-nowrap font-semibold tabular-nums">{formatGrams(row.grams_out, "zero", locale)}</td>
            <td><span className="loan-state" data-state={active ? due : "RETURNED"}>
              <StatusIcon size={15} aria-hidden="true" />
              {urgent && <span className="sr-only">{t("common.active", "Active")} · </span>}{status}
            </span></td>
            <td><div className="loan-row-actions">
              {active ? <button type="button" className="loan-return-action app-control-focus"
                aria-label={`${action} · ${title} · ${reference}`} disabled={busy} onClick={() => onReturn(loan)}>
                <RotateCcw size={14} aria-hidden="true" />{action}
              </button> : null}
              <button type="button" className="inventory-loan-details app-control-focus" aria-haspopup="dialog"
                title={historyLabel} aria-label={`${historyLabel} · ${title} · ${reference}`} onClick={() => setHistoryId(row.id)}>
                <Ellipsis size={18} aria-hidden="true" />
              </button>
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {selected && (
      <AppModal closeOnBackdrop onBackdropClose={closeHistory}
        panelClassName="app-modal-panel max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-2xl border">
        <ModalHeader title={historyLabel} closeLabel={t("common.close", "Close")} onClose={closeHistory} />
        <div className="inventory-loan-details-content">
          <LoanHistoryCard loan={selected} busy={busy} onReturn={loan => { closeHistory(); onReturn(loan); }} />
          {[selected.loan.lent_note, selected.loan.counterparty_note, selected.loan.return_note].filter(Boolean).map((note,i) =>
            <p key={i} className="mt-3 whitespace-pre-wrap text-sm">{note}</p>)}
          {onOpenSpool && <button type="button" className={neutralChipClass(false,"mt-3 px-3 py-2 text-xs")}
            onClick={() => { closeHistory(); onOpenSpool(selected.loan.spool_id); }}>
            {t("inventory.openCreatedRoll", "Open roll")}
          </button>}
        </div>
      </AppModal>
    )}
  </>;
}
