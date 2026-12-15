import { CircleCheck, CircleHelp, Database, FileDown, RefreshCw, TriangleAlert } from "lucide-react";
import { formatSettingsDateTime } from "../lib/settings_utils";
import {
  SettingsNotice,
  SettingsSectionBody,
  SettingsSectionHeader,
  SettingsSectionPanel,
} from "./settings_ui";
import { semanticChipClass } from "../lib/chip_styles";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import type {
  ApplicationDiagnostics,
  DiagnosticCheckStatus,
} from "../lib/tauri_client";
import {
  applicationDiagnosticsHealth,
  applicationDiagnosticsTone,
  diagnosticCheckTone,
  formatDiagnosticBytes,
  type SettingsDiagnosticsRequestStatus,
} from "../pages/settings_application_diagnostics_model";
import type { Locale } from "../lib/i18n";

type TranslateFn = (key: string, fallback: string) => string;

function diagnosticCheckLabel(
  status: DiagnosticCheckStatus,
  t: TranslateFn,
): string {
  if (status === "ok") {
    return t("settings.diagnosticsCheckOk", "Passed");
  }
  if (status === "issues_found") {
    return t("settings.diagnosticsCheckIssues", "Issues found");
  }
  return t("settings.diagnosticsCheckUnavailable", "Unavailable");
}

function diagnosticsHealthLabel(
  diagnostics: ApplicationDiagnostics,
  t: TranslateFn,
): string {
  const health = applicationDiagnosticsHealth(diagnostics);
  if (health === "healthy") {
    return t("settings.diagnosticsHealthy", "Healthy");
  }
  if (health === "issues") {
    return t("settings.diagnosticsNeedsAttention", "Needs attention");
  }
  return t("settings.diagnosticsUnavailable", "Database unavailable");
}

