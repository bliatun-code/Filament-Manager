import { productionReport } from "../lib/project_history";
import { formatDisplayGrams } from "../lib/number_display";
import { formatStatisticsMoney } from "../lib/statistics_value_cost_model";
import { useI18n } from "../lib/i18n";
import { readRate } from "../lib/project_library";
import { capturedStandardCost } from "../lib/project_model_identity";
import type { galleryRuns } from "../lib/project_gallery";

export default function ProjectTotals({ item, id, live }: {
  item: Pick<ReturnType<typeof galleryRuns>[number], "status" | "project" | "plan" | "history" | "goal" | "row">;
  id: string; live: unknown[];
}) {
  const { t, locale } = useI18n();
  const { project, plan, history, status, goal } = item;
  const report = (status === "archived" || status === "completed" || status === "failed")
    ? productionReport(history, project.plates, plan.readySets).total : null;
  const single = report?.count === 1 && !report.priced ? history.prints[0].run : undefined;
  const estimate = single && !single.failed && single.cost == null && capturedStandardCost(item.row, single);
  const elapsed = Math.ceil((report?.seconds ?? 0) / 60);
  const price = readRate(id);
  const required = [...plan.rows.values()].reduce((sum, row) => sum + row.target, 0);
  const minutes = Math.ceil((plan.seconds ?? 0) / 60);
  const progress = report || plan.jobs || live.length || goal.sets > 1 || required > 1;
  return <span className="mt-auto w-full space-y-1 border-t border-[var(--app-theme-subtle-border)] pt-2 text-xs tabular-nums">
    {!!progress && status !== "failed" && <>
    <span className="flex flex-wrap justify-between gap-1"><span>{t("inventory.completeSets", "Complete sets")} · {plan.readySets}/{goal.sets}</span>
      <span>{t("printers.jobs", "Jobs")} · {report?.count ?? plan.jobs}</span></span>
    <span className="block h-1.5 overflow-hidden rounded-full bg-slate-400/25">
      <span className="block h-full rounded-full bg-emerald-500" style={{ width: (required ? (required - plan.outstanding) / required * 100 : 0) + "%" }} />
    </span>
    </>}
    {report ? <span className="block space-y-1 pt-1" data-testid="archive-totals">
      <span className="flex flex-wrap gap-x-2">
        {report.weighed > 0 && <span>{report.estimated && "≈ "}{formatDisplayGrams(report.grams, locale, { maximumFractionDigits: 2 })}
          {report.weighed < report.count && " (" + report.weighed + "/" + report.count + ")"}</span>}
        {report.timed > 0 && <span>{elapsed >= 60 && Math.floor(elapsed / 60) + " " + t("common.hoursShort", "h") + " "}{elapsed % 60} {t("common.minutes", "min")}
          {report.timed < report.count && " (" + report.timed + "/" + report.count + ")"}</span>}
        {report.rejected > 0 && <span className="text-amber-800 dark:text-amber-300">{t("inventory.misprint", "Misprint")} · {report.rejected}</span>}
        {report.failed > 0 && status !== "failed" && <span className="text-rose-700 dark:text-rose-300">{t("printers.failed", "Failed")} · {report.failed}</span>}
      </span>
      {estimate && Object.keys(estimate).length ? <strong className="block">
        {t("settings.filamentDefaultsGroupPrices", "Filament group prices")} · ≈ {Object.entries(estimate)
          .map(([code, amount]) => formatStatisticsMoney(amount, code, locale)).join(" · ")}
      </strong> : <strong className="block">{t("statistics.materialCost", "Material cost")} · {report.priced && report.priced === report.count
        ? (report.estimated ? "≈ " : "") + [...report.costs].map(([code,value]) => formatStatisticsMoney(value, code, locale)).join(" · ")
        : t("statistics.valueCostNotValued", "Not valued")}</strong>}
    </span> : <span className="block pt-1">{live.length === 1 ? t("inventory.afterCurrent", "After the current print") : t("inventory.printsLeft", "Prints remaining")} · {plan.future}
      {plan.grams != null && " · " + formatDisplayGrams(plan.grams, locale, { maximumFractionDigits: 2 })}
      {plan.seconds != null && <> · {minutes >= 60 && Math.floor(minutes / 60) + " " + t("common.hoursShort", "h") + " "}{minutes % 60} {t("common.minutes", "min")}</>}
      {plan.grams != null && price && " · " + formatStatisticsMoney(plan.grams * price.price / 1000, price.currency, locale)}
    </span>}
  </span>;
}
