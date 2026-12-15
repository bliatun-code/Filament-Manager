import { ContentState } from "./feedback_content";
import { useId, useMemo, useState } from "react";
import { formatDateTime, parseDateTime, parseDateTimeMs } from "../lib/date_time";
import { useI18n } from "../lib/i18n";
import { formatGrams } from "../lib/weight_display";

type UsagePoint = {
  captured_at: string;
  grams: number;
  source: string;
};

type RollUsageChartProps = {
  points: UsagePoint[];
  loading?: boolean;
  initialWeight?: number | null;
};

const CHART_WIDTH = 360;
const CHART_HEIGHT = 120;
const CHART_PADDING = 14;

function toDisplayTime(raw: string, locale: Parameters<typeof formatDateTime>[1]): string {
  const parsed = parseDateTime(raw);
  if (!parsed) {
    return raw;
  }
  return formatDateTime(raw, locale);
}

export function RollUsageChart({
  points,
  loading = false,
  initialWeight = null,
}: RollUsageChartProps) {
  const { locale, t } = useI18n();
  const baselineWeight = Math.max(Math.round(initialWeight ?? 0), 0);
  const sortedPoints = useMemo(
    () =>
      [...points]
        .filter((point) => Number.isFinite(point.grams))
        .sort((left, right) => left.captured_at.localeCompare(right.captured_at)),
    [points],
  );

  const chartPoints = useMemo(() => {
    const sourcePoints =
      sortedPoints.length <= 50 ? sortedPoints : sortedPoints.slice(sortedPoints.length - 50);
    return sourcePoints.map((point) => {
      const remaining = Math.max(0, Math.round(point.grams));
      return {
        ...point,
        remaining,
      };
    });
  }, [sortedPoints]);

  const stats = useMemo(() => {
    if (chartPoints.length === 0) {
      return null;
    }
    const remainingValues = chartPoints.map((point) => point.remaining);
    const min = Math.min(...remainingValues);
    const max = Math.max(...remainingValues);
    const scaleMax = Math.max(baselineWeight, max, 1);
    const first = chartPoints[0];
    const last = chartPoints[chartPoints.length - 1];
    const consumedInWindow = Math.max(first.remaining - last.remaining, 0);
    const totalConsumed = Math.max(scaleMax - last.remaining, 0);
    return {
      min,
      max,
      first,
      last,
      consumedInWindow,
      totalConsumed,
      scaleMax,
    };
  }, [baselineWeight, chartPoints]);

  const gradient = useId();
  const [selection, select] = useState<UsagePoint | null>(null);
  const positions = useMemo(() => {
    if (!stats || chartPoints.length === 0) {
      return [];
    }
    const firstTime = parseDateTimeMs(stats.first.captured_at);
    const lastTime = parseDateTimeMs(stats.last.captured_at);
    const innerWidth = CHART_WIDTH - CHART_PADDING * 2;
    const innerHeight = CHART_HEIGHT - CHART_PADDING * 2;
    return chartPoints
      .map((point, index) => {
        const time = parseDateTimeMs(point.captured_at);
        const fraction = firstTime !== null && lastTime !== null && time !== null && lastTime > firstTime
          ? (time - firstTime) / (lastTime - firstTime)
          : index / Math.max(chartPoints.length - 1, 1);
        const x =
          chartPoints.length === 1
            ? CHART_WIDTH / 2
            : CHART_PADDING + fraction * innerWidth;
        const normalized = point.remaining / stats.scaleMax;
        const y = CHART_PADDING + (1 - normalized) * innerHeight;
        return { x, y };
      });
  }, [chartPoints, stats]);

  if (loading || !stats || chartPoints.length === 0) {
    return (
      <ContentState className="mt-3" kind={loading ? "loading" : "empty"}>
        {loading ? t("common.loading", "Loading...") : t("chart.noSamples", "No weight samples yet.")}
      </ContentState>
    );
  }

  const lastIndex = chartPoints.length - 1;
  const selectedIndex = chartPoints.findIndex(point => point.captured_at === selection?.captured_at && point.grams === selection.grams);
  const index = selectedIndex < 0 ? lastIndex : selectedIndex;
  const sample = chartPoints[index];
  const polyline = positions.map(({ x, y }) => `${x},${y}`).join(" ");
  const label = t("chart.rollUsageAria", "Roll usage chart");
  const weight = formatGrams(sample.remaining, "zero", locale);
  const date = toDisplayTime(sample.captured_at, locale);
  const interactive = lastIndex > 0;

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <strong className="text-xl tabular-nums">{weight}</strong>
        <time dateTime={sample.captured_at}>{date}</time>
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
        <div className="flex h-40 flex-col justify-between py-[18px] text-right text-xs tabular-nums text-slate-600 dark:text-slate-300" aria-hidden="true">
          {[stats.scaleMax, stats.scaleMax / 2, 0].map((value) => <span key={value}>{formatGrams(value, "zero", locale)}</span>)}
        </div>
      <div
        className="relative min-w-0 rounded-lg app-control-focus"
        role={interactive ? "slider" : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-label={interactive ? label : undefined}
        aria-valuemin={interactive ? 1 : undefined}
        aria-valuemax={interactive ? chartPoints.length : undefined}
        aria-valuenow={interactive ? index + 1 : undefined}
        aria-valuetext={interactive ? `${date} · ${weight}` : undefined}
        onKeyDown={event => {
          if (!interactive) return;
          const keys: Record<string, number> = {
            Home: 0, End: lastIndex, ArrowLeft: index - 1, ArrowDown: index - 1,
            ArrowRight: index + 1, ArrowUp: index + 1,
          };
          if (!Object.hasOwn(keys, event.key)) return;
          event.preventDefault();
          select(chartPoints[Math.max(0, Math.min(lastIndex, keys[event.key]))]);
        }}
        onPointerDown={event => {
          if (!interactive || event.button !== 0) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - rect.left) * CHART_WIDTH / rect.width;
          const nearest = positions.reduce((best, point, i) =>
            Math.abs(point.x - x) < Math.abs(positions[best].x - x) ? i : best, 0);
          select(chartPoints[nearest]);
        }}
      >
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
        className="app-modal-inset-soft h-40 w-full rounded-lg border text-[var(--app-theme-accent)] shadow-inner dark:shadow-none"
        role={interactive ? undefined : "img"}
        aria-hidden={interactive || undefined}
        aria-label={interactive ? undefined : label}
        style={{ cursor: interactive ? "crosshair" : undefined }}
      >
        <defs>
          <linearGradient id={gradient} x2="0%" y2="100%">
            <stop stopColor="currentColor" stopOpacity=".26" />
            <stop offset="100%" stopColor="currentColor" stopOpacity=".025" />
          </linearGradient>
        </defs>
        {interactive && <polygon fill={`url(#${gradient})`}
          points={`${CHART_PADDING},${CHART_HEIGHT - CHART_PADDING} ${polyline} ${CHART_WIDTH - CHART_PADDING},${CHART_HEIGHT - CHART_PADDING}`} />}
        {[0, 0.5, 1].map((ratio) => {
          const y = CHART_PADDING + ratio * (CHART_HEIGHT - CHART_PADDING * 2);
          return (
            <line
              key={ratio}
              x1={CHART_PADDING}
              y1={y}
              x2={CHART_WIDTH - CHART_PADDING}
              y2={y}
              stroke="currentColor"
              opacity="0.12"
              strokeWidth="1"
            />
          );
        })}
        <line
          x1={CHART_PADDING}
          y1={CHART_HEIGHT - CHART_PADDING}
          x2={CHART_WIDTH - CHART_PADDING}
          y2={CHART_HEIGHT - CHART_PADDING}
          stroke="currentColor"
          opacity="0.35"
          strokeWidth="1"
        />
        <line
          x1={CHART_PADDING}
          y1={CHART_PADDING}
          x2={CHART_PADDING}
          y2={CHART_HEIGHT - CHART_PADDING}
          stroke="currentColor"
          opacity="0.35"
          strokeWidth="1"
        />
        <polyline
          points={polyline}
          fill="none"
          stroke="currentColor"
          vectorEffect="non-scaling-stroke"
          strokeWidth="2.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {interactive ? (
          <line x1={positions[index].x} x2={positions[index].x} y1={CHART_PADDING} y2={CHART_HEIGHT - CHART_PADDING}
            stroke="currentColor" vectorEffect="non-scaling-stroke" strokeDasharray="4 3" />
        ) : <circle cx={positions[index].x} cy={positions[index].y} r="3" fill="currentColor" />}
      </svg>
        {interactive && <span aria-hidden="true" className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[var(--app-theme-accent)] shadow"
          style={{ left: `${positions[index].x / CHART_WIDTH * 100}%`, top: `${positions[index].y / CHART_HEIGHT * 100}%` }} />}
      </div>
        <div />
        <div className="flex justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
          <time dateTime={stats.first.captured_at}>{toDisplayTime(stats.first.captured_at, locale)}</time>
          <time className="text-right" dateTime={stats.last.captured_at}>{toDisplayTime(stats.last.captured_at, locale)}</time>
        </div>
      </div>
      <dl className="grid grid-cols-1 gap-3 rounded-lg bg-[var(--app-theme-subtle-background)] p-3 sm:grid-cols-3">
        {([
          [t("chart.latest", "Latest"), stats.last.remaining],
          [t("chart.consumed", "Consumed over chart"), stats.consumedInWindow],
          [t("chart.totalConsumed", "total consumed"), stats.totalConsumed],
        ] as const).map(([name, value], position) => (
          <div key={position} className="flex flex-wrap items-center justify-between gap-1 sm:block">
            <dt className="text-xs text-[var(--app-theme-control-placeholder)]">{name}</dt>
            <dd className="font-semibold tabular-nums">{formatGrams(value, "zero", locale)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
