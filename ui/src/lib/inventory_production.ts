import type { StockShade } from "./inventory_color_map";
import type { printCalendar } from "./inventory_print_calendar";
import { projectDemand } from "./inventory_project_demand";

type Calendar = NonNullable<ReturnType<typeof printCalendar>>;

export function dayStart(value: Date) {
  return new Date(value).setHours(0, 0, 0, 0);
}

export function productionDay(calendar: Calendar, selected: number, stock: ReadonlyMap<string, StockShade>) {
  const day = calendar.days.find(item => item.date.getTime() === selected);
  const next = new Date(selected).setHours(24, 0, 0, 0);
  const jobs = (day?.segments ?? []).map(({ index }) => ({ ...calendar.entries[index], index }));
  let minutes = 0;
  for (const job of jobs) {
    minutes += (Math.min(next, job.end.getTime()) - Math.max(selected, job.start.getTime())) / 60000;
  }
  // Account for the whole roll requirement once, even for multi-day jobs.
  const demand = projectDemand(jobs.filter(entry => entry.start.getTime() >= selected)
    .map(entry => entry.job.project), stock);
  // A change can fall on a different day from either print, e.g. a gap
  // starting at midnight, so include change-only days in the picker.
  const dates = new Set(calendar.days.map(item => item.date.getTime()));
  const changes = calendar.entries.flatMap(({ job, start }, index) => {
    if (!index && !job.loads.length) return [];
    const time = calendar.entries[index - 1]?.end ?? start;
    const date = dayStart(time);
    dates.add(date);
    return date === selected ? [{ job, time, plate: index > 0 }] : [];
  });
  const loads = changes.reduce((n, change) => n + change.job.loads.length, 0);
  return { day, dates, jobs, minutes, demand, changes, loads };
}
