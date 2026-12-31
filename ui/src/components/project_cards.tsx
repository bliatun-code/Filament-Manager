import { ArrowUpRight, FileBox, History, Layers, Star } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { recentProjects } from "../lib/project_recents";
import { projectTitle } from "../lib/project_name";
import { albumCover, type Albums } from "../lib/project_photos";
import type { ProjectRepository } from "../lib/project_repository";
import type { ProjectStatus } from "../lib/project_library";
import type { galleryRuns, GalleryRun } from "../lib/project_gallery";
import { projectCardColors, type ModelGroup } from "../lib/project_model_totals";
import type { projectSnapshot } from "../lib/project_monitor";
import type { Project } from "../lib/inventory_ams_projects";
import { planKey } from "../lib/inventory_plate_plan";
import { saveModelTags } from "../lib/project_tags";
import { ProjectSummary } from "./inventory_project_editor";
import { LiveProjectStatus } from "./printer_job_details";
import { PaletteArtwork } from "./inventory_palette_preview";
import { EditTags, ProjectTags } from "./project_tags";
import ProjectHistoryGrid, { ProjectArtwork, ProjectGrid } from "./project_history_grid";
import ProjectModelGroup from "./project_model_group";
import ProjectTotals from "./project_totals";

type Snapshot = NonNullable<ReturnType<typeof projectSnapshot>>;
type Item = Omit<ReturnType<typeof galleryRuns>[number], "status"> & { live: Snapshot["activity"]; status: ProjectStatus };

