import { Building2, ChevronDown, Layers, Palette } from "lucide-react";
import { useMemo, useState } from "react";
import { FeedbackBanner } from "../components/feedback_banner";
import { ContentState } from "../components/feedback_content";
import { swatchCssBackground } from "../lib/color_utils";
import { formatDisplayPercent, type NumberDisplayLocale } from "../lib/number_display";
import type { TranslateFn } from "../lib/statistics_model";
import { formatStatisticsPeriodRange } from "../lib/statistics_period_model";
import type { StatisticsPeriodReport } from "../lib/tauri_client";
import { formatGrams } from "../lib/weight_display";
import type { Comparison } from "./period_comparison_chart";
import { groupPeriodUsage, type UsageDimension } from "./statistics_analysis_model";

const previewSize = 6;

export function UsageBreakdown({ report, previous, dimension, onChange, periodLabel, loading, unavailableMessage, locale, t }: {
  report: StatisticsPeriodReport | null;
  previous?: Comparison;
  dimension: UsageDimension;
  onChange: (key: UsageDimension) => void;
  periodLabel: string;
  loading: boolean;
  unavailableMessage: string;
  locale: NumberDisplayLocale;
  t: TranslateFn;
}) {
  const [expanded, setExpanded] = useState(false);
  const groups = useMemo(() => groupPeriodUsage(report?.filament_consumption ?? [], dimension,
    previous?.report.filament_consumption), [report, dimension, previous]);
  const total = groups.reduce((sum, group) => sum + group.usedGrams, 0);
  const dimensions = [
    ["material", Layers, t("inventory.materialGroup", "Material")],
    ["color_name", Palette, t("wishlist.colorName", "Color name")],
    ["vendor", Building2, t("inventory.vendorGroup", "Vendor")],
  ] as const;
  const heading = t("statistics.materialsUsed", "Materials used");
  const weight = (value: number) => formatGrams(value, "zero", locale);
  const previousLabel = previous && formatStatisticsPeriodRange(previous.range, locale);
  return (
    <section className="usage-breakdown mt-6 border-t border-slate-200/80 pt-5 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold">{heading}</h3>
        {groups.length > 0 && (
          <div role="group" aria-label={heading} className="grid w-full grid-cols-3 gap-1 rounded-xl sm:flex sm:w-auto bg-[var(--app-theme-subtle-background)] p-1">
            {dimensions.map(([key, Icon, label]) => (
              <button key={key} type="button" aria-pressed={dimension === key}
                onClick={() => { setExpanded(false); onChange(key); }}
                className="app-control-focus inline-flex min-h-10 flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-xs [overflow-wrap:anywhere] sm:flex-row sm:gap-2 sm:px-3 sm:text-sm font-medium hover:bg-slate-500/10 aria-pressed:bg-[var(--app-theme-primary-action-background)] aria-pressed:text-[var(--app-theme-primary-action-text)]">
                <Icon size={16} aria-hidden="true" />{label}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">
        {previousLabel ? <span className="flex flex-wrap gap-x-2"><span>{previousLabel} →</span><span>{periodLabel}</span></span> :
          dimension === "material" ? t("statistics.materialBreakdownHint", "Recorded use by material in the selected period. Bar segments keep the recorded filament colors.") : periodLabel}
      </p>
      {loading ? (
        <ContentState kind="loading" className="mt-4">{t("common.loading", "Loading...")}</ContentState>
      ) : !report ? (
        <FeedbackBanner tone="warning" className="mt-4">{unavailableMessage}</FeedbackBanner>
      ) : !groups.length ? (
        <ContentState kind="empty" className="mt-4">{t("statistics.noPeriodConsumption", "No material use recorded in this period.")}</ContentState>
      ) : (
        <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">
          {(expanded ? groups : groups.slice(0, previewSize)).map(row => {
            const share = total ? row.usedGrams / total * 100 : 0;
            const change = row.usedGrams - row.previousGrams;
            return (
              <li key={dimension + ":" + row.label}>
                <details className="group">
                  <summary className="app-control-focus block cursor-pointer list-none rounded-lg px-2 py-3 hover:bg-slate-500/5 [&::-webkit-details-marker]:hidden">
                    <span className="mb-2 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 text-sm tabular-nums sm:flex">
                      <span className="col-span-2 min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{row.label || t("common.unknown", "Unknown")}</span>
                      {previous && <span className="col-start-1 row-start-2 justify-self-start rounded-md bg-[var(--app-theme-subtle-background)] px-2 py-1 text-xs">
                        {change > 0 ? "+" : change < 0 ? "−" : ""}{weight(Math.abs(change))}
                      </span>}
                      <span className="col-start-2 row-start-2 font-medium">{weight(row.usedGrams)}</span>
                      <span className="col-start-3 row-start-2 min-w-14 text-right font-semibold text-[var(--app-theme-accent)]">{formatDisplayPercent(share, locale, 1)}</span>
                      <ChevronDown size={16} aria-hidden="true" className="col-start-3 row-start-1 justify-self-end group-open:rotate-180" />
                    </span>
                    <span aria-hidden="true" className="block h-3 overflow-hidden rounded-full bg-[var(--app-theme-remaining-track)]">
                      <span className="flex h-full overflow-hidden rounded-full" style={{ width: `${share}%` }}>
                        {row.colors.map(segment => (
                          <span key={segment.color ?? "unknown"} className="h-full ring-1 ring-inset ring-slate-500/50" style={{ width: `${segment.usedGrams / row.usedGrams * 100}%`, background: swatchCssBackground(segment.color) }} />
                        ))}
                      </span>
                    </span>
                  </summary>
                  {previous && (
                    <dl className="grid gap-2 px-2 pb-3 text-xs sm:grid-cols-2">
                      {([[previousLabel, row.previousGrams], [periodLabel, row.usedGrams]] as const).map(([label, value]) => (
                        <div key={label} className="rounded-lg bg-[var(--app-theme-subtle-background)] p-3">
                          <dt>{label}</dt>
                          <dd className="mt-1 font-semibold">
                            {weight(value)}
                            <div aria-hidden="true" className="mt-2 h-1.5 rounded-full bg-[var(--app-theme-remaining-track)]">
                              <div className="h-full rounded-full bg-[var(--app-theme-accent)]" style={{width: `${100 * value / Math.max(row.previousGrams, row.usedGrams)}%`}} />
                            </div>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  <ul className="grid gap-2 px-2 pb-3 sm:grid-cols-2 lg:grid-cols-3">
                    {row.colors.map(segment => (
                      <li key={segment.color ?? "unknown"} className="flex items-center gap-2 rounded-md bg-slate-500/5 px-3 py-2 text-xs tabular-nums">
                        <span aria-hidden="true" className="size-4 shrink-0 rounded-full ring-1 ring-inset ring-slate-500/50" style={{ background: swatchCssBackground(segment.color) }} />
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{segment.color ?? t("common.unknown", "Unknown")}</span>
                        <strong>{weight(segment.usedGrams)}</strong>
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      {groups.length > previewSize && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="app-control-focus mt-2 min-h-10 rounded-lg px-3 text-sm font-semibold text-[var(--app-theme-accent)] hover:bg-slate-500/10">
          {expanded ? t("common.hide", "Hide") : t("inventory.showMoreHistory", "Show more")}
        </button>
      )}
    </section>
  );
}
