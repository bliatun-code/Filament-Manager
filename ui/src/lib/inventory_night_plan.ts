import { calendarStart, localMinute, type QueuedPrint } from "./inventory_print_calendar";
import { visitQueueOrders } from "./inventory_print_queue";

type Option = {
  queue: QueuedPrint[];
  start: Date;
  finish: Date;
  loads: number;
  nightLoads: number;
  nightPlates: number;
  visits: number;
};

function loadEvents(queue: QueuedPrint[], gap: number) {
  let elapsed = 0;
  const events = [];
  for (const [i, job] of queue.entries()) {
    // The calendar places each swap at the beginning of the inter-print gap.
    if (i || job.loads.length) events.push({ plate: i > 0, offset: elapsed * 60000, count: job.loads.length });
    elapsed += job.project.minutes + (i ? gap : 0);
  }
  return { events, duration: elapsed * 60000 };
}

function countNight(events: ReturnType<typeof loadEvents>["events"], start: number) {
  let nightLoads = 0;
  let nightPlates = 0;
  let visits = 0;
  for (const event of events) {
    const hour = new Date(start + event.offset).getHours();
    if (hour >= 22 || hour < 6) {
      nightLoads += event.count;
      if (event.plate) nightPlates++;
      visits++;
    }
  }
  return { nightLoads, nightPlates, visits };
}

export function nightPlan(queue: QueuedPrint[], initial: (string | null)[], start: string, gap: number) {
  const first = calendarStart(start, gap);
  if (!first || !queue.length || queue.some(job => !job.project.minutes)) return null;
  const { events, duration } = loadEvents(queue, gap);
  const base = first.getTime();
  const original: Option = {
    queue, start: first, finish: new Date(base + duration),
    loads: events.reduce((sum, event) => sum + event.count, 0),
    ...countNight(events, base),
  };
  let best = original;
  if (!original.visits) return { original, best };

  // A delayed start can improve the score only as a change crosses local 06:00.
  // Cache those boundaries by elapsed offset across permutations.
  const mornings = new Map<number, number[]>();
  function candidates(offset: number) {
    const cached = mornings.get(offset);
    if (cached) return cached;
    const times: number[] = [];
    const dawn = new Date(base + offset);
    dawn.setHours(6, 0, 0, 0);
    while (dawn.getTime() - offset <= base + 86400000) {
      const time = dawn.getTime() - offset;
      // datetime-local cannot represent the second occurrence of a repeated hour.
      if (time > base && new Date(localMinute(new Date(time))).getTime() === time) times.push(time);
      dawn.setDate(dawn.getDate() + 1);
    }
    mornings.set(offset, times);
    return times;
  }
  function consider(order: QueuedPrint[], loads: number) {
    const { events } = loadEvents(order, gap);
    const times = new Set([base]);
    if (best.visits || best.start.getTime() !== base) {
      for (const event of events) for (const time of candidates(event.offset)) times.add(time);
    }
    for (const time of times) {
      const night = countNight(events, time);
      // A plate swap and several rolls at the same time require one visit.
      const difference = night.visits - best.visits || night.nightPlates - best.nightPlates ||
        night.nightLoads - best.nightLoads;
      if (difference > 0 || (difference === 0 && (best === original || time > best.start.getTime() ||
          (time === best.start.getTime() && loads >= best.loads)))) continue;
      best = { queue: order, loads, ...night, start: new Date(time), finish: new Date(time + duration) };
    }
  }
  consider(queue, original.loads);
  if (queue.length > 1) visitQueueOrders(queue, initial, consider,
    count => best.visits === 0 && best.start.getTime() === base && count >= best.loads);
  return { original, best };
}
