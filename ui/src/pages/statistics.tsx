import { ContentState } from "../components/feedback_content";
import type { AlbumLink } from "../lib/project_gallery";
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { FeedbackBanner } from "../components/feedback_banner";
import { PageDataFallbackBanner } from "../components/page_data_fallback_banner";
import { PageLoadErrorBanner } from "../components/page_load_error_banner";
import { formatDateTime } from "../lib/date_time";
import {
  DESKTOP_VISUAL_QA_BORROWER_NAME,
  resolveDesktopVisualQaScenario,
} from "../lib/desktop_visual_qa_scenario";
import { useI18n } from "../lib/i18n";
import { buildConsumptionForecast } from "../lib/statistics_forecast_model";
import {
  buildActiveSlotRows,
  countActiveSlotOwnerships,
  filterActiveSlotRows,
  filterBorrowerRows,
  filterConsumptionRows,
  filterLoanUsageRows,
  groupedLoanUsage,
  isInboundLoanDirection,
  isLoanDirection,
  listConsumptionMaterialOptions,
  listConsumptionVendorOptions,
  readBorrowerPopupPrefs,
  readConsumptionPopupPrefs,
  sortFailedPrinterRows,
  sortLoggedPrinterRows,
  applyStatisticsPeriodReportToOverview,
  applyStatisticsPeriodReportToPrinters,
  type BorrowerFilamentUsageRow,
  type BorrowerPopupPrefs,
  type ConsumptionPopupPrefs,
  type LoanDirection,
  type LoanUsageListFilter,
  type MetricModalKind,
  type OwnershipFilter,
  BORROWER_PREFS_STORAGE_KEY,
  CONSUMPTION_PREFS_STORAGE_KEY,
  deriveStatisticsTotals,
} from "../lib/statistics_model";
import {
  loadLoanBreakdownRows,
  type NormalizedLoanDetailsRow,
} from "../lib/statistics_data_source";
import {
  applyCustomStatisticsPeriod,
  createStatisticsPeriodPickerState,
  formatStatisticsPeriodRange,
  openCustomStatisticsPeriod,
  selectStatisticsPeriodPreset,
  updateCustomStatisticsPeriod,
} from "../lib/statistics_period_model";
import { useResolvedTheme } from "../lib/theme_mode";
import {
  isTauri,
  type FilamentConsumptionRow,
  type PrinterOverviewRow,
} from "../lib/tauri_client";
import {
  StatisticsInboundLoanUsagePanel,
  StatisticsMetricDetailModal,
  StatisticsOwnershipSnapshotPanel,
  StatisticsOutboundLoanUsagePanel,
  StatisticsPerPrinterUsagePanel,
} from "./statistics_ui";
import {
  StatisticsAnalysisNavigation,
  StatisticsAnalysisPanel,
} from "./statistics_analysis_navigation";
import type { StatisticsAnalysisView } from "./statistics_analysis_model";
import { StatisticsConsumptionPanel } from "./statistics_consumption_panel";
import { StatisticsForecastPanel } from "./statistics_forecast_panel";
import { StatisticsPeriodPicker } from "./statistics_period_picker";
import { StatisticsValueCostPanel } from "./statistics_value_cost_panel";
import type { StatisticsFilamentDefaultsTarget } from "../lib/statistics_value_cost_model";
import { useStatisticsPageData } from "./use_statistics_page_data";
import { shouldShowClientSnapshotWarning } from "../lib/page_refresh_state";

const PrintYearPanel = lazy(() => import("./statistics_print_year"));
const StatisticsProductionPanel = lazy(() => import("./statistics_production_panel"));
const RestockPlanner = lazy(() => import("./restock_planner"));
const StatisticsConsumptionModal = lazy(() => import("./statistics_usage_modals")
  .then(module => ({ default: module.StatisticsConsumptionModal })));
const StatisticsBorrowerUsageModal = lazy(() => import("./statistics_usage_modals")
  .then(module => ({ default: module.StatisticsBorrowerUsageModal })));

