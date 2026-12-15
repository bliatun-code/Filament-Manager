import { ChartNoAxesCombined, ChevronDown } from "lucide-react";
import { lazy, Suspense, useEffect, type ReactNode, useId, useState } from "react";
import { ContentState } from "../components/feedback_content";
import type { Comparison, ComparisonProps, LoadComparison } from "./period_comparison_chart";

export type { LoadComparison } from "./period_comparison_chart";

const ComparisonChart = lazy(() => import("./period_comparison_chart"));

export function PeriodComparison(props: Omit<ComparisonProps, "previous"> & {
  load?: LoadComparison;
  children: (previous?: Comparison) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { load, children, ...chartProps } = props;
  const [previous, setPrevious] = useState<Comparison | null>();
  useEffect(() => {
    if (!open || !load) return;
    let active = true;
    void load().catch(() => null).then(result => { if (active) setPrevious(result); });
    return () => { active = false; };
  }, [load, open]);
  const loading = <ContentState kind="loading">{props.t("common.loading", "Loading...")}</ContentState>;
  return (
    <div className="mt-4">
      <button type="button" disabled={!props.load} aria-expanded={open} aria-controls={id} onClick={() => { setPrevious(undefined); setOpen(!open); }}
        className="app-control-focus inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-left text-sm font-semibold text-[var(--app-theme-accent)] hover:bg-slate-500/10">
        <ChartNoAxesCombined size={18} aria-hidden="true" className="shrink-0" />
        {props.t("statistics.comparePeriods", "Compare with previous period")}
        <ChevronDown size={16} aria-hidden="true" className={open ? "rotate-180" : ""} />
      </button>
      <div id={id} hidden={!open}>
        {open && (previous === undefined ? loading : !previous ? (
          <p role="status" className="p-3 text-sm">{props.t("errors.requestFailed", "The request could not be completed.")}</p>
        ) : (
          <Suspense fallback={loading}>
            <ComparisonChart {...chartProps} previous={previous} />
          </Suspense>
        ))}
      </div>
      {children(previous ?? undefined)}
    </div>
  );
}
