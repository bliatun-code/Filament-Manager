import { PeriodComparison, type LoadComparison } from "./statistics_period_comparison";
import { UsageBreakdown } from "./usage_breakdown";
import type { Comparison } from "./period_comparison_chart";
import { useState } from "react";
import {
  formatDisplayInteger,
  formatDisplayPercent,
  type NumberDisplayLocale,
} from "../lib/number_display";
import { gramsToKgText, type MetricModalKind, type TranslateFn } from "../lib/statistics_model";
import type { StatisticsPeriodReport } from "../lib/tauri_client";
import type { UsageDimension } from "./statistics_analysis_model";
import { statisticsFilterButtonClass } from "./statistics_view_helpers";

function CompactMetric({
  annotation,
  disabled,
  label,
  onClick,
  value,
}: {
  annotation?: string;
  disabled: boolean;
  label: string;
  onClick: () => void;
  value: string;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={onClick}
      className="app-control-focus flex w-full items-center justify-between gap-4 rounded-lg px-3 py-3 text-left outline-none transition enabled:hover:bg-slate-100 dark:enabled:hover:bg-slate-800/60 disabled:cursor-default"
    >
      <span className="block min-w-0">
        <span className="block text-sm text-slate-600 dark:text-slate-300">{label}</span>
        {annotation ? (
          <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">{annotation}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-3">
        <span className="text-lg font-semibold tabular-nums text-slate-950 dark:text-slate-50">{value}</span>
        {!disabled ? <span aria-hidden="true" className="text-slate-400">→</span> : null}
      </span>
    </button>
  );
}

export function StatisticsConsumptionPanel({
  activeSlots,
  loadComparison,
  comparisonScope,
  loading,
  locale,
  onOpenConsumption,
  onOpenMetric,
  periodLabel,
  report,
  t,
  tauri,
  unavailableMessage,
}: {
  activeSlots: number;
  loadComparison?: LoadComparison;
  comparisonScope?: number | null;
  loading: boolean;
  locale: NumberDisplayLocale;
  onOpenConsumption: () => void;
  onOpenMetric: (kind: MetricModalKind) => void;
  periodLabel: string;
  report: StatisticsPeriodReport | null;
  t: TranslateFn;
  tauri: boolean;
  unavailableMessage: string;
}) {
  const [dimension, setDimension] = useState<UsageDimension>("material");
  const breakdown = (previous?: Comparison) => (
    <UsageBreakdown dimension={dimension} onChange={setDimension} report={report} previous={previous}
      periodLabel={periodLabel} locale={locale} t={t} loading={loading} unavailableMessage={unavailableMessage} />
  );
  const periodAvailable = report != null && !loading;
  return (
    <section className="content-section surface-card" aria-labelledby="statistics-recorded-use-title" aria-busy={loading}>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(15rem,1fr)] lg:gap-8">
        <div className="min-w-0">
          <h2 id="statistics-recorded-use-title" className="section-eyebrow">
            {t("statistics.recordedMaterialConsumption", "Recorded material use")}
          </h2>
          <div className="mt-3 text-4xl font-semibold tracking-tight text-slate-950 tabular-nums dark:text-slate-50 sm:text-5xl">
            {periodAvailable ? gramsToKgText(report.total_used_g, locale) : "—"}
          </div>
          <p className="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">{periodLabel}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {t("statistics.linkedActivity", "Printer-linked activity")}
          </p>
          <button
            type="button"
            aria-haspopup="dialog"
            disabled={!periodAvailable || !tauri}
            className={`${statisticsFilterButtonClass} mt-5 disabled:opacity-50`}
            onClick={onOpenConsumption}
          >
            {t("statistics.consumptionByFilament", "Consumption by filament")}
            <span aria-hidden="true" className="ml-2">→</span>
          </button>
        </div>
        <div className="divide-y divide-slate-200/80 border-t border-slate-200/80 pt-2 dark:divide-slate-700 dark:border-slate-700 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
          <CompactMetric
            disabled={!periodAvailable || !tauri}
            label={t("statistics.loggedJobs", "Logged Jobs")}
            onClick={() => onOpenMetric("LOGGED_JOBS")}
            value={periodAvailable ? formatDisplayInteger(report.total_jobs, locale) : "—"}
          />
          <CompactMetric
            annotation={periodAvailable ? formatDisplayPercent(report.total_jobs > 0 ? (report.failed_jobs / report.total_jobs) * 100 : 0, locale) : undefined}
            disabled={!periodAvailable || !tauri}
            label={t("statistics.failedJobs", "Failed Jobs")}
            onClick={() => onOpenMetric("FAILED_JOBS")}
            value={periodAvailable ? formatDisplayInteger(report.failed_jobs, locale) : "—"}
          />
          <CompactMetric
            annotation={t("statistics.currentSnapshot", "Current snapshot")}
            disabled={loading || !tauri}
            label={t("statistics.activeAms", "Active loaded slots")}
            onClick={() => onOpenMetric("ACTIVE_SLOTS")}
            value={loading || !tauri ? "—" : formatDisplayInteger(activeSlots, locale)}
          />
        </div>
      </div>
      {periodAvailable && tauri && comparisonScope !== undefined ? (
        <PeriodComparison key={comparisonScope} load={loadComparison} current={report}
          currentLabel={periodLabel} locale={locale} t={t}>
          {breakdown}
        </PeriodComparison>
      ) : breakdown()}
      <details className="mt-5 border-t border-slate-200/80 pt-4 dark:border-slate-700">
        <summary className="app-control-focus cursor-pointer rounded text-sm font-medium text-slate-600 outline-none dark:text-slate-300">
          {t("statistics.consumptionDataDetails", "Data and limitations")}
        </summary>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-300">
          {t("statistics.consumptionDataHint", "Includes recorded printer-linked jobs and Bambu Live sessions. Stock adjustments and unrecorded prints are excluded. Ownership remains separate in the details.")}
        </p>
      </details>
    </section>
  );
}
