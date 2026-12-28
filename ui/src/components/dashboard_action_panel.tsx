import { ContentState } from "./feedback_content";
import { Clock3, Printer, ShoppingBasket, Truck } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";
import { dashboardOverviewStyles } from "../lib/dashboard_overview_styles";
import type {
  DashboardActionItem,
  DashboardLowStockAction,
} from "../lib/dashboard_action_model";
import { formatDateTime } from "../lib/date_time";
import { useI18n } from "../lib/i18n";
import { formatFilamentDisplayTitle as formatInventoryDisplayTitle } from "../lib/display_format";
import { formatLoanExpectedReturnDate } from "../lib/loan_due_state";
import type { WishlistStatus } from "../lib/wishlist_data_source";
import { PageHeaderButton } from "./page_header_button";

type DashboardPriorityAction = Exclude<
  DashboardActionItem,
  DashboardLowStockAction
>;

type DashboardActionPanelProps = {
  items: DashboardPriorityAction[];
  purchaseTarget?: WishlistPurchaseTarget;
  paired?: boolean;
  onOpenBambuLiveSettings?: (printerId: string) => void;
  onOpenLoans?: () => void;
  onOpenPurchases?: (
    status: Extract<WishlistStatus, "WISHLIST" | "ON_ORDER">,
    notice?: "CREATED" | "REUSED",
    target?: WishlistPurchaseTarget,
    reviewedItemId?: string,
  ) => void;
};

function itemTitle(item: DashboardPriorityAction): string {
  if (item.kind === "BAMBU_TRUST") {
    return item.printerName;
  }
  return formatInventoryDisplayTitle(
    item.material,
    item.filamentName,
    item.colorName,
  );
}

const RestockPlanner = lazy(() => import("../pages/restock_planner"));
const kinds = ["OVERDUE_LOAN", "BAMBU_TRUST", "ON_ORDER"] as const;
const icons = { OVERDUE_LOAN: Clock3, BAMBU_TRUST: Printer, ON_ORDER: Truck };
const tones = {
  OVERDUE_LOAN: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
  BAMBU_TRUST: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  ON_ORDER: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
};
type Filter = DashboardPriorityAction["kind"] | "ALL" | "PLAN";

