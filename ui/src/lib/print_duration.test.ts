import assert from "node:assert/strict";
import test from "node:test";
import { formatPrintDuration } from "./print_duration";
import { reportFormats } from "./use_report_formats";

const t = (_key: string, fallback = "") => fallback;

test("print times use hours from one hour and round a started minute up", () => {
  for (const [seconds, expected] of [
    [0, "0 min"], [20, "1 min"], [60, "1 min"], [59 * 60 + 1, "1 h 0 min"], [62 * 60, "1 h 2 min"],
    [12 * 3600 + 1, "12 h 1 min"], [30 * 3600, "30 h 0 min"],
  ] as const) assert.equal(formatPrintDuration(seconds, t), expected);
  const norwegian = (key: string, fallback = "") => key === "common.hoursShort" ? "t" : fallback;
  assert.equal(formatPrintDuration(754 * 60, norwegian), "12 t 34 min");
});

test("reports use the same print time and keep an unknown time apart from zero", () => {
  const { duration } = reportFormats({ t, locale: "en" });
  assert.equal(duration(754 * 60), formatPrintDuration(754 * 60, t));
  assert.equal(duration(0), "0 min");
  assert.equal(duration(null), "—");
});