type Props = {
  scope: string;
  db: ProjectRepository;
  visible: Item[];
  groups: ReadonlyMap<Item, ModelGroup<Item>>;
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

export default function ProjectCards({ scope, db, visible, groups, visibleAms, albums, labels, favorites, reviews,
  tagOptions, toggleModel, updateAms, setPalette, openRun, changed }: Props) {
  const { t, locale } = useI18n();
  const runLabel = t("inventory.productionRun", "Production run");
  const models = new Set<ModelGroup<Item>>();
  const singles = visible.filter(item => {
    const group = groups.get(item);
    if (group) models.add(group);
    return !group;
  });
  function renderCard(item: Item) {
    const { row, project, status, updated, live, round, past: historical } = item;
    const colors = projectCardColors(item);
    const cover = albumCover(albums?.get(project.digest ?? "")) ?? project.cover;
    const images = cover ? [{ index: 0, image: cover }] : project.plates.filter(p => p.image).slice(0,4);
    const digest = project.digest;
    return <div className="relative min-w-0" key={digest + ":" + round}>
      <button type="button" data-testid="project-card" data-project-link={digest + ":" + round} className={card}
      onClick={e => openRun(item, e.currentTarget)}>
      <ProjectArtwork images={images} colors={colors} archived={status === "archived"}
        label={historical || round > 0 ? runLabel + " " + (round + 1) : ""}
        printer={project.historyRun ? item.historyPrinter?.name ?? project.printer : null} />
      <span className="flex w-full flex-wrap items-center justify-between gap-2 text-xs">
        <strong data-status={status} className="project-status">{labels[status]}{project.historyRun && round === 0 && " · " + t("dashboard.printerHistory", "Print history")}</strong>
        <span className="flex items-center gap-2">
          {digest && db.hasCurrentOriginal(digest) && <span title={t("inventory.modelSaved", "3MF saved in library")}>
            <FileBox size={15} aria-label={t("inventory.modelSaved", "3MF saved in library")} /></span>}
          <time dateTime={new Date(updated).toISOString()} title={new Date(updated).toLocaleString(locale)}>{new Date(updated).toLocaleDateString(locale, { dateStyle: "medium" })}</time>
        </span>
      </span>
      <span className="flex w-full items-start justify-between gap-2"><strong className="text-base leading-snug" title={project.filename}>{projectTitle(project.filename, item.displayName)}</strong><ArrowUpRight size={16} className="shrink-0" /></span>
      <ProjectTags tags={item.tags} />
      {live.map(job => <LiveProjectStatus key={job.printerId} job={job} />)}
      {!project.historyActive && !historical && !row.archived && reviews?.some(r => r.digest === project.digest) && <strong className="rounded-lg bg-sky-500/10 px-2 py-1">{t("inventory.reviewPrint", "Review print")}</strong>}
      {!project.historyActive && <ProjectTotals item={item} id={planKey(scope, digest)!} live={live} />}
      </button>
      {digest && <EditTags name={item.displayName || project.filename} tags={item.tags} options={tagOptions} save={tags => {
        if (!saveModelTags(planKey(scope, digest), tags)) return false;
        changed();
        return true;
      }} />}
      {digest && <FavoriteStar name={item.displayName || project.filename} active={favorites.has(digest)} onToggle={() => toggleModel(digest)} />}
    </div>;
  }
  return <>
    {!!models.size && <div className={"grid min-w-0 items-start gap-3" + (models.size > 1 ? " xl:grid-cols-2" : "")}>
      {[...models].map(group => <ProjectModelGroup key={group.key} group={group} albums={albums}
        review={group.rows.some(item => !item.past && reviews?.some(r => r.digest === item.project.digest))}>
        <ProjectGrid grouped>{group.rows.map(renderCard)}</ProjectGrid>
      </ProjectModelGroup>)}
    </div>}
    <ProjectHistoryGrid items={singles}>{singles.map(renderCard)}</ProjectHistoryGrid>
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

type Recents = Pick<Props, "scope" | "visible" | "visibleAms" | "groups" | "albums" | "labels" | "openRun" | "setPalette"> &
  { summaries: Item[]; ams: Project[]; runLabel: string; visibleCount: number };

export function RecentProjects({ scope, visible, visibleAms, groups, albums, labels, openRun, setPalette,
  summaries, ams, runLabel, visibleCount }: Recents) {
  const { t } = useI18n();
  const recent = recentProjects(scope).map(ref => {
    if (ref.kind === "ams") {
      const item = ams.find(p => p.name === ref.id);
      return item && { key: "ams:" + ref.id, historical: false, title: item.name, subtitle: t("inventory.amsStudio", "AMS Studio"),
        artwork: <PaletteArtwork colors={item.colors} motif={item.motif} />, plain: false, open: () => setPalette(item) };
    }
    const item = summaries.find(s => s.project.digest === ref.id &&
      (ref.round === null ? !s.past : s.past && s.round === ref.round));
    if (!item) return;
    const image = albumCover(albums?.get(ref.id)) ?? item.project.cover ?? item.project.plates.find(p => p.image)?.image;
    return { key: ref.id, historical: item.past, title: projectTitle(item.project.filename, item.displayName),
      subtitle: runLabel + " " + (item.round + 1) + " · " + labels[item.status],
      artwork: image ? <img alt="" className="size-full object-contain" src={"data:image/png;base64," + image} />
        : <Layers size={22} aria-hidden="true" className="text-slate-500" />, plain: !image,
      open: (trigger: HTMLButtonElement) => openRun(item, trigger) };
  }).filter(item => item !== undefined);
  // A small library already shows the same projects in the first row. Keep
  // shortcuts for hidden projects, especially an explicitly opened past run.
  const showRecent = recent.length > 0 && (visibleCount + visibleAms.length > 3 ||
    recent.some(item => !visible.some(s => !groups.has(s) && s.project.digest === item.key && s.past === item.historical) &&
      !visibleAms.some(p => "ams:" + p.name === item.key)));
  if (!showRecent) return null;
  return <section data-testid="recent-projects" aria-labelledby="recent-projects-title" className="space-y-2">
    <h3 id="recent-projects-title" className="flex items-center gap-2 font-semibold">
      <History size={17} aria-hidden="true" />{t("inventory.recentProjects", "Recently used")}
    </h3>
    <div className="grid gap-2 md:grid-cols-3">
      {recent.map(item => <button key={item.key} type="button" data-project-link={"recent:" + item.key} onClick={e => item.open(e.currentTarget)} title={item.title}
        className="app-control-focus app-soft-control flex min-w-0 items-center gap-3 rounded-xl border p-2 text-left">
        <span className={"grid h-12 w-16 shrink-0 place-items-center overflow-hidden rounded-lg " + (item.plain ? "project-art-empty" : "bg-slate-200")}>{item.artwork}</span>
        <span className="min-w-0 flex-1">
          <strong className="block truncate">{item.title}</strong>
          <span className="block text-xs">{item.subtitle}</span>
        </span>
        <ArrowUpRight size={16} className="mr-1 shrink-0" aria-hidden="true" />
      </button>)}
    </div>
  </section>;
}
