import { AppErrorBoundary } from "./components/app_error_boundary";
import { ProjectStorageNotice } from "./components/project_storage_notice";
import type { AlbumLink } from "./lib/project_gallery";
import type { RunReview } from "./lib/project_completion";
import { QuickActions } from "./components/quick_actions";
import { focusGroupButton } from "./lib/button_group_navigation";
import { LayoutDashboard, Package, Printer, FolderKanban, ChartColumn, Settings } from "lucide-react";
import {
  Suspense,
  lazy,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  APP_PAGE_LABEL_FALLBACKS,
  APP_PAGE_ORDER,
  resolveInitialPageFromSearch,
  resolveAppNavigationDestination,
  type InventoryNavigationIntent,
  type PageKey,
} from "./lib/app_navigation_model";
import {
  desktopVisualQaInitialPage,
  desktopVisualQaInitialSettingsTab,
} from "./lib/desktop_visual_qa_scenario";
import { trustedReleaseUrl } from "./lib/app_update_check";
import { useAppUpdateContext } from "./lib/app_update_context";
import { useI18n } from "./lib/i18n";
import {
  getNativeWindowTheme,
  getResolvedTheme,
  getThemeMode,
  onThemeModeChange,
} from "./lib/theme_mode";
import {
  isTauri,
  openExternalUrl,
  setDesktopTrayMenuLabels,
  setDockIconTheme,
  setNativeWindowTheme,
  setWindowTitle,
} from "./lib/tauri_client";
import {
  prepareDesktopVisualQaWindow,
  signalDesktopVisualQaTheme,
} from "./lib/tauri_visual_qa_client";
import type { SettingsTabKey } from "./pages/settings_page_model";
import { CompanionAccessRequestsContext, useCompanionAccessRequestState } from "./lib/companion_access_requests";
import type { SettingsFilamentDefaultsFocusTarget } from "./components/settings_filament_defaults_tab";
import type { FilamentPriceBatchReceipt } from "./lib/settings_filament_defaults_model";
import type { InventoryNavigationGuard } from "./lib/use_inventory_unsaved_changes_guard";
import { isCatalogRefreshOperationActive } from "./lib/catalog_refresh_operation";
import brandIconDark from "./assets/logo_variants/logo-v3-10-dark-static.svg";
import brandIconLight from "./assets/logo_variants/logo-v3-10-light-static.svg";

const PlateReminderBanner = lazy(() => import("./components/plate_reminder_banner"));
const CompanionAccessRequestBanner = lazy(async () => ({
  default: (await import("./components/companion_access_request_banner")).CompanionAccessRequestBanner,
}));

const pageIcons = {
  dashboard: LayoutDashboard,
  inventory: Package,
  printers: Printer,
  projects: FolderKanban,
  statistics: ChartColumn,
  settings: Settings,
};

const AppUpdateBanner = lazy(() => import("./components/app_update_banner").then(module => ({ default: module.AppUpdateBanner })));
const DashboardPage = lazy(() => import("./pages/dashboard"));
const InventoryPage = lazy(() => import("./pages/inventory"));
const ProjectsPage = lazy(() => import("./pages/projects"));
const PrintersPage = lazy(() => import("./pages/printers"));
const SettingsPage = lazy(() => import("./pages/settings"));
const StatisticsPage = lazy(() => import("./pages/statistics"));

function initialPageFromUrl(): PageKey {
  if (typeof window === "undefined") {
    return "dashboard";
  }
  return resolveInitialPageFromSearch(window.location.search);
}

function initialSettingsTabFromUrl(): SettingsTabKey | null {
  if (typeof window === "undefined") {
    return null;
  }
  return desktopVisualQaInitialSettingsTab(window.location.search);
}

