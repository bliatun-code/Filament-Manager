import { lazy, Suspense, useState } from "react";
import { ArrowLeft, ArrowUpRight, Ellipsis, SwatchBook } from "lucide-react";
import type { LibrarySyncPageState } from "../lib/library_sync_state";
import type { ProjectRepository } from "../lib/project_repository";
import type { Album, Albums } from "../lib/project_photos";
import type { SavedModel } from "../lib/project_library";
import type { PrinterEstimate } from "../lib/project_printer_estimates";
import type { Project } from "../lib/inventory_ams_projects";
import type { useProjectMaterials } from "../lib/use_project_materials";
import type { galleryRuns } from "../lib/project_gallery";
import { projectTitle } from "../lib/project_name";
import { ProjectTags } from "./project_tags";
import { ProductionReport } from "./production_report";
import { ProjectImport, type ModelUpdate } from "./project_import";
import { control, primary } from "./project_controls";
import { TagPalette } from "./project_tag_style";
import { tagColors } from "../lib/project_tag_management";
import type { RunReview } from "../lib/project_completion";
import { estimateReviews } from "../lib/project_recovery";
import { useI18n } from "../lib/i18n";
import { formatDisplayInteger } from "../lib/number_display";
import { LiveProjectStatus, type ProjectActivity } from "./printer_job_details";
import { preferredPrinter, printedOn, printerChoice, profileLabel, profileModel, savePrinter, withoutEstimates } from "../lib/project_printer_choice";
import { ProjectRunPlan } from "./project_run_plan";
import { journalKey } from "../lib/project_rounds";
import { ProjectPrinterChoice, ProjectPrinterHint } from "./project_printer_choice";
import { planKey } from "../lib/inventory_plate_plan";
import type { SelectedProject } from "../lib/tauri_project_client";
import { projectDemand } from "../lib/inventory_project_demand";
import { ProjectSaveState } from "./project_storage_notice";
import { ProjectThumbnail } from "./project_thumbnail";
import { printArtwork } from "../lib/project_prints";
import { ProjectMemory } from "./project_memory";
import { ProjectTimeline } from "./project_history";
import { ProjectUsageStats } from "./project_usage_stats";
import { InventoryProductionLive } from "./inventory_production_live";
import { ProjectPlates } from "./inventory_project_plates";
import { resolvePrinterBrandTone } from "../lib/printer_branding";
import { useDefaultPurchaseCurrency } from "../lib/use_default_purchase_currency";
const ProjectPrice = lazy(() => import("./project_price").then(m => ({ default: m.ProjectPrice })));
const ProjectManagement = lazy(() => import("./project_management"));
const ProjectName = lazy(() => import("./project_name").then(m => ({ default: m.ProjectName })));
const ProjectPhotos = lazy(() => import("./project_photos").then(m => ({ default: m.ProjectPhotos })));

type Run = Pick<ReturnType<typeof galleryRuns>[number],
  "project" | "historyPrinter" | "displayName" | "row" | "history" | "tags" | "round" | "past" | "plan" | "updated" | "status">;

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
  activePrinters: ProjectActivity[];
  liveEstimate?: PrinterEstimate;
  backLabel: string;
  back: () => void;
  colors: (project: SelectedProject) => void;
  showCurrent: () => void;
  saveAlbum: (album: Album) => void;
  archive: () => void;
  removed: () => void;
  changed: () => void;
  adopt: (model: SelectedProject, file?: File) => Promise<void>;
  estimates: (model: SelectedProject) => void;
  restart: (round: number, printerId?: string, slice?: ModelUpdate) => Promise<void>;
};

function focusBack(button: HTMLButtonElement | null) {
  if (!button) return;
  window.scrollTo({ top: 0, behavior: "instant" });
  button.focus({ preventScroll: true });
}

