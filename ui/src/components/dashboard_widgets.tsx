import { useState } from "react";
import { useI18n } from "../lib/i18n";
import type { DashboardUsageMonth } from "../lib/dashboard_model";
import { formatGrams } from "../lib/weight_display";
export { ActivityTimeline, type ActivityItem } from "./dashboard_activity_timeline";

type StatCardProps = {
  title: string;
  value: string;
  subtitle?: string;
  trend?: string;
  accent?: "emerald" | "sky" | "amber" | "rose";
  onClick?: () => void;
  opensDialog?: boolean;
  actionLabel?: string;
};

const accentMap: Record<NonNullable<StatCardProps["accent"]>, string> = {
  emerald: "border-l-emerald-500 dark:border-l-emerald-300",
  sky: "border-l-sky-500 dark:border-l-sky-300",
  amber: "border-l-amber-500 dark:border-l-amber-300",
  rose: "border-l-rose-500 dark:border-l-rose-300",
};

const accentSurfaceMap: Record<NonNullable<StatCardProps["accent"]>, string> = {
  emerald: "from-emerald-500/7 to-emerald-500/0 dark:from-emerald-300/10",
  sky: "from-sky-500/7 to-sky-500/0 dark:from-sky-300/10",
  amber: "from-amber-500/8 to-amber-500/0 dark:from-amber-300/10",
  rose: "from-rose-500/7 to-rose-500/0 dark:from-rose-300/10",
};

const accentDotMap: Record<NonNullable<StatCardProps["accent"]>, string> = {
  emerald: "bg-emerald-500 shadow-emerald-500/25 dark:bg-emerald-300",
  sky: "bg-sky-500 shadow-sky-500/25 dark:bg-sky-300",
  amber: "bg-amber-500 shadow-amber-500/25 dark:bg-amber-300",
  rose: "bg-rose-500 shadow-rose-500/25 dark:bg-rose-300",
};

