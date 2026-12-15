import assert from "node:assert/strict";
import test from "node:test";
import { plateReminders } from "./plate_reminders";
import { reminderDue, readTiming, saveTiming } from "./project_schedule";

test("lead time follows the local schedule, including quiet hours across midnight", () => {
  const today = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime();
  const timing = readTiming(null);
  const quiet = { ...timing, avoid: true };
  assert.equal(reminderDue(timing, today(11,10), today(11,0)), true);
  assert.equal(reminderDue(timing, today(11,11), today(11,0)), false);
  assert.equal(reminderDue(timing, today(11,0), today(11,0)), false);
  assert.equal(reminderDue(timing, null, today(11,0)), false);
  assert.equal(reminderDue(quiet, today(6,0), today(5,58)), false);
  assert.equal(reminderDue(quiet, today(22,3), today(22,0)), false);
  assert.equal(reminderDue(quiet, today(6,4), today(6,0)), true);
  assert.equal(reminderDue({ ...timing, lead: 0 }, today(11,1), today(11,0)), false);
});

test("plate reminders are independent across printers and reset after a confirmed end", () => {
  const runs = plateReminders();
  const before = runs.observe("A", "job1", false);
  assert.equal(before.signal, false);
  assert.equal(runs.observe("A", "job1", true).signal, true);
  assert.equal(runs.observe("B", "job1", true).signal, true);
  runs.observe("A", "job1", false);
  assert.deepEqual(runs.observe("A", "job1", true), before);
  runs.end("A");
  const repeat = runs.observe("A", "job1", true);
  assert.notEqual(repeat.token, before.token);
  assert.equal(repeat.signal, true);
  assert.equal(runs.observe("A", "job2", true).signal, true);
});

test("lead selection persists per project and rejects invalid values", () => {
  const data = new Map<string,string>();
  const storage = { getItem:(key:string) => data.get(key) ?? null, setItem:(key:string,value:string) => { data.set(key,value); } };
  const timing = readTiming(null);
  assert.equal(saveTiming("one", { ...timing, lead: 0 }, storage), true);
  assert.equal(saveTiming("one", { ...timing, lead: -1 }, storage), null);
  assert.equal(readTiming("one", storage).lead, 0);
  assert.equal(readTiming("two", storage).lead, undefined);
});
