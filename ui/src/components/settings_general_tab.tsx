import type { DesktopBuildInfo } from "../lib/desktop_build";
import { DesktopBuildBadge } from "./desktop_build_badge";
import { Monitor, Sun, Moon, Check, Palette, Power, RefreshCw, CircleHelp, ExternalLink, type LucideIcon } from "lucide-react";
import { THEME_MODES } from "../lib/theme_mode";
import { settingsThemeModeLabel } from "../pages/settings_preferences_model";
import type { Locale } from "../lib/i18n";
import { SELECTABLE_LOCALES } from "../../../src-tauri/companion_browser/supported_locales.js";
import type { MessageParams } from "../../../src-tauri/companion_browser/message_format.js";
import type { ThemeMode } from "../lib/theme_mode";
import {
  APP_LICENSE_ID,
  APP_LICENSE_NAME,
  appHelpLinks,
  licenseUrlForAppVersion,
  noticeUrlForAppVersion,
  sourceUrlForAppVersion,
} from "../lib/app_metadata";
import {
  appUpdateCheckMessage,
  shouldShowReleaseAction,
  trustedReleaseUrl,
} from "../lib/app_update_check";
import { useAppUpdateContext } from "../lib/app_update_context";
import { openExternalUrl } from "../lib/tauri_maintenance_client";
import type { DesktopLifecycleSettings } from "../lib/tauri_maintenance_client";
import {
  settingsActionButtonClass,
  settingsFormControlClass,
  settingsSectionLabelClass,
} from "../lib/settings_ui_classes";
import type { ReactNode } from "react";
import { AppUpdateDownloadLink } from "./app_update_download_link";

function GeneralSection({ children, eyebrow, description, icon: Icon }: {
  children: ReactNode;
  eyebrow: ReactNode;
  description?: ReactNode;
  icon: LucideIcon;
}) {
  return <section className="settings-general-section">
    <h3><Icon size={19} aria-hidden="true" />{eyebrow}</h3>
    {description ? <p className="settings-general-hint">{description}</p> : null}
    {children}
  </section>;
}

type TranslateFn = (key: string, fallback: string, params?: MessageParams) => string;

function AppLink({ url, children, secondary = false }: {
  url: string | null;
  children: ReactNode;
  secondary?: boolean;
}) {
  if (!url) {
    return <button type="button" className={settingsActionButtonClass()} disabled>{children}</button>;
  }
  return (
    <a
      href={url}
      onClick={(event) => {
        event.preventDefault();
        void openExternalUrl(url);
      }}
      className={secondary
        ? "app-control-focus mt-2 inline-flex min-h-9 items-center gap-1.5 rounded text-sm font-medium underline underline-offset-4"
        : settingsActionButtonClass()}
    >
      {children}
      {secondary && <ExternalLink size={14} className="shrink-0" aria-hidden="true" />}
    </a>
  );
}

export type SettingsGeneralTabProps = {
  appVersion: string | null;
  build: DesktopBuildInfo | null;
  busy: boolean;
  desktopLifecycleLoadError: string | null;
  desktopLifecycleLoading: boolean;
  desktopLifecycleSettings: DesktopLifecycleSettings | null;
  desktopLifecycleUpdateError: string | null;
  desktopLifecycleUpdating: boolean;
  locale: Locale;
  tauri: boolean;
  themeMode: ThemeMode;
  t: TranslateFn;
  onLocaleSelection: (locale: Locale) => void;
  onContinueInBackground: (enabled: boolean) => Promise<void> | void;
  onLaunchAtLogin: (enabled: boolean) => Promise<void> | void;
  onRetryDesktopLifecycleLoad: () => void;
  onThemeSelection: (mode: ThemeMode) => void;
};

