import { lazy, Suspense, useState } from "react";
import { ArrowLeft, ArrowUpRight, Ellipsis } from "lucide-react";
import type { LibrarySyncPageState } from "../lib/library_sync_state";
import type { ProjectRepository } from "../lib/project_repository";
import type { Album, Albums } from "../lib/project_photos";
import type { SavedModel } from "../lib/project_library";
import type { Project } from "../lib/inventory_ams_projects";
import type { useProjectMaterials } from "../lib/use_project_materials";
import type { galleryRuns } from "../lib/project_gallery";
import { projectTitle } from "../lib/project_name";
import { ProjectTags } from "./project_tags";
import { ProductionReport } from "./production_report";
import { ProjectImport } from "./project_import";
import { control, primary } from "./project_controls";
import { TagPalette } from "./project_tag_style";
import { tagColors } from "../lib/project_tag_management";
import type { RunReview } from "../lib/project_completion";
import { estimateReviews } from "../lib/project_recovery";
import { useI18n } from "../lib/i18n";
import { planKey } from "../lib/inventory_plate_plan";
import type { SelectedProject } from "../lib/tauri_project_client";
import { projectDemand } from "../lib/inventory_project_demand";
import { ProjectSaveState } from "./project_storage_notice";
import { ProjectThumbnail } from "./project_thumbnail";
import { printArtwork } from "../lib/project_prints";
import { ProjectMemory } from "./project_memory";
import { ProjectTimeline } from "./project_history";
import { InventoryProductionLive } from "./inventory_production_live";
import { ProjectPlates } from "./inventory_project_plates";
import { resolvePrinterBrandTone } from "../lib/printer_branding";
import { useDefaultPurchaseCurrency } from "../lib/use_default_purchase_currency";
const ProjectPrice = lazy(() => import("./project_price").then(m => ({ default: m.ProjectPrice })));
const ProjectManagement = lazy(() => import("./project_management"));
const ProjectName = lazy(() => import("./project_name").then(m => ({ default: m.ProjectName })));
const ProjectPhotos = lazy(() => import("./project_photos").then(m => ({ default: m.ProjectPhotos })));

type Run = Pick<ReturnType<typeof galleryRuns>[number],
  "project" | "historyPrinter" | "displayName" | "row" | "history" | "tags" | "round" | "past" | "plan" | "updated">;

type DetailProps = {
  source: LibrarySyncPageState;
  db: ProjectRepository;
  selected: SavedModel;
  current?: Run;
  closed?: Run;
  review?: RunReview;
  albums?: Albums;
  materials: ReturnType<typeof useProjectMaterials>;
  ams: Project[];
  failed: boolean;
  archiving: boolean;
  printing: boolean;
  backLabel: string;
  back: () => void;
  showCurrent: () => void;
  saveAlbum: (album: Album) => void;
  archive: () => void;
  removed: () => void;
  changed: () => void;
  adopt: (model: SelectedProject, file?: File) => Promise<void>;
  estimates: (model: SelectedProject) => void;
  restart: (round: number) => Promise<void>;
};

function focusBack(button: HTMLButtonElement | null) {
  if (!button) return;
  window.scrollTo({ top: 0, behavior: "instant" });
  button.focus({ preventScroll: true });
}

