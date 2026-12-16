import assert from "node:assert/strict";
import test from "node:test";
import { localMinute, printCalendar } from "./inventory_print_calendar";
import { nightPlan } from "./inventory_night_plan";
import { initialPlan } from "./inventory_ams_plan";
import type { Project } from "./inventory_ams_projects";
import { stockShades } from "./inventory_color_map";
import { printQueue, queueUnits } from "./inventory_print_queue";
import type { InventorySpool } from "./inventory_list_model";

const red = "#FF0000";
const blue = "#0000FF";
const gold = "#FFAA00";
const stock = new Map(stockShades([red, blue, gold].map(hexColor => ({
  id: hexColor, hexColor, status: "IN_STOCK", remainingGrams: 100,
} as InventorySpool))).map(shade => [shade.key, shade]));

function job(name: string, slots: (string | null)[], stage?: Project["stage"], grams = "20"): Project {
  const colors = slots.filter((key): key is string => !!key);
  const plan = initialPlan(colors);
  slots.forEach((key, i) => { plan.slots[i] = key; });
  for (const key of colors) {
    plan.rolls[key] = key;
    plan.grams[key] = grams;
  }
  return { name, stage, colors, plan, minutes: 40, motif: "orbit", costs: [], valued: 0 };
}

test("look ahead across tied jobs, keeping unused rolls and never duplicating a moved roll", () => {
  const projects = [job("A", [red]), job("B", [blue]), job("C", [red, gold]), job("D", [blue, gold])];
  const { queue } = printQueue(projects, stock, []);
  assert.equal(queue.reduce((sum, item) => sum + item.loads.length, 0), 3);
  const moved = printQueue([job("move", [null, red], "ready"), job("back", [red])], stock, [red]);
  assert.deepEqual(moved.queue.map(item => item.loads), [[1], [0]]);
  const kept = printQueue([job("one", [red], "ready"), job("two", [null, blue])], stock, [null, blue]);
  assert.deepEqual(kept.queue.map(item => item.loads), [[0], []]);
});

test("protect active and ready reservations, debit each roll once and flag uncertain jobs", () => {
  const missing = job("missing", [blue]);
  missing.plan.rolls[blue] = "gone";
  const { queue, review } = printQueue([job("active", [red], "active", "20,01"), job("done", [blue], "completed"),
    job("later", [red], "planned", "40"), job("first", [red], "ready", "40"),
    job("small", [red], "planned", "39.99"), missing, job("unknown", [blue], "planned", "")], stock, []);
  assert.deepEqual(queue.map(item => item.project.name), ["first", "small"]);
  assert.deepEqual(review.map(item => item.issues[0].reason), ["short", "missing", "amount"]);
  assert.equal(review[0].issues[0].shortage, 0.01);
});

test("only complete four-slot units from the same printer are used, ordered by physical index", () => {
  const slots = [4, 2, 1, 3].map(slotIndex => ({ slotIndex, slotId: String(slotIndex), spoolId: String(slotIndex),
    printerId: "P", printerName: "Studio", printerModel: "Bambu Lab P1S", amsId: "P_ams_1" }));
  const units = queueUnits([...slots, { ...slots[0], printerId: "other" }, ...slots.map(slot => ({ ...slot, amsId: "P_ext" }))]);
  assert.equal(units.length, 1);
  assert.deepEqual(units[0].group.map(slot => slot.spoolId), ["1", "2", "3", "4"]);
});

test("night mode recomputes slot changes and keeps the original order available", () => {
  const projects = [{ ...job("A", [red]), minutes: 395 }, { ...job("B", [blue]), minutes: 335 }];
  const { queue } = printQueue(projects, stock, [red]);
  const plan = nightPlan(queue, [red], "2026-12-13T16:00", 15);
  assert.ok(plan);
  assert.equal(plan.original.nightLoads, 1);
  assert.equal(plan.best.nightLoads, 0);
  assert.equal(plan.best.loads, 2);
  assert.deepEqual(plan.best.queue.map(item => item.project.name), ["B", "A"]);
  assert.deepEqual(queue.map(item => item.loads), [[], [0]]);
  assert.equal(localMinute(plan.best.finish), "2026-12-14T04:25");
  const ordered = printQueue([{ ...projects[0], stage: "ready" }, projects[1]], stock, [red]);
  const delayed = nightPlan(ordered.queue, [red], "2026-12-13T16:00", 15);
  assert.ok(delayed);
  assert.equal(delayed.best.queue[0].project.name, "A");
  assert.equal(localMinute(delayed.best.start), "2026-12-13T23:25");
  assert.equal(localMinute(delayed.best.finish), "2026-12-14T11:50");
});

