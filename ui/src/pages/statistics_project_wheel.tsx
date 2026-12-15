import { useState } from "react";
import { CalendarDays, ChartPie, Trophy } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { productionAnalysis } from "../lib/project_analysis";
import type { StatisticsPeriod } from "../lib/tauri_client";
import { calendarYear } from "../lib/print_year";

type Months = ReturnType<typeof productionAnalysis>["months"];

function point(index: number, radius: number) {
  const angle = index * Math.PI / 6;
  return [160 + radius * Math.sin(angle), 160 - radius * Math.cos(angle)];
}

function sector(index: number, radius: number) {
  const start = index - 0.47;
  const end = index + 0.47;
  return `M ${point(start, 62)} L ${point(start, radius)}
    A ${radius} ${radius} 0 0 1 ${point(end, radius)}
    L ${point(end, 62)} A 62 62 0 0 0 ${point(start, 62)} Z`;
}

export default function ProjectWheel({ months, years, period, onYear }: {
  months: Months; years: number[]; period: StatisticsPeriod; onYear: (year: number) => void;
}) {
  const { t, locale } = useI18n();
  const [selection, select] = useState<number>();
  const title = t("inventory.printYear", "My print year");
  const jobs = t("printers.jobs", "Jobs");
  const monthName = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
  const short = new Intl.DateTimeFormat(locale, { month: "short" });
  const peak = (rows: Months) => rows.reduce((best, row) => row.total.count > best.total.count ? row : best, rows[0]);
  const selected = months.find(row => row.month === selection) ?? peak(months);
  const year = selected && new Date(selected.month).getFullYear();
  const grouped = new Map<number, Months>();
  for (const row of months) {
    const y = new Date(row.month).getFullYear();
    const rows = grouped.get(y) ?? [];
    rows.push(row);
    grouped.set(y, rows);
  }
  const rows = grouped.get(year) ?? [];
  const best = peak(rows);
  const fullYear = years.find(y => {
    const range = calendarYear(y);
    return Date.parse(range.start_at_utc) === Date.parse(period.start_at_utc) &&
      Date.parse(range.end_at_utc) === Date.parse(period.end_at_utc);
  });
  const segments = Array.from({ length: 12 }, (_, i) => {
    const date = new Date(year, i, 1);
    const row = rows.find(item => item.month === date.getTime());
    return { date, row, index: i };
  });
  return <section data-testid="project-wheel" className="surface-card min-w-0 rounded-2xl p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-semibold"><ChartPie size={18} aria-hidden="true" />
        {title} · {t("nav.projects", "Projects")}</h3>
      <select aria-label={title} className="app-soft-control app-control-focus min-h-10 max-w-full rounded-xl border px-3 font-semibold"
        value={fullYear ?? ""} onChange={e => onYear(Number(e.target.value))}>
        {!fullYear && <option value="" disabled>{t("statistics.periodTitle", "Reporting period")}</option>}
        {years.map(y => <option key={y} value={y}>{short.format(new Date(y, 0))} – {short.format(new Date(y, 11))} {y}</option>)}
      </select>
    </div>
    {selected && <>
      {grouped.size > 1 && <div className="mt-3 flex flex-wrap gap-2">
        {[...grouped].map(([y, items]) => <button key={y} type="button" aria-pressed={y === year}
          className="app-soft-control app-control-focus rounded-xl border px-3 py-2 aria-pressed:border-teal-500"
          onClick={() => select(peak(items).month)}>{y} · {jobs} · {items.reduce((sum, row) => sum + row.total.count, 0)}</button>)}
      </div>}
      <div className="mt-3 grid items-center gap-5 md:grid-cols-[minmax(240px,2fr)_minmax(0,3fr)]">
        <div className="relative mx-auto aspect-square w-full max-w-[340px]">
          <svg aria-hidden="true" className="absolute inset-0 w-full" viewBox="0 0 320 320">
            {segments.map(({ index, row }) => <g key={index}>
              <path d={sector(index, 119)} className="fill-slate-400/15" />
              {row && <path d={sector(index, 69 + 50 * row.total.count / best.total.count)}
                className={row === selected ? "fill-sky-500" : "fill-teal-500"} />}
              {row && <path d={sector(index, 119)} className="cursor-pointer fill-transparent hover:fill-sky-500/15"
                onClick={() => select(row.month)} />}
            </g>)}
          </svg>
          <div className="pointer-events-none absolute inset-[32%] flex flex-col items-center justify-center">
            <b className="text-lg">{year}</b>
            <span className="text-xs">{jobs}</span>
            <strong className="text-2xl">{rows.reduce((sum, row) => sum + row.total.count, 0)}</strong>
          </div>
          {segments.map(({ index, row, date }) => {
            const [x, y] = point(index, 138);
            return <button key={index} type="button" disabled={!row} aria-pressed={row === selected}
              aria-label={monthName.format(date) + " · " + jobs + " · " + (row?.total.count ?? 0)}
              className="app-control-focus absolute flex h-[13%] w-[14%] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-xl text-[11px] font-semibold leading-tight enabled:cursor-pointer enabled:hover:bg-sky-500/15 disabled:opacity-50 aria-pressed:bg-sky-500/20 aria-pressed:ring-1 aria-pressed:ring-sky-500"
              style={{ left: x / 3.2 + "%", top: y / 3.2 + "%" }} onClick={() => select(row?.month)}>
              <span className="max-w-full truncate">{short.format(date)}</span>
              {row && <b>{row.total.count}</b>}
            </button>;
          })}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 aria-live="polite" className="text-lg font-semibold capitalize">{monthName.format(selected.month)}</h4>
            <button type="button" onClick={() => select(best.month)}
              className="app-control-focus flex items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold hover:bg-amber-500/20">
              <Trophy size={16} aria-hidden="true" className="text-amber-600 dark:text-amber-400" />
              {short.format(best.month)} · {jobs} · {best.total.count}
            </button>
          </div>
          <div className="my-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span>{jobs} · <b>{selected.total.count}</b></span>
            <span className="flex items-center gap-1"><CalendarDays size={14} aria-hidden="true" />
              {t("inventory.printDays", "Print days")} · <b>{selected.days}</b></span>
            <span>{t("inventory.printWaste", "Print waste")} · <b>{selected.waste.count}</b></span>
          </div>
          <ol className="max-h-56 space-y-3 overflow-auto py-1">
            {selected.projects.map(project => <li key={project.digest}>
              <div className="flex justify-between gap-2"><span>{project.name}</span><b>{project.count}</b></div>
              <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-400/15">
                <div className="h-full rounded-full bg-sky-500" style={{ width: project.count / selected.total.count * 100 + "%" }} />
              </div>
            </li>)}
          </ol>
        </div>
      </div>
    </>}
  </section>;
}
