import { ContentState } from "../components/feedback_content";
import type { PosterData } from "../lib/year_poster";
import type { AlbumLink } from "../lib/project_gallery";
import { YearMosaic } from "./statistics_year_mosaic";
import { lazy, Suspense, useEffect, useState } from "react";
import { CalendarDays, Clock, ImageDown, Layers, Palette, Spool, Trophy } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { formatDisplayKilograms } from "../lib/number_display";
import { calendarYear, printCalendar, projectYear } from "../lib/print_year";
import { listModels } from "../lib/project_library";
import { loadScopedStatisticsReport } from "../lib/statistics_data_source";
import type { LibrarySyncPageStatus, StatisticsPeriodReport } from "../lib/tauri_client";
import { useReportFormats } from "../lib/use_report_formats";

const YearPoster = lazy(() => import("./statistics_year_poster"));

type PanelProps = { scope: string; target: LibrarySyncPageStatus; onOpenAlbum?: (link: AlbumLink) => void };

export default function PrintYearPanel({ scope, target, onOpenAlbum }: PanelProps) {
  const { t } = useI18n();
  const now = new Date().getFullYear();
  const [year, setYear] = useState(now);
  const label = t("inventory.printYear", "My print year");
  return <section className="mt-4 space-y-4 text-sm tabular-nums [overflow-wrap:anywhere]">
    <div className="flex items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-xl font-semibold"><CalendarDays aria-hidden="true" />{label}</h2>
      <select className="app-control-focus app-soft-control min-h-10 rounded-xl border px-3 text-base font-semibold"
        aria-label={label} value={year} onChange={event => setYear(Number(event.target.value))}>
        {Array.from({ length: now - 1999 }, (_, n) => <option key={n}>{now - n}</option>)}
      </select>
    </div>
    <YearData onOpenAlbum={onOpenAlbum} key={year} year={year} scope={scope} target={target} />
  </section>;
}

type Highlights = { report: StatisticsPeriodReport; projects: ReturnType<typeof projectYear> | null; year: number; scope: string; open?: (card: string) => void };

function YearData({ scope, target, year, onOpenAlbum }: PanelProps & { year: number }) {
  const { t } = useI18n();
  const [result, setResult] = useState<Highlights | null>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void Promise.all([
      loadScopedStatisticsReport(target, calendarYear(year), "summary"),
      listModels(scope).then(models => projectYear(models, year)).catch(() => null),
    ]).then(([report, projects]) => {
      if (active) setResult(report ? { report, projects, year, scope } : null);
    }, () => { if (active) setResult(null); });
    return () => { active = false; };
  }, [scope, year, target, retry]);
  if (result === undefined) return <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>;
  if (result === null) return <div role="alert">{t("statistics.error.load", "Failed to load statistics.")}
    <button className="app-control-focus app-soft-control m-2 min-h-10 rounded-lg border px-3" type="button"
      onClick={() => { setResult(undefined); setRetry(retry + 1); }}>{t("common.refresh", "Refresh")}</button>
  </div>;
  const generation = target.target_generation;
  return <PrintYearHighlights {...result} open={onOpenAlbum && generation != null ?
    card => onOpenAlbum({ scope, generation, card, year }) : undefined} />;
}

