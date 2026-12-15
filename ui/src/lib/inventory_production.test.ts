import assert from "node:assert/strict";
import test from "node:test";
import { initialPlan } from "./inventory_ams_plan";
import { printCalendar, type QueuedPrint } from "./inventory_print_calendar";
import { dayStart, productionDay } from "./inventory_production";

function job(name: string, minutes: number, amount: string): QueuedPrint {
  const key = "#426699";
  const plan = initialPlan([key]);
  plan.rolls[key] = name;
  plan.grams[key] = amount;
  return { loads: [0], issues: [], project: { name, minutes, plan, colors: [key], costs: [], valued: 0, motif: "orbit" } };
}

test("daily totals split overnight time but count filament once, on the start day", () => {
  const calendar = printCalendar([job("A", 395, "481"), job("B", 335, "315,25")], "2026-12-13T16:00", 15);
  assert.ok(calendar);
  const first = productionDay(calendar, dayStart(new Date("2026-12-13T16:00")), new Map());
  const next = productionDay(calendar, dayStart(new Date("2026-12-14T05:00")), new Map());
  assert.equal(first.minutes, 465);
  assert.equal(first.demand.needed, 796.25);
  assert.equal(first.loads, 2);
  assert.equal(next.minutes, 265);
  assert.equal(next.demand.needed, 0);
  assert.equal(next.loads, 0);
  assert.equal(next.jobs[0].index, 1);
});

test("a midnight roll change gets its own day even when printing pauses for a full day", () => {
  const calendar = printCalendar([job("A", 60, "10"), job("B", 40, "30")], "2026-12-31T23:00", 1440);
  assert.ok(calendar);
  const midnight = dayStart(new Date("2027-01-01T00:00"));
  const pause = productionDay(calendar, midnight, new Map());
  assert.ok(pause.dates.has(midnight));
  assert.equal(pause.loads, 1);
  assert.equal(pause.jobs.length, 0);
  assert.equal(pause.changes[0].time.getTime(), midnight);
  assert.equal(pause.changes[0].job.project.name, "B");
  assert.equal(pause.demand.needed, 0);
});

test("missing estimates do not introduce speculative material needs or roll changes", () => {
  const calendar = printCalendar([job("A", 0, "70"), job("B", 40, "20")], "2026-12-13T16:00", 0);
  assert.ok(calendar);
  const day = productionDay(calendar, dayStart(new Date("2026-12-13T16:00")), new Map());
  assert.equal(day.jobs.length, 0);
  assert.equal(day.demand.needed, 0);
  assert.equal(day.loads, 0);
});

test("the next plate requires a visit even if the same rolls stay loaded", () => {
  const second = { ...job("B", 30, "20"), loads: [] };
  const calendar = printCalendar([job("A", 90, "10"), second], "2026-12-13T20:45", 10);
  assert.ok(calendar);
  const day = productionDay(calendar, dayStart(new Date("2026-12-13T20:45")), new Map());
  assert.equal(day.changes.length, 2);
  assert.equal(day.changes[1].plate, true);
  assert.equal(day.changes[1].time.getHours(), 22);
  assert.equal(day.changes[1].time.getMinutes(), 15);
  assert.equal(day.loads, 1);
});
