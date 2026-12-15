import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nContext, type I18nContextValue } from "../lib/i18n";
import { RollUsageChart } from "./roll_usage_chart";
(globalThis as typeof globalThis & { React: typeof React }).React = React;
const i18n: I18nContextValue = { locale: "en", setLocale: () => {}, t: (_key, fallback = "") => fallback };
function render(points: { captured_at: string; grams: number; source: string }[], loading = false) {
  return renderToStaticMarkup(<I18nContext.Provider value={i18n}><RollUsageChart points={points} loading={loading} initialWeight={1000} /></I18nContext.Provider>);
}
test("weight chart shows its dated window and spaces irregular samples by elapsed time", () => {
  const html = render([1, 2, 11].map((day, index) => ({ captured_at: `2026-09-${String(day).padStart(2, "0")}T00:00:00Z`, grams: 1000 - index * 250, source: "MANUAL" })));
  const coordinates = html.match(/<polyline points="([^"]+)"/)![1].split(" ").map(point => point.split(",").map(Number));
  assert.ok(Math.abs((coordinates[1][0] - coordinates[0][0]) / (coordinates[2][0] - coordinates[0][0]) - 0.1) < 1e-9);
  assert.match(html, /<time dateTime="2026-09-01T00:00:00Z"/);
  assert.match(html, /<time[^>]*dateTime="2026-09-11T00:00:00Z"/);
  assert.match(html, /1,000 g/);
});
test("a single weight sample is drawn at its actual weight, not the vertical midpoint", () => {
  const html = render([{ captured_at: "2026-09-01T00:00:00Z", grams: 1000, source: "MANUAL" }]);
  const y = Number(html.match(/<circle[^>]*cy="([^"]+)"/)![1]);
  assert.equal(y, 14);
});

test("weight samples have distinct loading and empty states", () => {
  const loading = render([], true);
  assert.match(loading, /role="status">Loading/);
  assert.doesNotMatch(loading, /No weight samples|<polyline/);
  assert.match(render([]), /role="status">No weight samples yet/);
});

test("chart selection starts at the latest valid sample in the 50-point window", () => {
  const samples = Array.from({ length: 55 }, (_, index) => ({
    captured_at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    grams: 1000 - index,
    source: "MANUAL",
  }));
  const html = render([...samples.reverse(), { ...samples[0], grams: NaN }]);
  assert.match(html, /role="slider"/);
  assert.match(html, /aria-valuemax="50"/);
  assert.match(html, /aria-valuenow="50"/);
  assert.match(html, /aria-valuetext="[^"]*946 g"/);
  assert.doesNotMatch(render([samples[0]]), /role="slider"/);
});
