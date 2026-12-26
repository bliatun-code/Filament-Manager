import type { AlbumLink } from "../lib/project_gallery";
import { ContentState, FeedbackContent, FeedbackIcon } from "../components/feedback_content";
import { ArrowLeftRight, ChartColumn, Package, Printer } from "lucide-react";
import { dashboardOverviewStyles } from "../lib/dashboard_overview_styles";
import { OwnershipSnapshotPanel } from "./dashboard_panels";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DashboardPrinterOverview } from "../components/dashboard_printer_overview";
import { DashboardActionPanel } from "../components/dashboard_action_panel";
import { DashboardStockOverview } from "../components/dashboard_stock_overview";
import { PageHeaderButton } from "../components/page_header_button";
import { PageLoadErrorBanner } from "../components/page_load_error_banner";
import {
  buildDashboardCompanionPresentation,
} from "../lib/dashboard_model";
import { commandErrorText } from "../lib/error_text";
import {
  DASHBOARD_PURCHASE_CLIENT_PAIRING_REQUIRED,
  DASHBOARD_PURCHASE_TARGET_CHANGED,
  DASHBOARD_PURCHASE_HOST_TARGET_REQUIRED,
} from "../lib/dashboard_action_model";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";
import type { createDashboardLowStockPurchaseCoordinator } from "../lib/dashboard_low_stock_purchase";
import type {
  DashboardActionItem,
  DashboardLowStockAction,
} from "../lib/dashboard_action_model";
import {
  addHiddenDashboardLowStockProductKey,
  readDashboardLowStockPreferences,
  removeHiddenDashboardLowStockProductKey,
  writeDashboardLowStockPreferences,
  type DashboardLowStockPreferences,
} from "../lib/dashboard_low_stock_preferences";
import {
  buildDashboardOnboardingState,
  dismissDashboardOnboarding,
  readDashboardOnboardingDismissed,
} from "../lib/dashboard_onboarding";
import {
  buildDesktopVisualQaUsageMonths,
  resolveDesktopVisualQaScenario,
} from "../lib/desktop_visual_qa_scenario";
import {
  DESKTOP_VISUAL_QA_DASHBOARD_ATTENTION_READINESS_TOKEN,
  DESKTOP_VISUAL_QA_DASHBOARD_CONSUMPTION_READINESS_TOKEN,
} from "../lib/desktop_visual_qa_readiness";
import { useI18n } from "../lib/i18n";
import { hasDashboardPurchaseSnapshot, validateDashboardPurchaseSnapshot } from "../lib/dashboard_page_snapshot_cache";
import { getLibrarySyncPageStatus, isTauri, signalDesktopVisualQaReadiness } from "../lib/tauri_client";
import { useDashboardPageData } from "./use_dashboard_page_data";
import { readLatestFullBackupExport } from "./settings_full_backup_activity";
import { dashboardPurchaseNotice, type PageKey } from "../lib/app_navigation_model";
import { useResolvedTheme } from "../lib/theme_mode";

const DashboardOnboardingChecklist = lazy(() => import("../components/dashboard_onboarding_checklist").then(module => ({ default: module.DashboardOnboardingChecklist })));
const DashboardLowStockPanel = lazy(() => import("../components/dashboard_low_stock_panel").then(module => ({ default: module.DashboardLowStockPanel })));
const ActivityTimeline = lazy(() => import("../components/dashboard_activity_timeline").then((module) => ({ default: module.ActivityTimeline })));
const DashboardConsumptionPanel = lazy(() => import("./dashboard_consumption_panel"));

const DashboardMemory = lazy(() => import("./dashboard_memory"));
const DashboardBackupNotice = lazy(() => import("../components/dashboard_backup_notice"));

type DashboardPageProps = {
  onOpenAlbum?: (link: AlbumLink) => void;
  onNavigate?: (page: PageKey) => void;
  onAddFirstSpool?: () => void;
  onOpenLowStock?: () => void;
  onOpenCompanionSettings?: () => void;
  onOpenMaintenanceSettings?: () => void;
  onOpenPrinters?: () => void;
  onOpenBambuLiveSettings?: (printerId: string) => void;
  onOpenPurchases?: (
    status: "WISHLIST" | "ON_ORDER",
    notice?: "CREATED" | "REUSED",
    purchaseTarget?: WishlistPurchaseTarget,
    reviewedItemId?: string,
  ) => void;
};

