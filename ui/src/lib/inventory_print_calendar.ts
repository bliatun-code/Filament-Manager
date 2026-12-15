import type { printQueue } from "./inventory_print_queue";

export type QueuedPrint = ReturnType<typeof printQueue>["queue"][number];
type Segment = { index: number; left: number; width: number };
type Day = { date: Date; ticks: number[]; segments: Segment[] };
type Entry = { job: QueuedPrint; start: Date; end: Date; night: boolean };

export function localMinute(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function calendarStart(start: string, gap: number) {
  const cursor = new Date(start);
  if (!Number.isFinite(cursor.getTime()) || localMinute(cursor) !== start ||
      !Number.isInteger(gap) || gap < 0 || gap > 1440) return null;
  return cursor;
}

export function printCalendar(queue: QueuedPrint[], start: string, gap: number) {
  const first = calendarStart(start, gap);
  if (!first) return null;
  let cursor = first;
  const days = new Map<number, Day>();
  const entries: Entry[] = [];
  for (const [index, job] of queue.entries()) {
    if (!job.project.minutes) break;
    const end = new Date(cursor.getTime() + job.project.minutes * 60000);
    let night = false;
    // Durations use elapsed minutes. Day boundaries follow local time, including
    // the shorter and longer days when daylight saving time changes.
    const date = new Date(cursor);
    date.setHours(0, 0, 0, 0);
    while (date < end) {
      const midnight = date.getTime();
      const at = (hour: number) => new Date(midnight).setHours(hour, 0, 0, 0);
      const next = at(24);
      const from = Math.max(midnight, cursor.getTime());
      const to = Math.min(next, end.getTime());
      const percent = (ms: number) => 100 * (ms - midnight) / (next - midnight);
      const day = days.get(midnight) ?? {
        date: new Date(midnight), ticks: [6, 12, 18, 22].map(hour => percent(at(hour))), segments: [],
      };
      if (from < at(6) || to > at(22)) night = true;
      day.segments.push({ index, left: percent(from), width: percent(to) - percent(from) });
      days.set(midnight, day);
      date.setTime(next);
    }
    entries.push({ job, start: cursor, end, night });
    cursor = new Date(end.getTime() + gap * 60000);
  }
  const missing = queue[entries.length];
  return { days: [...days.values()], entries, missing, finish: missing ? null : entries.at(-1)?.end };
}
