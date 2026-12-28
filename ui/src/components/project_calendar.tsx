import { ContentState } from "./feedback_content";
import { useEffect, useState, useMemo, useRef, type KeyboardEvent } from "react";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, CircleAlert, CircleX, History, Printer } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { useLocalToday } from "../lib/use_local_today";
import type { GalleryRun } from "../lib/project_gallery";
import { calendarDay, calendarMonth, calendarWeeks, moveDay, outcome, printCalendar, weekStart, type CalendarEvent } from "../lib/project_calendar";
import { printArtwork } from "../lib/project_prints";
import type { Albums } from "../lib/project_photos";
import { formatDisplayGrams } from "../lib/number_display";
import { readCalendarLog, type PrinterLog } from "../lib/project_calendar_log";
import type { LibrarySyncPageState } from "../lib/library_sync_state";
import { ProjectThumbnail } from "./project_thumbnail";
import { UsageRecovery } from "./printer_usage_recovery";
import { eligibleUsage } from "../lib/project_usage";
import type { ProjectRepository } from "../lib/project_repository";
import type { ProjectPrinters } from "../lib/project_printers";
import { InventorySwatchChip } from "./inventory_swatch_chip";

const control = "app-control-focus app-soft-control inline-flex min-h-10 max-w-full items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold";
const tone = {
  accepted: "bg-emerald-500/15 text-emerald-900 dark:text-emerald-200",
  rejected: "bg-amber-500/15 text-amber-900 dark:text-amber-200",
  failed: "bg-rose-500/15 text-rose-900 dark:text-rose-200",
};

type Props = {
  db: ProjectRepository; source: LibrarySyncPageState; printers: ProjectPrinters; ignored: ReadonlySet<string>;
  showLog: boolean; toggleLog: (enabled: boolean) => void;
  runs: GalleryRun[]; albums?: Albums; day?: number; select: (day: number) => void; open: (item: GalleryRun, trigger: HTMLButtonElement) => void;
};