export default function DashboardPage(props: DashboardPageProps) {
  const { t } = useI18n();
  const [checking, setChecking] = useState(hasDashboardPurchaseSnapshot);
  useEffect(() => {
    if (!checking) return;
    let cancelled = false;
    void getLibrarySyncPageStatus().catch(() => null).then((status) => {
      if (cancelled) return;
      validateDashboardPurchaseSnapshot(status);
      setChecking(false);
    });
    return () => { cancelled = true; };
  }, [checking]);
  return checking ? <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState> : <DashboardContent {...props} />;
}

function DashboardContent({
  onOpenAlbum,
  onNavigate,
  onAddFirstSpool,
  onOpenLowStock,
  onOpenCompanionSettings,
  onOpenMaintenanceSettings,
  onOpenPrinters,
  onOpenBambuLiveSettings,
  onOpenPurchases,
}: DashboardPageProps) {
  const { t, locale } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const overviewDetailsUnavailable = t("dashboard.overviewDetailsUnavailable", "Details are unavailable in this snapshot. Refresh to load them.");
  const {
    activity,
    actionItems,
    bambuLiveIntegrations,
    printerOverview,
    printerPreferenceTarget,
    printerOverviewAvailable,
    lowStockPreview,
    lowStockPreviewAvailable,
    syncSource,
    clientHostCompanionTone,
    clientHostDisplayName,
    clientHostNeedsRepair,
    clientHostPaired,
    companionStatus,
    confirmPurchase,
    dashboardSyncMode,
    error,
    goalMetrics,
    health,
    hasSuccessfulData,
    lastSyncLabel,
    libraryId,
    libraryTarget,
    libraryPauseMs,
    loading,
    ownershipOnHand,
    refreshAvailable,
    refreshDashboard,
    refreshing,
    stats,
    usageAvailable,
    usageMonths,
    usageTotal12m,
    setupDataAvailable,
  } = useDashboardPageData(t, locale);
  const tauri = isTauri();
  const desktopVisualQaScenario = useMemo(
    () => resolveDesktopVisualQaScenario(),
    [],
  );
  const desktopVisualQaUsageMonths = useMemo(
    () =>
      desktopVisualQaScenario === "dashboard-consumption"
        ? buildDesktopVisualQaUsageMonths()
        : null,
    [desktopVisualQaScenario],
  );
  const displayedUsageMonths = desktopVisualQaUsageMonths ?? usageMonths;
  const displayedUsageAvailable =
    desktopVisualQaUsageMonths != null || usageAvailable;
  const displayedUsageTotal12m = desktopVisualQaUsageMonths
    ? desktopVisualQaUsageMonths.reduce(
        (total, month) => total + month.usedGrams,
        0,
      )
    : usageTotal12m;
  const [consumptionReady, setConsumptionReady] = useState(false);
  const handleConsumptionReady = useCallback(() => setConsumptionReady(true), []);
  const forceOnboardingVisible =
    desktopVisualQaScenario === "dashboard-onboarding";
  const deterministicDashboardPreferences = desktopVisualQaScenario != null;
  const lowStockActionItems = useMemo(
    () =>
      actionItems.filter(
        (item): item is DashboardLowStockAction => item.kind === "LOW_STOCK",
      ),
    [actionItems],
  );
  const priorityActionItems = useMemo(
    () =>
      actionItems.filter(
        (
          item,
        ): item is Exclude<DashboardActionItem, DashboardLowStockAction> =>
          item.kind !== "LOW_STOCK",
      ),
    [actionItems],
  );
  const hasBambuLiveAction = actionItems.some(
    (item) => item.kind === "BAMBU_TRUST",
  );
  const consumptionPanelRef = useRef<HTMLDivElement>(null);
  const consumptionPanelPositionedRef = useRef(false);
  const dashboardAttentionReadinessSignaledRef = useRef(false);
  const dashboardConsumptionReadinessSignaledRef = useRef(false);
  useEffect(() => {
    if (
      desktopVisualQaScenario !== "dashboard-overview" ||
      loading ||
      !tauri ||
      !hasBambuLiveAction ||
      dashboardAttentionReadinessSignaledRef.current
    ) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      dashboardAttentionReadinessSignaledRef.current = true;
      void signalDesktopVisualQaReadiness(
        DESKTOP_VISUAL_QA_DASHBOARD_ATTENTION_READINESS_TOKEN,
      ).catch((signalError) => {
        dashboardAttentionReadinessSignaledRef.current = false;
        console.error(
          "Failed to signal desktop dashboard attention readiness.",
          signalError,
        );
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [desktopVisualQaScenario, hasBambuLiveAction, loading, tauri]);
  useEffect(() => {
    if (
      desktopVisualQaScenario !== "dashboard-consumption" ||
      loading ||
      !tauri ||
      displayedUsageTotal12m <= 0 ||
      !consumptionReady ||
      consumptionPanelPositionedRef.current ||
      dashboardConsumptionReadinessSignaledRef.current
    ) {
      return;
    }
    let paintFrame: number | null = null;
    const positionFrame = window.requestAnimationFrame(() => {
      consumptionPanelRef.current?.scrollIntoView({ block: "center" });
      consumptionPanelPositionedRef.current = true;
      paintFrame = window.requestAnimationFrame(() => {
        dashboardConsumptionReadinessSignaledRef.current = true;
        void signalDesktopVisualQaReadiness(
          DESKTOP_VISUAL_QA_DASHBOARD_CONSUMPTION_READINESS_TOKEN,
        ).catch((signalError) => {
          dashboardConsumptionReadinessSignaledRef.current = false;
          console.error(
            "Failed to signal desktop dashboard consumption readiness.",
            signalError,
          );
        });
      });
    });
    return () => {
      window.cancelAnimationFrame(positionFrame);
      if (paintFrame != null) {
        window.cancelAnimationFrame(paintFrame);
      }
    };
  }, [desktopVisualQaScenario, displayedUsageTotal12m, consumptionReady, loading, tauri]);
  const [onboardingDismissed, setOnboardingDismissed] = useState(() =>
    forceOnboardingVisible ? false : readDashboardOnboardingDismissed(),
  );
  const [backupComplete] = useState(() =>
    forceOnboardingVisible ? false : Boolean(readLatestFullBackupExport()),
  );
  const companionPresentation = useMemo(
    () =>
      buildDashboardCompanionPresentation({
        clientHostCompanionTone,
        clientHostDisplayName,
        clientHostNeedsRepair,
        companionStatus,
        dashboardSyncMode,
        t,
      }),
    [
      clientHostCompanionTone,
      clientHostDisplayName,
      clientHostNeedsRepair,
      companionStatus,
      dashboardSyncMode,
      t,
    ],
  );
  const companionDotClass =
    companionPresentation.tone === "live"
      ? "bg-emerald-400 shadow-[0_0_0_5px_rgba(52,211,153,0.14)]"
      : companionPresentation.tone === "warn"
        ? "bg-amber-400 shadow-[0_0_0_5px_rgba(251,191,36,0.14)]"
        : "bg-slate-400 shadow-[0_0_0_5px_rgba(148,163,184,0.12)]";
  const onboardingState = useMemo(
    () =>
      buildDashboardOnboardingState({
        backupComplete,
        companionComplete:
          dashboardSyncMode === "CLIENT"
            ? clientHostPaired
            : companionStatus?.enabled === true,
        inventoryComplete: goalMetrics.totalSpools > 0,
        printerComplete: goalMetrics.configuredPrinters > 0,
      }),
    [
      backupComplete,
      clientHostPaired,
      companionStatus?.enabled,
      dashboardSyncMode,
      goalMetrics.configuredPrinters,
      goalMetrics.totalSpools,
    ],
  );
  const showOnboarding =
    setupDataAvailable && (forceOnboardingVisible || !onboardingDismissed);
  const hasPendingRequiredSetup = onboardingState.tasks.some(
    (task) => !task.optional && !task.complete,
  );
  const hasConfiguredPrinters = printerOverviewAvailable ? printerOverview.length > 0 : goalMetrics.configuredPrinters > 0;
  const showRequiredSetup = showOnboarding && (forceOnboardingVisible || hasPendingRequiredSetup);
  const liveConfigByPrinter = useMemo(
    () => Object.fromEntries(bambuLiveIntegrations.map((entry) => [entry.printer_id, entry.config])),
    [bambuLiveIntegrations],
  );
  const onboardingChecklist = showOnboarding ? (
    <Suspense fallback={showRequiredSetup ? <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState> : null}>
      <DashboardOnboardingChecklist
        state={onboardingState}
        onAddSpool={() => onAddFirstSpool?.()}
        onDismiss={() => {
          if (!forceOnboardingVisible) dismissDashboardOnboarding();
          setOnboardingDismissed(true);
        }}
        onOpenBackup={() => onOpenMaintenanceSettings?.()}
        onOpenCompanion={() => onOpenCompanionSettings?.()}
        onOpenImport={() => onOpenMaintenanceSettings?.()}
        onOpenPrinters={() => onOpenPrinters?.()}
      />
    </Suspense>
  ) : null;
  const purchaseCoordinator = useRef<ReturnType<typeof createDashboardLowStockPurchaseCoordinator> | null>(null);
  const [actionBusyIds, setActionBusyIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const dashboardMounted = useRef(false);
  useEffect(() => {
    dashboardMounted.current = true;
    return () => { dashboardMounted.current = false; };
  }, []);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lowStockPreferences, setLowStockPreferences] =
    useState<DashboardLowStockPreferences>(() => ({ hiddenProductKeys: [] }));
  const lowStockPreferencesRef = useRef(lowStockPreferences);
  useEffect(() => {
    const nextPreferences = readDashboardLowStockPreferences({
      deterministic: deterministicDashboardPreferences,
      libraryId,
    });
    lowStockPreferencesRef.current = nextPreferences;
    setLowStockPreferences(nextPreferences);
  }, [deterministicDashboardPreferences, libraryId]);
  const hiddenLowStockProductKeys = useMemo(
    () => new Set(lowStockPreferences.hiddenProductKeys),
    [lowStockPreferences.hiddenProductKeys],
  );
  const commitLowStockPreferences = useCallback(
    (nextPreferences: DashboardLowStockPreferences) => {
      lowStockPreferencesRef.current = nextPreferences;
      setLowStockPreferences(nextPreferences);
      writeDashboardLowStockPreferences(nextPreferences, {
        deterministic: deterministicDashboardPreferences,
        libraryId,
      });
    },
    [deterministicDashboardPreferences, libraryId],
  );
  const handleHideLowStock = useCallback(
    (item: DashboardLowStockAction) => {
      commitLowStockPreferences(
        addHiddenDashboardLowStockProductKey(
          lowStockPreferencesRef.current,
          item.candidate.productKey,
        ),
      );
      setActionError(null);
      setActionMessage(null);
    },
    [commitLowStockPreferences],
  );
  const handleRestoreLowStock = useCallback(
    (item: DashboardLowStockAction) => {
      commitLowStockPreferences(
        removeHiddenDashboardLowStockProductKey(
          lowStockPreferencesRef.current,
          item.candidate.productKey,
        ),
      );
      setActionError(null);
      setActionMessage(null);
    },
    [commitLowStockPreferences],
  );
  const handleQueueLowStock = useCallback(
    async (item: DashboardLowStockAction) => {
      setActionBusyIds((current) => new Set(current).add(item.id));
      setActionError(null);
      setActionMessage(null);
      try {
        const { createDashboardLowStockPurchaseCoordinator } = await import("../lib/dashboard_low_stock_purchase");
        const coordinator = purchaseCoordinator.current ??= createDashboardLowStockPurchaseCoordinator();
        const result = await coordinator.enqueue(item.candidate, item.purchaseTarget);
        const target = item.purchaseTarget;
        if (!target || !(await coordinator.isTargetCurrent(target))) {
          if (dashboardMounted.current) await refreshDashboard();
          return;
        }
        confirmPurchase(item.id, target);
        if (!dashboardMounted.current) return;
        setActionMessage(dashboardPurchaseNotice(result.kind, t));
        onOpenPurchases?.(result.status, result.kind, target, result.itemId);
      } catch (purchaseError) {
        if (purchaseError instanceof Error && purchaseError.message === DASHBOARD_PURCHASE_TARGET_CHANGED) {
          await refreshDashboard();
          setActionError(t("access.actionFailed", "The request changed or the service is unavailable. Try again."));
          return;
        }
        console.error(purchaseError);
        const configurationMessage =
          purchaseError instanceof Error &&
          purchaseError.message === DASHBOARD_PURCHASE_CLIENT_PAIRING_REQUIRED
            ? t(
                "inventory.clientWriteRequiresPairing",
                "Pair this desktop client with the host before running protected sync actions.",
              )
            : purchaseError instanceof Error &&
                purchaseError.message === DASHBOARD_PURCHASE_HOST_TARGET_REQUIRED
              ? t(
                  "inventory.clientHostUnavailable",
                  "Host connection details are missing for this client device.",
                )
              : null;
        setActionError(
          configurationMessage ??
            commandErrorText(
              purchaseError,
              t("wishlist.error.add", "Failed to add wishlist item."),
              t,
            ),
        );
      } finally {
        setActionBusyIds((current) => {
          const next = new Set(current);
          next.delete(item.id);
          return next;
        });
      }
    },
    [confirmPurchase, onOpenPurchases, refreshDashboard, t],
  );

  const loadErrorBanner = error ? (
    <PageLoadErrorBanner
          message={error}
          onRetry={() => void refreshDashboard()}
          retryDisabled={!refreshAvailable || loading}
          retryLabel={t("common.refresh", "Refresh")}
          retrying={refreshing}
        />
  ) : null;

  // Before the first resolved snapshot, zero values and the default local role
  // are placeholders, not evidence about the selected library.
  if (tauri && !hasSuccessfulData) {
    return (
      <div className="page-shell" aria-busy={loading}>
        <h1 className="sr-only">{t("nav.dashboard", "Dashboard")}</h1>
        {error ? loadErrorBanner : (
          <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>
        )}
      </div>
    );
  }

  const inventorySummary = (
    <div className="fm-inventory-summary" data-testid="dashboard-headline-summary">
      {stats.filter((stat) => stat.id !== "lowStock").map(stat => (
        <button type="button" key={stat.id} className="app-control-focus" title={stat.subtitle}
          onClick={() => onNavigate?.(stat.id === "total" ? "inventory" : stat.id === "outboundLoans" ? "loans" : "statistics")}>
          {stat.id === "total" ? <Package aria-hidden="true" /> :
            stat.id === "outboundLoans" ? <ArrowLeftRight aria-hidden="true" /> : <ChartColumn aria-hidden="true" />}
          <span>{stat.title}</span><strong>{setupDataAvailable ? stat.value : "—"}</strong>
        </button>
      ))}
    </div>
  );

  const followUp = (
    <DashboardActionPanel
      items={priorityActionItems}
      key={JSON.stringify([libraryTarget, clientHostPaired])}
      purchaseTarget={libraryTarget}
      paired={clientHostPaired}
      onOpenBambuLiveSettings={onOpenBambuLiveSettings}
      onOpenLoans={() => onNavigate?.("loans")}
      onOpenPurchases={onOpenPurchases}
    />
  );

  return (
    <div className="page-shell">
      <h1 className="sr-only">{t("nav.dashboard", "Dashboard")}</h1>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 text-sm">
        <PageHeaderButton
          onClick={() => onOpenCompanionSettings?.()}
          className="gap-2"
          responsive={false}
          title={t(
            "dashboard.openCompanionSettings",
            "Open companion settings",
          )}
          variant="soft"
        >
          <span className={`h-2.5 w-2.5 rounded-full ${companionDotClass}`} />
          {companionPresentation.label}
        </PageHeaderButton>
        <div className="min-w-0 text-xs tabular-nums text-[var(--app-theme-control-text)] [overflow-wrap:anywhere]">
          {lastSyncLabel}
        </div>
        {!printerOverviewAvailable || !lowStockPreviewAvailable ? (
          <PageHeaderButton
            onClick={() => void refreshDashboard()}
            disabled={!refreshAvailable || loading || refreshing}
            responsive={false}
            variant="soft"
          >
            {refreshing ? t("common.loading", "Loading...") : t("common.refresh", "Refresh")}
          </PageHeaderButton>
        ) : null}
      </div>

      {loadErrorBanner}

      {tauri && libraryTarget && libraryTarget.mode === dashboardSyncMode && libraryTarget.library_id === libraryId &&
        (dashboardSyncMode === "CLIENT" ? clientHostPaired && syncSource === "client-live" : syncSource === "local") &&
        <Suspense fallback={null}>
          <DashboardBackupNotice key={JSON.stringify(libraryTarget)} target={libraryTarget} open={onOpenCompanionSettings} />
        </Suspense>}

      {priorityActionItems.length > 0 && followUp}

      {showRequiredSetup && !hasConfiguredPrinters ? onboardingChecklist : null}

      <section className="mt-4 min-w-0" aria-label={t("dashboard.controlRoom", "Control room")} data-testid="dashboard-balanced-primary">
        <div className={`mb-3 ${dashboardOverviewStyles.between}`}>
          <h2 className={`${dashboardOverviewStyles.heading} flex items-center gap-2`}>
            <Printer size={19} aria-hidden="true" />{t("nav.printers", "Printers")}
          </h2>
          {onOpenPrinters && (
            <button type="button" onClick={onOpenPrinters} className={`rounded ${dashboardOverviewStyles.action}`}>
              {t("dashboard.printerOpen", "Open printers")} <span aria-hidden="true">→</span>
            </button>
          )}
        </div>
        {printerOverviewAvailable && printerOverview.length > 0 ? (
          <DashboardPrinterOverview
            printers={printerOverview}
            preferenceTarget={printerPreferenceTarget}
            bambuLiveIntegrations={liveConfigByPrinter}
            resolvedTheme={resolvedTheme}
            syncSource={syncSource}
            libraryTarget={libraryTarget}
            libraryPauseMs={libraryPauseMs}
            onOpenBambuLiveSettings={onOpenBambuLiveSettings}
            inventorySummary={inventorySummary}
          />
        ) : (
          <div className="surface-subtle p-4">
            <div role="status" className={`my-2 text-sm ${dashboardOverviewStyles.muted}`}>
              {printerOverviewAvailable ? (
                <div className="flex items-center gap-2">
                  <FeedbackIcon kind="empty" />
                  {t("dashboard.noPrintersConfigured", "No printers configured")}
                </div>
              ) : (
                <FeedbackContent tone="warning">{overviewDetailsUnavailable}</FeedbackContent>
              )}
            </div>
            {inventorySummary}
          </div>
        )}
      </section>

      <div className="mt-4 min-w-0">
        <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
          <DashboardConsumptionPanel
            consumptionPanelRef={consumptionPanelRef}
            onOpenStatistics={() => onNavigate?.("statistics")}
            onReady={handleConsumptionReady}
            usageAvailable={displayedUsageAvailable}
            usageMonths={displayedUsageMonths}
            usageTotal12m={displayedUsageTotal12m}
          />
        </Suspense>
      </div>

      {priorityActionItems.length === 0 && followUp}

      {onOpenAlbum && libraryTarget && libraryTarget.mode === dashboardSyncMode && libraryTarget.library_id === libraryId &&
        <Suspense fallback={null}>
          <DashboardMemory key={JSON.stringify(libraryTarget)} target={libraryTarget} open={onOpenAlbum} />
        </Suspense>}

      <div className="mt-4 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-4" data-testid="dashboard-balanced-secondary">
        <DashboardStockOverview items={lowStockPreview} available={lowStockPreviewAvailable} onOpenLowStock={onOpenLowStock}>
          {lowStockActionItems.length > 0 || actionError || actionMessage ? (
            <Suspense fallback={null}>
              <DashboardLowStockPanel
                embedded
                busyIds={actionBusyIds}
                error={actionError}
                hiddenProductKeys={hiddenLowStockProductKeys}
                items={lowStockActionItems}
                message={actionMessage}
                onHideLowStock={handleHideLowStock}
                onOpenLowStock={() => onOpenLowStock?.()}
                onQueueLowStock={(item) => void handleQueueLowStock(item)}
                onRestoreLowStock={handleRestoreLowStock}
              />
            </Suspense>
          ) : null}
        </DashboardStockOverview>

        <Suspense fallback={null}>
          <ActivityTimeline items={activity} onOpenLoans={() => onNavigate?.("loans")} />
        </Suspense>
      </div>

      {showRequiredSetup && hasConfiguredPrinters ? onboardingChecklist : null}
      <OwnershipSnapshotPanel onHand={ownershipOnHand} loadedSlots={goalMetrics.loadedSlots} onOrder={health.metrics.find((metric) => metric.id === "onOrder")?.value ?? "—"} locale={locale} t={t} />
      {showOnboarding && !showRequiredSetup ? onboardingChecklist : null}

    </div>
  );
}
