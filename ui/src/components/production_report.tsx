import { useState } from "react";
import { ChartNoAxesColumn, ChevronDown, Recycle } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { useReportFormats } from "../lib/use_report_formats";
import { productionReport, wasteReport, type WasteSource, type projectHistory } from "../lib/project_history";
import type { SelectedProject } from "../lib/tauri_project_client";

export function ProductionReport({ history, plates, sets, expanded }: {
  history: ReturnType<typeof projectHistory>; plates: SelectedProject["plates"]; sets: number; expanded?: boolean;
}) {
  const { t } = useI18n();
  const { money, grams, duration } = useReportFormats();
  if (!history.prints.length) return null;
  const { total, failures, misprints, perSet, rows } = productionReport(history, plates, sets);
  const delta = (actual: number, planned: number | null, format: (value: number) => string) => {
    if (planned == null || planned === 0 || Math.abs(actual - planned) < 0.005) return null;
    return <span className="mt-1 inline-block rounded-md bg-slate-400/10 px-1.5 py-0.5 font-semibold">
      {actual > planned ? "+" : "−"}{format(Math.abs(actual - planned))}
    </span>;
  };
  const material = t("statistics.materialCost", "Material cost");
  const estimated = t("loans.estimatedUsedGrams", "Estimated used");
  const completed = t("inventory.projectCompleted", "Completed");
  const rejected = t("inventory.misprint", "Misprint");
  const failed = t("statistics.failedJobs", "Failed Jobs");
  const setCost = t("inventory.setCost", "Cost per complete set");
  const tile = "min-w-0 rounded-lg bg-[var(--app-theme-subtle-background)] p-2.5";
  function line(title: string, row: typeof total) {
    const coverage = (n: number) => n === row.count ? "" : " (" + n + "/" + row.count + ")";
    return <div key={title} className="grid grid-cols-2 gap-3 border-t border-[var(--app-theme-subtle-border)] py-3 md:grid-cols-4">
      <div><strong className="text-sm">{title}</strong>
        <div>{completed} · {row.completed}{row.failed > 0 && <span className="text-rose-700 dark:text-rose-300"> · {failed} · {row.failed}</span>}
          {row.rejected > 0 && <span className="text-amber-800 dark:text-amber-300"> · {rejected} · {row.rejected}</span>}</div>
      </div>
      <div>{t("printers.plannedFilament", "Planned filament")} · {grams(row.plannedGrams)}
        <div className="font-semibold">{row.estimated ? estimated : t("printers.used", "Used")} · {row.weighed ? grams(row.grams) : "—"}{coverage(row.weighed)}</div>
        {row.weighed === row.count && delta(row.grams, row.plannedGrams, grams)}
      </div>
      <div>{t("inventory.projectTime", "Estimated print time")} · {duration(row.plannedSeconds)}
        <div className="font-semibold">{t("wishlist.elapsed", "Elapsed")} · {row.timed ? duration(row.seconds) : "—"}{coverage(row.timed)}</div>
        {row.timed === row.count && delta(Math.ceil(row.seconds / 60), row.plannedSeconds == null ? null : Math.ceil(row.plannedSeconds / 60), n => duration(n * 60))}
      </div>
      <div>{material}{coverage(row.priced)}
        <div className="font-semibold">{row.estimated && row.priced > 0 && "≈ "}{money(row.costs) || "—"}</div>
      </div>
    </div>;
  }
  return <>
    <WasteReport sources={[{ label: "", prints: history.prints }]} single />
    <details open={expanded} data-testid="production-report" className="group min-w-0 rounded-xl border border-[var(--app-theme-subtle-border)] p-3 [overflow-wrap:anywhere]">
      <summary className="app-control-focus flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <strong className="flex items-center gap-2"><ChartNoAxesColumn className="text-sky-600 dark:text-sky-300" size={18} aria-hidden="true" />
          {t("inventory.production", "Production")} · {total.count}</strong>
        <span>{completed} · <b>{total.completed}</b></span>
        {total.rejected > 0 && <span className="rounded-lg bg-amber-500/15 px-2 py-1">{rejected} · <b>{total.rejected}</b></span>}
        {total.failed > 0 && <span className="rounded-lg bg-rose-500/10 px-2 py-1">{failed} · <b>{total.failed}</b></span>}
        <strong className="ml-auto">{material} · {total.priced === total.count
          ? (total.estimated ? "≈ " : "") + money(total.costs) : t("statistics.valueCostNotValued", "Not valued")}</strong>
        <ChevronDown size={16} aria-hidden="true" className="group-open:rotate-180" />
      </summary>
      <dl className="my-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <div className={tile}><dt>{t("inventory.completeSets", "Complete sets")}</dt><dd className="text-lg font-semibold">{sets}</dd></div>
        <div className={tile}><dt>{t("inventory.aboveTarget", "Above target")}</dt><dd className="text-lg font-semibold">{history.surplus}</dd></div>
        <div className={tile}><dt>{setCost}</dt><dd className="text-lg font-semibold">{perSet ? (total.estimated ? "≈ " : "") + money(perSet) : "—"}</dd></div>
        {misprints.count > 0 && <div className={tile}><dt>{rejected} · {material}</dt><dd className="text-lg font-semibold">
          {misprints.priced === misprints.count ? (misprints.estimated ? "≈ " : "") + money(misprints.costs) : "—"}</dd></div>}
        {(!misprints.count || failures.count > 0) && <div className={tile}><dt>{failed} · {material}</dt><dd className="text-lg font-semibold">
          {failures.priced && failures.priced === failures.count ? (failures.estimated ? "≈ " : "") + money(failures.costs) : "—"}</dd></div>}
      </dl>
      {rows.map(row => line(t("printers.jobPlate", "Build plate") + " " + row.index, row))}
      {line(t("inventory.total", "Total"), total)}
      <p>{t("statistics.valueCostHint", "Based on recorded purchase prices. Missing prices remain visible and currencies stay separate.")}</p>
    </details>
  </>;
}

