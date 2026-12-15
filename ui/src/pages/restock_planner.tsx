import { createDashboardLowStockPurchaseCoordinator } from "../lib/dashboard_low_stock_purchase";
import { formatDisplayInteger } from "../lib/number_display";
import type { DashboardPurchaseResult } from "../lib/tauri_wishlist_client";
import { ChevronDown, Heart, Plus, RefreshCw, ShoppingBasket, Truck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ContentState } from "../components/feedback_content";
import { InventorySwatchChip } from "../components/inventory_swatch_chip";
import { useI18n } from "../lib/i18n";
import { formatInventoryDisplayTitle } from "../lib/inventory_list_model";
import { formatForecastCoverage } from "../lib/statistics_forecast_model";
import { formatStatisticsPeriodRange } from "../lib/statistics_period_model";
import { readRestockPlan } from "../lib/restock_plan";
import type { LibrarySyncPageStatus } from "../lib/tauri_library_sync_client";
import { formatGrams } from "../lib/weight_display";

type Plan = Awaited<ReturnType<typeof readRestockPlan>>;

const coordinator = createDashboardLowStockPurchaseCoordinator();

export default function RestockPlanner({ target, pending, preferShortages = false }: {
  preferShortages?: boolean;
  target: LibrarySyncPageStatus | null;
  pending: boolean;
}) {
  const { t, locale } = useI18n();
  const [result, setResult] = useState<Plan>();
  const [attempt, setAttempt] = useState(0);
  const [shortOnly, setShortOnly] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const writing = useRef(false);
  const [outcomes, setOutcomes] = useState<Record<string, DashboardPurchaseResult | "unconfirmed">>({});
  async function add(item: NonNullable<Plan>["items"][number]) {
    const reviewed = result?.purchaseTarget;
    if (!reviewed || !item.candidate || item.purchase || writing.current || outcomes[item.key]) return;
    writing.current = true;
    setSaving(item.key);
    try {
      const saved = await coordinator.enqueue(item.candidate, reviewed);
      if (!await coordinator.isTargetCurrent(reviewed)) {
        setResult(null);
        return;
      }
      setOutcomes(old => ({ ...old, [item.key]: saved }));
    } catch {
      setOutcomes(old => ({ ...old, [item.key]: "unconfirmed" }));
    } finally {
      writing.current = false;
      setSaving(null);
    }
  }
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    void readRestockPlan(target, controller.signal).catch(() => null).then(plan => {
      if (controller.signal.aborted) return;
      setShortOnly(preferShortages && !!plan?.items.some(item => (item.shortage ?? 0) > 0));
      setResult(plan);
    });
    return () => controller.abort();
  }, [target, attempt, preferShortages]);

  if (pending || (target && result === undefined)) {
    return <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>;
  }
  const refresh = target && (
    <button type="button" className="app-soft-control app-control-focus inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm"
      disabled={!!saving} onClick={() => { setOutcomes({}); setResult(undefined); setAttempt(value => value + 1); setShortOnly(false); }}>
      <RefreshCw size={15} aria-hidden="true" />{t("common.refresh", "Refresh")}
    </button>
  );
  if (!target || !result) return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
      <span role="status">{t("errors.requestFailed", "The request could not be completed.")}</span>{refresh}
    </div>
  );
  const grams = (value: number | null) => formatGrams(value, "dash", locale);
  const shortage = t("statistics.restockShortfall", "Estimated shortage · next 30 days");
  const stock = t("statistics.forecastOwnedStock", "Owned stock included");
  const basis = t("statistics.forecastUsageBasis", "Recorded use · 30 days");
  const coverage = t("statistics.forecastCoverage", "Estimated coverage");
  const short = result.items.filter(item => item.shortage !== null && item.shortage > 0);
  const wishlist = t("wishlist.statusWishlist", "Wishlist");
  const onOrder = t("wishlist.statusOnOrder", "On order");
  const addLabel = t("statistics.restockAdd", "Add to wishlist");
  const rows = shortOnly ? short : result.items;

  return (
    <section className={preferShortages
      ? "restock-plan mt-3 border-t border-[var(--app-theme-subtle-border)] pt-4"
      : "restock-plan surface-card mt-4 p-4 sm:p-5"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <ShoppingBasket size={19} aria-hidden="true" />{t("statistics.restockPlanner", "Restock planner")}
          </h3>
          <p className="mt-1 text-xs text-[var(--app-theme-control-placeholder)]">{basis} · {formatStatisticsPeriodRange(result.range, locale)}</p>
        </div>
        {refresh}
      </div>
      {!result.purchaseTarget && <p role="status" className="mt-3 text-sm">
        {wishlist} · {onOrder} — {t("errors.unavailable", "The service is temporarily unavailable.")}
      </p>}
      {!rows.length ? (
        <ContentState kind="empty">{t("statistics.forecastNeedsUsage", "Record owned filament use before a depletion date can be estimated.")}</ContentState>
      ) : (
        <>
          <button type="button" aria-pressed={shortOnly} disabled={!short.length}
            onClick={() => { setShortOnly(!shortOnly); setExpanded(false); }}
            className="app-control-focus mt-4 flex min-h-11 flex-wrap items-center gap-2 rounded-lg border border-[var(--app-theme-subtle-border)] px-3 py-2 text-left text-sm enabled:hover:border-[var(--app-theme-accent)] aria-pressed:bg-[var(--app-theme-subtle-background)]">
            {shortage}
            <strong className="rounded-md bg-[var(--app-theme-subtle-background)] px-2 py-0.5 tabular-nums">{short.length}</strong>
          </button>
          <ul className="mt-2 divide-y divide-[var(--app-theme-subtle-border)]">
            {(expanded ? rows : rows.slice(0, 6)).map(item => {
              const { product, used, days } = item;
              const title = formatInventoryDisplayTitle(product.material, product.filament_name, product.color_name);
              const urgent = item.shortage !== null && item.shortage > 0;
              const outcome = outcomes[item.key];
              const ordered = item.purchase?.ordered;
              const wished = item.purchase?.wished;
              const action = item.purchase || (urgent && item.candidate);
              return (
                <li key={item.key} className="grid items-center gap-x-4 lg:grid-cols-[minmax(0,1fr)_12rem]">
                  <details className="group">
                    <summary className="app-control-focus grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-4 text-sm hover:bg-slate-500/5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] [&::-webkit-details-marker]:hidden">
                      <span className="flex min-w-0 items-center gap-3">
                        <InventorySwatchChip className="size-8 shrink-0 rounded-lg" swatchColor={product.hex_color} />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <strong className="block">{title}</strong>
                          <span className="text-xs text-[var(--app-theme-control-placeholder)]">{product.vendor}</span>
                        </span>
                      </span>
                      <span className="col-span-2 row-start-2 md:col-span-1 md:row-start-auto">
                        <span className="flex flex-wrap items-center justify-between gap-1 tabular-nums">
                          <span className="text-xs">{grams(item.grams)} / {grams(used)}</span>
                          <strong className={urgent ? "text-[var(--app-status-warning)]" : ""}>
                            {days == null ? t("common.unknown", "Unknown") : formatForecastCoverage(days, locale)}
                          </strong>
                        </span>
                        {days !== null && <span className="mt-2 block h-2 rounded-full bg-[var(--app-theme-remaining-track)]" aria-hidden="true">
                          <span className={`block h-full rounded-full ${urgent ? "bg-[var(--app-status-warning)]" : "bg-[var(--app-theme-accent)]"}`}
                            style={{width: `${Math.min(100, days / 30 * 100)}%`}} />
                        </span>}
                      </span>
                      <span className="flex items-center justify-end gap-2 md:min-w-24">
                        {urgent && <strong className="text-[var(--app-status-warning)]"><span className="sr-only">{shortage} </span>+{grams(item.shortage)}</strong>}
                        <ChevronDown className="group-open:rotate-180" size={16} aria-hidden="true" />
                      </span>
                    </summary>
                    <dl className="mb-3 grid gap-3 rounded-lg bg-[var(--app-theme-subtle-background)] p-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                      {[[stock, grams(item.grams)], [basis, grams(used)], [coverage, days === null ? "—" : formatForecastCoverage(days, locale)], [shortage, grams(item.shortage)]].map(([label, value]) => (
                        <div key={label}><dt>{label}</dt><dd className="mt-1 text-sm font-semibold">{value}</dd></div>
                      ))}
                    </dl>
                  </details>
                  {action && <div className="mb-3 flex flex-wrap items-center justify-end gap-2 px-2 text-sm lg:mb-0 lg:py-3" role="status">
                    {outcome === "unconfirmed" ? (
                      <span className="text-xs text-[var(--app-status-warning)]">
                        {t("statistics.restockUnconfirmed", "Save unconfirmed. Check the wishlist before trying again.")}
                      </span>
                    ) : item.purchase || outcome ? (
                      <>
                        {(ordered || outcome?.status === "ON_ORDER") && (
                          <span className="inline-flex items-center gap-2 rounded-lg bg-[var(--app-theme-subtle-background)] px-3 py-2">
                            <Truck size={16} aria-hidden="true" />{onOrder}{ordered ? ` × ${formatDisplayInteger(ordered, locale)}` : ""}
                          </span>
                        )}
                        {(wished || outcome?.status === "WISHLIST") && (
                          <span className="inline-flex items-center gap-2 rounded-lg bg-[var(--app-theme-subtle-background)] px-3 py-2">
                            <Heart size={16} aria-hidden="true" />{wishlist}{wished || outcome?.kind === "CREATED" ? ` × ${formatDisplayInteger(wished || 1, locale)}` : ""}
                          </span>
                        )}
                      </>
                    ) : (
                      <button type="button" className="app-soft-control app-control-focus inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 py-2 text-left font-medium disabled:opacity-60"
                        disabled={!!saving} aria-busy={saving === item.key} aria-label={`${addLabel} · ${product.vendor} · ${title}`}
                        onClick={() => void add(item)}>
                        <Plus size={16} className="shrink-0" aria-hidden="true" />
                        {saving === item.key ? t("common.loading", "Loading...") : addLabel}
                      </button>
                    )}
                  </div>}
                </li>
              );
            })}
          </ul>
          {rows.length > 6 && <button type="button" aria-expanded={expanded} className="app-control-focus min-h-10 text-sm font-semibold text-[var(--app-theme-accent)]" onClick={() => setExpanded(!expanded)}>
            {expanded ? t("common.hide", "Hide") : t("inventory.showMoreHistory", "Show more")}
          </button>}
        </>
      )}
      <p className="mt-3 text-xs leading-5 text-[var(--app-theme-control-placeholder)]">
        {t("statistics.forecastAssumptions", "Assumption: daily use stays equal to the last 30-day average. Borrowed-in, empty, lost and removed spools are excluded. This forecast is informational and never creates orders automatically.")}
      </p>
    </section>
  );
}
