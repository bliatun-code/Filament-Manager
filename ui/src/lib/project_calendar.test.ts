import assert from "node:assert/strict";
import test from "node:test";
import type { GalleryRun } from "./project_gallery";
import { calendarDay, calendarMonth, calendarWeeks, moveDay, printCalendar, weekStart } from "./project_calendar";

const at = (year: number, month: number, date: number, hour = 0) => new Date(year, month - 1, date, hour).getTime();
const dec = at(2026, 12, 1);
const first = at(2027, 1, 1);
const project = { digest: "a".repeat(64), filename: "Snowman.3mf", plates: [], printer: null };
function history(...prints: GalleryRun["history"]["prints"]): GalleryRun {
  return { project, row: { scope: "library", project, saved: 1, archived: false },
    round: 0, past: false, history: { prints } };
}
function job(id: string, time: number, failed = false) {
  return { at: time, position: 0, index: 1, defect: null,
    run: { id, printer: "P1S", finished: new Date(time).toISOString(), failed, grams: 5 } };
}

test("calendar counts each session once, preserving distinct outcomes, rounds and local month boundaries", () => {
  const old = job("a", first - 1);
  const duplicate = history(old);
  duplicate.past = true;
  const manual = { ...job("b", first), run: undefined };
  const { days, months, latest } = printCalendar([duplicate, history(manual, old, manual,
    job("c", first, true), { ...job("d", first + 86400000), defect: "color" })]);
  assert.equal(latest, at(2027, 1, 2));
  assert.deepEqual([...months.keys()], [first, dec]);
  assert.deepEqual(months.get(dec), { days: 1, last: at(2026, 12, 31), accepted: 1, rejected: 0, failed: 0 });
  assert.deepEqual(months.get(first), { days: 2, last: latest, accepted: 2, rejected: 1, failed: 1 });
  assert.equal(days.get(first)?.length, 3);
  assert.equal(days.get(calendarDay(first - 1))?.[0].item.past, true);
  assert.equal(printCalendar([]).latest, undefined);
});

test("local weeks have no duplicate or missing day across time changes, leap years or month lengths", () => {
  assert.equal(weekStart("nb"), 1);
  assert.equal(weekStart("en-US"), 0);
  for (const start of [0, 1, 6]) {
    for (let i = -36; i <= 12; i++) {
      const month = calendarMonth(dec, i);
      const weeks = calendarWeeks(month, start);
      const days = weeks.flat();
      assert.ok(weeks.length >= 4 && weeks.length <= 6);
      assert.equal(new Date(days[0]).getDay(), start);
      assert.equal(days.length, new Set(days).size);
      const dates = days.filter(d => calendarMonth(d) === month);
      assert.equal(dates.length, new Date(calendarMonth(month, 1) - 1).getDate());
      dates.forEach((d, index) => assert.equal(new Date(d).getDate(), index + 1));
    }
  }
  assert.equal(calendarDay(at(2026, 3, 29, 23)), at(2026, 3, 29));
  assert.equal(moveDay(at(2026, 10, 25), "ArrowRight", 1), at(2026, 10, 26));
});

test("keyboard navigation clamps the target month and follows the locale's week", () => {
  assert.equal(moveDay(at(2024, 1, 31), "PageDown", 1), at(2024, 2, 29));
  assert.equal(moveDay(at(2024, 2, 29), "PageUp", 1, true), at(2023, 2, 28));
  assert.equal(moveDay(first, "ArrowLeft", 1), at(2026, 12, 31));
  assert.equal(moveDay(first, "ArrowDown", 1), at(2027, 1, 8));
  assert.equal(moveDay(first, "Home", 1), at(2026, 12, 28));
  assert.equal(moveDay(first, "End", 0), at(2027, 1, 2));
  assert.equal(moveDay(first, "Tab", 1), undefined);
});

test("optional printer log adds real unlinked jobs only, without guessing a project or a plate", () => {
  const real = { ...job("linked", first).run, file: "Snowman_plate_1.gcode", plate: 1, name: null, success: true };
  const jobs = [real, { ...real, id: "older", plate: null, success: false },
    { ...real, id: "trash" }, { ...real, id: "calibration", name: "auto_cali_for_user_param" }];
  const plan = history({ ...job("linked", first), defect: "color" });
  const linked = printCalendar([plan]);
  const mixed = printCalendar([plan], [{ printer: "Desk", printerId: "p", runs: jobs.concat(jobs) }], new Set(["trash"]));
  assert.equal(linked.days.get(first)?.length, 1);
  assert.equal(mixed.days.get(first)?.length, 2);
  assert.deepEqual(mixed.months.get(first), { days: 1, last: first, accepted: 0, rejected: 1, failed: 1 });
  const [row, other] = mixed.days.get(first)!;
  assert.equal(row.item, plan);
  assert.equal(other.item, undefined);
  assert.equal(other.print.index, null);
  assert.equal(other.print.run?.printer, "Desk");
  assert.equal(other.print.run?.printerId, "p");
  assert.equal(plan.history.prints.length, 1);
});