export function SettingsGeneralTab({
  appVersion,
  build,
  busy,
  desktopLifecycleLoadError,
  desktopLifecycleLoading,
  desktopLifecycleSettings,
  desktopLifecycleUpdateError,
  desktopLifecycleUpdating,
  locale,
  tauri,
  themeMode,
  t,
  onLocaleSelection,
  onContinueInBackground,
  onLaunchAtLogin,
  onRetryDesktopLifecycleLoad,
  onThemeSelection,
}: SettingsGeneralTabProps) {
  const updateCheck = useAppUpdateContext();
  const displayVersion = appVersion?.trim() || t("common.unknown", "Unknown");
  const sourceUrl = sourceUrlForAppVersion(appVersion);
  const licenseUrl = licenseUrlForAppVersion(appVersion);
  const noticeUrl = noticeUrlForAppVersion(appVersion);
  const help = appHelpLinks(locale, appVersion, tauri ? build?.build_kind : "local");
  const latestGuideLabel = t("settings.latestUserGuide", "Latest user guide");
  const checkingForUpdates = updateCheck.state.status === "CHECKING";
  const updateMessage = appUpdateCheckMessage(updateCheck.state, t, build?.build_kind);
  const macosApprovalRequired = desktopLifecycleUpdateError?.startsWith(
    "MACOS_LOGIN_APPROVAL_REQUIRED:",
  );

  return (
    <div className="settings-general-balanced">
      <p className="mb-5 text-sm text-slate-600 dark:text-slate-300">{t("settings.autoSaveHint", "Changes on this page are saved automatically.")}</p>
      <GeneralSection
        icon={Palette}
        eyebrow={t("settings.appearance", "Appearance")}
        description={t("settings.autoHint", "Auto follows your system light/dark preference.")}
      >
        <div className="min-w-0">
          <div
            className="settings-theme-choices"
            role="group"
            aria-label={t("settings.appearance", "Appearance")}
          >
            {THEME_MODES.map((mode) => {
              const Icon = mode === "auto" ? Monitor : mode === "light" ? Sun : Moon;
              return (
                <button key={mode} type="button" aria-pressed={themeMode === mode}
                  onClick={() => onThemeSelection(mode)}
                  className={`settings-theme-choice app-control-focus ${themeMode === mode ? "is-selected" : ""}`}>
                  <span className={`settings-theme-preview settings-theme-preview-${mode}`} aria-hidden="true">
                    <span /><span /><span />
                  </span>
                  <span className="settings-theme-choice-label"><Icon size={16} aria-hidden="true" />
                    {settingsThemeModeLabel(mode, t)}
                    {themeMode === mode ? <Check size={15} aria-hidden="true" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="settings-language-row">
          <div className={settingsSectionLabelClass}>{t("settings.language", "Language")}</div>
          <p className="sr-only">
            {t("settings.languageHint", "Choose app language. More sections will be localized incrementally.")}
          </p>
          <div className="min-w-0">
            <label className="block max-w-md">
              <span className="sr-only">{t("settings.language", "Language")}</span>
              <select
                aria-label={t("settings.language", "Language")}
                className={settingsFormControlClass}
                value={locale}
                onChange={(event) => onLocaleSelection(event.target.value as Locale)}
              >
                {SELECTABLE_LOCALES.map((definition) => (
                  <option key={definition.id} value={definition.id}>
                    {definition.nativeLabel}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </GeneralSection>

      {tauri ? (
        <GeneralSection
          icon={Power}
          eyebrow={t("settings.backgroundOperation", "Background operation")}
          description={t(
            "settings.backgroundOperationHint",
            "Keep Companion, host access and Bambu usage monitoring available when the main window is closed.",
          )}
        >
          <div
            id="settings-background-operation"
            className="space-y-3"
            aria-busy={desktopLifecycleLoading || desktopLifecycleUpdating}
          >
            {desktopLifecycleLoading ? (
              <p
                className="text-xs leading-5 text-slate-600 dark:text-slate-300"
                role="status"
                aria-live="polite"
              >
                {t("settings.backgroundOperationLoading", "Loading background settings…")}
              </p>
            ) : null}

            {desktopLifecycleSettings ? (
              <div className="grid gap-2">
                {!desktopLifecycleSettings.tray_available ? (
                  <p
                    id="settings-background-tray-unavailable"
                    className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100"
                    role="status"
                  >
                    {t(
                      "settings.backgroundTrayUnavailable",
                      "The menu bar or system tray icon is unavailable in this session. Closing the window will quit the program.",
                    )}
                  </p>
                ) : null}
                {!desktopLifecycleSettings.launch_at_login_available ? (
                  <p
                    id="settings-background-launch-unavailable"
                    className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100"
                    role="status"
                  >
                    {t(
                      "settings.backgroundLaunchUnavailable",
                      "Launch at login is unavailable in this session. This does not affect the separate close-to-tray setting.",
                    )}
                  </p>
                ) : null}
                <label className="settings-preference-row">
                  <input
                    className="mt-0.5"
                    type="checkbox"
                    checked={desktopLifecycleSettings.continue_in_background}
                    onChange={(event) => void onContinueInBackground(event.target.checked)}
                    disabled={
                      busy ||
                      desktopLifecycleLoading ||
                      desktopLifecycleUpdating ||
                      !desktopLifecycleSettings.tray_available
                    }
                    aria-describedby={
                      desktopLifecycleSettings.tray_available
                        ? undefined
                        : "settings-background-tray-unavailable"
                    }
                  />
                  <span>
                    {t(
                      "settings.continueInBackground",
                      "Continue running when I close the window",
                    )}
                    <span className="mt-1 block text-xs font-normal leading-5 text-slate-500 dark:text-slate-400">
                      {t(
                        "settings.continueInBackgroundHint",
                        "The window is hidden in the menu bar or system tray. Open its menu when you want to stop the program.",
                      )}
                    </span>
                  </span>
                </label>
                <label className="settings-preference-row">
                  <input
                    className="mt-0.5"
                    type="checkbox"
                    checked={desktopLifecycleSettings.launch_at_login}
                    onChange={(event) => void onLaunchAtLogin(event.target.checked)}
                    disabled={
                      busy ||
                      desktopLifecycleLoading ||
                      desktopLifecycleUpdating ||
                      !desktopLifecycleSettings.launch_at_login_available
                    }
                    aria-describedby={
                      desktopLifecycleSettings.launch_at_login_available
                        ? undefined
                        : "settings-background-launch-unavailable"
                    }
                  />
                  <span>
                    {t("settings.launchAtLogin", "Start in the background when I sign in")}
                    <span className="mt-1 block text-xs font-normal leading-5 text-slate-500 dark:text-slate-400">
                      {t(
                        "settings.launchAtLoginHint",
                        "Starts hidden for this user account. If the menu bar or system tray icon is unavailable, the window opens instead.",
                      )}
                    </span>
                  </span>
                </label>
              </div>
            ) : null}

            {desktopLifecycleUpdating ? (
              <p
                className="text-xs leading-5 text-slate-600 dark:text-slate-300"
                role="status"
                aria-live="polite"
              >
                {t("settings.backgroundOperationSaving", "Saving background settings…")}
              </p>
            ) : null}

            {desktopLifecycleLoadError ? (
              <div className="space-y-2">
                <p className="text-xs leading-5 text-rose-700 dark:text-rose-300" role="alert">
                  {t(
                    "settings.backgroundOperationLoadError",
                    "The background settings could not be loaded.",
                  )}
                </p>
                <button
                  type="button"
                  className={settingsActionButtonClass()}
                  onClick={onRetryDesktopLifecycleLoad}
                  disabled={desktopLifecycleLoading}
                >
                  {t("settings.backgroundOperationRetry", "Retry")}
                </button>
              </div>
            ) : null}

            {desktopLifecycleUpdateError ? (
              <p className="text-xs leading-5 text-rose-700 dark:text-rose-300" role="alert">
                {desktopLifecycleUpdateError === "APP_LOCATION_UNSTABLE"
                  ? t(
                      "settings.backgroundMoveToApplicationsError",
                      "Move Filament Manager to Applications before enabling launch at login.",
                    )
                  : macosApprovalRequired
                    ? t(
                        "settings.backgroundMacosApprovalRequired",
                        "macOS requires your approval. Open System Settings > General > Login Items and allow Filament Manager under Background App Activity, then try again.",
                      )
                    : t(
                        "settings.backgroundOperationUpdateError",
                        "The background settings could not be updated.",
                      )}
              </p>
            ) : null}
          </div>
        </GeneralSection>
      ) : null}

      <GeneralSection icon={RefreshCw} eyebrow={t("settings.updates", "Updates")}>
        <div
          id="settings-update-check"
          className="settings-update-check"
        >

          <p
            id="settings-update-check-hint"
            className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400"
          >
            {t(
              "settings.updateCheckHint",
              "Checks GitHub automatically at most once per day when enabled. Download and installation remain manual.",
            )}
          </p>
          <label className="settings-preference-row settings-update-preference">
            <input
              type="checkbox"
              checked={updateCheck.automaticChecksEnabled}
              onChange={(event) =>
                updateCheck.setAutomaticChecksEnabled(event.target.checked)
              }
              aria-describedby="settings-update-check-hint"
              disabled={!tauri || busy}
            />
            {t("settings.automaticUpdateChecks", "Check automatically")}
          </label>
          <div className="settings-version-row">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600 dark:text-slate-300">
              <span>{t("settings.version", "Version")} <strong className="font-medium text-slate-900 dark:text-slate-100">{displayVersion}</strong></span>
              {build && <>
                <span className="tabular-nums [overflow-wrap:anywhere]">{t("settings.buildNumber", "Build")} {build.build_number}</span>
                <DesktopBuildBadge kind={build.build_kind} t={t} />
              </>}
            </span>
            <button
              type="button"
              onClick={() => void updateCheck.checkManually()}
              className={settingsActionButtonClass()}
              disabled={!tauri || busy || checkingForUpdates}
            >
              {checkingForUpdates
                ? t("settings.checkingForUpdates", "Checking…")
                : t("settings.checkForUpdates", "Check for updates")}
            </button>
            {tauri && updateCheck.state.status === "SUCCESS" ? (
              <AppUpdateDownloadLink
                className={settingsActionButtonClass("accent")}
                result={updateCheck.state.result}
                t={t}
              />
            ) : null}
            {shouldShowReleaseAction(updateCheck.state) ? (
              <button
                type="button"
                onClick={() => {
                  if (updateCheck.state.status === "SUCCESS") {
                    void openExternalUrl(trustedReleaseUrl(updateCheck.state.result));
                  }
                }}
                className={settingsActionButtonClass()}
              >
                {t("settings.viewRelease", "View release")}
              </button>
            ) : null}
          </div>
          <div
            className="mt-2 min-h-5 text-xs leading-5 text-slate-600 dark:text-slate-300"
            aria-live="polite"
            role="status"
          >
            {updateMessage}
          </div>
        </div>
      </GeneralSection>

      <GeneralSection
        icon={CircleHelp}
        eyebrow={t("settings.help", "Help")}
        description={t(
          "settings.helpHint",
          "Open the visual product tour for screenshots of the main desktop and Companion workflows, or use the text manual for step-by-step behavior.",
        )}
      >
        {help.showVersionNotice ? (
          <p className="text-xs leading-5 text-slate-600 dark:text-slate-300" role="status">
            {t(
              "settings.versionedHelpUnavailable",
              "Version-specific help is unavailable until a released app version is identified.",
            )}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <AppLink url={help.tourUrl}>
            {t("settings.productTour", "Product tour")}
          </AppLink>
          <AppLink url={help.versionedGuideUrl ?? help.latestGuideUrl}>
            {help.versionedGuideUrl ? (
              <>{t("settings.userManual", "User manual")}<span className="ml-1.5 text-xs tabular-nums">{displayVersion}</span></>
            ) : latestGuideLabel}
          </AppLink>
        </div>
        {help.versionedGuideUrl && <AppLink url={help.latestGuideUrl} secondary>{latestGuideLabel}</AppLink>}
        <details className="settings-program-details">
          <summary>{t("settings.program", "Program")} <span>{displayVersion} · {APP_LICENSE_ID}</span></summary>
          <div className="mt-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="surface-subtle px-4 py-3">
                <div className={settingsSectionLabelClass}>
                  {t("settings.version", "Version")}
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {displayVersion}
                </div>
              </div>
              <div className="surface-subtle px-4 py-3">
                <div className={settingsSectionLabelClass}>
                  {t("settings.license", "License")}
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {APP_LICENSE_ID}
                </div>
              </div>
            </div>
            <div className="text-sm leading-6 text-slate-600 dark:text-slate-300">
              {t(
                "settings.licenseHelp",
                "Filament Manager is open source. Modified distributed versions, and modified versions used over a network, must make their corresponding source available under the same license.",
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <AppLink url={sourceUrl}>
                {t("settings.sourceCode", "Source code")}
              </AppLink>
              <button
                type="button"
                onClick={() => {
                  void openExternalUrl(licenseUrl);
                }}
                className={settingsActionButtonClass()}
                title={APP_LICENSE_NAME}
              >
                {t("settings.viewLicense", "View license")}
              </button>
              <button
                type="button"
                onClick={() => {
                  void openExternalUrl(noticeUrl);
                }}
                className={settingsActionButtonClass()}
              >
                {t("settings.viewNotices", "Notices")}
              </button>
            </div>
          </div>
        </details>
      </GeneralSection>

    </div>
  );
}