test("night loads use the end of the prior job before the gap and include setup at 22 but not 06", () => {
  const { queue } = printQueue([job("A", [red]), job("B", [blue])], stock, []);
  assert.equal(nightPlan(queue, [], "2026-12-13T21:19", 30)?.original.nightLoads, 0);
  assert.equal(nightPlan(queue, [], "2026-12-13T21:20", 30)?.original.nightLoads, 1);
  assert.equal(nightPlan(queue, [], "2026-12-13T22:00", 30)?.original.nightLoads, 2);
  const clear = nightPlan(queue, [], "2026-12-13T06:00", 30);
  assert.equal(clear?.original, clear?.best);
  assert.equal(nightPlan(queue, [], "", 30), null);
  assert.equal(nightPlan(queue, [], "2026-12-13T06:00", -1), null);
  const missing = printQueue([{ ...job("A", [red]), minutes: 0 }], stock, []);
  assert.equal(nightPlan(missing.queue, [], "2026-12-13T22:00", 0), null);
});

test("night suggestion agrees with the timeline across both Oslo clock changes", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "Europe/Oslo";
    const { queue } = printQueue([job("A", [red]), job("B", [blue])], stock, []);
    for (const date of ["2026-03-29", "2026-10-25"]) {
      const plan = nightPlan(queue, [], date + "T01:30", 15);
      assert.ok(plan);
      assert.equal(localMinute(plan.best.start), date + "T06:00");
      const calendar = printCalendar(plan.best.queue, localMinute(plan.best.start), 15);
      assert.deepEqual(calendar?.finish, plan.best.finish);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("night mode accounts for clearing a plate without reloading any filament", () => {
  const { queue } = printQueue([job("A", [red]), job("B", [red])], stock, [red]);
  const result = nightPlan(queue, [red], "2026-12-13T21:40", 15);
  assert.ok(result);
  assert.equal(result.original.nightLoads, 0);
  assert.equal(result.original.nightPlates, 1);
  assert.equal(result.best.nightPlates, 0);
  assert.equal(localMinute(result.best.start), "2026-12-14T05:20");
});

test("a four-colour plan reuses the last physical positions without changing the saved palette", () => {
  for (const [model, rack, unit, size] of [["P3C", "AMS 3P", 34, 7], ["H3C", "AMS 3H", 33, 9]] as const) {
    const initial: (string | null)[] = Array.from({ length: size }, (_, i) => "other-" + i);
    initial[size - 1] = red;
    initial[size - 2] = blue;
    initial[4] = null;
    const rows = initial.map((spoolId, i) => ({
      slotIndex: i + 1, slotId: String(i), spoolId, printerId: "P", printerName: "Studio",
      printerModel: "Bambu Lab " + model, amsId: "P_ams_" + unit,
    }));
    const [choice] = queueUnits([...rows].reverse());
    assert.equal(choice.label, "Studio · " + rack);
    assert.deepEqual(choice.group.map(s => s.spoolId), initial);
    assert.equal(queueUnits(rows.slice(0, 4)).length, 0);
    const jobs = [job("first", [red, gold], "ready"), job("later", [blue, red, gold])];
    const stored = structuredClone(jobs);
    const { queue } = printQueue(jobs, stock, initial);
    assert.deepEqual(queue.map(step => step.loads), [[4], []]);
    assert.equal(queue[0].rackSlots?.[size - 1], red);
    assert.equal(queue[0].rackSlots?.[4], gold);
    assert.equal(queue[1].rackSlots?.[size - 2], blue);
    assert.deepEqual(jobs, stored);
  }
});
