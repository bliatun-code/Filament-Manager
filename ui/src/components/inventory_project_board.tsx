import { AlertTriangle, Layers, LockKeyhole } from "lucide-react";
import { useState } from "react";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { projectStages, type Project, type ProjectStage } from "../lib/inventory_ams_projects";
import type { projectDemand } from "../lib/inventory_project_demand";
import { formatDisplayGrams } from "../lib/number_display";
import { PaletteGallery } from "./inventory_palette_gallery";
import { ProjectSummary } from "./inventory_project_editor";
import { InventorySwatchChip } from "./inventory_swatch_chip";

const dots = { planned: "bg-slate-400", ready: "bg-sky-400", active: "bg-amber-400", completed: "bg-emerald-400" };

export function ProjectBoard({ projects, onLoad, onDelete, onStage }: {
  projects: Project[];
  onLoad: (project: Project) => void;
  onDelete: (project: Project) => void;
  onStage: (project: Project, stage: ProjectStage) => void;
}) {
  const { t } = useI18n();
  const labels = {
    all: t("common.all", "All"),
    planned: t("inventory.projectPlanned", "Planned"),
    ready: t("inventory.projectReady", "Ready to print"),
    active: t("inventory.projectActive", "In progress"),
    completed: t("inventory.projectCompleted", "Completed"),
  };
  const [filter, setFilter] = useState<ProjectStage | "all">("all");
  const entries = projects.filter(item => filter === "all" || (item.stage ?? "planned") === filter);
  return <>
    <div className="flex flex-wrap gap-1.5">
      {(["all", ...projectStages] as const).map(stage => {
        const count = stage === "all" ? projects.length : projects.filter(item => (item.stage ?? "planned") === stage).length;
        return <button type="button" key={stage} disabled={!count} aria-pressed={filter === stage}
          onClick={() => setFilter(stage)}
          className="app-control-focus app-soft-control inline-flex min-h-9 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold disabled:opacity-60 aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]">
          {stage !== "all" && <span className={`size-2 rounded-full ${dots[stage]}`} />}
          {labels[stage]} · {count}
        </button>;
      })}
    </div>
    <PaletteGallery entries={entries} onLoad={onLoad}
      onDelete={entry => {
        if (entries.length === 1) setFilter("all");
        onDelete(entry);
      }}
      summary={entry => <>
        <ProjectSummary project={entry} compact />
        <div className="relative mt-2">
          <span className={`pointer-events-none absolute left-3 top-1/2 size-2.5 -translate-y-1/2 rounded-full ${dots[entry.stage ?? "planned"]}`} />
          <select className="app-soft-control app-control-focus min-h-10 w-full rounded-lg border pl-8 text-sm font-semibold"
            aria-label={`${t("common.status", "Status")} · ${entry.name}`} value={entry.stage ?? "planned"}
            onChange={event => {
              if (entries.length === 1) setFilter("all");
              onStage(entry, event.target.value as ProjectStage);
            }}>
            {projectStages.map(stage => <option key={stage} value={stage}>{labels[stage]}</option>)}
          </select>
        </div>
      </>} />
  </>;
}

export function ProjectDemandPanel({ demand }: { demand: ReturnType<typeof projectDemand> }) {
  const { t, locale } = useI18n();
  const grams = (n: number) => formatDisplayGrams(n, locale, { maximumFractionDigits: 2 });
  const reserved = t("inventory.projectReserved", "Reserved");
  const incomplete = demand.lines.some(line => line.incomplete);
  return (
    <section className="rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3 text-xs tabular-nums [overflow-wrap:anywhere] sm:p-4">
      <div aria-live="polite" className="grid grid-cols-2 gap-3">
        <div>
          <h3 className="flex items-center gap-1.5"><Layers size={15} aria-hidden="true" />{t("inventory.projectDemand", "Upcoming needs")}</h3>
          <strong className="mt-1 block text-xl">{incomplete && !demand.needed ? "—" : grams(demand.needed)}</strong>
        </div>
        <div className="border-l border-[var(--app-theme-subtle-border)] pl-3">
          <h3 className="flex items-center gap-1.5"><LockKeyhole size={15} aria-hidden="true" />{reserved}</h3>
          <strong data-testid="project-reserved" className="mt-1 block text-xl">{grams(demand.reserved)}</strong>
        </div>
      </div>
      <p className="my-3 leading-5">{t("inventory.projectReserveHint", "Ready and active projects reserve material. Completing a project releases its reservation without changing stock.")}</p>
      <ul className="grid max-h-[52dvh] gap-2 overflow-y-auto">
        {demand.lines.map(line => {
          const { roll, key, id, remaining, shortage } = line;
          const scale = Math.max(remaining ?? 0, line.needed, 1);
          return <li key={JSON.stringify([key, id])} className="rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-data-card-base)] p-3">
            <div className="flex items-center gap-2">
              <InventorySwatchChip swatchColor={key} className="size-9 shrink-0 rounded-lg" />
              <div className="min-w-0">
                <strong className="block text-sm">{roll?.colorName || key}</strong>
                {[roll?.material, id && formatSpoolReference(id)].filter(Boolean).join(" · ")}
              </div>
              <div className="ml-auto text-right">
                <strong className="block text-sm">{line.needed ? grams(line.needed) : "—"}</strong>
                {roll && <span>{t("inventory.remaining", "Remaining")} · {remaining == null ? "—" : grams(remaining)}</span>}
              </div>
            </div>
            {remaining != null && <div aria-hidden="true" className="mt-2 flex h-2 overflow-hidden rounded-full bg-slate-500/20">
              <span className={shortage ? "bg-rose-500" : "bg-teal-500"} style={{ width: `${line.reserved / scale * 100}%` }} />
              <span className={shortage ? "bg-rose-400/50" : "bg-teal-400/50"} style={{ width: `${(line.needed - line.reserved) / scale * 100}%` }} />
            </div>}
            <div className="mt-2 flex flex-wrap justify-between gap-1">
              <span>{line.names.join(" · ")}</span>
              {line.reserved > 0 && <strong>{reserved} · {grams(line.reserved)}</strong>}
            </div>
            {(shortage > 0 || !roll || line.incomplete) && <div className="mt-2 flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-300">
              <AlertTriangle className="shrink-0" size={14} aria-hidden="true" />
              {[shortage > 0 && t("inventory.amsShort", "Short by {weight}", { weight: grams(shortage) }),
                !roll && (id ? t("inventory.shadeMissing", "Not in stock") : t("printers.selectRoll", "Select roll")),
                line.incomplete && t("inventory.amsNeeded", "Needed (g)") + " · —"].filter(Boolean).join(" · ")}
            </div>}
          </li>;
        })}
      </ul>
    </section>
  );
}
