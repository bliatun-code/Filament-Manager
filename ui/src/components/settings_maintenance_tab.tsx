import { SettingsRecoverProject } from "./settings_recover_project";
import { SettingsAutomaticBackup } from "./settings_automatic_backup";
import type { LocalLibraryReview } from "../lib/tauri_maintenance_client";
import { DatabaseBackup, FileCheck2, FileJson, FileSpreadsheet, FileUp, History, Info, Trash2, Wrench } from "lucide-react";
import { SettingsBackupActionFeedback } from "./settings_backup_action_feedback";
import type { SettingsBackupValidation } from "../pages/settings_backup_model";
import { useEffect, useRef, useState, type ChangeEvent, type RefObject } from "react";
import { SettingsBackupValidationSummary } from "./settings_backup_validation_summary";
import { SettingsApplicationDiagnosticsPanel } from "./settings_application_diagnostics_panel";
import {
  SettingsNotice,
  SettingsSectionBody,
  SettingsSectionControls,
  SettingsSectionHeader,
  SettingsSectionPanel,
  SettingsSurfaceCard,
} from "./settings_ui";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import type {
  ApplicationDiagnostics,
  CatalogResetStats,
} from "../lib/tauri_client";
import type { SettingsDiagnosticsRequestStatus } from "../pages/settings_application_diagnostics_model";
import type { Locale } from "../lib/i18n";
import { formatDisplayInteger } from "../lib/number_display";
import { formatSettingsDateTime } from "../lib/settings_utils";

type TranslateFn = (key: string, fallback: string) => string;
type ResetConfirmAction = "APP" | "CATALOG";

function SettingsResetConfirmation({
  cancelLabel,
  confirmDisabled,
  confirmLabel,
  message,
  onCancel,
  onConfirm,
  tone,
}: {
  cancelLabel: string;
  confirmDisabled: boolean;
  confirmLabel: string;
  message: string;
  onCancel: () => void;
  onConfirm: () => void;
  tone: "danger" | "warning";
}) {
  const confirmVariant = tone === "danger" ? "danger" : "warning";
  const cancelVariant = tone === "danger" ? "dangerQuiet" : "warningQuiet";

  return (
    <SettingsNotice className="mt-3" tone={tone}>
      <div role="alert" onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}>
        <div className="whitespace-pre-line leading-5">{message}</div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            autoFocus
            type="button"
            className={`w-full sm:w-auto ${settingsActionButtonClass(cancelVariant, "comfortable")}`}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`w-full sm:w-auto ${settingsActionButtonClass(confirmVariant, "comfortable")}`}
            onClick={onConfirm}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </SettingsNotice>
  );
}

export type SettingsMaintenanceTabProps = {
  applicationDiagnostics: ApplicationDiagnostics | null;
  backupActionError?: string | null;
  backupActionInfo?: string | null;
  applicationDiagnosticsError: string | null;
  applicationDiagnosticsStatus: SettingsDiagnosticsRequestStatus;
  backupImportInputRef: RefObject<HTMLInputElement | null>;
  backupValidateInputRef: RefObject<HTMLInputElement | null>;
  backupValidationHasExtraTables: boolean;
  backupValidationHasMissingTables: boolean;
  backupValidationHasWarnings: boolean;
  busy: boolean;
  catalogCount: number | string;
  confirmResetAction: ResetConfirmAction | null;
  lastBackupValidation: SettingsBackupValidation | null;
  lastCatalogReset: CatalogResetStats | null;
  latestFullBackupExportedAt: string | null;
  locale: Locale;
  missingSwatchCount: number | string;
  printerCount: number;
  settingsClientHostWritePaired: boolean;
  backupReview?: LocalLibraryReview;
  settingsClientReadOnly: boolean;
  supportBundleError: string | null;
  supportBundleStatus: SettingsDiagnosticsRequestStatus;
  tauri: boolean;
  t: TranslateFn;
  onExportFullBackup: () => void;
  onDownloadSanitizedSupportBundle: () => void;
  onExportInventoryCsv: () => void;
  onExportInventoryJson: () => void;
  onImportDataFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onCancelReset: () => void;
  onOpenBackupValidate: () => void;
  onOpenDataImport: () => void;
  onResetAppData: () => void;
  onResetCatalogs: () => void;
  onRefreshApplicationDiagnostics: () => void;
  onValidateBackupFile: (event: ChangeEvent<HTMLInputElement>) => void;
};