export default function ProjectDetail({ source, db, selected, current, closed, review, albums, materials,
  ams, failed, archiving, printing, backLabel, back, showCurrent, saveAlbum, archive, removed, changed,
  adopt, estimates, restart }: DetailProps) {
  const { t, locale } = useI18n();
  const [management, setManagement] = useState(false);
  const scope = selected.scope;
  const currency = useDefaultPurchaseCurrency({ ...source, tauriAvailable: !closed });
  const { stock, overview, printers, slots } = materials;
  const reservations = stock && projectDemand(ams, stock.colors).reservations;
  const loading = t("common.loading", "Loading...");
  const saveError = t("inventory.paletteSaveError", "Could not save changes.");
  const runLabel = t("inventory.productionRun", "Production run");
  const { project } = selected;
  const printerLabel = project.modelDigest ? project.printer : current?.historyPrinter?.name ?? project.printer;
  const key = planKey(scope, project.digest)!;
  const requested = review?.scope === scope && review.generation === source.clientTargetGeneration && review.digest === project.digest
    ? review : undefined;
  const displayName = current?.displayName ?? "";
  const heading = <Suspense fallback={projectTitle(project.filename, displayName)}><ProjectName key={key} planId={key} filename={project.filename} displayName={displayName}
    onSaved={changed} /></Suspense>;
  const manage = t("inventory.manageProject", "Manage project");
  const digest = project.digest;
  const photos = albums?.get(digest ?? "");
  const album = digest && albums && <Suspense fallback={loading}>
    <ProjectPhotos key={digest} source={source}
      album={photos ?? { scope, digest, revision: 0, images: [], cover: null }}
      onSave={saveAlbum} />
  </Suspense>;
  if (closed) {
    const history = closed.history;
    return <section className="space-y-4 text-xs tabular-nums" data-testid="archived-round">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" ref={focusBack} className={control} onClick={back}><ArrowLeft size={16} />{backLabel}</button>
        <button type="button" className={control} onClick={showCurrent}>
          {runLabel} {(current?.round ?? 0) + 1}<ArrowUpRight size={16} /></button>
        <ProjectMemory displayName={displayName} planId={key} project={project} album={photos} history={history} round={closed.round} sets={closed.plan.readySets} />
      </div>
      {heading}
      <p className="text-sm">{t("common.archived", "Archived")} · {runLabel} {closed.round + 1} · {new Date(closed.updated).toLocaleString(locale)}</p>
      {album}
      <ProductionReport history={history} plates={project.plates} sets={closed.plan.readySets} expanded />
      <ProjectTimeline history={history} />
    </section>;
  }
  return <>
    <header className="space-y-3">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 md:flex md:flex-wrap [&>aside]:col-span-full [&>p]:col-span-full">
        <button type="button" ref={focusBack} className={control} onClick={back}><ArrowLeft size={16} />{backLabel}</button>
        <span className="col-span-2 mr-auto">{!failed && <ProjectSaveState db={db} />}</span>
        <Suspense fallback={loading}>
        <ProjectImport key={key + ":import"} library project={project} scope={scope} control={control + " max-md:!gap-1 max-md:!px-1 max-md:!text-xs"}
          onAdopt={archiving || printing ? undefined : adopt}
          onOpen={estimates} />
        </Suspense>
        <button type="button" className={control + " col-start-3 row-start-2 w-10 !px-0"} aria-label={manage} title={manage} data-testid="manage-project"
          aria-haspopup="dialog" onClick={() => setManagement(true)}><Ellipsis size={19} aria-hidden="true" /></button>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        {current && <ProjectThumbnail compactCover artwork={printArtwork(current, albums)} className="size-16 rounded-xl sm:size-20" />}
        <div className="min-w-0 flex-1 space-y-0.5">
          {heading}
          {printerLabel && <p className="text-xs">{printerLabel}</p>}
        </div>
        {!!current?.tags.length && <div className="hidden max-w-[40%] sm:block">
          <TagPalette.Provider value={tagColors(scope)}><ProjectTags tags={current.tags} /></TagPalette.Provider>
        </div>}
      </div>
    </header>
    {management && <Suspense fallback={loading}>
      <ProjectManagement title={projectTitle(project.filename, displayName)} row={selected} client={source.clientReadOnly}
        trashSupported={db.trashSupported} control={control} primary={primary} failed={failed} printing={printing}
        archiving={archiving} close={() => setManagement(false)} archive={archive}
        removed={removed} />
    </Suspense>}
    {failed && !management && <p role="alert">{saveError}</p>}
    <div className="project-detail space-y-3 text-xs tabular-nums">
      <InventoryProductionLive initialPrinterId={requested?.printerId} printers={printers.filter(row => resolvePrinterBrandTone(row.printer.model) === "bambu")}
        project={project.historyRun && !current?.round ? null : project} gap={0} source={{ ...source, client: source.clientReadOnly, printerSourceLive: overview?.source === "LIVE" }}
        renderPlan={(active, runs, printer, liveGrams, printerId, busyUntil) => <ProjectPlates key={key + ":" + project.modelDigest + ":" + current?.round} project={project} scope={scope} active={active}
          runs={runs} printer={printer} printerId={printerId} liveGrams={liveGrams} stock={stock?.colors ?? new Map()} assigned={slots.printerSlotBySpoolId}
          detail={{
            photos: album, displayName, album: photos,
            busyUntil,
            reviewId: requested && requested.printerId === printerId ? requested.run.id : undefined,
            estimateReviews: differences => estimateReviews(selected, db.models.values(), differences, Date.now()),
            restart,
            materials: stock === null ? null : stock && reservations && overview ? {
              reservations, slotLabels: slots.slotLabelById, printerId: overview.source === "LIVE" ? printerId : undefined,
              printerModel: printers.find(row => row.printer.id === printerId)?.printer.model,
            } : undefined,
            refresh: materials.refresh,
            cost: grams => <Suspense fallback={loading}><ProjectPrice afterCurrent={active != null} id={key} grams={grams} currency={currency} /></Suspense> }} />} />
    </div>
  </>;
}