export function PrintYearHighlights({ year, report, projects, scope, open }: Highlights) {
  const { t, locale } = useI18n();
  const { grams, duration } = useReportFormats();
  const { colors, topColor, months, days, count } = printCalendar(year, report);
  const [selected, setSelected] = useState<number | null>(null);
  const [poster, setPoster] = useState<PosterData>();
  const activity = report.print_activity;
  const mass = (g: number) => g >= 1000 ? formatDisplayKilograms(g / 1000, locale) : grams(g);
  const jobs = t("printers.jobs", "Jobs");
  const monthName = new Intl.DateTimeFormat(locale, { month: "short" });
  const dayName = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const shortTime = (seconds: number | null) => {
    if (!seconds || seconds < 86400) return duration(seconds);
    const minutes = Math.ceil(seconds / 60);
    return Math.floor(minutes / 1440) + " " + t("common.daysShort", "d") + " " + duration(minutes % 1440 * 60);
  };
  const card = "surface-card min-w-0 rounded-2xl p-4";
  const projectError = t("inventory.projectReadError", "Could not open the project library.");
  const peak = Math.max(1, ...months.flatMap(m => m.days));
  const longest = activity?.longest_at ? dayName.format(activity.longest_at * 1000) : "";
  const metrics = [
    { icon: Clock, title: t("inventory.printDuration", "Print time"), value: shortTime(activity?.seconds || null),
      detail: activity && activity.timed < count ? activity.timed + "/" + count + " " + jobs : "" },
    { icon: Trophy, title: t("inventory.longestPrint", "Longest print"), value: shortTime(activity?.longest_seconds ?? null), detail: longest },
    { icon: Spool, title: t("inventory.spentSpools", "Spools used up"), value: activity?.empty_spools ?? "—" },
  ];
  function showPoster() {
    setPoster({
      year, scope, title: t("inventory.yearRecap", "My year in 3D printing"), tiles: projects?.tiles ?? [], colors,
      color: topColor && { label: t("inventory.yearColor", "Most used color"), value: topColor.name + " · " + mass(topColor.grams) },
      facts: [
        { title: jobs, value: String(activity ? count : report.total_jobs) },
        { title: t("inventory.printDays", "Print days"), value: activity ? String(days) : "—" },
        { title: t("printers.used", "Used"), value: mass(report.total_used_g) },
        ...metrics.map(({ title, value, detail }) => ({ title, value: String(value), detail })),
      ],
      months: activity ? months.map(m => ({ label: monthName.format(m.start), jobs: m.count })) : [],
    });
  }
  return <div className="space-y-4" data-testid="print-year">
    {poster && <Suspense fallback={null}><YearPoster data={poster} close={() => setPoster(undefined)} /></Suspense>}
    <section data-testid="year-recap" className="overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-sky-950 to-teal-900 text-white">
      <div className={"grid items-center gap-6 p-5 sm:p-7 " + (projects?.tiles.length ? "lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : "")}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold uppercase tracking-widest text-teal-200">{year} · {t("inventory.printYear", "My print year")}</div>
            <button type="button" aria-haspopup="dialog" onClick={showPoster}
              className="app-control-focus inline-flex min-h-10 items-center gap-2 rounded-xl border border-white/30 bg-white/10 px-3 font-semibold hover:bg-white/20">
              <ImageDown size={17} aria-hidden="true" />{t("inventory.yearPoster", "Year poster")}
            </button>
          </div>
          <h3 className="mt-2 text-balance text-3xl font-bold tracking-tight sm:text-4xl">{t("inventory.yearRecap", "My year in 3D printing")}</h3>
          <div className="mt-6 flex flex-wrap items-baseline gap-x-3"><strong className="text-5xl tracking-tight sm:text-6xl">{activity ? count : report.total_jobs}</strong>
            <span className="text-lg">{jobs}</span></div>
          <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {activity && <span>{t("inventory.printDays", "Print days")} · <b>{days}</b></span>}
            <span>{t("printers.used", "Used")} · <b>{mass(report.total_used_g)}</b></span>
          </p>
          {topColor && <div className="mt-5 flex items-center gap-3 border-t border-white/20 pt-4">
            <span className="size-12 shrink-0 rounded-full border-4 border-white/70 shadow-md" style={{ backgroundColor: topColor.hex }} />
            <div>
              <div className="text-xs text-teal-200">{t("inventory.yearColor", "Most used color")}</div>
              <strong className="text-base">{topColor.name} · {mass(topColor.grams)}</strong>
            </div>
          </div>}
        </div>
        {!!projects?.tiles.length && <YearMosaic scope={scope} tiles={projects.tiles} open={open} />}
      </div>
      {!!colors.length && <div className="flex h-2.5" aria-hidden="true">
        {colors.map(([color, amount]) => <span key={color} className="filament-segment" style={{ flexGrow: amount, backgroundColor: color }} />)}
      </div>}
    </section>
    {activity ? <>
      <div className="grid gap-3 sm:grid-cols-3">
        {metrics.map(({ icon: Icon, title, value, detail }) => <div className={card} key={title}>
          <div className="flex items-center gap-2"><Icon size={17} className="text-teal-700 dark:text-teal-300" aria-hidden="true" />{title}</div>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-1"><strong className="text-xl">{value}</strong><span>{detail}</span></div>
        </div>)}
      </div>
      <div className={card}>
        <h3 className="mb-3 flex items-center gap-2 font-semibold"><CalendarDays size={18} aria-hidden="true" />{t("inventory.printDays", "Print days")} · {days}</h3>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 xl:grid-cols-12">
          {months.map(({ start, offset, days: cells, count: total }, m) =>
            <button key={m} type="button" disabled={!total} aria-expanded={m === selected}
              aria-label={monthName.format(start) + " · " + jobs + " · " + total}
              onClick={() => setSelected(selected === m ? null : m)}
              className="app-control-focus min-w-0 rounded-xl border border-transparent p-1.5 text-xs enabled:hover:bg-teal-500/10 aria-expanded:border-teal-500 aria-expanded:bg-teal-500/10">
              <span className="flex flex-wrap justify-between gap-1"><b>{monthName.format(start)}</b>{total}</span>
              <span className="mt-2 grid grid-cols-7 grid-rows-6 gap-[2px]" aria-hidden="true">
                {cells.map((n, d) => <span key={d} title={dayName.format(new Date(year, m, d + 1)) + " · " + n}
                  className={"aspect-square rounded-[2px] " + (n ? "bg-teal-600 dark:bg-teal-300" : "bg-slate-400/20")}
                  style={{ gridColumnStart: d === 0 ? offset + 1 : undefined, opacity: n ? 0.42 + 0.58 * n / peak : 1 }} />)}
              </span>
            </button>)}
        </div>
        {selected != null && <ul className="mt-3 flex flex-wrap gap-2 border-t border-[var(--app-theme-subtle-border)] pt-3">
          {months[selected].days.map((n, d) => n > 0 && <li key={d} className="rounded-lg bg-teal-500/10 px-2 py-1">
            {dayName.format(new Date(year, selected, d + 1))} · {jobs} · <b>{n}</b></li>)}
        </ul>}
      </div>
    </> : <p>{t("dashboard.annualUsageUnavailable", "Update the host to show 12-month history.")}</p>}
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={card}>
        <h3 className="flex items-center gap-2 font-semibold"><Palette size={18} aria-hidden="true" />{t("inventory.colorPalette", "Palette")} · {colors.length}</h3>
        {!!colors.length && <div className="my-3 flex h-12 overflow-hidden rounded-xl border border-[var(--app-theme-subtle-border)]">
          {colors.map(([color, g]) => <span key={color} className="filament-segment" style={{ backgroundColor: color, flexGrow: g }} title={color + " · " + grams(g)} />)}
        </div>}
        <ol className="mt-2 grid max-h-40 grid-cols-1 gap-2 overflow-auto sm:grid-cols-2">
          {colors.map(([color, g]) => <li key={color} className="flex flex-wrap items-center gap-2 text-xs">
            <span className="size-4 rounded-full border border-slate-400/50" style={{ backgroundColor: color }} />
            <span className="font-mono">{color}</span><b>{mass(g)}</b></li>)}
        </ol>
        {!colors.length && <span>—</span>}
      </div>
      <div className={card}>
        <h3 className="flex items-center gap-2 font-semibold"><Layers size={18} aria-hidden="true" />{t("nav.projects", "Projects")}</h3>
        <p className="mt-1 text-xs">{t("inventory.localModels", "Saved in the current library")}</p>
        {projects ? <>
          <div className="my-3 grid grid-cols-2 gap-2">
            <div>{t("inventory.projectCompleted", "Completed")}<strong className="block text-2xl">{projects.completed}</strong></div>
            <div>{t("inventory.printedParts", "Parts printed")}<strong className="block text-2xl">
              {projects.known ? "≈ " + projects.parts : projects.plates ? "—" : 0}</strong>
              {projects.known < projects.plates && <small>{projects.known}/{projects.plates} · {t("printers.jobPlate", "Build plate")}</small>}</div>
          </div>
          {projects.largest && <div className="rounded-xl bg-teal-500/10 p-3">
            <span>{t("inventory.largestProject", "Largest project")} · {jobs} · {projects.largest.count}</span>
            <strong className="block">{projects.largest.name}</strong>
          </div>}
        </> : <p role="alert">{projectError}</p>}
      </div>
    </div>
  </div>;
}