function loanPartyName(row: NormalizedLoanDetailsRow): string {
  return (row.loan.counterparty_name ?? "").trim() || row.loan.borrower_name;
}

type StatisticsPageProps = {
  onOpenAlbum?: (link: AlbumLink) => void;
  onOpenFilamentDefaults: (target: StatisticsFilamentDefaultsTarget) => void;
};

export default function StatisticsPage({ onOpenFilamentDefaults, onOpenAlbum }: StatisticsPageProps) {
  const { t, locale } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const tauri = isTauri();
  const [periodPickerState, setPeriodPickerState] = useState(() =>
    createStatisticsPeriodPickerState(),
  );
  const {
    clientHostDeviceName,
    clientReadOnly,
    clientStatisticsUpdatedAt,
    clientStatsSource,
    error,
    inboundLoanUsage,
    loading,
    loanDetails,
    loanUsage,
    restockTarget,
    loadComparison,
    loadTrace,
    yearTarget,
    projectScope,
    traceScope,
    overview,
    periodReport,
    periodStatus,
    printers,
    refreshing,
    reloadData,
    renderedPeriodRange,
  } = useStatisticsPageData({ range: periodPickerState, tauri, t });
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [showConsumptionModal, setShowConsumptionModal] = useState(false);
  const [consumptionModalTitle, setConsumptionModalTitle] = useState("");
  const [consumptionRows, setConsumptionRows] = useState<FilamentConsumptionRow[]>([]);
  const [consumptionLoading, setConsumptionLoading] = useState(false);
  const [consumptionError, setConsumptionError] = useState<string | null>(null);
  const [consumptionPrefs, setConsumptionPrefs] = useState<ConsumptionPopupPrefs>(() =>
    readConsumptionPopupPrefs(),
  );
  const [showBorrowerModal, setShowBorrowerModal] = useState(false);
  const [borrowerModalTitle, setBorrowerModalTitle] = useState("");
  const [borrowerRows, setBorrowerRows] = useState<BorrowerFilamentUsageRow[]>([]);
  const [borrowerLoading, setBorrowerLoading] = useState(false);
  const [borrowerError, setBorrowerError] = useState<string | null>(null);
  const [borrowerPrefs, setBorrowerPrefs] = useState<BorrowerPopupPrefs>(() =>
    readBorrowerPopupPrefs(),
  );
  const [borrowerModalDirection, setBorrowerModalDirection] =
    useState<LoanDirection>("OUTBOUND");
  const clientHostWarningVisible = shouldShowClientSnapshotWarning({
    clientReadOnly,
    initialLoadSettled: !loading,
    source: clientStatsSource === "PARTIAL" ? "CACHED" : clientStatsSource,
  });
  const [metricModalKind, setMetricModalKind] = useState<MetricModalKind | null>(null);
  const [slotOwnershipFilter, setSlotOwnershipFilter] = useState<OwnershipFilter>("ALL");
  const [loanUsageListFilter, setLoanUsageListFilter] =
    useState<LoanUsageListFilter>("ACTIVE");
  const [desktopVisualQaScenario] = useState(resolveDesktopVisualQaScenario);
  const [analysisView, setAnalysisView] = useState<StatisticsAnalysisView>("CONSUMPTION");
  const desktopVisualQaActionStartedRef = useRef(false);
  const deferredConsumptionSearch = useDeferredValue(consumptionPrefs.search);
  const deferredBorrowerSearch = useDeferredValue(borrowerPrefs.search);
  const deferredConsumptionPrefs = useMemo<ConsumptionPopupPrefs>(
    () => ({
      search: deferredConsumptionSearch,
      vendorFilter: consumptionPrefs.vendorFilter,
      materialFilter: consumptionPrefs.materialFilter,
      ownershipFilter: consumptionPrefs.ownershipFilter,
      sort: consumptionPrefs.sort,
    }),
    [
      consumptionPrefs.materialFilter,
      consumptionPrefs.ownershipFilter,
      consumptionPrefs.sort,
      consumptionPrefs.vendorFilter,
      deferredConsumptionSearch,
    ],
  );
  const deferredBorrowerPrefs = useMemo<BorrowerPopupPrefs>(
    () => ({
      search: deferredBorrowerSearch,
    }),
    [deferredBorrowerSearch],
  );
  useEffect(() => {
    if (typeof window === "undefined" || !window.localStorage) {
      return;
    }
    try {
      window.localStorage.setItem(
        CONSUMPTION_PREFS_STORAGE_KEY,
        JSON.stringify(consumptionPrefs),
      );
    } catch {
      // Ignore persistence errors.
    }
  }, [consumptionPrefs]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.localStorage) {
      return;
    }
    try {
      window.localStorage.setItem(BORROWER_PREFS_STORAGE_KEY, JSON.stringify(borrowerPrefs));
    } catch {
      // Ignore persistence errors.
    }
  }, [borrowerPrefs]);

  const displayedRange = renderedPeriodRange ?? periodPickerState;
  const periodRangeLabel = useMemo(
    () => formatStatisticsPeriodRange(displayedRange, locale),
    [displayedRange, locale],
  );
  const currentTotals = useMemo(() => deriveStatisticsTotals(printers), [printers]);
  const periodPrinters = useMemo(
    () =>
      periodReport ? applyStatisticsPeriodReportToPrinters(printers, periodReport) : [],
    [periodReport, printers],
  );
  const ownershipOverview = useMemo(
    () => overview && periodReport ? applyStatisticsPeriodReportToOverview(overview, periodReport) : overview,
    [overview, periodReport],
  );
  const consumptionForecast = useMemo(
    () =>
      buildConsumptionForecast({
        asOfDate:
          clientStatisticsUpdatedAt?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ??
          new Date().toISOString().slice(0, 10),
        overview,
      }),
    [clientStatisticsUpdatedAt, overview],
  );
  const openConsumptionModal = useCallback(
    (printer?: PrinterOverviewRow) => {
      if (!tauri) {
        return;
      }
      const titleBase = printer
        ? `${t("statistics.consumptionByFilament", "Consumption by filament")} · ${printer.printer.name}`
        : t("statistics.consumptionByFilament", "Consumption by filament");
      setConsumptionModalTitle(`${titleBase} · ${periodRangeLabel}`);
      setShowConsumptionModal(true);
      setConsumptionLoading(false);
      if (!periodReport) {
        setConsumptionRows([]);
        setConsumptionError(
          t(
            "statistics.periodDetailsUnavailable",
            "Selected-period totals and filament or printer details are unavailable from this host snapshot. Update or reconnect the host.",
          ),
        );
        return;
      }
      const printerId = printer?.printer.id ?? null;
      setConsumptionRows(
        printerId
          ? periodReport.filament_consumption.filter(
              (row) => row.printer_id === printerId,
            )
          : periodReport.filament_consumption,
      );
      setConsumptionError(null);
    },
    [periodRangeLabel, periodReport, t, tauri],
  );

  const consumptionVendorOptions = useMemo(
    () => listConsumptionVendorOptions(consumptionRows),
    [consumptionRows],
  );

  useEffect(() => {
    if (loading || error) {
      return;
    }

    if (desktopVisualQaScenario === "statistics-consumption") {
      if (desktopVisualQaActionStartedRef.current) {
        return;
      }
      desktopVisualQaActionStartedRef.current = true;
      openConsumptionModal();
      return;
    }

    if (desktopVisualQaScenario !== "statistics-loans") {
      return;
    }
    const target = document.getElementById("statistics-outbound-loan-usage");
    if (!target) {
      return;
    }
    let scheduledFrameId: number | null = null;
    const revealLoanUsage = () => {
      if (scheduledFrameId !== null) {
        window.cancelAnimationFrame(scheduledFrameId);
      }
      scheduledFrameId = window.requestAnimationFrame(() => {
        scheduledFrameId = null;
        target.scrollIntoView({ behavior: "auto", block: "start" });
      });
    };

    revealLoanUsage();
    const timerIds = [150, 450, 900].map((delay) =>
      window.setTimeout(revealLoanUsage, delay),
    );
    window.addEventListener("resize", revealLoanUsage);
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(revealLoanUsage);
    resizeObserver?.observe(target);

    return () => {
      timerIds.forEach((timerId) => window.clearTimeout(timerId));
      window.removeEventListener("resize", revealLoanUsage);
      resizeObserver?.disconnect();
      if (scheduledFrameId !== null) {
        window.cancelAnimationFrame(scheduledFrameId);
      }
    };
  }, [desktopVisualQaScenario, error, loading, openConsumptionModal]);

  const consumptionMaterialOptions = useMemo(
    () => listConsumptionMaterialOptions(consumptionRows),
    [consumptionRows],
  );

  const filteredConsumptionRows = useMemo(
    () => filterConsumptionRows(consumptionRows, deferredConsumptionPrefs),
    [consumptionRows, deferredConsumptionPrefs],
  );

  const filteredBorrowerRows = useMemo(
    () => filterBorrowerRows(borrowerRows, deferredBorrowerPrefs),
    [borrowerRows, deferredBorrowerPrefs],
  );

  const openBorrowerModal = useCallback(
    async (borrowerName: string, direction: LoanDirection) => {
      if (!tauri) {
        return;
      }
      setBorrowerModalDirection(direction);
      const inboundDirection = isInboundLoanDirection(direction);
      setBorrowerModalTitle(
        `${
          inboundDirection
            ? t("statistics.inboundUsageByFilament", "Borrowed-in usage by filament")
            : t("statistics.borrowerUsageByFilament", "Loan usage by filament")
        } · ${borrowerName}`,
      );
      setShowBorrowerModal(true);
      setBorrowerLoading(true);
      setBorrowerError(null);
      setBorrowerRows([]);
      try {
        const loanRows = await loadLoanBreakdownRows({
          clientReadOnly,
          cachedLoanDetails: loanDetails,
          direction,
        });
        const borrowerLoanRows = loanRows.filter(
          (row) =>
            isLoanDirection(row.loan.loan_direction, direction) &&
            loanPartyName(row) === borrowerName,
        );
        setBorrowerRows(groupedLoanUsage(borrowerLoanRows));
      } catch (loadError) {
        console.error(loadError);
        setBorrowerError(
          inboundDirection
            ? t("statistics.error.loadInboundBreakdown", "Failed to load owner breakdown.")
            : t("statistics.error.loadBorrowerBreakdown", "Failed to load borrower breakdown."),
        );
      } finally {
        setBorrowerLoading(false);
      }
    },
    [clientReadOnly, loanDetails, t, tauri],
  );

  useEffect(() => {
    if (
      loading ||
      error ||
      desktopVisualQaActionStartedRef.current ||
      desktopVisualQaScenario !== "statistics-borrower"
    ) {
      return;
    }
    const borrower =
      loanUsage.find((row) => row.borrower_name === DESKTOP_VISUAL_QA_BORROWER_NAME)
        ?.borrower_name ??
      loanUsage.find((row) => row.total_consumed_g > 0)?.borrower_name ??
      loanUsage[0]?.borrower_name;
    if (!borrower) {
      return;
    }
    desktopVisualQaActionStartedRef.current = true;
    void openBorrowerModal(borrower, "OUTBOUND");
  }, [desktopVisualQaScenario, error, loading, loanUsage, openBorrowerModal]);

  const activeSlotRows = useMemo(() => buildActiveSlotRows(printers), [printers]);

  const filteredActiveSlotRows = useMemo(
    () => filterActiveSlotRows(activeSlotRows, slotOwnershipFilter),
    [activeSlotRows, slotOwnershipFilter],
  );

  const activeSlotOwnershipCounts = useMemo(
    () => countActiveSlotOwnerships(activeSlotRows),
    [activeSlotRows],
  );

  const failedPrinterRows = useMemo(
    () => sortFailedPrinterRows(periodPrinters),
    [periodPrinters],
  );

  const loggedPrinterRows = useMemo(
    () => sortLoggedPrinterRows(periodPrinters),
    [periodPrinters],
  );

  const filteredLoanUsage = useMemo(
    () => filterLoanUsageRows(loanUsage, loanUsageListFilter),
    [loanUsage, loanUsageListFilter],
  );

  return (
    <div className="page-shell">
      <h1 className="sr-only">{t("nav.statistics", "Statistics")}</h1>
      <p className="sr-only">
        {t("statistics.subtitle", "Understand recorded use and plan your stock.")}
      </p>

      <StatisticsAnalysisNavigation
        onViewChange={setAnalysisView}
        t={t}
        view={analysisView}
      />

      {analysisView !== "YEAR" && <StatisticsPeriodPicker
        locale={locale}
        onApplyCustom={() => {
          setShowConsumptionModal(false);
          setMetricModalKind(null);
          setPeriodPickerState((current) => applyCustomStatisticsPeriod(current));
        }}
        onCustomDateChange={(field, value) =>
          setPeriodPickerState((current) =>
            updateCustomStatisticsPeriod(current, field, value),
          )
        }
        onOpenCustom={() =>
          setPeriodPickerState((current) => openCustomStatisticsPeriod(current))
        }
        onSelectPreset={(preset) => {
          setShowConsumptionModal(false);
          setMetricModalKind(null);
          setPeriodPickerState((current) =>
            selectStatisticsPeriodPreset(current, preset),
          );
        }}
        state={periodPickerState}
        t={t}
      />}

      {!tauri ? (
        <FeedbackBanner tone="warning" className="mt-4">
          {t("statistics.desktopOnly", "Statistics are available in the desktop app build.")}
        </FeedbackBanner>
      ) : null}
      {error ? (
        <PageLoadErrorBanner
          message={error}
          onRetry={() => void reloadData()}
          retryDisabled={!tauri || loading}
          retryLabel={t("common.refresh", "Refresh")}
          retrying={refreshing}
        />
      ) : null}
      {clientHostWarningVisible && !error ? (
        <PageDataFallbackBanner
          message={[
            clientHostDeviceName ? `${clientHostDeviceName}. ` : "",
            clientStatsSource === "CACHED"
              ? t(
                  "statistics.clientReadOnlyCached",
                  "Host unavailable. Showing the last cached statistics snapshot.",
                )
              : clientStatsSource === "PARTIAL"
                ? t(
                    "errors.requestFailed",
                    "The request could not be completed.",
                  )
              : t(
                  "statistics.clientReadOnlyOffline",
                  "Host unavailable and no cached statistics snapshot is available yet.",
                ),
            clientStatisticsUpdatedAt
              ? ` ${t("statistics.clientReadOnlyUpdated", "Updated")}: ${formatDateTime(clientStatisticsUpdatedAt, locale)}.`
              : "",
            (clientStatsSource === "CACHED" || clientStatsSource === "PARTIAL") &&
            periodStatus !== "AVAILABLE"
              ? ` ${t(
                  "statistics.periodDetailsUnavailable",
                  "Selected-period totals and filament or printer details are unavailable from this host snapshot. Update or reconnect the host.",
                )}`
              : "",
          ].join("")}
          onRetry={() => void reloadData()}
          retryDisabled={!tauri || loading}
          retryLabel={t("common.refresh", "Refresh")}
          retrying={refreshing}
        />
      ) : null}
      {clientReadOnly && !loading && !error && clientStatsSource === "LIVE" && periodStatus !== "AVAILABLE" ? (
        <FeedbackBanner tone="warning" className="mt-4">
          {t(
            "statistics.periodDetailsUnavailable",
            "Selected-period totals and filament or printer details are unavailable from this host snapshot. Update or reconnect the host.",
          )}
        </FeedbackBanner>
      ) : null}

      <StatisticsAnalysisPanel activeView={analysisView} view="CONSUMPTION">
        <StatisticsConsumptionPanel
          loadComparison={loadComparison}
          comparisonScope={traceScope}
          activeSlots={currentTotals.activeSlots}
          loading={loading}
          locale={locale}
          onOpenConsumption={() => openConsumptionModal()}
          onOpenMetric={setMetricModalKind}
          periodLabel={periodRangeLabel}
          report={periodReport}
          t={t}
          tauri={tauri}
          unavailableMessage={t(
            "statistics.periodDetailsUnavailable",
            "Selected-period totals and filament or printer details are unavailable from this host snapshot. Update or reconnect the host.",
          )}
        />
        <details className="content-section border-t border-[var(--app-theme-subtle-border)] pt-4"
          onToggle={event => setPlannerOpen(event.currentTarget.open)}>
          <summary className="app-control-focus cursor-pointer rounded text-sm font-semibold">
            {t("statistics.restockPlanner", "Restock planner")}
          </summary>
          {plannerOpen && (
            <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
              <RestockPlanner key={traceScope} target={restockTarget} pending={loading || refreshing} />
            </Suspense>
          )}
        </details>
        <details className="content-section border-t border-slate-200/80 pt-4 dark:border-slate-700">
          <summary className="app-control-focus cursor-pointer rounded text-sm font-semibold text-slate-800 outline-none dark:text-slate-200">
            {t("statistics.showForecast", "Show consumption forecast · last 30 days")}
          </summary>
          <StatisticsForecastPanel
            forecast={consumptionForecast}
            locale={locale}
            t={t}
          />
        </details>
        <details className="content-section border-t border-slate-200/80 pt-4 dark:border-slate-700">
          <summary className="app-control-focus cursor-pointer rounded text-sm font-semibold text-slate-800 outline-none dark:text-slate-200">
            {t("statistics.ownershipDetails", "Ownership and stock details")}
          </summary>
          <StatisticsOwnershipSnapshotPanel
            locale={locale}
            ownershipOverview={ownershipOverview}
            periodDataAvailable={periodReport != null}
            periodLabel={periodRangeLabel}
            t={t}
          />
        </details>
        <details
          className="content-section border-t border-slate-200/80 pt-4 dark:border-slate-700"
          open={
            desktopVisualQaScenario === "statistics-loans" ||
            desktopVisualQaScenario === "statistics-borrower"
              ? true
              : undefined
          }
        >
          <summary className="app-control-focus cursor-pointer rounded text-sm font-semibold text-slate-800 outline-none dark:text-slate-200">
            {t("statistics.loanUsageDetails", "Loan usage · all recorded activity")}
          </summary>
          <StatisticsOutboundLoanUsagePanel
            filteredLoanUsage={filteredLoanUsage}
            locale={locale}
            loading={loading}
            loanUsageListFilter={loanUsageListFilter}
            onOpenBorrower={(borrowerName) => {
              void openBorrowerModal(borrowerName, "OUTBOUND");
            }}
            setLoanUsageListFilter={setLoanUsageListFilter}
            t={t}
          />

          <StatisticsInboundLoanUsagePanel
            inboundLoanUsage={inboundLoanUsage}
            locale={locale}
            loading={loading}
            onOpenOwner={(ownerName) => {
              void openBorrowerModal(ownerName, "INBOUND");
            }}
            t={t}
          />
        </details>
      </StatisticsAnalysisPanel>

      <StatisticsAnalysisPanel activeView={analysisView} view="VALUE">
        <StatisticsValueCostPanel
          traceScope={traceScope}
          loadTrace={loadTrace}
          filamentDefaultsManagedOnHost={clientReadOnly}
          hostUpgradeRequired={
            clientReadOnly &&
            (periodStatus === "LEGACY_HOST" ||
              (periodReport != null && periodReport.value_cost == null))
          }
          loading={loading}
          locale={locale}
          onOpenFilamentDefaults={onOpenFilamentDefaults}
          periodLabel={periodRangeLabel}
          report={periodReport?.value_cost ?? null}
          t={t}
        />
      </StatisticsAnalysisPanel>

      <StatisticsAnalysisPanel activeView={analysisView} view="PRODUCTION">
        {analysisView === "PRODUCTION" && (projectScope ?
          <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
            <StatisticsProductionPanel key={projectScope} scope={projectScope} period={periodPickerState.period}
              onYear={year => setPeriodPickerState(current => applyCustomStatisticsPeriod({
                ...current, customStartDate: year + "-01-01", customEndDate: year + "-12-31",
              }))} />
          </Suspense> : loading || refreshing ? <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState> :
            t("inventory.projectReadError", "Could not open the project library."))}
      </StatisticsAnalysisPanel>

      <StatisticsAnalysisPanel activeView={analysisView} view="YEAR">
        {analysisView === "YEAR" && (yearTarget && projectScope ?
          <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
            <PrintYearPanel onOpenAlbum={onOpenAlbum} key={projectScope} scope={projectScope} target={yearTarget} />
          </Suspense> : loading || refreshing ? <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState> :
            t("inventory.projectReadError", "Could not open the project library."))}
      </StatisticsAnalysisPanel>

      <StatisticsAnalysisPanel activeView={analysisView} view="PRINTERS">
        <StatisticsPerPrinterUsagePanel
          loading={loading}
          locale={locale}
          onOpenConsumption={(row) => {
            openConsumptionModal(row);
          }}
          periodLabel={periodRangeLabel}
          periodUnavailableMessage={
            periodReport
              ? null
              : t(
                  "statistics.periodDetailsUnavailable",
                  "Selected-period totals and filament or printer details are unavailable from this host snapshot. Update or reconnect the host.",
                )
          }
          printerCount={printers.length}
          printers={periodPrinters}
          resolvedTheme={resolvedTheme}
          t={t}
        />
      </StatisticsAnalysisPanel>

      {showConsumptionModal ? (
        <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
          <StatisticsConsumptionModal
            consumptionError={consumptionError}
            consumptionLoading={consumptionLoading}
            consumptionMaterialOptions={consumptionMaterialOptions}
            consumptionModalTitle={consumptionModalTitle}
            consumptionPrefs={consumptionPrefs}
            consumptionRows={consumptionRows}
            consumptionVendorOptions={consumptionVendorOptions}
            filteredConsumptionRows={filteredConsumptionRows}
            locale={locale}
            onClose={() => setShowConsumptionModal(false)}
            setConsumptionPrefs={setConsumptionPrefs}
            t={t}
          />
        </Suspense>
      ) : null}

      {showBorrowerModal ? (
        <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
          <StatisticsBorrowerUsageModal
            borrowerError={borrowerError}
            borrowerLoading={borrowerLoading}
            borrowerModalDirection={borrowerModalDirection}
            borrowerModalTitle={borrowerModalTitle}
            borrowerPrefs={borrowerPrefs}
            borrowerRows={borrowerRows}
            filteredBorrowerRows={filteredBorrowerRows}
            locale={locale}
            onClose={() => setShowBorrowerModal(false)}
            setBorrowerPrefs={setBorrowerPrefs}
            t={t}
          />
        </Suspense>
      ) : null}

      {metricModalKind ? (
        <StatisticsMetricDetailModal
          activeSlotOwnershipCounts={activeSlotOwnershipCounts}
          activeSlotRows={activeSlotRows}
          failedPrinterRows={failedPrinterRows}
          filteredActiveSlotRows={filteredActiveSlotRows}
          locale={locale}
          loggedPrinterRows={loggedPrinterRows}
          metricModalKind={metricModalKind}
          onClose={() => setMetricModalKind(null)}
          resolvedTheme={resolvedTheme}
          periodLabel={periodRangeLabel}
          setSlotOwnershipFilter={setSlotOwnershipFilter}
          slotOwnershipFilter={slotOwnershipFilter}
          t={t}
        />
      ) : null}
    </div>
  );
}