export function StatCard({
  title,
  value,
  subtitle,
  trend,
  accent = "sky",
  onClick,
  opensDialog = false,
  actionLabel,
}: StatCardProps) {
  const className = `surface-card relative w-full overflow-hidden border-l-4 text-left ${accentMap[accent]} ${
    onClick
      ? "cursor-pointer outline-none transition hover:-translate-y-0.5 hover:border-slate-400/45 focus-visible:border-sky-300 focus-visible:ring-2 focus-visible:ring-sky-100 dark:hover:border-slate-500 dark:focus-visible:border-sky-400/60 dark:focus-visible:ring-sky-500/20"
      : ""
  }`;
  const content = (
    <>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 block h-20 bg-gradient-to-b ${accentSurfaceMap[accent]}`}
      />
      <span className="relative flex items-center justify-between gap-3">
        <span className="section-eyebrow">{title}</span>
        <span
          aria-hidden="true"
          className={`h-2.5 w-2.5 shrink-0 rounded-full shadow-[0_0_0_5px] ${accentDotMap[accent]}`}
        />
      </span>
      <span className="relative mt-3 block text-[1.7rem] font-semibold leading-none text-slate-950 dark:text-slate-50">
        {value}
      </span>
      <span className="mt-2 flex items-end justify-between gap-3 text-sm text-slate-600 dark:text-slate-300">
        <span className="min-w-0 leading-5">{subtitle}</span>
        {trend ? (
          <span className="shrink-0 text-right font-medium leading-5 text-slate-800 dark:text-slate-200">{trend}</span>
        ) : null}
      </span>
      {onClick && actionLabel ? (
        <span className="relative mt-2 inline-flex items-center gap-1 text-xs font-semibold text-sky-700 dark:text-sky-300">
          {actionLabel}
          <span aria-hidden="true">→</span>
        </span>
      ) : null}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        aria-haspopup={opensDialog ? "dialog" : undefined}
        className={className}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }

  return <div className={className}>{content}</div>;
}

type LowStockItem = {
  id: string;
  name: string;
  color: string;
  remaining: string;
};

type LowStockListProps = {
  items: LowStockItem[];
  onClick?: () => void;
};

export function LowStockList({ items, onClick }: LowStockListProps) {
  const { t } = useI18n();
  return (
    <div
      className={`surface-card ${
        onClick ? "cursor-pointer transition hover:-translate-y-0.5 hover:border-slate-400/45 dark:hover:border-slate-500" : ""
      }`}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      <div className="section-eyebrow">
        {t("dashboard.lowStock", "Low Stock")}
      </div>
      <div className="mt-4 space-y-3">
        {items.map((item) => (
          <div key={item.id} className="flex items-center justify-between">
            <div>
              <div className="text-sm font-semibold text-slate-950 dark:text-slate-50">{item.name}</div>
              <div className="text-xs text-slate-600 dark:text-slate-300">{item.color}</div>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/12 dark:text-rose-200">
              {item.remaining}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

type UsageChartProps = {
  title: string;
  value: string;
  period: string;
  caption: string;
  months: DashboardUsageMonth[];
  unavailableMessage?: string | null;
  onClick?: () => void;
};

function usageMonthDate(month: string): Date | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) {
    return null;
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
}

function formatUsageMonth(
  month: string,
  locale: string,
  monthStyle: "long" | "short" | "narrow",
  includeYear = false,
): string {
  const date = usageMonthDate(month);
  if (!date) {
    return month;
  }
  return new Intl.DateTimeFormat(locale, {
    month: monthStyle,
    timeZone: "UTC",
    year: includeYear ? "numeric" : undefined,
  }).format(date);
}

export function UsageChart({
  title,
  value,
  period,
  caption,
  months,
  unavailableMessage,
  onClick,
}: UsageChartProps) {
  const { locale, t } = useI18n();
  const maxUsage = Math.max(0, ...months.map((item) => item.usedGrams));
  const isUnavailable = Boolean(unavailableMessage);
  const isEmptyTrend = !isUnavailable && maxUsage === 0;
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const current = months.find(item => item.month === selected) ?? months.at(-1);
  const reading = months.find(item => item.month === hovered) ?? current;
  const header = (
    <>
      <span className="min-w-0 text-left">
        <span className="section-eyebrow block">{title}</span>
        <span className="mt-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
          {period}
        </span>
      </span>
      <span className="shrink-0 text-right text-lg font-semibold leading-none text-slate-950 dark:text-slate-50">
        {value}
      </span>
    </>
  );

  return (
    <div className="surface-card isolate transform-gpu">
      {onClick ? (
        <button
          type="button"
          className="relative z-10 flex min-h-7 w-full items-center justify-between gap-4 rounded-lg text-left outline-none transition hover:opacity-80 focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:ring-offset-4 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900"
          onClick={onClick}
        >
          {header}
        </button>
      ) : (
        <div className="relative z-10 flex min-h-7 items-center justify-between gap-4">
          {header}
        </div>
      )}
      <div className="surface-subtle relative mt-4 min-h-40 p-3">
        {!isUnavailable && !isEmptyTrend && reading && (
          <>
            <div aria-hidden="true" className="mb-3 flex flex-wrap items-baseline gap-x-3 text-sm tabular-nums">
              <span className="font-medium capitalize">{formatUsageMonth(reading.month, locale, "long", true)}</span>
              <strong className="text-[var(--app-theme-accent)]">{formatGrams(reading.usedGrams, "zero", locale)}</strong>
            </div>
            <div className="flex gap-2">
              <div aria-hidden="true" className="flex h-28 shrink-0 flex-col justify-between text-right text-[10px] leading-none tabular-nums text-slate-600 dark:text-slate-300">
                {[maxUsage, maxUsage / 2, 0].map((grams, index) => (
                  <span key={index}>{formatGrams(grams, "zero", locale)}</span>
                ))}
              </div>
              <div
                aria-label={`${title}, ${period}`}
                className="relative grid min-w-0 flex-1 grid-cols-12"
                role="list"
                onPointerLeave={() => setHovered(null)}
              >
                <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 flex h-28 flex-col justify-between">
                  {[0, 1, 2].map(line => <span key={line} className="border-t border-slate-300 dark:border-slate-700" />)}
                </div>
                {months.map(item => {
                  const active = item === reading;
                  const label = `${formatUsageMonth(item.month, locale, "long", true)}: ${formatGrams(item.usedGrams, "zero", locale)}`;
                  return (
                    <div
                      key={item.month}
                      aria-label={label}
                      className="app-control-focus relative min-w-0 cursor-pointer rounded outline-none"
                      role="listitem"
                      tabIndex={item === current ? 0 : -1}
                      onPointerEnter={event => { if (event.pointerType === "mouse") setHovered(item.month); }}
                      onClick={event => event.currentTarget.focus()}
                      onFocus={() => { setSelected(item.month); setHovered(null); }}
                      onKeyDown={event => {
                        const node = event.currentTarget;
                        const target = event.key === "ArrowRight" ? node.nextElementSibling
                          : event.key === "ArrowLeft" ? node.previousElementSibling
                          : event.key === "Home" ? node.parentElement?.querySelector('[role="listitem"]')
                          : event.key === "End" ? node.parentElement?.lastElementChild : null;
                        if (target instanceof HTMLElement && target.role === "listitem") {
                          event.preventDefault();
                          target.focus();
                        }
                      }}
                    >
                      <div aria-hidden="true" className="flex h-28 items-end justify-center">
                        {item.usedGrams > 0 && (
                          <span
                            className={`w-2/3 max-w-12 rounded-t bg-[var(--app-theme-accent)] motion-safe:transition-opacity ${active ? "opacity-100" : "opacity-70"}`}
                            style={{ height: `${(item.usedGrams / maxUsage) * 100}%`, minHeight: "1px" }}
                          />
                        )}
                      </div>
                      <div aria-hidden="true" className={`mt-1 truncate text-center text-[11px] ${active ? "font-bold underline underline-offset-2" : "text-slate-600 dark:text-slate-300"}`}>
                        <span className="sm:hidden">{formatUsageMonth(item.month, locale, "narrow")}</span>
                        <span className="hidden sm:inline">{formatUsageMonth(item.month, locale, "short")}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
        {isUnavailable || isEmptyTrend ? (
          <div className="flex min-h-32 items-center justify-center text-center">
            <div className="rounded-full border border-slate-300/80 bg-white/82 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm shadow-slate-300/20 backdrop-blur dark:border-slate-600/80 dark:bg-slate-950/72 dark:text-slate-200 dark:shadow-none">
              {unavailableMessage ?? t("dashboard.noUsageTrendYet", "No usage trend yet")}
            </div>
          </div>
        ) : null}
      </div>
      <div className="mt-3 text-xs text-slate-600 dark:text-slate-300">{caption}</div>
    </div>
  );
}