function DayJob({ event, printers, albums, open }: Pick<Props, "albums" | "open" | "printers"> & { event: CalendarEvent }) {
  const { t, locale } = useI18n();
  const { print, item } = event;
  const { index, at, defect } = print;
  const run = print.run && !item ? printers.run(print.run) : print.run;
  const log = t("dashboard.printerHistory", "Print history");
  const artwork = item ? printArtwork(item, albums, print.index ?? undefined) :
    { title: event.title || run?.printer || log, image: null, personal: false };
  const time = new Date(at);
  const status = outcome(event);
  const result = status === "failed" ? t("printers.failed", "Failed") : status === "rejected"
    ? defect === "color" ? t("inventory.wrongColor", "Wrong color") : t("inventory.misprint", "Misprint")
    : t("inventory.projectCompleted", "Completed");
  const row = "surface-subtle flex w-full min-w-0 items-start gap-3 rounded-xl p-3 text-left text-xs";
  const content = <>
    <ProjectThumbnail className="size-14 rounded-lg" artwork={artwork} />
    <span className="grid min-w-0 flex-1 gap-1.5">
      <span className="flex flex-wrap items-center gap-2">
        <time dateTime={time.toISOString()} className="font-semibold tabular-nums">
          {time.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
        </time>
        <span className={"rounded-lg px-2 py-0.5 font-semibold " + tone[status]}>{result}</span>
        {item && <ArrowUpRight aria-hidden="true" className="ml-auto shrink-0" size={15} />}
      </span>
      <strong className="text-sm leading-snug">{artwork.title}</strong>
      <span>{index != null && <>{t("printers.jobPlate", "Build plate")} {index} · </>}{item
        ? t("inventory.productionRun", "Production run") + " " + (item.round + 1) : log}</span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{run?.printer || t("statistics.valueCostSourceManual", "Manual job")}</span>
        {run?.grams != null && <span>{run.estimated !== false && "≈ "}{formatDisplayGrams(run.grams, locale, { maximumFractionDigits: 2 })}</span>}
        {!!run?.colors?.length && <span className="flex -space-x-0.5">
          {[...new Set(run.colors)].slice(0, 8).map(color => <InventorySwatchChip swatchColor={color} title={color} key={color} className="size-3.5 rounded-full border" />)}
        </span>}
      </span>
    </span>
  </>;
  return item ? <button type="button" data-project-link={[item.project.digest, item.round, index, at, print.position].join(":")}
    onClick={e => open(item, e.currentTarget)}
    className={row + " app-control-focus hover:border-[var(--app-theme-accent)]"}>{content}</button> : <div className={row}>{content}</div>;
}

export default function ProjectCalendar({ runs, albums, day, select, open, source, db, printers, ignored, showLog, toggleLog }: Props) {
  const { locale, t } = useI18n();
  const grid = useRef<HTMLTableElement>(null);
  const today = calendarDay(useLocalToday());
  const [revision, reload] = useState(0);
  const [log, setLog] = useState<{ logs: PrinterLog[]; incomplete: boolean }>();
  useEffect(() => {
    if (!showLog) return;
    let active = true;
    void readCalendarLog(source).catch(() => ({ logs: [], incomplete: true })).then(value => {
      if (active) setLog(value);
    });
    return () => { active = false; };
  }, [showLog, source, revision]);
  const { months, days, latest } = useMemo(() => printCalendar(runs, showLog ? log?.logs : undefined, ignored),
    [runs, log, showLog, ignored]);
  const selected = day ?? latest ?? today;
  const month = calendarMonth(selected);
  const start = weekStart(locale);
  const weeks = calendarWeeks(month, start);
  const summary = months.get(month);
  const selectedEvents = days.get(selected) ?? [];
  const monthLabel = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const full = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
  const jobs = t("printers.jobs", "Jobs");
  const results = {
    accepted: t("inventory.projectCompleted", "Completed"), rejected: t("inventory.misprint", "Misprint"),
    failed: t("printers.failed", "Failed"),
  };
  function travel(event: KeyboardEvent<HTMLButtonElement>, date: number) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const to = moveDay(date, event.key, start, event.shiftKey);
    if (to == null) return;
    event.preventDefault();
    select(to);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus());
  }
  function go(offset: number) {
    const to = calendarMonth(month, offset);
    select(months.get(to)?.last ?? to);
  }
  return <section data-testid="project-calendar" className="grid min-w-0 items-start gap-4 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1.75fr)_minmax(19rem,1fr)]">
    <div className="calendar-panel surface-card min-w-0 space-y-3 rounded-2xl p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={control + " w-10 !px-0"} aria-label={monthLabel.format(calendarMonth(month,-1))}
          onClick={() => go(-1)}><ChevronLeft size={18} aria-hidden="true" /></button>
        <select aria-label={t("inventory.jumpPrintMonth", "Jump to a month with prints")}
          value={month} className={control + " min-w-0 max-w-[calc(100%-6.5rem)]"}
          onChange={e => { const to = Number(e.target.value); select(months.get(to)?.last ?? to); }}>
          {!summary && <option value={month}>{monthLabel.format(month)}</option>}
          {[...months.keys()].map(value => <option key={value} value={value}>{monthLabel.format(value)}</option>)}
        </select>
        <button type="button" className={control + " w-10 !px-0"} aria-label={monthLabel.format(calendarMonth(month,1))}
          onClick={() => go(1)}><ChevronRight size={18} aria-hidden="true" /></button>
        <button type="button" className={control + " ml-auto"} onClick={() => select(today)}>{t("inventory.productionToday", "Today")}</button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs tabular-nums">
        <span>{t("inventory.printDays", "Print days")} · <b>{summary?.days ?? 0}</b></span>
        <span className="inline-flex items-center gap-1"><Check size={14} aria-hidden="true" />{results.accepted} · <b>{summary?.accepted ?? 0}</b></span>
        {!!summary?.rejected && <span className="inline-flex items-center gap-1"><CircleAlert size={14} aria-hidden="true" />{results.rejected} · <b>{summary.rejected}</b></span>}
        {!!summary?.failed && <span className="inline-flex items-center gap-1"><CircleX size={14} aria-hidden="true" />{results.failed} · <b>{summary.failed}</b></span>}
      </div>
      <table ref={grid} role="grid" aria-label={monthLabel.format(month)} className="w-full table-fixed border-separate border-spacing-0.5 text-sm">
        <thead><tr>{weeks[0].map(date => <th className="pb-1 text-xs font-medium" key={date} scope="col">{weekday.format(date)}</th>)}</tr></thead>
        <tbody>{weeks.map(week => <tr key={week[0]}>{week.map(date => {
          const events = days.get(date) ?? [];
          const active = selected === date;
          const inside = calendarMonth(date) === month;
          const hasError = events.some(e => outcome(e) !== "accepted");
          const preview = events.find(e => e.item && outcome(e) === "accepted") ?? events.find(e => e.item);
          const art = preview?.item && printArtwork(preview.item, albums, preview.print.index);
          const status = [...new Set(events.map(outcome))].map(key => results[key]).join(", ");
          const description = full.format(date) + (events.length ? " · " + jobs + " " + events.length + " · " + status : "");
          return <td key={date} aria-selected={active} className="relative p-0">
            <button type="button" tabIndex={active ? 0 : -1} aria-label={description} title={description}
              aria-current={date === today ? "date" : undefined} onClick={e => { select(date); e.currentTarget.focus(); }}
              onKeyDown={event => travel(event, date)}
              className={"app-control-focus relative flex h-16 w-full min-w-0 flex-col items-center justify-between rounded-xl border p-1 tabular-nums transition sm:h-20 " +
                (active ? "border-[var(--app-theme-accent)] bg-sky-500/15 ring-1 ring-[var(--app-theme-accent)]" :
                  inside ? "border-[var(--app-theme-subtle-border)] hover:bg-sky-500/10" : "border-transparent opacity-80 hover:bg-sky-500/10")}>
              <span className={"grid h-6 min-w-6 place-items-center rounded-full text-xs " + (date === today ? "bg-sky-700 font-bold text-white" : events.length ? "font-bold" : "")}>
                {new Date(date).getDate()}
              </span>
            </button>
            {!!events.length && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-1.5 flex items-center justify-center gap-1">
              {art?.image && <span className="calendar-preview hidden sm:block"><ProjectThumbnail artwork={art} className="size-8 rounded-lg" /></span>}
              <span className={"inline-flex min-w-5 items-center justify-center gap-0.5 rounded-md px-1 text-xs font-semibold " +
                (hasError ? tone.rejected : tone.accepted)}>
                {hasError && <CircleAlert size={12} aria-hidden="true" className="hidden md:block" />}{events.length}
              </span>
            </span>}
          </td>;
        })}</tr>)}</tbody>
      </table>
      <label className="flex min-h-10 items-center gap-2 border-t border-[var(--app-theme-subtle-border)] pt-2 text-sm">
        <input type="checkbox" className="size-4 shrink-0" checked={showLog}
          onChange={e => { setLog(undefined); toggleLog(e.target.checked); }} />
        {t("inventory.calendarLog", "Also show recent printer jobs without adding them to Projects")}
      </label>
      {showLog && !log && <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}
      {showLog && log?.incomplete && <p role="alert">{t("dashboard.printerHistory", "Print history")} · {t("errors.requestFailed", "The request could not be completed.")}</p>}
    </div>
    <aside className="surface-card min-w-0 space-y-3 rounded-2xl p-4">
      <h3 className="font-semibold first-letter:uppercase" aria-live="polite">{full.format(selected)}</h3>
      {selectedEvents.length ? <ol className="space-y-2">
        {selectedEvents.map((event, i) => <li key={event.print.run?.id ?? "copy-" + i}>
          <DayJob event={event} printers={printers} albums={albums} open={(item, trigger) => {
            select(selected);
            open(item, trigger);
          }} />
          {!event.item && event.print.run?.printerId && eligibleUsage(event.print.run) &&
            <UsageRecovery source={source} db={db} jobs={[{ printerId: event.print.run.printerId, printer: event.print.run.printer, run: event.print.run }]}
              changed={() => reload(n => n + 1)} />}
        </li>)}
      </ol> : <div className="space-y-4 py-5 text-center text-sm">
        <Printer size={24} className="mx-auto" aria-hidden="true" />
        <p>{t("inventory.noPrintsDay", "No prints recorded on this day.")}</p>
        {latest != null && <button type="button" className={control} onClick={() => select(latest)}>
          <History size={16} aria-hidden="true" />{t("inventory.lastPrintDay", "Last print day")}
        </button>}
      </div>}
    </aside>
  </section>;
}
