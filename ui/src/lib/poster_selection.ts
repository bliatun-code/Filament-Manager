import type { I18nContextValue } from "./i18n_types";
import { calendarYear } from "./print_year";
import { productionAnalysis, type projectPrints } from "./project_analysis";
import type { useReportFormats } from "./use_report_formats";
import type { PosterData, PosterOptions } from "./year_poster";

export function selectedPoster(data: PosterData, selected: PosterOptions["selected"],
  prints: Awaited<ReturnType<typeof projectPrints>>, { locale, t }: Pick<I18nContextValue, "locale" | "t">,
  { grams, duration, money }: ReturnType<typeof useReportFormats>): PosterData {
  const ids = new Set(selected.map(tile => tile.digest));
  const { total, months, waste } = productionAnalysis(
    prints.filter(p => p.batch?.model && ids.has(p.batch.model.digest)), calendarYear(data.year));
  const jobs = t("printers.jobs", "Jobs");
  const coverage = (known: number) => known && known < total.count ? known + "/" + total.count + " " + jobs : "";
  const approx = total.estimated ? "≈ " : "";
  const monthName = new Intl.DateTimeFormat(locale, { month: "short" });
  const counts = new Map(months.map(m => [new Date(m.month).getMonth(), m.total.count]));
  const title = t("inventory.posterSelected", "Selected projects");
  return {
    ...data, title, colors: [], color: undefined,
    cost: {
      title: t("statistics.materialCost", "Material cost"),
      value: total.priced ? approx + money(total.costs) : "—",
      detail: coverage(total.priced), selection: title + " · " + selected.length,
    },
    facts: [
      { title: jobs, value: String(total.count) },
      { title: t("inventory.printDays", "Print days"), value: String(months.reduce((sum, row) => sum + row.days, 0)) },
      { title: t("printers.used", "Used"), value: total.weighed ? approx + grams(total.grams) : "—", detail: coverage(total.weighed) },
      { title: t("inventory.printDuration", "Print time"), value: duration(total.timed ? total.seconds : null), detail: coverage(total.timed) },
      { title: t("inventory.projectCompleted", "Completed"), value: String(total.count - waste.count) },
      { title: t("inventory.printWaste", "Print waste"), value: String(waste.count) },
    ],
    months: Array.from({ length: 12 }, (_, month) => ({
      label: monthName.format(new Date(data.year, month, 1)), jobs: counts.get(month) ?? 0,
    })),
  };
}