export default function ProjectDetail({ source, db, selected, current, closed, review, albums, materials,
  ams, failed, archiving, activePrinters, liveEstimate, backLabel, back, showCurrent, saveAlbum, archive, removed, changed,
  adopt, estimates, restart, colors }: DetailProps) {
  const { t, locale } = useI18n();
  const [management, setManagement] = useState(false);
  const [printerError, setPrinterError] = useState(false);
  const capturing = !!(selected.project.historyActive && selected.project.historyRun && !current?.round);
  const printing = capturing || !!activePrinters.length;
  const [model, setModel] = useState<ModelUpdate>();
  const [draft, setDraft] = useState<{ key: string; printerId?: string; slice?: ModelUpdate }>();
  const scope = selected.scope;
  const currency = useDefaultPurchaseCurrency({ ...source, tauriAvailable: !closed && !capturing });
  const { stock, overview, printers, slots } = materials;
  const reservations = stock && projectDemand(ams, stock.colors).reservations;
  const loading = t("common.loading", "Loading...");
  const saveError = t("inventory.paletteSaveError", "Could not save changes.");
  const runLabel = t("inventory.productionRun", "Production run");
  const { project } = selected;
  const activePlate = capturing ? project.plates[0] : undefined;
  const preview = activePlate?.image || project.cover;
  const profile = project.historyRun && !project.modelDigest ? null : project.printer;
  const hostVerification = db.usageSupported && !!db.target.base_url;
  const key = planKey(scope, project.digest)!;
  const requested = review?.scope === scope && review.generation === source.clientTargetGeneration && review.digest === project.digest &&
    !current?.history.prints.some(({ run }) => run?.id === review.run.id && run.finished === review.run.finished)
    ? review : undefined;
  const displayName = current?.displayName ?? "";
  const roundKey = journalKey(key, current?.round ?? 0)!;
  const rows = printers.filter(row => resolvePrinterBrandTone(row.printer.model) === "bambu");
  const devices = rows.map(row => row.printer);
  const planning = draft?.key === roundKey && !printing && !closed;
  if (draft && !planning) setDraft(undefined);
  const planRun = printing || archiving || !current?.history.prints.length ? undefined
    : (slice?: ModelUpdate) => setDraft({ key: roundKey, slice });
  const proposed = printing ? undefined : (draft?.slice ?? model)?.source;
  const choice = printerChoice(devices, {
    profile: planning && proposed ? proposed.printer : profile, preferred: planning ? draft.printerId : preferredPrinter(roundKey),
    review: planning ? undefined : requested?.printerId, active: activePrinters,
    completed: !planning && current?.plan.outstanding === 0 ? printedOn(current.history.prints) : undefined,
  });
  // Keep the saved plan on hold until the file is confirmed. A matching
  // replacement already in the preview does not need to be sliced again.
  const matchingUpdate = !planning && proposed && choice.mismatch && choice.model === profileModel(proposed.printer);
  const showPrinter = choice.mode === "printed" || choice.mode === "printing" ? choice.machines.length > 0 : devices.length > 0;
  function choose(id: string) {
    if (choice.mode !== "plan" || !devices.some(device => device.id === id)) return;
    if (planning) return setDraft({ ...draft, printerId: id });
    const saved = savePrinter(roundKey, id);
    setPrinterError(!saved);
    if (saved) changed();
  }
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
    const savedProfile = "savedProfile" in closed.plan && closed.plan.savedProfile;
    return <section className="space-y-4 text-xs tabular-nums" data-testid="archived-round">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" ref={focusBack} className={control} onClick={back}><ArrowLeft size={16} />{backLabel}</button>
        <button type="button" className={control} onClick={showCurrent}>
          {runLabel} {(current?.round ?? 0) + 1}<ArrowUpRight size={16} /></button>
        <ProjectMemory displayName={displayName} planId={key} project={closed.project} album={photos} history={history} round={closed.round} sets={closed.plan.readySets} />
      </div>
      {heading}
      <p className="text-sm">{t("common.archived", "Archived")} · {runLabel} {closed.round + 1} · {new Date(closed.updated).toLocaleString(locale)}</p>
      {savedProfile && <p>{t("inventory.printProfile", "Print profile")} · {profileLabel(savedProfile, locale)}</p>}
      {!!printedOn(history.prints).length && <p>{t("inventory.printedOn", "Printed on")} · {printedOn(history.prints).map(row => row.printer).join(" · ")}</p>}
      {album}
      <ProjectUsageStats db={db} source={source} project={project.digest!} plan={closed.plan} history={history} />
      <ProductionReport history={history} plates={closed.project.plates} sets={closed.plan.readySets} expanded />
      <ProjectTimeline history={history} />
    </section>;
  }
  return <>
    <header className="space-y-3">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 md:flex md:flex-wrap [&>aside]:col-span-full [&>aside]:order-last [&>p]:col-span-full [&>p]:order-last">
        <button type="button" ref={focusBack} className={control} onClick={back}><ArrowLeft size={16} />{backLabel}</button>
        <span className="col-span-2 mr-auto">{!failed && <ProjectSaveState db={db} />}</span>
        {!capturing && <>
        <button type="button" className={control + " max-md:col-span-full max-md:row-start-3"} aria-haspopup="dialog"
          disabled={archiving || planning || !!model}
          onClick={() => colors(choice.mismatch ? { ...project, plates: withoutEstimates(project.plates) } : project)}>
          <SwatchBook size={16} aria-hidden="true" />{t("studio.title", "Color Studio")}
        </button>
        <Suspense fallback={loading}>
        <ProjectImport key={key + ":import"} library hostVerification={hostVerification}
          project={project} scope={scope} control={control + " max-md:!gap-1 max-md:!px-1 max-md:!text-xs"}
          onAdopt={archiving || printing || planning ? undefined : adopt}
          updateModel={{ model, select: setModel, reprint: planRun }}
          onOpen={estimates} />
        </Suspense>
        <button type="button" className={control + " col-start-3 row-start-2 w-10 !px-0"} aria-label={manage} title={manage} data-testid="manage-project"
          aria-haspopup="dialog" onClick={() => setManagement(true)}><Ellipsis size={19} aria-hidden="true" /></button>
        </>}
      </div>
      <div className="flex min-w-0 items-center gap-3">
        {current && <ProjectThumbnail compactCover artwork={printArtwork(current, albums)} className="size-16 rounded-xl sm:size-20" />}
        <div className="min-w-0 flex-1 space-y-0.5">
          {heading}
          {profile && <p className="text-xs">{t("inventory.printProfile", "Print profile")} · {profileLabel(profile, locale)}
            {proposed && proposed.printer && proposed.printer !== profile && <> → {profileLabel(proposed.printer, locale)}</>}
          </p>}
          {planning && draft.slice && <p className="text-xs [overflow-wrap:anywhere]">
            {t("printers.jobFile", "G-code file")} · {draft.slice.file.name}
            {hostVerification && <> · {t("printers.usageUpload", "Saving sends the file to the paired host for verification.")}</>}
          </p>}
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
      {capturing ? <section data-testid="history-active" className="surface-card space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong data-status="active" className="project-status text-sm">{t("inventory.projectActive", "In progress")}</strong>
          <time dateTime={new Date(selected.saved).toISOString()}>{new Date(selected.saved).toLocaleString(locale)}</time>
        </div>
        {activePrinters.length === 1 ? <LiveProjectStatus job={activePrinters[0]} /> :
          <p>{current?.historyPrinter?.name ?? project.printer} · {t("printers.jobPlate", "Build plate")} {formatDisplayInteger(project.plates[0].index, locale)}</p>}
        {preview && <img data-testid={activePlate?.image ? "history-active-plate" : "history-active-cover"}
          alt={activePlate?.image ? t("printers.jobPlate", "Build plate") + " " + formatDisplayInteger(activePlate.index, locale)
            : projectTitle(project.filename, displayName)}
          decoding="async" className="block max-h-[min(46vh,24rem)] w-full rounded-xl bg-slate-200 object-contain"
          src={"data:image/png;base64," + preview} />}
      </section> : current?.status === "failed" && !planning ? <>
        <div data-testid="history-failed" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-rose-500/10 px-3 py-2">
          <strong data-status="failed" className="project-status text-sm">{t("printers.failed", "Failed")} · {t("dashboard.printerHistory", "Print history")}</strong>
          {planRun && !model && <button type="button" data-testid="new-round" className={control}
            onClick={() => planRun()}>{t("inventory.newRun", "New run")}</button>}
        </div>
        <ProjectTimeline history={current.history} />
        <ProductionReport history={current.history} plates={project.plates} sets={current.plan.readySets} />
        {album}
      </> : <InventoryProductionLive printers={showPrinter ? rows : []} printerId={choice.selected?.id}
        identity={showPrinter && <ProjectPrinterChoice choice={choice} printers={devices} choose={choose} />}
        hint={matchingUpdate && !printerError ? <p className="[overflow-wrap:anywhere]">{t("inventory.updateProject", "Update project")} · {proposed.filename}</p>
          : <ProjectPrinterHint choice={choice} failed={printerError} />}
        project={project.historyRun && !current?.round ? null : project} gap={0} source={{ ...source, client: source.clientReadOnly, printerSourceLive: overview?.source === "LIVE" }}
        liveEstimate={liveEstimate}
        renderPlan={(active, runs, printer, liveGrams, printerId, busyUntil, livePlates) => planning && current ? <ProjectRunPlan
          planId={key} project={proposed ?? project} round={current.round} mismatch={choice.mismatch}
          pending={archiving} cancel={() => setDraft(undefined)}
          start={() => restart(current.round, draft.printerId ?? (proposed ? choice.selected?.id : undefined), draft.slice)} />
          : <ProjectPlates key={key + ":" + project.modelDigest + ":" + current?.round} project={project} scope={scope} active={active}
          runs={runs} printer={printer} printerId={printerId} liveGrams={liveGrams} stock={stock?.colors ?? new Map()} assigned={slots.printerSlotBySpoolId}
          detail={{
            photos: album, displayName, album: photos, changed, mismatch: choice.mismatch, usage: { db, source },
            busyUntil, livePlates,
            reviewId: requested && requested.printerId === printerId ? requested.run.id : undefined,
            estimateReviews: differences => estimateReviews(selected, db.models.values(), differences, Date.now()),
            planRun: model || !planRun ? undefined : () => planRun(),
            materials: stock === null ? null : stock && reservations && overview ? {
              reservations, slotLabels: slots.slotLabelById, printerId: overview.source === "LIVE" ? printerId : undefined,
              printerModel: printers.find(row => row.printer.id === printerId)?.printer.model,
            } : undefined,
            refresh: materials.refresh,
            cost: grams => <Suspense fallback={loading}><ProjectPrice afterCurrent={active != null} id={key} grams={grams} currency={currency} /></Suspense> }} />} />}
    </div>
  </>;
}
