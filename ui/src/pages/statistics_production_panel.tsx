import { ContentState } from "../components/feedback_content";
import { tagColors } from "../lib/project_tag_management";
import ProjectWheel from "./statistics_project_wheel";
import { tagKey } from "../lib/project_tags";
import { tagClass, tagStyle } from "../components/project_tag_style";
import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Layers, Recycle, Tags } from "lucide-react";
import { useReportFormats } from "../lib/use_report_formats";
import { useI18n } from "../lib/i18n";
import { productionAnalysis, projectPrintSource, tagAnalysis, type projectPrints } from "../lib/project_analysis";
import type { StatisticsPeriod } from "../lib/tauri_client";

export default function StatisticsProductionPanel({ scope, period, onYear }: { scope: string; period: StatisticsPeriod; onYear: (year: number) => void }) {
  const { t, locale } = useI18n();
  const { grams, duration, money } = useReportFormats();
  const [prints, setPrints] = useState<Awaited<ReturnType<typeof projectPrints>> | null>();
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void projectPrintSource(scope).then(source => {
      if (!active) return;
      const refresh = () => {
        try { setPrints(source.read()); }
        catch { setPrints(null); }
      };
      unsubscribe = source.subscribe(refresh);
      refresh();
    }, () => { if (active) setPrints(null); });
    return () => { active = false; unsubscribe?.(); };
  }, [scope]);
  const [tag, setTag] = useState("");
  const all = useMemo(() => prints && productionAnalysis(prints, period), [prints, period]);
  const tags = useMemo(() => prints ? tagAnalysis(prints, period) : [], [prints, period]);
  const active = tags.find(row => row.key === tag);
  if (tag && !active) setTag("");
  const years = useMemo(() => {
    const available = new Set<number>();
    for (const print of prints ?? []) {
      if (tag && !print.batch?.tags.some(label => tagKey(label) === tag)) continue;
      const year = new Date(print.at).getFullYear();
      if (year >= 100 && year <= 9999) available.add(year);
    }
    return [...available].sort((a, b) => b - a);
  }, [prints, tag]);
  const data = active ?? all;
  if (data === undefined) return <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>;
  if (data === null) return <p role="alert">{t("inventory.projectReadError", "Could not open the project library.")}</p>;
  const { total, waste, months, filaments, unknown } = data;
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" });
  const wasteLabel = t("inventory.printWaste", "Print waste");
  const weightLabel = t("inventory.wasteShare", "Waste by weight");
  const costLabel = t("statistics.materialCost", "Material cost");
  const jobs = t("printers.jobs", "Jobs");
  const coverage = (n: number, count: number) => n === count ? "" : " (" + n + "/" + count + ")";
  const mass = (row: typeof total) => !row.count ? grams(0) : !row.weighed ? "—" :
    (row.estimated ? "≈ " : "") + grams(row.grams) + coverage(row.weighed, row.count);
  const cost = (row: typeof total) => !row.priced ? "—" :
    (row.estimated ? "≈ " : "") + money(row.costs) + coverage(row.priced, row.count);
  const loss = (row: Pick<typeof months[number], "total" | "share">) => row.share == null ? "—" :
    (row.total.estimated ? "≈ " : "") + percent.format(row.share) + coverage(row.total.weighed, row.total.count);
  const surface = "surface-card min-w-0 rounded-2xl p-4";
  const grid = "grid grid-cols-2 items-center gap-3 md:grid-cols-[1.1fr_1fr_1fr_1.3fr_1.2fr]";
  const palette = tagColors(scope);
  const tagPeak = Math.max(1, ...tags.map(row => row.total.count));
  const max = Math.max(1, filaments[0]?.[1] ?? 0, unknown);
  function filament(name: string | null, count: number) {
    return <li key={JSON.stringify(name)} className="space-y-1.5">
      <div className="flex justify-between gap-2"><span>{name ?? t("common.unknown", "Unknown")}</span><b>{count}</b></div>
      <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-slate-400/15">
        <div className={name ? "h-full rounded-full bg-sky-500" : "h-full rounded-full bg-slate-400"} style={{ width: count / max * 100 + "%" }} />
      </div>
    </li>;
  }
  return <section data-testid="production-analysis" className="mt-4 space-y-4 text-sm tabular-nums [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Layers size={19} aria-hidden="true" />
        {t("nav.projects", "Projects")} · {jobs} · {all?.total.count}</h2>
      <p>{t("inventory.localModels", "Saved in the current library")}</p>
    </header>
    {(!total.count && years.length > 0) && <ProjectWheel months={months} years={years} period={period} onYear={onYear} />}
    {!total.count ? <p className={surface}>{t("statistics.noLoggedJobsBreakdown", "No logged jobs yet.")}</p> : <>
      {tags.length > 0 && <section data-testid="tag-analysis" className={surface}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-semibold"><Tags size={17} aria-hidden="true" />
            {t("inventory.projectTags", "Project tags")}</h3>
          <button type="button" className="app-soft-control app-control-focus min-h-9 rounded-xl border px-3 text-xs font-semibold aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]"
            aria-pressed={!active} onClick={() => setTag("")}>{t("common.all", "All")} · {all?.total.count}</button>
        </div>
        <p className="mt-1 text-xs">{t("inventory.tagStatisticsHint", "A set counts when its last required plate is complete. A print can appear under multiple tags.")}</p>
        <ul className="mt-3 grid max-h-[32rem] gap-3 overflow-auto p-1 md:grid-cols-2 xl:grid-cols-3">
          {tags.map(row => <li key={row.key} className="min-w-0">
            <button type="button" aria-pressed={active === row} onClick={() => setTag(active === row ? "" : row.key)}
              className="app-control-focus h-full w-full space-y-3 rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3 text-left transition hover:border-sky-500 aria-pressed:ring-2 aria-pressed:ring-sky-500">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span style={tagStyle(palette.get(row.key))} className={tagClass(row.label) + " py-1"}>{row.label}</span>
                <span className="text-xs">{t("inventory.completeSets", "Complete sets")} · <strong className="text-lg">{row.sets}</strong></span>
              </span>
              <span className="block space-y-1.5">
                <span className="flex flex-wrap justify-between gap-1 text-xs">
                  <span>{jobs} · <b>{row.total.count}</b></span>
                  <span>{wasteLabel} · <b>{row.waste.count}</b></span>
                </span>
                <span aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-slate-400/15">
                  <span className="bg-teal-500" style={{ width: (row.total.count - row.waste.count) / tagPeak * 100 + "%" }} />
                  <span className="bg-amber-500" style={{ width: row.waste.count / tagPeak * 100 + "%" }} />
                </span>
              </span>
              <span className="grid gap-1.5 text-xs">
                <span className="flex flex-wrap justify-between gap-1">{t("printers.used", "Used")}<b>{mass(row.total)}</b></span>
                <span className="flex flex-wrap justify-between gap-1">{t("inventory.printDuration", "Print time")}<b>{duration(row.total.timed ? row.total.seconds : null)}{coverage(row.total.timed, row.total.count)}</b></span>
                <span className="flex flex-wrap justify-between gap-1">{costLabel}<b>{cost(row.total)}</b></span>
              </span>
            </button>
          </li>)}
        </ul>
      </section>}
      {active && <h3 className="flex flex-wrap items-center gap-2 font-semibold">
        <span style={tagStyle(palette.get(active.key))} className={tagClass(active.label) + " py-1"}>{active.label}</span>{jobs} · {total.count}
      </h3>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
          <h3 className="flex items-center gap-2 font-semibold"><Recycle size={18} aria-hidden="true" />{weightLabel}</h3>
          <p className="my-2 text-2xl font-bold">{loss(data)}</p>
          <p>{wasteLabel} · {mass(waste)}</p>
        </div>
        <div className={surface}>
          <h3>{t("printers.used", "Used")}</h3>
          <p className="my-2 text-2xl font-bold">{mass(total)}</p>
          <p>{wasteLabel} · {waste.count} / {total.count}</p>
        </div>
        <div className={surface}>
          <h3>{costLabel}</h3>
          <p className="my-2 text-xl font-bold">{cost(total)}</p>
          <p>{wasteLabel} · {cost(waste)}</p>
        </div>
        <div className={surface}>
          <h3>{t("wishlist.elapsed", "Elapsed")}</h3>
          <p className="my-2 text-2xl font-bold">{duration(total.timed ? total.seconds : null)}{coverage(total.timed, total.count)}</p>
          <p>{wasteLabel} · {duration(waste.timed || !waste.count ? waste.seconds : null)}{coverage(waste.timed, waste.count)}</p>
        </div>
      </div>
      <ProjectWheel key={JSON.stringify([tag, period.start_at_utc, period.end_at_utc])}
        months={months} years={years} period={period} onYear={onYear} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className={surface}>
          <h3 className="mb-4 flex items-center gap-2 font-semibold"><CalendarDays size={18} aria-hidden="true" />
            {t("dashboard.monthlyUsage", "Monthly Usage")}</h3>
          <div className={grid + " pb-2 text-xs font-semibold max-md:hidden"}>
            <span>{jobs}</span><span>{t("printers.used", "Used")}</span><span>{wasteLabel}</span><span>{weightLabel}</span><span>{costLabel}</span>
          </div>
          <ul className="md:max-h-96 md:overflow-auto">
            {months.map(row => <li key={row.month} className={grid + " border-t border-[var(--app-theme-subtle-border)] py-3"}>
              <strong>{date.format(row.month)} · {row.total.count}</strong>
              <span>{mass(row.total)}</span>
              <span><span className="md:hidden">{wasteLabel} · </span>{mass(row.waste)}</span>
              <div>{loss(row)}
                {row.share != null && <div className="mt-1 h-2 overflow-hidden rounded-full bg-sky-500/25" aria-hidden="true">
                  <div className="h-full bg-amber-500" style={{ width: row.share * 100 + "%" }} />
                </div>}
              </div>
              <span className="max-md:col-span-full"><span className="md:hidden">{costLabel} · </span>{cost(row.total)}
                {row.waste.count > 0 && <span className="block text-xs text-amber-800 dark:text-amber-300">{wasteLabel} · {cost(row.waste)}</span>}
              </span>
            </li>)}
          </ul>
        </div>
        <div className={surface}>
          <h3 className="font-semibold">{t("inventory.wasteFilaments", "Filaments in failed and rejected prints")}</h3>
          <p className="mt-1 text-xs">{t("inventory.filamentFrequency", "Each filament counts once per print.")}</p>
          {waste.count ? <ol className="mt-4 max-h-96 space-y-4 overflow-auto">
            {filaments.map(([name, n]) => filament(name, n))}
            {unknown > 0 && filament(null, unknown)}
          </ol> : <p className="mt-4">{t("statistics.noFailedJobsBreakdown", "No failed jobs recorded.")}</p>}
        </div>
      </div>
      <p className="text-xs">{t("statistics.valueCostHint", "Based on recorded purchase prices. Missing prices remain visible and currencies stay separate.")}</p>
    </>}
  </section>;
}
