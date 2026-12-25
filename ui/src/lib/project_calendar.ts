import type { PrinterLog } from "./project_calendar_log";
import { calibrationTask, historyDesign } from "./project_history_identity";
import { validRunDetails } from "./inventory_plate_plan";
import type { GalleryRun } from "./project_gallery";
import { projectPrints, type ProjectPrint } from "./project_prints";

export type Outcome = "accepted" | "rejected" | "failed";
type LogEvent = { item?: undefined; title: string; print: Omit<ProjectPrint["print"], "index"> & { index: number | null; run: import("./tauri_printer_client").ProjectRun & { printer: string; printerId?: string } } };
export type CalendarEvent = ProjectPrint | LogEvent;

export function outcome({ print }: CalendarEvent): Outcome {
  return print.run?.failed ? "failed" : print.defect ? "rejected" : "accepted";
}

export function calendarDay(value: number | Date) {
  const date = new Date(value);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function calendarMonth(value: number | Date, offset = 0) {
  const date = new Date(value);
  return new Date(date.getFullYear(), date.getMonth() + offset, 1).getTime();
}

function offsetDay(value: number, offset: number) {
  const date = new Date(value);
  // Change the wall calendar date, not the number of elapsed hours.
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
}

// Intl.Locale exposes weekInfo as a getter in older webviews.
export function weekStart(locale: string) {
  const lang = new Intl.Locale(locale) as Intl.Locale & {
    weekInfo?: { firstDay: number }; getWeekInfo?: () => { firstDay: number };
  };
  const info = lang.getWeekInfo?.() ?? lang.weekInfo;
  return info ? info.firstDay % 7 : ["US", "BR", "CN", "TW", "JP", "KR"].includes(lang.maximize().region ?? "") ? 0 : 1;
}

function column(day: number, start: number) {
  return (new Date(day).getDay() + 7 - start) % 7;
}

export function moveDay(day: number, key: string, start: number, shift = false) {
  if (key === "PageUp" || key === "PageDown") {
    const month = calendarMonth(day, (key === "PageUp" ? -1 : 1) * (shift ? 12 : 1));
    const end = offsetDay(calendarMonth(month, 1), -1);
    return Math.min(offsetDay(month, new Date(day).getDate() - 1), end);
  }
  const offsets = new Map([["ArrowLeft", -1], ["ArrowRight", 1], ["ArrowUp", -7], ["ArrowDown", 7],
    ["Home", -column(day, start)], ["End", 6 - column(day, start)]]);
  const offset = offsets.get(key);
  return offset == null ? undefined : offsetDay(day, offset);
}

export function calendarWeeks(month: number, start: number) {
  const first = calendarMonth(month);
  const end = calendarMonth(first, 1);
  const weeks: number[][] = [];
  for (let day = offsetDay(first, -column(first, start)); day < end; day = offsetDay(day, 7))
    weeks.push(Array.from({ length: 7 }, (_, i) => offsetDay(day, i)));
  return weeks;
}

function calendarEvents(runs: GalleryRun[], logs: PrinterLog[], ignored?: ReadonlySet<string>) {
  const events: CalendarEvent[] = projectPrints(runs);
  if (!logs.length) return events;
  const seen = new Set(events.map(event => event.print.run?.id));
  for (const { runs: records, printer, printerId } of logs) {
    for (const run of records) {
      const at = Date.parse(run.finished);
      if (!run.id || seen.has(run.id) || ignored?.has(run.id) || !Number.isFinite(at) ||
          typeof run.success !== "boolean" || !validRunDetails(run) ||
          calibrationTask(run.name) || calibrationTask(run.file)) continue;
      seen.add(run.id);
      // Never infer a project from the name. Only approved links are clickable.
      const title = historyDesign({ filename: run.file ?? "", historyName: run.name ?? undefined, printer, plates: [] });
      events.push({ title, print: {
        at, index: run.plate, defect: null, position: 0,
        run: { ...run, printer, printerId, failed: !run.success },
      } });
    }
  }
  return events.sort((a,b) => b.print.at - a.print.at);
}

export function printCalendar(runs: GalleryRun[], logs: PrinterLog[] = [], ignored?: ReadonlySet<string>) {
  const days = new Map<number, CalendarEvent[]>();
  const months = new Map<number, { days: number; last: number; accepted: number; rejected: number; failed: number }>();
  for (const event of calendarEvents(runs, logs, ignored)) {
    const day = calendarDay(event.print.at);
    const month = calendarMonth(day);
    const total = months.get(month) ?? { days: 0, last: day, accepted: 0, rejected: 0, failed: 0 };
    const events = days.get(day) ?? [];
    if (!events.length) total.days++;
    events.push(event);
    days.set(day, events);
    total[outcome(event)]++;
    months.set(month, total);
  }
  return { days, months, latest: days.keys().next().value };
}
