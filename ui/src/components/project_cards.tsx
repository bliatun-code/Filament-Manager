import { ArrowUpRight, FileBox, Star } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { projectTitle } from "../lib/project_name";
import { albumCover, type Albums } from "../lib/project_photos";
import type { ProjectRepository } from "../lib/project_repository";
import type { ProjectStatus } from "../lib/project_library";
import type { galleryRuns, GalleryRun } from "../lib/project_gallery";
import type { projectSnapshot } from "../lib/project_monitor";
import type { Project } from "../lib/inventory_ams_projects";
import { planKey } from "../lib/inventory_plate_plan";
import { projectSwatches } from "../lib/project_rounds";
import { saveModelTags } from "../lib/project_tags";
import { ProjectSummary } from "./inventory_project_editor";
import { LiveProjectPlate } from "./printer_job_details";
import { PaletteArtwork } from "./inventory_palette_preview";
import { EditTags, ProjectTags } from "./project_tags";
import ProjectHistoryGrid, { ProjectArtwork, ProjectGrid } from "./project_history_grid";
import ProjectTotals from "./project_totals";

type Snapshot = NonNullable<ReturnType<typeof projectSnapshot>>;
type Item = Omit<ReturnType<typeof galleryRuns>[number], "status"> & { live: Snapshot["activity"]; status: ProjectStatus };

type Props = {
  scope: string;
  db: ProjectRepository;
  visible: Item[];
  visibleAms: Project[];
  albums?: Albums;
  labels: Record<ProjectStatus, string>;
  favorites: Set<string>;
  reviews?: Snapshot["reviews"];
  tagOptions: string[];
  toggleModel: (digest: string) => void;
  updateAms: (item: Project, patch: Pick<Project, "favorite" | "tags">) => boolean;
  setPalette: (item: Project) => void;
  openRun: (item: GalleryRun, trigger: HTMLButtonElement) => void;
  changed: () => void;
};

const card = "h-full w-full surface-card app-control-focus flex min-w-0 flex-col gap-3 rounded-2xl p-3 text-left transition hover:border-[var(--app-theme-accent)]";
function FavoriteStar({ name, active, onToggle }: { name: string; active: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  const label = t("inventory.quickFavorite", "Favorite") + " · " + name;
  return <button type="button" aria-pressed={active} aria-label={label} title={label} onClick={onToggle}
    className="app-control-focus absolute right-5 top-5 grid size-10 place-items-center rounded-full border border-white/30 bg-slate-950/80 text-white shadow-sm transition hover:bg-slate-950 aria-pressed:text-amber-300">
    <Star size={20} fill={active ? "currentColor" : "none"} aria-hidden="true" />
  </button>;
}

export default function ProjectCards({ scope, db, visible, visibleAms, albums, labels, favorites, reviews,
  tagOptions, toggleModel, updateAms, setPalette, openRun, changed }: Props) {
  const { t, locale } = useI18n();
  const runLabel = t("inventory.productionRun", "Production run");
  return <>
    <ProjectHistoryGrid items={visible}>
      {visible.map(item => {
        const { row, project, status, updated, live, round, past: historical } = item;
        const colors = ("savedColors" in item.plan ? item.plan.savedColors : undefined) ?? projectSwatches(project);
        const cover = albumCover(albums?.get(project.digest ?? "")) ?? project.cover;
        const images = cover ? [{ index: 0, image: cover }] : project.plates.filter(p => p.image).slice(0,4);
        const digest = project.digest;
        return <div className="relative min-w-0" key={digest + ":" + round}>
          <button type="button" data-testid="project-card" data-project-link={digest + ":" + round} className={card}
          onClick={e => openRun(item, e.currentTarget)}>
          <ProjectArtwork images={images} colors={colors} archived={status === "archived"}
            label={historical || round > 0 ? runLabel + " " + (round + 1) : ""}
            printer={project.historyRun ? item.historyPrinter?.name ?? project.printer : null} />
          <span className="flex w-full items-center justify-between gap-2 text-xs">
            <strong data-status={status} className="project-status">{labels[status]}{project.historyRun && round === 0 && " · " + t("dashboard.printerHistory", "Print history")}</strong>
            <span className="flex items-center gap-2">
              {digest && db.hasCurrentOriginal(digest) && <span title={t("inventory.modelSaved", "3MF saved in library")}>
                <FileBox size={15} aria-label={t("inventory.modelSaved", "3MF saved in library")} /></span>}
              <time dateTime={new Date(updated).toISOString()} title={new Date(updated).toLocaleString(locale)}>{new Date(updated).toLocaleDateString(locale, { dateStyle: "medium" })}</time>
            </span>
          </span>
          <span className="flex w-full items-start justify-between gap-2"><strong className="text-base leading-snug" title={project.filename}>{projectTitle(project.filename, item.displayName)}</strong><ArrowUpRight size={16} className="shrink-0" /></span>
          <ProjectTags tags={item.tags} />
          {live.map((job, i) => <span key={i} data-testid="round-live" className="w-full rounded-xl bg-sky-500/10 px-3 py-2 text-xs">
            <span className="flex flex-wrap justify-between gap-2 font-semibold">
              <span>{t("settings.bambuLiveTitle", "Bambu Live")} · {job.printer}</span>
              {job.progress != null && <span>{job.progress}%</span>}
            </span>
            <LiveProjectPlate phase={job.phase} index={job.plate} />
          </span>)}
          {!historical && !row.archived && reviews?.some(r => r.digest === project.digest) && <strong className="rounded-lg bg-sky-500/10 px-2 py-1">{t("inventory.reviewPrint", "Review print")}</strong>}
          <ProjectTotals item={item} id={planKey(scope, digest)!} live={live} />
          </button>
          {digest && <EditTags name={item.displayName || project.filename} tags={item.tags} options={tagOptions} save={tags => {
            if (!saveModelTags(planKey(scope, digest), tags)) return false;
            changed();
            return true;
          }} />}
          {digest && <FavoriteStar name={item.displayName || project.filename} active={favorites.has(digest)} onToggle={() => toggleModel(digest)} />}
        </div>;
      })}
    </ProjectHistoryGrid>
    {visibleAms.length > 0 && <section>
      <h2 className="mb-3 font-semibold">{t("inventory.amsStudio", "AMS Studio")}</h2>
      <ProjectGrid>{visibleAms.map(item => <div className="relative min-w-0" key={item.name}>
        <button type="button" className={card} onClick={() => setPalette(item)}>
        <PaletteArtwork colors={item.colors} motif={item.motif} />
        <strong>{item.name}</strong><ProjectTags tags={item.tags} /><ProjectSummary project={item} compact />
        </button>
        <EditTags name={item.name} tags={item.tags} options={tagOptions} save={tags => updateAms(item, { tags })} />
        <FavoriteStar name={item.name} active={!!item.favorite} onToggle={() => updateAms(item, { favorite: !item.favorite })} />
      </div>)}</ProjectGrid>
    </section>}
  </>;
}