export function DashboardActionPanel({
  items,
  purchaseTarget,
  paired = false,
  onOpenBambuLiveSettings,
  onOpenLoans,
  onOpenPurchases,
}: DashboardActionPanelProps) {
  const { locale, t } = useI18n();

  const [filter, setFilter] = useState<Filter>("ALL");
  const [expanded, setExpanded] = useState(false);
  // The parent keys this panel by library identity and pairing, so polling
  // the same target never restarts an open plan.
  const [target] = useState(() => purchaseTarget && (purchaseTarget.mode !== "CLIENT" || paired)
    ? { ...purchaseTarget, client_auth_paired: paired } : null);
  if (!items.length && !target) {
    return null;
  }

  const ageLabel = (item: DashboardPriorityAction): string => {
    if (item.age.basis === "EXPECTED_RETURN_AT") {
      return `${t("loans.expectedReturn", "Expected return")}: ${formatLoanExpectedReturnDate(
        item.age.value,
        locale,
      )} · ${t("loans.overdue", "Overdue")} ${item.age.elapsedDays} ${t(
        "common.daysShort",
        "d",
      )}`;
    }
    if (item.age.basis === "UPDATED_AT") {
      return `${t("inventory.lastUpdated", "Last updated")}: ${formatDateTime(
        item.age.value,
        locale,
      )} · ${t("common.daysAgo", "{count} days ago", {
        count: item.age.elapsedDays,
      })}`;
    }
    if (item.age.basis === "CREATED_AT") {
      return `${t("dashboard.actionCreatedAt", "Created")}: ${formatDateTime(
        item.age.value,
        locale,
      )} · ${t("common.daysAgo", "{count} days ago", {
        count: item.age.elapsedDays,
      })}`;
    }
    return t(
      "dashboard.actionSnapshotAgeUnknown",
      "Start time unknown · detected in this snapshot",
    );
  };

  const reason = (item: DashboardPriorityAction): string => {
    if (item.kind === "OVERDUE_LOAN") {
      return t(
        "dashboard.actionOverdueReason",
        "The active loan to {name} is past its expected return date.",
        { name: item.borrowerName },
      );
    }
    if (item.kind === "ON_ORDER") {
      return t(
        "dashboard.actionOnOrderReason",
        "{count, plural, one {# spool is} other {# spools are}} on order and ready to receive from Purchases.",
        { count: item.quantity },
      );
    }
    return t(
      "dashboard.bambuLiveAttentionBody",
      "{name} is no longer Live until you review and trust the printer identity.",
      { name: item.printerName },
    );
  };

  const labels = {
    OVERDUE_LOAN: t("loans.overdue", "Overdue"),
    BAMBU_TRUST: t("nav.printers", "Printers"),
    ON_ORDER: t("wishlist.statusOnOrder", "On order"),
  };
  const groups = kinds.map(kind => ({ kind, rows: items.filter(item => item.kind === kind) }))
    .filter(group => group.rows.length);
  const selected = groups.find(group => group.kind === filter);
  const planning = filter === "PLAN";
  // Reserve a place for each kind, retaining priority within each group.
  const rows = selected?.rows ?? [...groups.map(group => group.rows[0]), ...groups.flatMap(group => group.rows.slice(1))];
  const control = (value: Filter) => ({
    type: "button" as const,
    "aria-pressed": (planning ? "PLAN" : selected?.kind ?? "ALL") === value,
    className: (value === "PLAN" ? "sm:ml-auto " : "") +
      "app-control-focus app-soft-control inline-flex min-h-9 items-center gap-2 rounded-full border px-3 text-xs font-semibold aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]",
    onClick: () => {
      setExpanded(false);
      setFilter(value === filter ? "ALL" : value);
    },
  });

  return (
    <section
      aria-labelledby="dashboard-action-required-title"
      className="mt-4 surface-card px-4 py-3"
      data-testid="dashboard-action-required"
    >
      <div role="group" aria-labelledby="dashboard-action-required-title" className="flex flex-wrap items-center gap-2">
        <h2 className="section-eyebrow mr-2" id="dashboard-action-required-title">
          {t("dashboard.followUpTitle", "Follow up")}
        </h2>
        {items.length > 0 && <button {...control("ALL")}>{t("common.all", "All")} {items.length}</button>}
        {groups.map(({ kind, rows }) => {
          const Icon = icons[kind];
          return (
            <button key={kind} {...control(kind)}>
              <Icon size={15} aria-hidden="true" />{labels[kind]}
              <span className="tabular-nums">{rows.length}</span>
            </button>
          );
        })}
        {target && <button {...control("PLAN")}>
          <ShoppingBasket size={16} aria-hidden="true" />{t("statistics.restockPlanner", "Restock planner")}
        </button>}
      </div>
      {planning ? (
        <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
          <RestockPlanner target={target} pending={false} preferShortages />
        </Suspense>
      ) : rows.length > 0 && (
        <>
          <ul className="mt-3 divide-y divide-slate-200/90 border-t border-slate-200/90 dark:divide-slate-700/80 dark:border-slate-700/80">
            {rows.slice(0, expanded ? rows.length : 3).map((item) => {
              const Icon = icons[item.kind];
              return (
                <li key={item.id}>
                  <article
                    className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center"
                    data-action-kind={item.kind}
                  >
                    <span className={`hidden shrink-0 rounded-xl p-2.5 sm:block ${tones[item.kind]}`}>
                      <Icon size={19} aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <h3 className={`text-sm font-semibold ${dashboardOverviewStyles.primary}`}>
                        {itemTitle(item)}
                      </h3>
                      <p className="mt-1 text-sm leading-5 text-slate-700 dark:text-slate-200">
                        {reason(item)}
                      </p>
                      <p className={`mt-1 text-xs ${dashboardOverviewStyles.subtle}`}>
                        {ageLabel(item)}
                      </p>
                    </div>
                    <div className="shrink-0">
                      {item.kind === "OVERDUE_LOAN" ? (
                        <PageHeaderButton
                          onClick={() => onOpenLoans?.()}
                          responsive={false}
                          variant="soft"
                        >
                          {t("nav.loans", "Loans")}
                        </PageHeaderButton>
                      ) : item.kind === "ON_ORDER" ? (
                        <PageHeaderButton
                          onClick={() => onOpenPurchases?.("ON_ORDER", undefined, purchaseTarget, item.itemId)}
                          responsive={false}
                          variant="soft"
                        >
                          {t("inventory.wishlistOrders", "Wishlist & orders")}
                        </PageHeaderButton>
                      ) : (
                        <PageHeaderButton
                          onClick={() =>
                            onOpenBambuLiveSettings?.(item.printerId)
                          }
                          responsive={false}
                          variant="soft"
                        >
                          {t(
                            "dashboard.openBambuLiveSettings",
                            "Open Live settings",
                          )}
                        </PageHeaderButton>
                      )}
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
          {rows.length > 3 && <button type="button" className="app-control-focus rounded-lg px-3 py-2 text-sm font-semibold"
            aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
            {expanded ? t("common.hide", "Hide") : t("inventory.showMoreHistory", "Show more")}
          </button>}
        </>
      )}
    </section>
  );
}
