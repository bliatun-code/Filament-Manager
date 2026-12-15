import type { SettingsBackupValidation } from "../pages/settings_backup_model";
import { FileCheck2, FileWarning } from "lucide-react";
import { inlineStatusSignalClass } from "../lib/chip_styles";
import type { Locale } from "../lib/i18n";
import { formatDisplayInteger } from "../lib/number_display";

type TranslateFn = (key: string, fallback: string) => string;

type SettingsBackupValidationSummaryProps = {
  hasExtraTables: boolean;
  hasMissingTables: boolean;
  hasWarnings: boolean;
  locale?: Locale;
  summary: SettingsBackupValidation;
  t: TranslateFn;
};

export function SettingsBackupValidationSummary({
  hasExtraTables,
  hasMissingTables,
  hasWarnings,
  locale = "en",
  summary,
  t,
}: SettingsBackupValidationSummaryProps) {
  const counts = summary.project_counts;
  const StatusIcon = hasWarnings ? FileWarning : FileCheck2;
  return (
    <div className="surface-subtle mt-4 p-4 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <StatusIcon aria-hidden="true" size={18} className="shrink-0" />
          {t("settings.backupValidationSummary", "Backup validation summary")}
        </div>
        <span className={inlineStatusSignalClass(hasWarnings ? "warning" : "success", "text-xs")}>
          {hasWarnings
            ? t("settings.validationStatusWarn", "Has warnings")
            : t("settings.validationStatusOk", "Fully compatible")}
        </span>
      </div>
      {summary.fileName ? <p className="mt-2 font-medium"><bdi>{summary.fileName}</bdi></p> : null}
      <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-3">
        {[
          [t("settings.validationFormat", "Format"), summary.format],
          [t("settings.validationTables", "Tables"), `${formatDisplayInteger(summary.present_tables, locale)}/${formatDisplayInteger(summary.expected_tables, locale)}`],
          [t("settings.validationRows", "Rows"), formatDisplayInteger(summary.total_rows, locale)],
          ...(counts ? [
            [t("nav.projects", "Projects"), formatDisplayInteger(counts.projects, locale)],
            [t("inventory.projectTrash", "Trash"), formatDisplayInteger(counts.trashed ?? 0, locale)],
            [t("inventory.projectPhotos", "Project photos"), formatDisplayInteger(counts.photos, locale)],
            [t("settings.storedModelCopies", "Saved 3MF copies"), formatDisplayInteger(counts.originals, locale)],
            [t("settings.archivedPlates", "Archived plates"), formatDisplayInteger(counts.plates, locale)],
          ] : []),
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-slate-600 dark:text-slate-300">{label}</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {hasMissingTables ? (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-200">
          {summary.missing_tables.includes("project_library") && <p className="mb-2">
            {t("settings.legacyProjects", "This backup excludes projects. Restore it only into a library without project data.")}
          </p>}
          <strong>{t("settings.validationMissingTables", "Missing tables")}</strong>
          <p className="mt-1 leading-relaxed">{summary.missing_tables.join(", ")}</p>
        </div>
      ) : null}
      {hasExtraTables ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-200">
          <strong>{t("settings.validationExtraTables", "Extra tables")}</strong>
          <p className="mt-1 leading-relaxed">{summary.extra_tables.join(", ")}</p>
        </div>
      ) : null}
    </div>
  );
}
