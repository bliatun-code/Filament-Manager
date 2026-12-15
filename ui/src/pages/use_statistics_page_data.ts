import { useCallback, useEffect, useRef, useState } from "react";
import { paletteStorageKey } from "../lib/inventory_palette_library";
import type { I18nContextValue } from "../lib/i18n";
import { usePageRefreshState } from "../lib/page_refresh_state";
import { loadScopedStatisticsReport, loadStatisticsPageData, loadStatisticsValueTrace } from "../lib/statistics_data_source";
import { previousStatisticsPeriod, type ResolvedStatisticsPeriod } from "../lib/statistics_period_model";
import type {
  FilamentConsumptionRow,
  InventoryOverview,
  LoanUsageByPersonRow,
  PrinterOverviewRow,
  StatisticsPeriodReport,
  StatisticsTraceKind,
  LibrarySyncPageStatus,
} from "../lib/tauri_client";
import type {
  NormalizedLoanDetailsRow,
  StatisticsPageDataLoadResult,
  StatisticsPeriodDataStatus,
  StatisticsSnapshotSource,
} from "../lib/statistics_data_source";

type Translate = I18nContextValue["t"];

export function useStatisticsPageData({
  range,
  tauri,
  t,
}: {
  range: ResolvedStatisticsPeriod;
  tauri: boolean;
  t: Translate;
}) {
  const {
    startDate,
    endDate,
    period: { start_at_utc, end_at_utc },
  } = range;
  const [overview, setOverview] = useState<InventoryOverview | null>(null);
  const [printers, setPrinters] = useState<PrinterOverviewRow[]>([]);
  const [overviewConsumptionRows, setOverviewConsumptionRows] = useState<FilamentConsumptionRow[]>(
    [],
  );
  const [loanUsage, setLoanUsage] = useState<LoanUsageByPersonRow[]>([]);
  const [inboundLoanUsage, setInboundLoanUsage] = useState<LoanUsageByPersonRow[]>([]);
  const [loanDetails, setLoanDetails] = useState<NormalizedLoanDetailsRow[]>([]);
  const {
    beginRefresh,
    completeRefresh,
    error,
    failRefresh,
    loading,
    refreshing,
  } = usePageRefreshState(tauri);
  const lastComplete = useRef<StatisticsPageDataLoadResult | null>(null);
  const loadRequestRef = useRef(0);
  const [activeRequest, setActiveRequest] = useState(0);
  const [clientReadOnly, setClientReadOnly] = useState(false);
  const [clientHostDeviceName, setClientHostDeviceName] = useState<string | null>(null);
  const [clientHostBaseUrl, setClientHostBaseUrl] = useState<string | null>(null);
  const [clientLibraryId, setClientLibraryId] = useState<string | null>(null);
  const [clientStatsSource, setClientStatsSource] =
    useState<StatisticsSnapshotSource>("OFFLINE");
  const [clientStatisticsUpdatedAt, setClientStatisticsUpdatedAt] = useState<string | null>(null);
  const [periodResult, setPeriodResult] = useState<{
    requestId: number;
    target: LibrarySyncPageStatus;
    range: Pick<ResolvedStatisticsPeriod, "startDate" | "endDate">;
    report: StatisticsPeriodReport | null;
    status: StatisticsPeriodDataStatus;
  } | null>(null);

  const loadStatistics = useCallback(
    async (periodChange = false) => {
      if (!tauri) {
        return;
      }
      const requestId = loadRequestRef.current + 1;
      loadRequestRef.current = requestId;
      setActiveRequest(requestId);
      beginRefresh();
      try {
        const result = await loadStatisticsPageData({ start_at_utc, end_at_utc }, {
          previous: periodChange ? lastComplete.current : null,
        });
        if (requestId !== loadRequestRef.current) {
          return;
        }
        lastComplete.current = result.baseline ? result : null;
        const { syncState } = result;

        setClientReadOnly(syncState.clientReadOnly);
        setClientHostDeviceName(syncState.clientHostDeviceName);
        setClientHostBaseUrl(syncState.clientHostBaseUrl);
        setClientLibraryId(syncState.clientLibraryId);

        setOverview(result.overview);
        setPrinters(result.printers);
        setOverviewConsumptionRows(result.consumptionRows);
        setLoanDetails(result.loanDetails);
        setLoanUsage(result.loanUsage);
        setInboundLoanUsage(result.inboundLoanUsage);
        setPeriodResult({
          requestId,
          target: result.target,
          range: { startDate, endDate },
          report: result.periodReport,
          status: result.periodStatus,
        });
        setClientStatisticsUpdatedAt(result.updatedAt);
        setClientStatsSource(result.source);
        completeRefresh();
      } catch (loadError) {
        console.error(loadError);
        if (requestId === loadRequestRef.current) {
          lastComplete.current = null;
          failRefresh(t("statistics.error.load", "Failed to load statistics."));
        }
      }
    },
    [
      beginRefresh,
      completeRefresh,
      endDate,
      end_at_utc,
      failRefresh,
      startDate,
      start_at_utc,
      t,
      tauri,
    ],
  );

  useEffect(() => {
    void loadStatistics(true);
  }, [loadStatistics]);

  const loadTrace = useCallback(async (kind: StatisticsTraceKind) => {
    if (!periodResult?.report || periodResult.requestId !== loadRequestRef.current) return null;
    const detail = await loadStatisticsValueTrace(periodResult.target, periodResult.report.period, kind);
    return periodResult.requestId === loadRequestRef.current ? detail : null;
  }, [periodResult]);

  const loadComparison = useCallback(async () => {
    if (!periodResult?.report || periodResult.requestId !== loadRequestRef.current) return null;
    const range = previousStatisticsPeriod(periodResult.range);
    if (!range) return null;
    const report = await loadScopedStatisticsReport(periodResult.target, range.period, "summary");
    return report && periodResult.requestId === loadRequestRef.current ? { range, report } : null;
  }, [periodResult]);

  const currentPeriod = periodResult?.requestId === activeRequest &&
    periodResult.range.startDate === startDate && periodResult.range.endDate === endDate;
  return {
    restockTarget: currentPeriod && periodResult.report ? periodResult.target : null,
    loadComparison: currentPeriod ? loadComparison : undefined,
    yearTarget: currentPeriod ? periodResult.target : null,
    projectScope: currentPeriod ? paletteStorageKey(clientLibraryId, clientReadOnly, clientHostBaseUrl,
      periodResult.target.target_generation ?? null) : null,
    traceScope: currentPeriod ? activeRequest : null,
    loadTrace: currentPeriod ? loadTrace : undefined,
    clientHostBaseUrl,
    clientHostDeviceName,
    clientLibraryId,
    clientReadOnly,
    clientStatisticsUpdatedAt,
    clientStatsSource,
    error,
    inboundLoanUsage,
    loading,
    loanDetails,
    loanUsage,
    overview,
    overviewConsumptionRows,
    periodReport: periodResult?.report ?? null,
    periodStatus: periodResult?.status ?? "UNAVAILABLE",
    printers,
    refreshing,
    renderedPeriodRange: periodResult?.range ?? null,
    reloadData: loadStatistics,
  };
}