export function WasteReport({ sources, single = false }: { sources: WasteSource[]; single?: boolean }) {
  const { t } = useI18n();
  const { money, grams, duration } = useReportFormats();
  const [group, setGroup] = useState<Parameters<typeof wasteReport>[1]>("cause");
  const { total, rows } = wasteReport(sources, group);
  if (!total.count) return null;
  const labels = {
    cause: t("inventory.wasteCause", "Cause"), printer: t("nav.printers", "Printers"),
    project: t("nav.projects", "Projects"), plate: t("printers.jobPlate", "Build plate"),
  };
  function title(key?: string) {
    if (key == null) return t("statistics.valueCostSourceManual", "Manual job");
    if (group === "plate") return labels.plate + " " + key;
    if (group !== "cause") return key;
    if (key === "color") return t("inventory.wrongColor", "Wrong color");
    if (key === "other") return t("inventory.otherDefect", "Other defect");
    return t("statistics.failedJobs", "Failed Jobs");
  }
  function metrics(row: typeof total) {
    const value = (n: number, text: string) => !n ? "—" : text + (n === row.count ? "" : " (" + n + "/" + row.count + ")");
    const approx = row.estimated ? "≈ " : "";
    return <>
      <span>{value(row.weighed, approx + grams(row.grams))}</span>
      <span>{value(row.timed, duration(row.seconds))}</span>
      <span>{value(row.priced, approx + money(row.costs))}</span>
    </>;
  }
  const columns = "grid min-w-0 grid-cols-3 max-sm:[&>*:first-child]:col-span-full items-center gap-2 sm:grid-cols-[minmax(0,2fr)_1fr_1fr_1.25fr]";
  return <details data-testid="print-waste" className="group/waste my-3 min-w-0 rounded-xl border border-amber-600/30 bg-amber-500/5 px-3 text-sm tabular-nums [overflow-wrap:anywhere]">
    <summary className={columns + " app-control-focus min-h-12 cursor-pointer list-none py-2 font-semibold"}>
      <span className="flex items-center gap-2"><Recycle size={18} aria-hidden="true" className="text-amber-700 dark:text-amber-300" />
        {t("inventory.printWaste", "Print waste")} · {total.count}
        <ChevronDown className="group-open/waste:rotate-180" size={16} aria-hidden="true" />
      </span>
      {metrics(total)}
    </summary>
    <div className="flex flex-wrap gap-2 pb-3">
      {(["cause", "printer", single ? "plate" : "project"] as const).map(tab =>
        <button key={tab} type="button" aria-pressed={group === tab} onClick={() => setGroup(tab)}
          className="app-control-focus app-soft-control min-h-9 rounded-xl border px-3 text-xs font-semibold aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]">
          {labels[tab]}
        </button>)}
    </div>
    <div className={columns + " max-sm:hidden pb-1 text-xs font-semibold"}>
      <span>{t("printers.jobs", "Jobs")}</span><span>{t("printers.used", "Used")}</span>
      <span>{t("wishlist.elapsed", "Elapsed")}</span><span>{t("statistics.materialCost", "Material cost")}</span>
    </div>
    {rows.map(row => <div key={JSON.stringify([group, row.printerId, row.key])} className={columns + " border-t border-amber-600/20 py-3"}>
      <div><strong>{title(row.key)} · {row.count}</strong>
        <div aria-hidden="true" className="mt-1.5 h-1 w-4/5 rounded-full bg-amber-500/15">
          <div className="h-full rounded-full bg-amber-500" style={{ width: 100 * row.count / total.count + "%" }} />
        </div>
      </div>
      {metrics(row)}
    </div>)}
  </details>;
}
