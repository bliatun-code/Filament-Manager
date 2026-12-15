import assert from "node:assert/strict";
import test from "node:test";
import { localMinute, printCalendar, type QueuedPrint } from "./inventory_print_calendar";

function job(minutes: number): QueuedPrint {
  return { project: { minutes } } as QueuedPrint;
}

test("print timeline splits midnight, includes only intervening pauses and flags night work", () => {
  const plan = printCalendar([job(395), job(335)], "2026-12-13T16:00", 15);
  assert.ok(plan?.finish);
  assert.equal(localMinute(plan.entries[1].start), "2026-12-13T22:50");
  assert.equal(localMinute(plan.finish), "2026-12-14T04:25");
  assert.deepEqual(plan.days.map(day => day.segments.map(segment => segment.index)), [[0, 1], [1]]);
  assert.deepEqual(plan.entries.map(entry => entry.night), [true, true]);
  assert.equal(printCalendar([job(960)], "2026-12-13T06:00", 0)?.entries[0].night, false);
  assert.equal(printCalendar([job(60)], "2026-12-13T23:00", 0)?.days.length, 1);
});

test("missing duration stops the timeline without inventing later start or finish times", () => {
  const missing = job(0);
  const plan = printCalendar([job(30), missing, job(40)], "2026-12-13T12:00", 5);
  assert.equal(plan?.entries.length, 1);
  assert.equal(plan?.missing, missing);
  assert.equal(plan?.finish, null);
  assert.equal(printCalendar([], "2026-02-30T08:00", 0), null);
  assert.equal(printCalendar([], "", 0), null);
  assert.equal(printCalendar([], "2026-12-13T08:00", -1), null);
});

test("elapsed time and day widths follow local clock changes in Oslo", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "Europe/Oslo";
    assert.equal(printCalendar([job(30)], "2026-03-29T02:30", 0), null);
    const spring = printCalendar([job(120)], "2026-03-29T01:30", 0);
    assert.ok(spring?.finish);
    assert.equal(localMinute(spring.finish), "2026-03-29T04:30");
    assert.ok(Math.abs(spring.days[0].segments[0].width - 200 / 23) < 0.001);
    const autumn = printCalendar([job(180)], "2026-10-25T01:30", 0);
    assert.ok(autumn?.finish);
    assert.equal(localMinute(autumn.finish), "2026-10-25T03:30");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
