import type { KeyboardEvent, ReactNode } from "react";
import type { TranslateFn } from "../lib/statistics_model";
import { ChartColumn, Wallet, Layers, CalendarDays, Printer } from "lucide-react";
import {
  nextStatisticsAnalysisView,
  STATISTICS_ANALYSIS_VIEWS,
  statisticsAnalysisPanelId,
  statisticsAnalysisTabId,
  type StatisticsAnalysisView,
} from "./statistics_analysis_model";

const viewIcons = { CONSUMPTION: ChartColumn, VALUE: Wallet, PRODUCTION: Layers, YEAR: CalendarDays, PRINTERS: Printer };

export function StatisticsAnalysisNavigation({
  onViewChange,
  t,
  view,
}: {
  onViewChange: (view: StatisticsAnalysisView) => void;
  t: TranslateFn;
  view: StatisticsAnalysisView;
}) {
  const labels: Record<StatisticsAnalysisView, string> = {
    CONSUMPTION: t("statistics.viewConsumption", "Consumption"),
    VALUE: t("statistics.viewValue", "Inventory value"),
    PRODUCTION: t("inventory.production", "Production"),
    YEAR: t("inventory.printYear", "My print year"),
    PRINTERS: t("nav.printers", "Printers"),
  };
  const handleKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    current: StatisticsAnalysisView,
  ) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = nextStatisticsAnalysisView(current, event.key);
    if (!next) return;
    event.preventDefault();
    onViewChange(next);
    event.currentTarget.ownerDocument.getElementById(statisticsAnalysisTabId(next))?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={t("statistics.analysisViews", "Statistics views")}
      aria-orientation="horizontal"
      className="workspace-views grid grid-cols-2 gap-2 sm:grid-cols-5"
    >
      {STATISTICS_ANALYSIS_VIEWS.map((item) => {
        const Icon = viewIcons[item];
        return (
          <button
            key={item}
            type="button"
            role="tab"
            id={statisticsAnalysisTabId(item)}
            aria-controls={statisticsAnalysisPanelId(item)}
            aria-selected={item === view}
            tabIndex={item === view ? 0 : -1}
            className={`app-view-tab app-control-focus flex min-w-0 flex-col items-center justify-center gap-2 px-1 py-2 lg:flex-row ${item === view ? "app-selected-control" : ""}`}
            onClick={() => onViewChange(item)}
            onKeyDown={(event) => handleKeyDown(event, item)}
          >
            <Icon size={18} aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{labels[item]}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Keep each view mounted so filters, custom drafts and open trace details survive navigation. */
export function StatisticsAnalysisPanel({
  activeView,
  children,
  view,
}: {
  activeView: StatisticsAnalysisView;
  children: ReactNode;
  view: StatisticsAnalysisView;
}) {
  return (
    <div
      role="tabpanel"
      id={statisticsAnalysisPanelId(view)}
      aria-labelledby={statisticsAnalysisTabId(view)}
      tabIndex={0}
      hidden={view !== activeView}
      className="app-control-focus outline-none"
    >
      {children}
    </div>
  );
}