export function SettingsApplicationDiagnosticsPanel({
  diagnostics,
  diagnosticsError,
  diagnosticsStatus,
  supportBundleError,
  supportBundleStatus,
  locale,
  tauri,
  t,
  onDownloadSanitizedSupportBundle,
  onRefreshApplicationDiagnostics,
}: {
  diagnostics: ApplicationDiagnostics | null;
  diagnosticsError: string | null;
  diagnosticsStatus: SettingsDiagnosticsRequestStatus;
  supportBundleError: string | null;
  supportBundleStatus: SettingsDiagnosticsRequestStatus;
  locale: Locale;
  tauri: boolean;
  t: TranslateFn;
  onDownloadSanitizedSupportBundle: () => void;
  onRefreshApplicationDiagnostics: () => void;
}) {
  const health = diagnostics ? applicationDiagnosticsHealth(diagnostics) : "unavailable";

  const generated = diagnostics ? new Date(diagnostics.generated_at_ms) : null;
  const updatedAt = generated && Number.isFinite(generated.getTime()) ? generated.toISOString() : null;
  const stale = diagnosticsStatus === "error" || diagnosticsStatus === "loading";
  const checks = diagnostics ? [
    { key: "quick", label: t("settings.diagnosticsQuickCheck", "Quick check"), status: diagnostics.database.quick_check },
    { key: "foreign", label: t("settings.diagnosticsForeignKeyCheck", "Foreign-key check"), status: diagnostics.database.foreign_key_check },
  ] : [];

  return (
    <SettingsSectionPanel id="settings-application-diagnostics-panel" className="settings-maintenance-diagnostics mt-6">
      <SettingsSectionHeader
        eyebrow={t("settings.applicationDiagnosticsTitle", "Application diagnostics")}
        description={t(
          "settings.applicationDiagnosticsDescription",
          "Review local database health and download a sanitized support file without inventory content or credentials.",
        )}
      >
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex items-center gap-2 text-sm font-semibold">
            <Database size={16} aria-hidden="true" className="shrink-0" />
            {t("settings.localDiagnosticsScope", "This device · local database")}
          </span>
          {diagnostics ? (
            <span className={semanticChipClass(stale ? "neutral" : applicationDiagnosticsTone(health))}>
              {diagnosticsHealthLabel(diagnostics, t)}
            </span>
          ) : null}
          {updatedAt ? (
            <span className="text-xs text-slate-600 dark:text-slate-300">
              {t("inventory.lastUpdated", "Last updated")}{" "}
              <time className="tabular-nums" dateTime={updatedAt}>{formatSettingsDateTime(updatedAt, locale)}</time>
            </span>
          ) : null}
        </div>
        {diagnosticsStatus === "loading" ? (
          <div className="mt-3 text-xs text-slate-500 dark:text-slate-400" role="status">
            {t("common.loading", "Loading...")}
          </div>
        ) : null}
        {diagnosticsError ? (
          <SettingsNotice className="mt-3" tone="danger">
            <div role="alert">
              {diagnosticsError}
              {diagnostics ? (
                <span className="ml-1">
                  {t(
                    "settings.diagnosticsLastGoodVisible",
                    "The last successful result remains visible.",
                  )}
                </span>
              ) : null}
            </div>
          </SettingsNotice>
        ) : null}
      </SettingsSectionHeader>

      <SettingsSectionBody className="space-y-4 p-5">
        {diagnostics ? (
          <>
            <dl className="settings-diagnostics-checks">
              {checks.map(({ key, label, status }) => {
                const Icon = status === "ok" ? CircleCheck : status === "issues_found" ? TriangleAlert : CircleHelp;
                return (
                  <div key={key} className="surface-subtle flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <dt className="text-sm font-medium">{label}</dt>
                    <dd className={`inline-flex items-center gap-1.5 ${semanticChipClass(stale ? "neutral" : diagnosticCheckTone(status))}`}>
                      <Icon aria-hidden="true" size={14} className="shrink-0" />
                      {diagnosticCheckLabel(status, t)}
                    </dd>
                  </div>
                );
              })}
            </dl>
            <details className="settings-diagnostics-technical" open={health !== "healthy" ? true : undefined}>
              <summary className="app-control-focus">{t("settings.bambuLiveTechnicalDetails", "Technical details")}</summary>
              <dl className="settings-diagnostics-summary">
                <div><dt>{t("settings.version", "Version")}</dt><dd>{diagnostics.app_version}</dd></div>
                {diagnostics.build_number && <div><dt>{t("settings.buildNumber", "Build")}</dt><dd>{diagnostics.build_number}</dd></div>}
                <div><dt>{t("settings.diagnosticsSchema", "Schema current / supported")}</dt><dd>{diagnostics.database.schema_version ?? "—"} / {diagnostics.database.supported_schema_version}</dd></div>
                <div><dt>{t("settings.diagnosticsDatabaseSize", "Database size")}</dt><dd>{formatDiagnosticBytes(diagnostics.database.size_bytes,locale)}</dd></div>
                <div><dt>{t("settings.diagnosticsJournalMode", "Journal mode")}</dt><dd className="font-mono">{diagnostics.database.journal_mode?.toUpperCase() ?? "—"}</dd></div>
              </dl>
              <details className="group rounded-lg border border-slate-200 bg-white/75 px-4 py-3 dark:border-slate-700 dark:bg-slate-900/50">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500">
                  <span className="section-eyebrow">
                    {t("settings.diagnosticsLocalPath", "Local database path")}
                  </span>
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <span className="group-open:hidden">{t("common.show", "Show")}</span>
                    <span className="hidden group-open:inline">{t("common.hide", "Hide")}</span>
                  </span>
                </summary>
                <div className="mt-3 break-all border-t border-slate-200 pt-3 font-mono text-xs leading-5 text-slate-700 dark:border-slate-700 dark:text-slate-300">
                  {diagnostics.database.local_db_path}
                </div>
              </details>
            </details>
          </>
        ) : diagnosticsStatus !== "loading" ? (
          <SettingsNotice tone="neutral">
            {t("settings.diagnosticsUnavailable", "Database unavailable")}
          </SettingsNotice>
        ) : null}

        <div className="settings-diagnostics-actions">
          <button
            type="button"
            className={settingsActionButtonClass()}
            onClick={onRefreshApplicationDiagnostics}
            disabled={!tauri || diagnosticsStatus === "loading"}
          >
            <RefreshCw aria-hidden="true" size={16} className={diagnosticsStatus === "loading" ? "motion-safe:animate-spin" : ""} />
            {diagnosticsStatus === "loading"
              ? t("common.loading", "Loading...")
              : t("common.refresh", "Refresh")}
          </button>
          <button
            type="button"
            className={settingsActionButtonClass("primary")}
            onClick={onDownloadSanitizedSupportBundle}
            disabled={!tauri || supportBundleStatus === "loading"}
          >
            <FileDown aria-hidden="true" size={16} />
            {supportBundleStatus === "loading"
              ? t("common.loading", "Loading...")
              : t("settings.diagnosticsDownloadSupport", "Download sanitized support file")}
          </button>
        </div>

        {supportBundleStatus === "success" ? (
          <SettingsNotice tone="success">
            <div role="status">
              {t(
                "settings.diagnosticsSupportDownloaded",
                "Sanitized support file downloaded.",
              )}
            </div>
          </SettingsNotice>
        ) : null}
        {supportBundleError ? (
          <SettingsNotice tone="danger">
            <div role="alert">{supportBundleError}</div>
          </SettingsNotice>
        ) : null}
      </SettingsSectionBody>
    </SettingsSectionPanel>
  );
}
