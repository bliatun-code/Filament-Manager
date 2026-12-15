import { normalizeSwatchValue } from "../lib/color_utils";
import type { FilamentConsumptionRow } from "../lib/tauri_client";

export type StatisticsAnalysisView = "CONSUMPTION" | "VALUE" | "PRODUCTION" | "YEAR" | "PRINTERS";
export const STATISTICS_ANALYSIS_VIEWS: readonly StatisticsAnalysisView[] = [
  "CONSUMPTION",
  "VALUE",
  "PRODUCTION",
  "YEAR",
  "PRINTERS",
];

export function statisticsAnalysisTabId(view: StatisticsAnalysisView): string {
  return `statistics-view-${view.toLowerCase()}`;
}

export function statisticsAnalysisPanelId(view: StatisticsAnalysisView): string {
  return `statistics-panel-${view.toLowerCase()}`;
}

export function nextStatisticsAnalysisView(
  current: StatisticsAnalysisView,
  key: string,
): StatisticsAnalysisView | null {
  const currentIndex = STATISTICS_ANALYSIS_VIEWS.indexOf(current);
  if (key === "Home") return STATISTICS_ANALYSIS_VIEWS[0];
  if (key === "End") return STATISTICS_ANALYSIS_VIEWS[STATISTICS_ANALYSIS_VIEWS.length - 1];
  if (key === "ArrowRight") {
    return STATISTICS_ANALYSIS_VIEWS[(currentIndex + 1) % STATISTICS_ANALYSIS_VIEWS.length];
  }
  if (key === "ArrowLeft") {
    return STATISTICS_ANALYSIS_VIEWS[
      (currentIndex - 1 + STATISTICS_ANALYSIS_VIEWS.length) % STATISTICS_ANALYSIS_VIEWS.length
    ];
  }
  return null;
}

export type UsageDimension = "material" | "color_name" | "vendor";
type UsageGroup = {
  label: string;
  usedGrams: number;
  previousGrams: number;
  colors: { color: string | null; usedGrams: number }[];
};

/** Each period row contributes its weight once, regardless of printer or ownership. */
export function groupPeriodUsage(
  rows: readonly FilamentConsumptionRow[],
  dimension: UsageDimension,
  previous: readonly FilamentConsumptionRow[] = [],
): UsageGroup[] {
  const groups = new Map<string, {
    usedGrams: number;
    previousGrams: number;
    colors: Map<string | null, number>;
  }>();
  function add(row: FilamentConsumptionRow, prior: boolean) {
    const grams = row.used_grams;
    if (!Number.isFinite(grams) || grams <= 0) return;
    const color = normalizeSwatchValue(row.hex_color, { uppercase: true });
    const label = row[dimension].trim() || (dimension === "color_name" ? color : null) || "";
    const group = groups.get(label) ?? { usedGrams: 0, previousGrams: 0, colors: new Map() };
    if (prior) {
      group.previousGrams += grams;
    } else {
      group.usedGrams += grams;
      group.colors.set(color, (group.colors.get(color) ?? 0) + grams);
    }
    groups.set(label, group);
  }
  for (const row of rows) add(row, false);
  for (const row of previous) add(row, true);
  return Array.from(groups, ([label, group]) => ({
    label,
    usedGrams: group.usedGrams,
    previousGrams: group.previousGrams,
    colors: Array.from(group.colors, ([color, usedGrams]) => ({ color, usedGrams }))
      .sort((a, b) => b.usedGrams - a.usedGrams),
  })).sort((a, b) => b.usedGrams - a.usedGrams || b.previousGrams - a.previousGrams || a.label.localeCompare(b.label));
}
