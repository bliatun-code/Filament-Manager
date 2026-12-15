import { Clock3, FolderPlus } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { Project, ProjectDraft } from "../lib/inventory_ams_projects";
import { formatDisplayGrams } from "../lib/number_display";
import { formatStatisticsMoney } from "../lib/statistics_value_cost_model";

export function ProjectSummary({ project, compact = false }: { project: Project; compact?: boolean }) {
  const { t, locale } = useI18n();
  const { minutes, costs, colors, plan, valued } = project;
  const grams = colors.reduce((sum, key) => sum + (Number(plan.grams[key]?.replace(",", ".")) || 0), 0);
  const money = costs.map(item => formatStatisticsMoney(item.amount, item.currency, locale)).join(" · ");
  return (
    <div className="space-y-1 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold tabular-nums">
        {compact && minutes > 0 && <span className="inline-flex items-center gap-1">
          <Clock3 size={13} aria-hidden="true" />
          {Math.floor(minutes / 60)} {t("common.hoursShort", "h")} {minutes % 60} {t("common.minutes", "min")}
        </span>}
        {grams > 0 && <span>{formatDisplayGrams(grams, locale, { maximumFractionDigits: 2 })}</span>}
        <span className={compact ? "" : "flex flex-wrap items-center justify-between gap-1"}>
          {!compact && <span className="font-normal">{t("statistics.materialCost", "Material cost")}</span>}
          {money || t("statistics.valueCostNotValued", "Not valued")}
        </span>
      </div>
      {valued < colors.length && <p>{t("statistics.valueCostCoverageRows", "{valued} of {total} rows valued", {
        valued, total: colors.length,
      })}</p>}
    </div>
  );
}

export function ProjectEditor({ draft, onDraft, project, projects, onSave, disabled }: {
  draft: ProjectDraft;
  onDraft: (draft: ProjectDraft) => void;
  project: Project;
  projects: Project[];
  onSave: (project: Project) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const label = t("inventory.projectName", "Project name");
  const time = t("inventory.projectTime", "Estimated print time");
  const name = draft.name.trim();
  const updating = draft.original === name;
  const duplicate = !updating && projects.some(entry => entry.name.toLowerCase() === name.toLowerCase());
  const blocked = disabled || !name || duplicate || Number(draft.minutes) > 59;
  const field = "app-soft-control app-control-focus min-h-10 min-w-0 rounded-lg border px-2 text-sm";
  return (
    <form data-testid="ams-project-editor" className="mt-3 grid gap-3 rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3"
      onSubmit={event => {
        event.preventDefault();
        if (!blocked) onSave({ ...project, name });
      }}>
      <input aria-label={label} placeholder={label} value={draft.name} maxLength={60} className={field}
        onChange={event => onDraft({ ...draft, name: event.target.value })} />
      {duplicate && <p role="status" className="text-xs">{t("inventory.paletteConflict", "Choose another name.")}</p>}
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <span>{time}</span>
        <span className="inline-flex items-center gap-1">
          {(["hours", "minutes"] as const).map(unit => {
            const suffix = unit === "hours" ? t("common.hoursShort", "h") : t("common.minutes", "min");
            return <label key={unit} className="flex items-center gap-1">
              <input type="number" min="0" max={unit === "hours" ? 999 : 59} step="1" placeholder="0"
                aria-label={`${time} · ${suffix}`} value={draft[unit]} className={field + " w-16"}
                onChange={event => {
                  const value = event.target.value;
                  if (/^\d{0,3}$/.test(value)) onDraft({ ...draft, [unit]: value });
                }} />
              {suffix}
            </label>;
          })}
        </span>
      </div>
      <div aria-live="polite" className="rounded-xl bg-[var(--app-theme-data-card-base)] px-3 py-2">
        <ProjectSummary project={project} />
      </div>
      <button type="submit" disabled={blocked}
        className="app-primary-action app-control-focus inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-semibold disabled:opacity-50">
        <FolderPlus size={16} aria-hidden="true" />
        {updating ? t("inventory.updateProject", "Update project") : t("inventory.saveProject", "Save project")}
      </button>
    </form>
  );
}
