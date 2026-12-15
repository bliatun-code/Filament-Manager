import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import type { plateOrder } from "./project_order";
import type { ProjectPreview } from "./tauri_project_client";

export type ProjectQueue = ReturnType<typeof plateOrder>;
type Roll = ProjectQueue["jobs"][number]["rolls"][number];
type Entry = {
  index: number; copy: number; count: number; change: number; start: number; end: number;
  night: boolean; swap: boolean; loads: Roll[]; deferred: boolean;
};
export type QuietHours = { from: string; to: string };
const minute = 60000;

function timeOfDay(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : NaN;
}

export const reminderOptions = [0, 5, 10, 15, 30];
export const defaultLead = 10;
type Timing = QuietHours & { avoid: boolean; gap: string; lead?: number };
const defaults: Timing = { avoid: false, gap: "5", from: "22:00", to: "06:00" };

function validTiming(value: unknown): Timing | null {
  const item = value as Timing | null;
  if (!item || typeof item.avoid !== "boolean" || typeof item.gap !== "string" ||
    !/^\d{1,4}$/.test(item.gap) || Number(item.gap) > 1440 || typeof item.from !== "string" || typeof item.to !== "string") return null;
  if (item.lead !== undefined && !reminderOptions.includes(item.lead)) return null;
  const from = timeOfDay(item.from);
  const to = timeOfDay(item.to);
  if (!Number.isFinite(from + to) || (item.avoid && Number(item.gap) >= (from - to + 1440) % 1440)) return null;
  return item;
}

// Persist recurring preferences, never a past print's ETA or a one-off start.
export function readTiming(key: string | null, storage?: LocalPreferenceStorage) {
  return key ? readVersionedLocalPreference({ key: key + ":timing", version: 1, normalize: validTiming, fallback: defaults, storage }) : defaults;
}

export function saveTiming(key: string | null, value: Timing, storage?: LocalPreferenceStorage) {
  if (!validTiming(value)) return null;
  return !!key && writeVersionedLocalPreference({ key: key + ":timing", version: 1, normalize: validTiming, value, storage });
}

// Changes occupy the interval from the previous finish until the next
// print starts. Build daily boundaries in local time, durations in elapsed time.
function available(at: number, gap: number, from: number, to: number) {
  const base = new Date(at);
  const boundary = (day: number, minutes: number) => new Date(base.getFullYear(), base.getMonth(),
    base.getDate() + day, 0, minutes).getTime();
  for (let day = -1; day <= 2; day++) {
    const start = boundary(day, from);
    const end = boundary(day + Number(to < from), to);
    if (at < end && at + gap >= start) at = end;
  }
  return at;
}

export function reminderDue(timing: Timing, change: number | null, now: number) {
  const lead = timing.lead ?? defaultLead;
  if (!change || !(change > now && change - now <= lead * minute)) return false;
  return !timing.avoid || available(now, 0, timeOfDay(timing.from), timeOfDay(timing.to)) === now;
}

export function projectSchedule(order: ProjectQueue, plates: ProjectPreview["plates"], first: number,
  gapMinutes: number, busy: boolean, quiet: QuietHours | null, limit = 12) {
  const gap = gapMinutes * minute;
  const from = timeOfDay(quiet?.from ?? "");
  const to = timeOfDay(quiet?.to ?? "");
  if (!Number.isFinite(new Date(first).getTime()) || !Number.isInteger(gapMinutes) || gapMinutes < 0 || gapMinutes > 1440 ||
    (quiet && (!Number.isFinite(from + to) || from === to || gapMinutes >= (from - to + 1440) % 1440))) return null;
  const durations = new Map(plates.map(p => [p.index, p.seconds]));
  const entries: Entry[] = [];
  const total = order.jobs.reduce((sum, job) => sum + job.count, 0);
  let cursor = first;
  let processed = 0;
  let previous = new Set<string>();
  for (const job of order.jobs) {
    if (!job.count) continue;
    const seconds = durations.get(job.index);
    if (!seconds || !Number.isFinite(seconds) || seconds < 0) {
      return { entries, total, finish: null, missing: job.index };
    }
    const duration = seconds * 1000;
    for (let i = 0; i < job.count; i++) {
      // Never allocate an array proportional to a large production goal.
      if (!quiet && processed >= limit) {
        cursor += (job.count - i) * (duration + gap);
        processed += job.count - i;
        break;
      }
      if (processed >= 10000 && quiet) return { entries, total, finish: null };
      const swap = busy || processed > 0;
      const pause = swap ? gap : 0;
      const change = quiet ? available(cursor, pause, from, to) : cursor;
      const start = change + pause;
      const end = start + duration;
      if (!Number.isFinite(new Date(end).getTime())) return { entries, total, finish: null };
      if (entries.length < limit) {
        const rolls = job.rolls.filter(r => r.offset <= i && i < r.offset + r.copies);
        const loads = rolls.filter(r => !r.loaded && !previous.has(r.id));
        const hour = new Date(change).getHours();
        entries.push({ index: job.index, copy: i + 1, count: job.count, change, start, end, swap, loads,
          night: hour < 6 || hour >= 22, deferred: change > cursor });
        previous = new Set(rolls.map(roll => roll.id));
      }
      processed++;
      cursor = end;
    }
  }
  return { entries, total, finish: processed && Number.isFinite(new Date(cursor).getTime()) ? cursor : null };
}