export default function App() {
  const companionAccess = useCompanionAccessRequestState();
  const { locale, t } = useI18n();
  const appUpdate = useAppUpdateContext();
  const [projectLink, setProjectLink] = useState<RunReview | AlbumLink>();
  const [activePage, setActivePage] = useState<PageKey>(() => initialPageFromUrl());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")
      ? "dark"
      : "light",
  );
  const [inventoryNavigationIntent, setInventoryNavigationIntent] =
    useState<InventoryNavigationIntent>(null);
  const [settingsInitialTab, setSettingsInitialTab] =
    useState<SettingsTabKey | null>(() => initialSettingsTabFromUrl());
  const [settingsInitialPrinterId, setSettingsInitialPrinterId] = useState<string | null>(null);
  const [settingsFilamentDefaultsFocusTarget, setSettingsFilamentDefaultsFocusTarget] =
    useState<SettingsFilamentDefaultsFocusTarget>(null);
  const [filamentPriceBatchReceipt, setFilamentPriceBatchReceipt] =
    useState<FilamentPriceBatchReceipt | null>(null);
  // A vendor refresh can outlive the Settings route. Keep its safety lock at
  // app scope so navigating away and back cannot start a second refresh or
  // change the Host target while the original request is still unresolved.
  const [settingsCatalogRefreshBusy, setSettingsCatalogRefreshBusy] =
    useState(() => isCatalogRefreshOperationActive());
  const activeNavButtonRef = useRef<HTMLButtonElement | null>(null);
  const inventoryNavigationGuardRef = useRef<InventoryNavigationGuard | null>(null);
  const handleInventoryNavigationGuardChange = useCallback(
    (guard: InventoryNavigationGuard | null) => {
      inventoryNavigationGuardRef.current = guard;
    },
    [],
  );

  useEffect(() => {
    if (typeof window === "undefined" || !import.meta.env.DEV) {
      return;
    }

    let attempts = 0;
    let intervalId: number | null = null;
    const syncVisualQaRoute = () => {
      attempts += 1;
      const page = desktopVisualQaInitialPage(window.location.search);
      if (page) {
        setInventoryNavigationIntent(null);
        setSettingsInitialTab(desktopVisualQaInitialSettingsTab(window.location.search));
        setActivePage(page);
        if (intervalId !== null) {
          window.clearInterval(intervalId);
          intervalId = null;
        }
        return;
      }
      if (attempts >= 75 && intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };

    intervalId = window.setInterval(syncVisualQaRoute, 200);
    syncVisualQaRoute();
    return () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, []);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !import.meta.env.DEV ||
      !isTauri() ||
      !desktopVisualQaInitialPage(window.location.search)
    ) {
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      void prepareDesktopVisualQaWindow().catch((error) => {
        console.error("Failed to prepare desktop visual QA window.", error);
      });
    });
    return () => window.cancelAnimationFrame(frameId);
  }, []);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    const syncDesktopTheme = async (
      themeMode: ReturnType<typeof getThemeMode>,
      resolvedMode: ReturnType<typeof getResolvedTheme>,
    ) => {
      try {
        await Promise.all([
          setDockIconTheme(resolvedMode),
          setNativeWindowTheme(getNativeWindowTheme(themeMode)),
        ]);
      } catch (error) {
        console.error("Failed to sync native desktop theme", error);
      }
      if (
        import.meta.env.DEV &&
        typeof window !== "undefined" &&
        desktopVisualQaInitialPage(window.location.search) &&
        (themeMode === "dark-deep" || themeMode === "blue")
      ) {
        const accent = getComputedStyle(document.documentElement)
          .getPropertyValue("--app-theme-accent")
          .trim();
        try {
          await signalDesktopVisualQaTheme(themeMode, "dark", accent);
        } catch (error) {
          console.error("Failed to report desktop visual QA theme", error);
        }
      }
    };

    let desktopThemeSyncQueue = Promise.resolve();
    const queueDesktopThemeSync = () => {
      const themeMode = getThemeMode();
      const resolvedMode = getResolvedTheme(themeMode);
      setResolvedTheme(resolvedMode);
      desktopThemeSyncQueue = desktopThemeSyncQueue.then(() =>
        syncDesktopTheme(themeMode, resolvedMode),
      );
    };

    queueDesktopThemeSync();
    return onThemeModeChange(() => {
      queueDesktopThemeSync();
    });
  }, []);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }
    void setDesktopTrayMenuLabels(
      t("settings.backgroundTrayOpen", "Open Filament Manager"),
      t("settings.backgroundTrayQuit", "Quit Filament Manager"),
    ).catch((error) => {
      console.error("Failed to localize the desktop tray menu.", error);
    });
  }, [locale, t]);

  const pages = useMemo(
    () =>
      APP_PAGE_ORDER.filter(key => key !== "loans").map((key) => ({
        key,
        Icon: pageIcons[key],
        label: t(`nav.${key}`, APP_PAGE_LABEL_FALLBACKS[key]),
      })),
    [t],
  );

  useEffect(() => {
    const currentPage = pages.find((page) => page.key === (activePage === "loans" ? "inventory" : activePage));
    const title = currentPage?.label ?? t("app.title", "Filament Manager");
    void setWindowTitle(title);
  }, [activePage, pages, t]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    activeNavButtonRef.current?.scrollIntoView({
      behavior: "auto",
      block: "nearest",
      inline: "nearest",
    });
  }, [activePage]);

  const activePageLabel = pages.find((page) => page.key === (activePage === "loans" ? "inventory" : activePage))?.label ?? t("app.title", "Filament Manager");
  const availableUpdate =
    appUpdate.showUpdateNotification && appUpdate.state.status === "SUCCESS"
      ? appUpdate.state.result
      : null;

  const navigateToPage = (page: PageKey, nextInventoryIntent: InventoryNavigationIntent = null, nextProject?: RunReview | AlbumLink) => {
    const { page: targetPage, inventoryIntent: targetIntent } = resolveAppNavigationDestination(page, nextInventoryIntent);
    const completeNavigation = () => {
      startTransition(() => {
        setProjectLink(nextProject);
        setInventoryNavigationIntent(targetIntent);
        if (page !== "settings") {
          setSettingsInitialTab(null);
          setSettingsInitialPrinterId(null);
          setSettingsFilamentDefaultsFocusTarget(null);
        }
        setActivePage(targetPage);
      });
    };
    if (
      (page !== activePage || targetIntent !== null) &&
      inventoryNavigationGuardRef.current &&
      !inventoryNavigationGuardRef.current(completeNavigation)
    ) {
      return;
    }
    completeNavigation();
  };

  const openSettingsTab = (
    tab: SettingsTabKey,
    filamentDefaultsFocusTarget: SettingsFilamentDefaultsFocusTarget = null,
  ) => {
    startTransition(() => {
      setInventoryNavigationIntent(null);
      setSettingsInitialTab(tab);
      setSettingsInitialPrinterId(null);
      setSettingsFilamentDefaultsFocusTarget(
        tab === "FILAMENT_DEFAULTS" ? filamentDefaultsFocusTarget : null,
      );
      setActivePage("settings");
    });
  };

  const openBambuLiveSettings = (printerId: string) => {
    startTransition(() => {
      setInventoryNavigationIntent(null);
      setSettingsInitialTab("PRINTERS");
      setSettingsInitialPrinterId(printerId);
      setSettingsFilamentDefaultsFocusTarget(null);
      setActivePage("settings");
    });
  };

  const content = (() => {
    switch (activePage) {
      case "dashboard":
        return (
          <DashboardPage
            onOpenAlbum={link => navigateToPage("projects", null, link)}
            onNavigate={(page) => navigateToPage(page)}
            onAddFirstSpool={() => {
              navigateToPage("inventory", {
                kind: "ADD_SPOOL",
                seq: Date.now(),
              });
            }}
            onOpenCompanionSettings={() => {
              openSettingsTab("LIBRARY");
            }}
            onOpenMaintenanceSettings={() => openSettingsTab("MAINTENANCE")}
            onOpenBambuLiveSettings={openBambuLiveSettings}
            onOpenPrinters={() => navigateToPage("printers")}
            onOpenLowStock={() => {
              navigateToPage("inventory", {
                kind: "LOW_STOCK",
                seq: Date.now(),
              });
            }}
            onOpenPurchases={(status, notice, purchaseTarget, reviewedItemId) => {
              navigateToPage("inventory", {
                kind: "PURCHASES",
                notice,
                purchaseTarget,
                reviewedItemId,
                seq: Date.now(),
                status,
              });
            }}
          />
        );
      case "inventory":
        return (
          <InventoryPage
            onOpenPrinters={() => navigateToPage("printers")}
            navigationIntent={inventoryNavigationIntent}
            onConsumeNavigationIntent={() => setInventoryNavigationIntent(null)}
            onNavigationGuardChange={handleInventoryNavigationGuardChange}
          />
        );
      case "loans":
        return <InventoryPage initialWorkspaceView="LOANS" onOpenPrinters={() => navigateToPage("printers")}
          onNavigationGuardChange={handleInventoryNavigationGuardChange} />;
      case "projects":
        return <ProjectsPage review={projectLink && "run" in projectLink ? projectLink : undefined}
          albumLink={projectLink && "card" in projectLink ? projectLink : undefined} onOpenSpool={(spoolId, target) =>
          navigateToPage("inventory", { kind: "SPOOL_DETAIL", spoolId, target, seq: Date.now() })} />;
      case "printers":
        return <PrintersPage onOpenInventory={() => navigateToPage("inventory")} />;
      case "statistics":
        return (
          <StatisticsPage
            onOpenAlbum={link => navigateToPage("projects", null, link)}
            onOpenFilamentDefaults={(target) =>
              openSettingsTab("FILAMENT_DEFAULTS", target)
            }
          />
        );
      case "settings":
        return (
          <SettingsPage
            catalogRefreshBusy={settingsCatalogRefreshBusy}
            filamentPriceBatchReceipt={filamentPriceBatchReceipt}
            initialFilamentDefaultsFocusTarget={settingsFilamentDefaultsFocusTarget}
            initialPrinterId={settingsInitialPrinterId}
            initialTab={settingsInitialTab}
            onCatalogRefreshBusyChange={setSettingsCatalogRefreshBusy}
            onFilamentPriceBatchReceiptChange={setFilamentPriceBatchReceipt}
            onOpenInventorySpoolDetails={(spoolId) => {
              navigateToPage("inventory", {
                kind: "SPOOL_DETAIL",
                seq: Date.now(),
                spoolId,
              });
            }}
          />
        );
      default:
        return (
          <InventoryPage
            onOpenPrinters={() => navigateToPage("printers")}
            navigationIntent={inventoryNavigationIntent}
            onConsumeNavigationIntent={() => setInventoryNavigationIntent(null)}
            onNavigationGuardChange={handleInventoryNavigationGuardChange}
          />
        );
    }
  })();

  return (
    <CompanionAccessRequestsContext.Provider value={companionAccess}>
    <div>
      <a className="app-skip-link" href="#app-main-content">
        {t("app.skipToMainContent", "Skip to main content")}
      </a>
      <nav className="app-nav" aria-label={t("app.navigation", "Navigation")}>
        <div className="app-nav-inner">
          <div className="app-nav-brand">
            <div className="app-nav-logo">
              <img
                src={resolvedTheme === "dark" ? brandIconDark : brandIconLight}
                alt={t("app.iconAlt", "Filament Manager icon")}
                className="h-8 w-8 rounded-lg"
              />
            </div>
            <span className="hidden text-base font-semibold tracking-tight text-slate-900 dark:text-slate-50 min-[900px]:block">
              {t("app.title", "Filament Manager")}
            </span>
          </div>
          <div className="app-nav-list" onKeyDown={focusGroupButton}>
            {pages.map((page) => (
              <button
                key={page.key}
                ref={(activePage === "loans" ? "inventory" : activePage) === page.key ? activeNavButtonRef : undefined}
                type="button"
                aria-current={(activePage === "loans" ? "inventory" : activePage) === page.key ? "page" : undefined}
                onClick={() => {
                  navigateToPage(page.key);
                }}
                className={`app-nav-button ${
                  (activePage === "loans" ? "inventory" : activePage) === page.key ? "app-nav-button-active" : "app-nav-button-idle"
                }`}
              >
                <page.Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                <span>{page.label}</span>
              </button>
            ))}
          </div>
          <QuickActions pages={pages} navigate={navigateToPage} />
        </div>
      </nav>
      {availableUpdate ? (
        <AppErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <AppUpdateBanner
              result={availableUpdate}
              t={t}
              onDismiss={appUpdate.dismissAvailableUpdate}
              onViewRelease={() => {
                void openExternalUrl(trustedReleaseUrl(availableUpdate));
              }}
            />
          </Suspense>
        </AppErrorBoundary>
      ) : null}
      <AppErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <CompanionAccessRequestBanner onOpen={() => {
            const open = () => { companionAccess.setReviewRequested(true); openSettingsTab("LIBRARY"); };
            if (inventoryNavigationGuardRef.current && !inventoryNavigationGuardRef.current(open)) return;
            open();
          }} />
        </Suspense>
      </AppErrorBoundary>
      <AppErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <PlateReminderBanner onReview={activePage === "projects" ? undefined : item => navigateToPage("projects", null, item)} />
        </Suspense>
      </AppErrorBoundary>
      <ProjectStorageNotice />
      <main id="app-main-content" tabIndex={-1}>
        <AppErrorBoundary resetKey={activePage}>
          <Suspense
            fallback={
              <div className="surface-card mx-auto mt-4 flex min-h-[14rem] w-[calc(100%-2rem)] max-w-[1500px] items-center justify-center px-6 text-sm font-medium text-slate-500 dark:text-slate-300">
                {t("app.loadingPage", "Loading page...")} {activePageLabel}
              </div>
            }
          >
            {content}
          </Suspense>
        </AppErrorBoundary>
      </main>
    </div>
    </CompanionAccessRequestsContext.Provider>
  );
}
