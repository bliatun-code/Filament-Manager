import { ArrowDownRight, ArrowUpRight, Equal } from "lucide-react";
import { useState } from "react";
import { formatDisplayInteger, formatDisplayPercent, type NumberDisplayLocale } from "../lib/number_display";
import type { TranslateFn } from "../lib/statistics_model";
import { formatStatisticsPeriodRange, type ResolvedStatisticsPeriod } from "../lib/statistics_period_model";
import type { StatisticsPeriodReport } from "../lib/tauri_client";
import { formatGrams } from "../lib/weight_display";

export type Comparison = { range: ResolvedStatisticsPeriod; report: StatisticsPeriodReport };
export type LoadComparison = () => Promise<Comparison | null>;
export type ComparisonProps = {
  current: StatisticsPeriodReport;
  currentLabel: string;
  previous: Comparison;
  locale: NumberDisplayLocale;
  t: TranslateFn;
};

export default function ComparisonChart({ current, currentLabel, previous, locale, t }: ComparisonProps) {
  const [metric, setMetric] = useState<"total_used_g" | "total_jobs" | "failed_jobs">("total_used_g");
  const metrics = [
    ["total_used_g", t("statistics.viewConsumption", "Consumption")],
    ["total_jobs", t("statistics.loggedJobs", "Logged Jobs")],
    ["failed_jobs", t("statistics.failedJobs", "Failed Jobs")],
  ] as const;
  const before = previous.report[metric];
  const now = current[metric];
  const delta = now - before;
  const Trend = delta > 0 ? ArrowUpRight : delta < 0 ? ArrowDownRight : Equal;
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const format = (value: number) => metric === "total_used_g"
    ? formatGrams(value, "zero", locale) : formatDisplayInteger(value, locale);
  const scale = Math.max(before, now) || 1;

  return (
    <div className="statistics-comparison rounded-xl border border-[var(--app-theme-subtle-border)] p-3 sm:p-5">
      <div className="grid gap-2 sm:grid-cols-3">
        {metrics.map(([key, label]) => {
          const max = Math.max(current[key], previous.report[key]) || 1;
          return (
            <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}
              className="app-control-focus flex min-h-12 items-center gap-3 rounded-lg border border-transparent bg-[var(--app-theme-subtle-background)] px-3 py-2 text-left text-sm font-medium hover:border-[var(--app-theme-accent)] aria-pressed:border-[var(--app-theme-accent)] aria-pressed:text-[var(--app-theme-accent)]">
              <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-end justify-center gap-1">
                {[previous.report[key], current[key]].map((value, index) => (
                  <span key={index} className="w-2 rounded-t-sm bg-current first:opacity-45"
                    style={{ height: value ? `${100 * value / max}%` : "1px" }} />
                ))}
              </span>
              {label}
            </button>
          );
        })}
      </div>
      <div aria-live="polite" aria-atomic="true" className="space-y-3 pt-4 text-sm tabular-nums">
        <div className="flex flex-wrap items-center gap-2 font-semibold">
          <Trend size={20} aria-hidden="true" />
          <strong className="text-xl">{sign}{format(Math.abs(delta))}</strong>
          {before > 0 && <span className="rounded-md bg-[var(--app-theme-subtle-background)] px-2 py-1">
            {sign}{formatDisplayPercent(Math.abs(delta) / before * 100, locale, 1)}
          </span>}
        </div>
        {([ [formatStatisticsPeriodRange(previous.range, locale), before], [currentLabel, now] ] as const).map(([label, value], index) => (
          <div key={label}>
            <div className="mb-1.5 flex flex-wrap justify-between gap-x-3 gap-y-1">
              <span>{label}</span><strong>{format(value)}</strong>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-[var(--app-theme-remaining-track)]" aria-hidden="true">
              <div className={`h-full rounded-full ${index ? "bg-[var(--app-theme-accent)]" : "bg-slate-500 dark:bg-slate-400"}`}
                style={{ width: `${100 * value / scale}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