export function SettingsMaintenanceTab({
  backupActionError = null,
  backupActionInfo = null,
  applicationDiagnostics,
  applicationDiagnosticsError,
  applicationDiagnosticsStatus,
  backupImportInputRef,
  backupValidateInputRef,
  backupValidationHasExtraTables,
  backupValidationHasMissingTables,
  backupValidationHasWarnings,
  busy,
  catalogCount,
  confirmResetAction,
  lastBackupValidation,
  lastCatalogReset,
  latestFullBackupExportedAt,
  locale,
  missingSwatchCount,
  printerCount,
  settingsClientHostWritePaired,
  backupReview,
  settingsClientReadOnly,
  supportBundleError,
  supportBundleStatus,
  tauri,
  t,
  onExportFullBackup,
  onDownloadSanitizedSupportBundle,
  onExportInventoryCsv,
  onExportInventoryJson,
  onImportDataFile,
  onCancelReset: cancelReset,
  onOpenBackupValidate,
  onOpenDataImport,
  onResetAppData,
  onResetCatalogs,
  onRefreshApplicationDiagnostics,
  onValidateBackupFile,
}: SettingsMaintenanceTabProps) {
  const repairButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<ResetConfirmAction | null>(null);
  function onCancelReset() {
    returnFocus.current = confirmResetAction;
    cancelReset();
  }
  useEffect(() => {
    if (confirmResetAction || !returnFocus.current) return;
    const trigger = returnFocus.current === "APP" ? resetButton : repairButton;
    returnFocus.current = null;
    trigger.current?.focus();
  }, [confirmResetAction]);
  const [resetExpanded, setResetExpanded] = useState(confirmResetAction !== null);
  useEffect(() => { if (confirmResetAction !== null) setResetExpanded(true); }, [confirmResetAction]);
  const hostOnlyActionDisabled = !tauri || busy || settingsClientReadOnly;
  const fullBackupActionDisabled =
    !tauri || busy || (settingsClientReadOnly && !settingsClientHostWritePaired);

  return (
    <SettingsSurfaceCard
      className="settings-maintenance-balanced"
    >
      <SettingsSectionPanel className="settings-maintenance-backup">
        <SettingsSectionHeader
          eyebrow={t("settings.backupTitle", "Backup")}
          description={t(
            "settings.backupDescription",
            "Export a full JSON backup with inventory, history and configured printers.",
          )}
          descriptionClassName="text-slate-700 dark:text-slate-300"
          metrics={<div className="settings-maintenance-counts">
            <span>{t("nav.printers", "Printers")}: {formatDisplayInteger(printerCount,locale)}</span>
            <span>{t("settings.totalCatalog", "Catalog")}: {typeof catalogCount === "number" ? formatDisplayInteger(catalogCount,locale) : catalogCount}</span>
            <span>{t("settings.missingSwatches", "Missing swatches")}: {typeof missingSwatchCount === "number" ? formatDisplayInteger(missingSwatchCount,locale) : missingSwatchCount}</span>
          </div>}
          status={
            <div className="backup-activity surface-subtle">
              <History size={18} aria-hidden="true" />
              <div>
                {latestFullBackupExportedAt ? (
                  <>
                    {t("settings.latestFullBackupExportOnDevice", "Latest full-backup export on this device")}
                    <time dateTime={latestFullBackupExportedAt}>
                      {formatSettingsDateTime(latestFullBackupExportedAt, locale)}
                    </time>
                  </>
                ) : t("settings.noFullBackupExportRecordedOnDevice", "No full-backup export recorded on this device yet")}
              </div>
            </div>
          }
        />
        {settingsClientReadOnly ? (
          <SettingsNotice className="mt-3" tone="info">
            {t(
              "settings.clientHostOnlyMaintenance",
              "This device is a client. Full backup is exported from the paired host. Import, reset and repair actions must still be run on the host so library data stays in one place.",
            )}
          </SettingsNotice>
        ) : null}

        <SettingsSectionBody className="settings-maintenance-backup-body">
          <SettingsSectionControls>
            <div className="section-eyebrow">
              {t("settings.backupExportGroup", "Backup and export")}
            </div>
            <div className="backup-actions">
              <button
                type="button"
                className={settingsActionButtonClass("primary")}
                onClick={onExportFullBackup}
                disabled={fullBackupActionDisabled}
              >
                <DatabaseBackup size={17} aria-hidden="true" />
                {t("settings.exportFullBackup", "Export full backup (JSON)")}
              </button>
              <button
                type="button"
                className={settingsActionButtonClass()}
                onClick={onExportInventoryCsv}
                disabled={!tauri || busy}
              >
                <FileSpreadsheet size={17} aria-hidden="true" />
                {t("settings.exportInventoryCsv", "Export inventory CSV")}
              </button>
              <button
                type="button"
                className={settingsActionButtonClass()}
                onClick={onExportInventoryJson}
                disabled={!tauri || busy}
              >
                <FileJson size={17} aria-hidden="true" />
                {t("settings.exportInventoryJson", "Export inventory JSON")}
              </button>
            </div>
          </SettingsSectionControls>
          {tauri && backupReview && !settingsClientReadOnly && (
            <div key={JSON.stringify(backupReview)} className="grid min-w-0 gap-2">
              <SettingsAutomaticBackup review={backupReview} busy={busy} />
              <SettingsRecoverProject review={backupReview} busy={busy} />
            </div>
          )}

          <SettingsSectionControls>
            <div className="section-eyebrow">
              {t("settings.backupImportGroup", "Import and validation")}
            </div>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {t("settings.importDataScopeHint", "Inventory CSV/JSON creates or updates spools with matching IDs. A full backup replaces the library after confirmation. Export a full backup first to keep a recovery copy.")}
            </p>
            {!lastBackupValidation ? (
              <div className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600 dark:text-slate-300">
                <Info className="mt-0.5 shrink-0" size={15} aria-hidden="true" />
                {t(
                  "settings.noBackupValidationYet",
                  "Validate a backup file here to see compatibility details before importing.",
                )}
              </div>
            ) : null}
            <div className="backup-actions">
              <button
                type="button"
                className={settingsActionButtonClass()}
                onClick={onOpenBackupValidate}
                disabled={!tauri || busy}
              >
                <FileCheck2 size={17} aria-hidden="true" />
                {t("settings.validateBackup", "Validate backup file")}
              </button>
              <button
                type="button"
                className={settingsActionButtonClass()}
                onClick={onOpenDataImport}
                disabled={hostOnlyActionDisabled}
              >
                <FileUp size={17} aria-hidden="true" />
                {t("settings.importDataFile", "Import backup/data file")}
              </button>
            </div>

            {lastBackupValidation ? (
              <SettingsBackupValidationSummary
                hasExtraTables={backupValidationHasExtraTables}
                hasMissingTables={backupValidationHasMissingTables}
                hasWarnings={backupValidationHasWarnings}
                locale={locale}
                summary={lastBackupValidation}
                t={t}
              />
            ) : null}
          </SettingsSectionControls>
        </SettingsSectionBody>
        {backupActionError || backupActionInfo ? <div className="px-5 pb-5"><SettingsBackupActionFeedback error={backupActionError} info={backupActionInfo} /></div> : null}
        <input
          ref={backupImportInputRef}
          type="file"
          accept="application/json,.json,text/csv,.csv"
          className="hidden"
          onChange={onImportDataFile}
        />
        <input
          ref={backupValidateInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={onValidateBackupFile}
        />
      </SettingsSectionPanel>

      {tauri ? (
        <SettingsApplicationDiagnosticsPanel
          diagnostics={applicationDiagnostics}
          diagnosticsError={applicationDiagnosticsError}
          diagnosticsStatus={applicationDiagnosticsStatus}
          locale={locale}
          supportBundleError={supportBundleError}
          supportBundleStatus={supportBundleStatus}
          tauri={tauri}
          t={t}
          onDownloadSanitizedSupportBundle={onDownloadSanitizedSupportBundle}
          onRefreshApplicationDiagnostics={onRefreshApplicationDiagnostics}
        />
      ) : null}

      <details className="settings-maintenance-reset" open={resetExpanded || confirmResetAction !== null} onToggle={(event) => setResetExpanded(event.currentTarget.open)}>
        <summary className="app-control-focus" onClick={(event) => { if (confirmResetAction !== null) event.preventDefault(); }}>
          <span>{t("settings.resetSectionTitle", "Reset and cleanup")}</span>
          <span className="settings-maintenance-reset-warning">{t("settings.resetApp", "Reset app data")}: {t("settings.resetAppList1", "Clears inventory rolls and roll lifecycle history.")}</span>
        </summary>
        <div className="settings-reset-options">
          <div className="surface-subtle flex min-w-0 flex-col rounded-xl border-s-2 border-s-amber-500 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-950 dark:text-amber-200">
              <Wrench aria-hidden="true" size={18} className="shrink-0" />
              {t("settings.resetCatalogs", "Repair catalog")}
            </div>
            <ul className="my-3 flex-1 list-disc space-y-1 ps-5 text-sm leading-5 text-slate-600 dark:text-slate-300">
              <li>
                {t(
                  "settings.resetCatalogsList1",
                  "Keeps the bundled seed catalog and entries linked to inventory or wishlist.",
                )}
              </li>
              <li>
                {t("settings.resetCatalogsList2", "Removes only unused non-seeded catalog entries.")}
              </li>
              <li>
                {t(
                  "settings.resetCatalogsList3",
                  "Reimports missing seed entries and repairs catalog metadata.",
                )}
              </li>
            </ul>
            {confirmResetAction === "CATALOG" ? (
              <SettingsResetConfirmation
                cancelLabel={t("common.cancel", "Cancel")}
                confirmDisabled={hostOnlyActionDisabled}
                confirmLabel={t(
                  "settings.confirmResetCatalogsAction",
                  "Confirm catalog repair",
                )}
                message={t(
                  "settings.confirmResetCatalogs",
                  "Repair the catalog?\n\nThe bundled seed catalog is restored. Only unused non-seeded catalog entries are removed; inventory and wishlist references are preserved.",
                )}
                onCancel={onCancelReset}
                onConfirm={onResetCatalogs}
                tone="warning"
              />
            ) : (
              <button
                ref={repairButton}
                type="button"
                className={`w-full ${settingsActionButtonClass("warning", "comfortable")}`}
                onClick={onResetCatalogs}
                disabled={hostOnlyActionDisabled}
              >
                {t("settings.resetCatalogs", "Repair catalog")}
              </button>
            )}
          </div>

          <div className="surface-subtle flex min-w-0 flex-col rounded-xl border-s-2 border-s-rose-500 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-rose-950 dark:text-rose-200">
              <Trash2 aria-hidden="true" size={18} className="shrink-0" />
              {t("settings.resetApp", "Reset app data")}
            </div>
            <ul className="my-3 flex-1 list-disc space-y-1 ps-5 text-sm leading-5 text-slate-600 dark:text-slate-300">
              <li>
                {t("settings.resetAppList1", "Clears inventory rolls and roll lifecycle history.")}
              </li>
              <li>
                {t("settings.resetAppList2", "Clears printer mappings, print statistics and wishlist.")}
              </li>
              <li>
                {t("settings.resetAppList3", "Keeps master catalog entries and swatch data.")}
              </li>
            </ul>
            {confirmResetAction === "APP" ? (
              <SettingsResetConfirmation
                cancelLabel={t("common.cancel", "Cancel")}
                confirmDisabled={hostOnlyActionDisabled}
                confirmLabel={t(
                  "settings.confirmResetAppAction",
                  "Confirm reset app data",
                )}
                message={t(
                  "settings.confirmResetApp",
                  "Reset app data?\n\nThis clears inventory, printer mappings, print history, wishlist, and trusted-LAN paired browsers. Catalog entries are kept.",
                )}
                onCancel={onCancelReset}
                onConfirm={onResetAppData}
                tone="danger"
              />
            ) : (
              <button
                ref={resetButton}
                type="button"
                className={`w-full ${settingsActionButtonClass("danger", "comfortable")}`}
                onClick={onResetAppData}
                disabled={hostOnlyActionDisabled}
              >
                {t("settings.resetApp", "Reset app data")}
              </button>
            )}
          </div>
        </div>
      </details>
      {lastCatalogReset ? (
        <SettingsNotice className="mt-4" tone="neutral">
          {t("settings.removed", "Removed")}:{" "}
          {formatDisplayInteger(lastCatalogReset.removed_count, locale)} /{" "}
          {t("settings.remaining", "Remaining")}:{" "}
          {formatDisplayInteger(lastCatalogReset.remaining_count, locale)} /{" "}
          {t("settings.reactivated", "Reactivated")}:{" "}
          {formatDisplayInteger(lastCatalogReset.reactivated_count, locale)}
        </SettingsNotice>
      ) : null}
    </SettingsSurfaceCard>
  );
}
