import assert from "node:assert/strict";
import test from "node:test";
import type { FilamentConsumptionRow } from "../lib/tauri_client";
import {
  groupPeriodUsage,
  nextStatisticsAnalysisView,
} from "./statistics_analysis_model";

const row = (overrides: Partial<FilamentConsumptionRow> = {}): FilamentConsumptionRow => ({
  material: "PLA", filament_name: "Basic", color_name: "Red", hex_color: "#ff0000",
  vendor: "Bambu Lab", ownership_type: "OWNED", used_grams: 200, jobs: 2, ...overrides,
});

test("material overview sums actual rows without inventing job counts or time buckets", () => {
  const input = [
    row(), row({ used_grams: 50, ownership_type: "BORROWED_IN", printer_id: "second" }),
    row({ hex_color: "#0000ff", used_grams: 250 }),
    row({ material: "PETG", used_grams: 100, hex_color: "multi(#0f0,#ff0)" }),
  ];
  const result = groupPeriodUsage(input, "material");
  assert.deepEqual(result, [
    { label: "PLA", previousGrams: 0, usedGrams: 500, colors: [
      { color: "#FF0000", usedGrams: 250 }, { color: "#0000FF", usedGrams: 250 },
    ] },
    { label: "PETG", previousGrams: 0, usedGrams: 100, colors: [{ color: "multi(#0F0,#FF0)", usedGrams: 100 }] },
  ]);
  assert.equal(input[0].hex_color, "#ff0000");
});

test("invalid and zero weights never produce fabricated bars; unknown colors remain neutral", () => {
  assert.deepEqual(groupPeriodUsage([
    row({ used_grams: 0 }), row({ used_grams: -5 }), row({ used_grams: Number.NaN }),
    row({ used_grams: Infinity }), row({ material: " ", hex_color: "url(unsafe)", used_grams: 30 }),
  ], "material"), [{ label: "", previousGrams: 0, usedGrams: 30, colors: [{ color: null, usedGrams: 30 }] }]);
  assert.deepEqual(groupPeriodUsage([], "material"), []);
});

test("analysis tabs wrap with arrows and support Home/End without handling unrelated keys", () => {
  assert.equal(nextStatisticsAnalysisView("CONSUMPTION", "ArrowLeft"), "PRINTERS");
  assert.equal(nextStatisticsAnalysisView("PRINTERS", "ArrowRight"), "CONSUMPTION");
  assert.equal(nextStatisticsAnalysisView("CONSUMPTION", "ArrowRight"), "VALUE");
  assert.equal(nextStatisticsAnalysisView("PRINTERS", "Home"), "CONSUMPTION");
  assert.equal(nextStatisticsAnalysisView("VALUE", "End"), "PRINTERS");
  assert.equal(nextStatisticsAnalysisView("VALUE", "Tab"), null);
  assert.equal(nextStatisticsAnalysisView("VALUE", "ArrowDown"), null);
});

test("color and vendor rankings preserve totals, mixed shades and previous-only usage", () => {
  const current = [
    row({ color_name: " Red ", vendor: "Bambu", used_grams: 100 }),
    row({ color_name: "Red", hex_color: "#AA0000", vendor: "eSUN", used_grams: 250 }),
    row({ color_name: "", hex_color: "#00ff00", vendor: " Bambu ", used_grams: 50 }),
  ];
  const previous = [
    row({ color_name: "Red", vendor: "eSUN", used_grams: 300 }),
    row({ color_name: "Blue", vendor: "Prusa", used_grams: 400 }),
  ];
  const colors = groupPeriodUsage(current, "color_name", previous);
  assert.deepEqual(colors.map(r => [r.label, r.usedGrams, r.previousGrams]), [
    ["Red", 350, 300], ["#00FF00", 50, 0], ["Blue", 0, 400],
  ]);
  assert.deepEqual(colors[0].colors.map(segment => segment.color), ["#AA0000", "#FF0000"]);
  assert.deepEqual(groupPeriodUsage(current, "vendor", previous).map(r => [r.label, r.usedGrams, r.previousGrams]), [
    ["eSUN", 250, 300], ["Bambu", 150, 0], ["Prusa", 0, 400],
  ]);
  assert.deepEqual(groupPeriodUsage([], "material", previous), [
    { label: "PLA", usedGrams: 0, previousGrams: 700, colors: [] },
  ]);
});
