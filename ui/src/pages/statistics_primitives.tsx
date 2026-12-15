import { ContentState } from "../components/feedback_content";
import type { ReactNode } from "react";
import { formatFilamentDisplayTitle } from "../lib/display_format";
import { InventorySwatchChip } from "../components/inventory_swatch_chip";
import { printerBrandSurfaceStyle } from "../lib/printer_branding";
import type { ResolvedTheme } from "../lib/theme_mode";

type MetricTone = "slate" | "sky" | "emerald" | "amber" | "rose";

function metricTileClass(tone: MetricTone): string {
  switch (tone) {
    case "sky":
      return "border-sky-200/80 bg-white/75 dark:border-sky-400/25 dark:bg-sky-500/10";
    case "emerald":
      return "border-emerald-200/80 bg-white/75 dark:border-emerald-400/25 dark:bg-emerald-500/10";
    case "amber":
      return "border-amber-200/80 bg-white/75 dark:border-amber-400/25 dark:bg-amber-500/10";
    case "rose":
      return "border-rose-200/80 bg-white/75 dark:border-rose-400/25 dark:bg-rose-500/10";
    case "slate":
    default:
      return "border-slate-200/85 bg-white/80 dark:border-slate-700 dark:bg-slate-950/45";
  }
}

export function SummaryMetricTile({
  label,
  value,
  tone = "slate",
  className = "",
}: {
  label: string;
  value: string;
  tone?: MetricTone;
  className?: string;
}) {
  return (
    <span
      className={`block rounded-lg border px-3 py-2 ${metricTileClass(tone)} ${className}`.trim()}
    >
      <span className="block text-[11px] uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">
        {label}
      </span>
      <span
        key={value}
        className="mt-1 block text-sm font-semibold text-slate-900 dark:text-slate-50"
      >
        {value}
      </span>
    </span>
  );
}

export function StatisticsEmptyState({ children }: { children: ReactNode }) {
  return (
    <ContentState kind="empty" className="mt-4">{children}</ContentState>
  );
}

export function StatisticsFilamentUsageRowCard({
  children,
  colorName,
  filamentName,
  material,
  meta,
  metricsClassName,
  swatchColor,
  vendor,
}: {
  children: ReactNode;
  colorName: string;
  filamentName: string;
  material: string;
  meta?: ReactNode;
  metricsClassName: string;
  swatchColor?: string | null;
  vendor: string;
}) {
  const displayTitle = formatFilamentDisplayTitle(material, filamentName, colorName);

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/85 px-4 py-3 dark:border-slate-700 dark:bg-slate-950/45">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <InventorySwatchChip
            className="mt-0.5 h-5 w-5 rounded-md"
            swatchColor={swatchColor}
            tone="tiny"
          />
          <div className="min-w-0">
            <div
              className="truncate text-sm font-semibold text-slate-900 dark:text-slate-50"
              title={displayTitle}
            >
              {displayTitle}
            </div>
            <div className="truncate text-xs text-slate-500 dark:text-slate-400">
              {vendor}
            </div>
            {meta ? <div className="mt-2">{meta}</div> : null}
          </div>
        </div>
        <div className={metricsClassName}>{children}</div>
      </div>
    </div>
  );
}

export function StatisticsPrinterMetricCard({
  children,
  metricsClassName,
  printerModel,
  printerName,
  resolvedTheme,
}: {
  children: ReactNode;
  metricsClassName: string;
  printerModel: string;
  printerName: string;
  resolvedTheme: ResolvedTheme;
}) {
  return (
    <div
      className="rounded-2xl border p-4"
      style={printerBrandSurfaceStyle(printerModel, "compact", resolvedTheme)}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-50">
            {printerName}
          </div>
          <div className="truncate text-xs text-slate-500 dark:text-slate-400">
            {printerModel}
          </div>
        </div>
        <div className={metricsClassName}>{children}</div>
      </div>
    </div>
  );
}
