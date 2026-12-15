import { CalendarDays, Flag, Layers, Moon, Replace, Timer } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import type { Project } from "../lib/inventory_ams_projects";
import { localMinute, printCalendar, type QueuedPrint } from "../lib/inventory_print_calendar";
import { ProjectDemandPanel } from "./inventory_project_board";
import type { projectDemand } from "../lib/inventory_project_demand";

const colors = ["bg-sky-400", "bg-amber-400", "bg-teal-400", "bg-violet-400", "bg-rose-400"];
const field = "app-control-focus app-soft-control mt-1 block min-h-10 min-w-0 w-full rounded-lg border px-2 text-sm";

export function InventoryPrintCalendar({ queue, demand, onLoad, settings, onChange, children }: {
  children: ReactNode;
  queue: QueuedPrint[];
  demand: ReturnType<typeof projectDemand>;
  onLoad: (project: Project) => void;
  settings: { start: string; gap: string };
  onChange: (settings: { start: string; gap: string }) => void;
}) {
  const { t, locale } = useI18n();
  const [materials, setMaterials] = useState(false);
  const { start, gap } = settings;
  const calendar = printCalendar(queue, start, Number(gap));
  const date = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  function loadTime(index: number, start: Date) {
    const change = calendar?.entries[index - 1]?.end ?? start;
    return date.format(change) === date.format(start) ? clock.format(change) : date.format(change) + " · " + clock.format(change);
  }
  const night = t("inventory.calendarNight", "Night");
  const tab = "app-soft-control app-control-focus flex min-h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border px-2 font-semibold aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]";
  return <section data-testid="print-calendar" className="space-y-3 text-xs tabular-nums [overflow-wrap:anywhere]">
    <div className="flex gap-1.5">
      <button type="button" className={tab} aria-pressed={!materials} onClick={() => setMaterials(false)}>
        <CalendarDays size={16} className="shrink-0" aria-hidden="true" />{t("inventory.printCalendar", "Print calendar")}
      </button>
      <button type="button" className={tab} aria-pressed={materials} onClick={() => setMaterials(true)}>
        <Layers size={16} className="shrink-0" aria-hidden="true" />{t("inventory.projectDemand", "Upcoming needs")}
      </button>
    </div>
    {materials ? <ProjectDemandPanel demand={demand} /> : <div className="space-y-4 rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-[2_1_12rem]">{t("inventory.calendarStart", "Start time")}
          <input type="datetime-local" value={start} className={field} required
            onChange={event => onChange({ start: event.target.value, gap })} />
        </label>
        <label className="min-w-0 flex-[1_1_6rem]">{t("inventory.calendarGap", "Between prints (min)")}
          <input type="number" min={0} max={1440} className={field} value={gap} placeholder="0"
            onChange={event => onChange({ start, gap: event.target.value })} />
        </label>
      </div>
      {!calendar ? <p role="alert">{!start || localMinute(new Date(start)) !== start ?
        t("statistics.periodDateInvalid", "Enter valid calendar dates.") : t("inventory.calendarGap", "Between prints (min)") + " · 0–1440"}</p> : <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div aria-live="polite">
            <span className="flex items-center gap-1.5"><Flag size={14} aria-hidden="true" />{t("inventory.calendarFinish", "Estimated finish")}</span>
            <strong className="mt-1 block text-lg" data-testid="calendar-finish">{calendar.finish ?
              `${date.format(calendar.finish)} · ${clock.format(calendar.finish)}` : "—"}</strong>
          </div>
          <span className="flex items-center gap-1 rounded-full bg-indigo-400/15 px-2 py-1.5">
            <Moon size={14} aria-hidden="true" />{night} · 22–06
          </span>
        </div>
        {children}
        {calendar.days.length > 0 && <div className="max-h-[24dvh] space-y-3 overflow-y-auto">
          {calendar.days.map(day => <div key={day.date.getTime()}>
            <div className="mb-1 font-semibold">{date.format(day.date)}</div>
            <PrintDayBar day={day} queue={queue} />
          </div>)}
        </div>}
        <div className="max-h-[32dvh] divide-y divide-[var(--app-theme-subtle-border)] overflow-y-auto p-1">
          {calendar.entries.map(({ job, start: begin, end, night: overnight }, i) => (
            <button key={job.project.name} type="button" onClick={() => onLoad(job.project)}
              className="app-control-focus flex w-full items-start gap-2 rounded-lg py-2 text-left hover:bg-slate-500/10">
              <PrintNumber index={i} />
              <span className="min-w-0 flex-1 space-y-1">
                <strong className="flex flex-wrap items-center gap-1 text-sm">{job.project.name}
                  {overnight && <Moon size={14} aria-label={night} />}</strong>
                <span className="block">{date.format(begin)} · {clock.format(begin)} – {date.format(begin) !== date.format(end) && date.format(end) + " · "}{clock.format(end)}</span>
                {(i > 0 || job.loads.length > 0) && <span className="flex flex-wrap items-center gap-1 font-semibold text-amber-800 dark:text-amber-300">
                  <Replace size={13} aria-hidden="true" />{loadTime(i, begin)} · {[
                    i > 0 && t("inventory.plateChange", "Build plate change"),
                    job.loads.length > 0 && t("inventory.queueLoads", "Roll loads"),
                    job.loads.map(slot => `A${slot + 1}`).join(", "),
                  ].filter(Boolean).join(" · ")}
                </span>}
              </span>
            </button>
          ))}
          {calendar.missing && <button type="button" className="app-control-focus flex w-full gap-2 rounded-lg py-3 text-left"
            onClick={() => onLoad(calendar.missing.project)}>
            <Timer size={18} className="shrink-0" aria-hidden="true" />
            <span><strong className="block">{calendar.missing.project.name}</strong>{t("inventory.calendarMissing", "Add a print time to continue the timeline.")}</span>
          </button>}
        </div>
      </>}
    </div>}
  </section>;
}

export function PrintDayBar({ day, queue }: {
  day: NonNullable<ReturnType<typeof printCalendar>>["days"][number];
  queue: QueuedPrint[];
}) {
  return <>
    <div className="relative h-8 overflow-hidden rounded-lg bg-slate-500/15" aria-hidden="true">
      <div className="absolute inset-y-0 left-0 bg-indigo-500/25" style={{ width: `${day.ticks[0]}%` }} />
      <div className="absolute inset-y-0 right-0 bg-indigo-500/25" style={{ left: `${day.ticks[3]}%` }} />
      {day.ticks.map(tick => <div key={tick} className="absolute inset-y-0 border-l border-slate-400/40" style={{ left: `${tick}%` }} />)}
      {day.segments.map(({ index, left, width }) => (
        <div key={index} title={queue[index].project.name}
          className={`absolute inset-y-1 grid min-w-px place-items-center overflow-hidden rounded-md font-bold text-slate-950 ${colors[index % colors.length]}`}
          style={{ left: `${left}%`, width: `${width}%` }}>{width >= 9 && index + 1}</div>
      ))}
    </div>
    <div className="relative mt-1 flex justify-between text-[11px]" aria-hidden="true">
      <span>00</span>{day.ticks.slice(0, 3).map((tick, i) =>
        <span key={tick} className="absolute -translate-x-1/2" style={{ left: `${tick}%` }}>{["06", "12", "18"][i]}</span>)}<span>24</span>
    </div>
  </>;
}

export function PrintNumber({ index }: { index: number }) {
  return <span className={`grid size-6 shrink-0 place-items-center rounded-full font-bold text-slate-950 ${colors[index % colors.length]}`}>{index + 1}</span>;
}
