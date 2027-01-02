import { FeedbackBanner } from "../components/feedback_banner";
import { ContentState } from "../components/feedback_content";
import { PageLoadErrorBanner } from "../components/page_load_error_banner";
import { useProjectMaterials } from "../lib/use_project_materials";
import { control, primary } from "../components/project_controls";
import type { ProjectView } from "../components/project_navigation";
import { TagPalette } from "../components/project_tag_style";
import { tagColors } from "../lib/project_tag_management";
import { readTrash } from "../lib/project_trash";
import { observeProjectEditor, repository, type ProjectRepository } from "../lib/project_repository";
import { TagFilter } from "../components/project_tags";
import { tagKey, uniqueTags } from "../lib/project_tags";
import { nameSearch } from "../lib/name_search";
import { projectTitle } from "../lib/project_name";
import { rememberProject } from "../lib/project_recents";
import { galleryRuns, type GalleryRun, type AlbumLink } from "../lib/project_gallery";
import { capturedModelGroups, capturedStandardCost } from "../lib/project_model_identity";
import { modelCount, projectModelTotals } from "../lib/project_model_totals";
import { albumsFor, type Albums } from "../lib/project_photos";
import type { RunReview } from "../lib/project_completion";
import { projectSnapshot, subscribeProjects } from "../lib/project_monitor";
import { subscribeJournal } from "../lib/project_preferences";
import { journalKey, startRound } from "../lib/project_rounds";
import { savePrinter } from "../lib/project_printer_choice";
import { WasteReport } from "../components/production_report";
import { Archive, X, Box, RotateCcw, Search, Star } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";


import { useI18n } from "../lib/i18n";
import { readProjects, saveProjects, type Project } from "../lib/inventory_ams_projects";
import { paletteStorageKey } from "../lib/inventory_palette_library";
import { planKey } from "../lib/inventory_plate_plan";
import { attachEstimates, withEstimates } from "../lib/inventory_plate_revision";
import { withoutPrinterEstimates } from "../lib/project_printer_estimates";
import { loadLibrarySyncPageState, type LibrarySyncPageState } from "../lib/library_sync_state";
import { missedHistory, refreshHistory, isModelFavorite, saveModelFavorite, listModels, projectSummary, saveModel, type SavedModel, type ProjectStatus } from "../lib/project_library";
import type { LibraryReadTarget } from "../lib/tauri_library_sync_client";
import type { SelectedProject } from "../lib/tauri_project_client";

const RecentProjects = lazy(() => import("../components/project_cards").then(m => ({ default: m.RecentProjects })));
const ProjectCards = lazy(() => import("../components/project_cards"));
const ProjectNavigation = lazy(() => import("../components/project_navigation"));
const ProjectColorStudio = lazy(() => import("../components/project_color_studio"));
const ProjectDetail = lazy(() => import("../components/project_detail"));
const ProjectRecovery = lazy(() => import("../components/project_recovery"));
const ProjectImport = lazy(() => import("../components/project_import").then(m => ({ default: m.ProjectImport })));
const ProjectTrash = lazy(() => import("../components/project_trash").then(m => ({ default: m.ProjectTrash })));
const ProjectSettings = lazy(() => import("../components/project_settings"));
const TagManager = lazy(() => import("../components/project_tag_manager"));
const ProjectCalendar = lazy(() => import("../components/project_calendar"));
const ProjectInspiration = lazy(() => import("../components/project_inspiration"));
const ProjectGallery = lazy(() => import("../components/project_gallery"));
const ColorMap = lazy(() => import("../components/inventory_color_map"));
type Props = { albumLink?: AlbumLink; review?: RunReview; onOpenSpool: (id: string, target: LibraryReadTarget) => void };
type Library = { source: LibrarySyncPageState; scope: string; db: ProjectRepository; models: SavedModel[] };
type Palette = Project | { initialStudio?: import("../lib/color_studio").StudioAms };

async function loadLibrary(): Promise<Library> {
  const source = await loadLibrarySyncPageState();
  const scope = paletteStorageKey(source.clientLibraryId, source.clientReadOnly, source.clientHostBaseUrl, source.clientTargetGeneration);
  if (!scope) throw new Error("Missing library");
  return { source, scope, models: await listModels(scope), db: await repository(scope) };
}

export default function ProjectsPage(props: Props) {
  const { t } = useI18n();
  const [library, setLibrary] = useState<Library | null>();
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    let current = true;
    void loadLibrary().catch(() => null).then(value => {
      if (!current) return;
      setLibrary(value);
      setRetrying(false);
    });
    return () => { current = false; };
  }, [attempt]);
  return <div className="page-shell projects-page space-y-4 text-sm [overflow-wrap:anywhere]">
    <h1 className="sr-only">{t("nav.projects", "Projects")}</h1>
    {library ? <Workspace key={library.scope} {...props} {...library} /> : library === null ?
      <PageLoadErrorBanner message={t("inventory.projectReadError", "Could not open the project library.")} retrying={retrying}
        retryLabel={t("common.refresh", "Refresh")} onRetry={() => { setRetrying(true); setAttempt(attempt + 1); }} /> : <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}
  </div>;
}

function Workspace({ source, scope, models, db, review: initialReview, albumLink, onOpenSpool }: Props & Library) {
  const { t, locale } = useI18n();
  const [failed, setFailed] = useState(false);
  const [albums, setAlbums] = useState<Albums>();
  useEffect(() => {
    let active = true;
    albumsFor(scope).then(rows => { if (active) setAlbums(rows); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [scope]);
  useEffect(() => observeProjectEditor(scope), [scope]);
  const [entries, setEntries] = useState(models);
  const [review, setReview] = useState(initialReview);
  const [restored, setRestored] = useState<string>();
  const [selection, setSelected] = useState<SavedModel | undefined>(() => {
    if (!review || review.scope !== scope || review.generation !== source.clientTargetGeneration) return;
    const row = models.find(m => !m.archived && m.project.digest === review.digest);
    return row && { ...row, project: projectSummary(row).project };
  });
  useEffect(() => {
    function apply(items: SavedModel[]) {
      if (!items.length) return;
      const incoming = new Map(items.map(item => [item.project.digest, item]));
      function refresh(row: SavedModel) {
        const next = incoming.get(row.project.digest);
        return next ? refreshHistory(row, next) : row;
      }
      setEntries(old => {
        const existing = new Set(old.map(row => row.project.digest));
        const added = [...incoming.values()].filter(row => !existing.has(row.project.digest));
        return [...added, ...old.map(refresh)];
      });
      setSelected(row => row && refresh(row));
    }
    function added(event: Event) {
      apply((event as CustomEvent<SavedModel[]>).detail.filter(row => row.scope === scope));
    }
    window.addEventListener("fm-history-added", added);
    apply(missedHistory(scope, models, db.models.values()));
    return () => window.removeEventListener("fm-history-added", added);
  }, [scope, models, db]);
  const initialCard = albumLink?.scope === scope && albumLink.generation === source.clientTargetGeneration
    ? albumLink.card : null;
  const [view, setView] = useState<ProjectView>(initialCard === null ? "library" : "gallery");
  const [idea, setIdea] = useState<string>();
  const [calendarDay, setCalendarDay] = useState<number>();
  const [showLog, setShowLog] = useState(false);
  const calendarLabel = t("inventory.projectCalendar", "Calendar");
  const ideaLabel = t("inventory.projectIdeas", "Inspiration");
  const galleryLabel = t("inventory.projectGallery", "Project gallery");
  const backLabel = view === "gallery" ? galleryLabel : view === "ideas" ? ideaLabel : view === "calendar" ? calendarLabel : null;
  const [albumCard, setAlbumCard] = useState<string | null>(initialCard);
  const [galleryYear, setGalleryYear] = useState(initialCard && albumLink?.year ? String(albumLink.year) : "");
  const [galleryTag, setGalleryTag] = useState("");
  const [galleryQuery, setGalleryQuery] = useState("");
  const [past, setPast] = useState<number>();
  const selectedDigest = selection?.project.digest;
  useEffect(() => {
    if (selectedDigest) rememberProject(scope, { kind: "model", id: selectedDigest, round: past ?? null });
  }, [scope, selectedDigest, past]);
  const [palette, setPalette] = useState<Palette>();
  const [studio, setStudio] = useState<SelectedProject | "new">();
  const [filter, setFilter] = useState<ProjectStatus | "all" | "favorites">("all");
  const [options, setOptions] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [undoId, setUndoId] = useState<string>();
  const [managing, setManaging] = useState(false);
  const [tag, setTag] = useState("");
  const [starError, setStarError] = useState(false);
  const [ams, setAms] = useState(() => readProjects(scope));
  const [favorites, setFavorites] = useState(() => new Set(models.flatMap(({ project }) =>
    project.digest && isModelFavorite(planKey(scope, project.digest)) ? [project.digest] : [])));
  function toggleModel(digest: string) {
    const active = favorites.has(digest);
    const ok = saveModelFavorite(planKey(scope, digest), !active);
    setStarError(!ok);
    if (!ok) return;
    const next = new Set(favorites);
    if (active) next.delete(digest);
    else next.add(digest);
    setFavorites(next);
  }
  function updateAms(item: Project, patch: Pick<Project, "favorite" | "tags">) {
    const latest = readProjects(scope);
    const next = latest.map(p => p.name === item.name ? { ...p, ...patch } : p);
    const ok = latest.some(p => p.name === item.name) && saveProjects(scope, next);
    if ("favorite" in patch) setStarError(!ok);
    setAms(ok ? next : latest);
    return ok;
  }
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string>();
  const [archiving, setArchiving] = useState(false);
  const materials = useProjectMaterials(source, !!(studio || palette || selection) && past == null, selectedDigest);
  const { stock, overview, slots } = materials;
  function back() {
    setAms(readProjects(scope));
    setStarError(false);
    setEntries(old => [...old]);
    setSelected(undefined);
    setReview(undefined);
    setPast(undefined);
    setPalette(undefined);
    materials.reset();
    setFailed(false);
  }
  const snapshot = useSyncExternalStore(subscribeProjects, projectSnapshot);
  // Recompute display names without replacing drafts or reloading any model.
  useLayoutEffect(() => db.printers.subscribe(() => setEntries(old => [...old])), [db]);
  useLayoutEffect(() => subscribeJournal(scope, () => setEntries(old => [...old])), [scope]);
  const saved = useMemo(() => galleryRuns(entries, scope), [entries, scope]);
  // Refresh estimates on Undo without replacing an open draft or attachment.
  const selected = useMemo(() => {
    if (!selection) return;
    const original = withoutPrinterEstimates(selection.project);
    const live = saved.find(item => !item.past && item.row.project === original);
    return live && live.project !== selection.project ? { ...live.row, project: live.project } : selection;
  }, [saved, selection]);
  const summaries = useMemo(() => saved.map(item => {
    const capture = item.project.historyRun && item.round === 0;
    const live = !item.past && !item.row.archived && snapshot?.scope === scope && snapshot.generation === source.clientTargetGeneration
      ? snapshot.activity.filter(a => a.digest === item.project.digest && (!capture || (item.project.historyActive &&
        item.project.historyPrinterId === a.printerId && item.project.plates[0]?.index === a.plate))) : [];
    const slice = live.length === 1 ? live[0].slice : undefined;
    const estimate = slice && item.project.digest && slice.revision === db.versions.get(item.project.digest) &&
      slice.round === item.round ? slice.estimate : undefined;
    const plan = live.length === 1 ? projectSummary(item.row, undefined, live[0].plate, estimate).plan : item.plan;
    return { ...item, plan, live, estimate, status: live.length && item.status === "planned" ? "active" as const : item.status };
  }), [saved, db, scope, snapshot, source.clientTargetGeneration]);
  const groups = useMemo(() => projectModelTotals(summaries, capturedModelGroups(summaries), capturedStandardCost), [summaries]);
  const runLabel = t("inventory.productionRun", "Production run");
  const labels = {
    all: t("common.all", "All"), favorites: t("inventory.projectFavorites", "Favorites"),
    planned: t("inventory.projectPlanned", "Planned"),
    active: t("inventory.projectActive", "In progress"), waiting: t("inventory.plateWaiting", "Waiting for filament"),
    completed: t("inventory.projectCompleted", "Completed"), failed: t("printers.failed", "Failed"), archived: t("common.archived", "Archived"),
  };
  const tagOptions = useMemo(() => uniqueTags([
    ...saved.filter(s => !s.past).flatMap(s => s.tags), ...ams.flatMap(p => p.tags ?? []),
  ]).sort((a, b) => a.localeCompare(b, locale)), [saved, ams, locale]);
  const counts = new Map<string, number>();
  if (managing) for (const item of [...saved.filter(row => !row.past), ...ams]) {
    for (const label of item.tags ?? []) {
      const key = tagKey(label);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const activeTag = tagOptions.some(label => tagKey(label) === tag) ? tag : "";
  // Keep the filter when one project loses a tag, but forget a deleted category.
  if (tag && !activeTag) setTag("");
  const matchesTag = (tags?: string[]) => !activeTag || tags?.some(label => tagKey(label) === activeTag);
  const matchModel = (item: typeof summaries[number], tab = filter) => {
    if (!matchesTag(item.tags)) return false;
    if (tab === "favorites") return !item.past && favorites.has(item.project.digest ?? "");
    if (tab === "all" && item.project.historyRun && item.round === 0 && item.status === "completed" && !query.trim() && !activeTag) return false;
    return tab === "all" ? item.status !== "archived" : item.status === tab;
  };
  const matchAms = (item: Project, tab = filter) => {
    if (!matchesTag(item.tags)) return false;
    if (tab === "favorites") return item.favorite === true;
    return tab === "all" || (item.stage === "ready" ? "planned" : item.stage ?? "planned") === tab;
  };
  const namesOf = (s: typeof summaries[number]) => [
    s.project.filename, s.displayName, groups.get(s)?.title, s.historyPrinter?.name,
    !s.project.historyRun || s.project.modelDigest ? s.project.printer : null,
    ...s.history.prints.map(({ run }) => run?.printer),
  ].join(" ");
  const found = nameSearch(query, [...summaries.map(namesOf), ...ams.map(item => item.name)]);
  const matches = summaries.filter(s => found(namesOf(s)));
  const matchesAms = ams.filter(item => found(item.name));
  const visible = matches.filter(s => matchModel(s));
  const visibleAms = matchesAms.filter(item => matchAms(item));
  const loading = <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>;
  const saveError = t("inventory.paletteSaveError", "Could not save changes.");
  async function store(project: SelectedProject, archived = false, original?: File) {
    const row = await saveModel(scope, project, archived, original);
    setNotice(undefined);
    setRestored(undefined);
    setEntries(old => [row, ...old.filter(other => other.project.digest !== project.digest)]);
    return row;
  }
  async function toggleArchive(row: SavedModel) {
    setArchiving(true);
    try {
      await store(row.project, !row.archived);
      if (row.archived) setRestored(row.project.digest);
      setNotice(row.archived ? undefined : row.project.digest);
      setFilter(row.archived ? "all" : "archived");
      setView("library");
      back();
    } catch { setFailed(true); } finally { setArchiving(false); }
  }
  // The list is unmounted during editing. Restore the actual opener rather
  // than a scroll offset that could point to a different project after sorting.
  const origin = useRef<{ link: string; top: number } | null>(null);
  useLayoutEffect(() => {
    if (selectedDigest || !origin.current) return;
    const { link, top } = origin.current;
    origin.current = null;
    const frame = requestAnimationFrame(() => {
      const button = link && document.querySelector<HTMLButtonElement>(
        '.projects-page button[data-project-link="' + CSS.escape(link) + '"]');
      if (!button) {
        document.getElementById("project-tab-" + view)?.focus();
        return;
      }
      for (let el = button.parentElement; el; el = el.parentElement) {
        if (el instanceof HTMLDetailsElement) el.open = true;
      }
      button.focus({ preventScroll: true });
      window.scrollBy({ top: button.getBoundingClientRect().top - top, behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedDigest, view]);
  function openRun({ row, project, round, past }: GalleryRun, trigger?: HTMLButtonElement) {
    origin.current = { link: trigger?.dataset.projectLink ?? "", top: trigger?.getBoundingClientRect().top ?? 0 };
    setNotice(undefined);
    setPast(past ? round : undefined);
    setSelected({ ...row, project: past ? projectSummary(row).project : project });
  }
  function openProject(row: SavedModel) {
    setFilter(row.archived ? "archived" : "all");
    setTag("");
    setQuery("");
    setPast(undefined);
    setReview(undefined);
    setView("library");
    setSelected(row);
  }
  function closePalette() {
    if (!selected) return back();
    setAms(readProjects(scope));
    setPalette(undefined);
  }
  function planned(row: SavedModel) {
    setStudio(undefined);
    setPalette(undefined);
    setAms(readProjects(scope));
    setNotice(undefined);
    setRestored(undefined);
    setEntries(old => [row, ...old.filter(other => other.project.digest !== row.project.digest)]);
    openProject({ ...row, project: projectSummary(row).project });
  }
  const editor = studio ? <Suspense fallback={loading}>
    <ProjectColorStudio scope={scope} client={source.clientReadOnly} selected={studio === "new" ? undefined : studio} stock={stock} ams={ams}
      onClose={() => setStudio(undefined)} onOpen={planned}
      onAms={initialStudio => { setStudio(undefined); setPalette({ initialStudio }); }} />
  </Suspense> : palette && (!stock || !overview ? <div className="space-y-4">
    {stock === null ? <FeedbackBanner tone="danger">{t("errors.requestFailed", "The request could not be completed.")}</FeedbackBanner> : loading}
    <button type="button" className={control} onClick={closePalette}>{t("common.cancel", "Cancel")}</button>
  </div> : <Suspense fallback={loading}>
    <ColorMap {...("name" in palette ? { initialProject: palette } : { initialProject: null, ...palette })}
      printers={overview.printers} printerSourceLive={overview.source === "LIVE"}
      assigned={slots.printerSlotBySpoolId} slotLabels={slots.slotLabelById} slots={slots.printerSlotOptions}
      loanedOut={stock.loaned} library={source.clientLibraryId} client={source.clientReadOnly} host={source.clientHostBaseUrl}
      generation={source.clientTargetGeneration} spools={stock.spools} onClose={closePalette} onPlanned={planned}
      onOpen={id => {
        if (source.clientLibraryId && source.clientTargetGeneration != null) onOpenSpool(id, {
          base_url: source.clientReadOnly ? source.clientHostBaseUrl : null,
          expected_library_id: source.clientLibraryId, target_generation: source.clientTargetGeneration,
        });
      }} />
  </Suspense>);
  if (selected) {
    const digest = selected.project.digest!;
    const current = summaries.find(s => s.row.project.digest === digest && !s.past);
    const closed = summaries.find(s => s.row.project.digest === digest && s.past && s.round === past);
    const changed = () => setEntries(old => [...old]);
    return <Suspense fallback={loading}>
      {editor}
      <ProjectDetail key={scope + ":" + digest} source={source} db={db} selected={selected} current={current} closed={closed}
        review={review} albums={albums} materials={materials} ams={ams} failed={failed} colors={setStudio}
        archiving={archiving} activePrinters={current?.live ?? []} liveEstimate={current?.estimate} back={back}
        backLabel={backLabel ?? (closed && filter === "archived" ? labels.archived : t("nav.projects", "Projects"))}
        showCurrent={() => setPast(undefined)} changed={changed}
        saveAlbum={next => setAlbums(old => new Map(old).set(digest, next))}
        adopt={async (next, file) => setSelected(await store(next, selected.archived, file))}
        estimates={next => { setSelected({ ...selected, project: next }); changed(); }}
        archive={() => toggleArchive(selected)}
        removed={() => {
          setView("library");
          setUndoId(digest);
          setNotice(undefined);
          setEntries(old => old.filter(r => r.project.digest !== digest));
          setAlbums(old => { const next = new Map(old); next.delete(digest); return next; });
          setFavorites(old => { const next = new Set(old); next.delete(digest); return next; });
          back();
        }}
        restart={async (round, printerId, slice) => {
          setArchiving(true);
          try {
            const active = selected.archived ? await store(selected.project) : selected;
            if (selected.archived) setSelected(active);
            const key = planKey(scope, digest)!;
            await db.updatePreferences(scope, storage => {
              if (!startRound(key, round, storage, selected.project) ||
                  (printerId && !savePrinter(journalKey(key, round + 1)!, printerId, storage))) throw new Error("Round changed");
              if (slice && !attachEstimates(scope, active.project, slice.source, storage)) throw new Error("Slice changed");
            }, slice?.file);
            if (slice) setSelected({ ...active, project: withEstimates(scope, active.project) });
            setReview(undefined);
            changed();
            setFilter("all");
            setFailed(false);
            window.dispatchEvent(new Event("fm-models-changed"));
          } catch { setFailed(true); } finally { setArchiving(false); }
        }} />
    </Suspense>;
  }
  const recovered = restored && summaries.find(item => !item.past && !item.row.archived && item.project.digest === restored);
  const moved = notice && summaries.find(item => !item.past && item.row.archived && item.project.digest === notice);
  return <TagPalette.Provider value={tagColors(scope)}>
    {options && <Suspense fallback={loading}>
      <ProjectSettings scope={scope} client={source.clientReadOnly} tags={tagOptions.length}
        trashCount={db.trashSupported ? readTrash(db).items.length : undefined}
        manage={() => { setOptions(false); setManaging(true); }}
        trash={() => { setOptions(false); setTrashOpen(true); }}
        close={() => setOptions(false)} />
    </Suspense>}
      {managing && <Suspense fallback={loading}>
        <TagManager scope={scope} labels={tagOptions} counts={counts} active={activeTag} close={() => setManaging(false)}
          saved={(before, after) => {
            setTag(old => old === before ? after : old);
            setGalleryTag(old => old === before ? after : old);
            setAms(readProjects(scope));
            setEntries(old => [...old]);
            setManaging(false);
          }} />
      </Suspense>}
    {(trashOpen || undoId) && <Suspense fallback={loading}>
      <ProjectTrash db={db} scope={scope} control={control} undoId={undoId}
        open={trashOpen} close={() => setTrashOpen(false)} dismiss={() => setUndoId(undefined)}
        changed={id => {
          if (id === undoId) setUndoId(undefined);
          setAms(readProjects(scope));
          const row = db.models.get(id);
          if (row) {
            setEntries(old => [structuredClone(row), ...old.filter(r => r.project.digest !== id)]);
            setAlbums(structuredClone(db.albums));
            if (isModelFavorite(planKey(scope, id))) setFavorites(old => new Set(old).add(id));
          }
        }} />
    </Suspense>}
    {editor}
    <Suspense fallback={loading}>
    <ProjectNavigation view={view} change={setView} studio={() => setPalette({})} colors={() => setStudio("new")} settings={() => setOptions(true)}
      control={control} create={
        <Suspense fallback={loading}>
          <ProjectImport key={scope} library hostVerification={db.usageSupported && !!db.target.base_url}
            project={null} scope={scope} control={primary} onOpen={async (project, file) => {
            openProject(await store(project, false, file));
          }} />
        </Suspense>
      }>
    {view !== "library" ? <Suspense fallback={loading}>
      {view === "calendar" ? <ProjectCalendar source={source} db={db} printers={db.printers} ignored={db.ignored} showLog={showLog} toggleLog={setShowLog}
        runs={saved} albums={albums} day={calendarDay} select={setCalendarDay} open={openRun} />
      : view === "ideas" ? <ProjectInspiration runs={summaries} albums={albums} favorites={favorites} selected={idea} choose={setIdea} open={openRun} />
      : <ProjectGallery albumCard={albumCard} setAlbumCard={setAlbumCard} tag={galleryTag} setTag={setGalleryTag}
          albums={albums} runs={saved} year={galleryYear} setYear={setGalleryYear} query={galleryQuery} setQuery={setGalleryQuery} open={openRun} />}
    </Suspense> : <>
    {recovered && <Suspense fallback={loading}>
      <ProjectRecovery key={restored} source={source} model={recovered.row} models={entries}
        title={projectTitle(recovered.project.filename, recovered.displayName)} close={() => setRestored(undefined)}
        open={item => { setReview(item); openRun(recovered); }} />
    </Suspense>}
    {moved && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 p-3">
      <span role="status" className="mr-auto flex min-w-0 items-center gap-2">
        <Archive size={18} className="shrink-0" aria-hidden="true" />
        <span><strong>{projectTitle(moved.project.filename, moved.displayName)}</strong> · {labels.archived}</span>
      </span>
      <button type="button" className={control} disabled={archiving} onClick={() => toggleArchive(moved.row)}>
        <RotateCcw size={16} aria-hidden="true" />{t("inventory.undoProjectArchive", "Undo")}
      </button>
      <button type="button" className="app-control-focus rounded-lg p-2" aria-label={t("common.close", "Close")}
        disabled={archiving} onClick={() => setNotice(undefined)}><X size={18} aria-hidden="true" /></button>
    </div>}
    {failed && <FeedbackBanner tone="danger" compact>{saveError}</FeedbackBanner>}
    <div className="project-filter-row flex flex-wrap items-center gap-2">
      <div role="group" aria-label={t("inventory.filters", "Filters")} className="app-filter-row flex min-w-0 flex-wrap items-center gap-1.5">
      {(Object.keys(labels) as (keyof typeof labels)[]).map(tab => {
        const count = modelCount(matches.filter(s => matchModel(s, tab)), groups) + matchesAms.filter(p => matchAms(p, tab)).length;
        if (!count && tab !== filter && tab !== "all" && tab !== "favorites") return null;
        return <button key={tab} type="button" className="app-control-focus inline-flex items-center justify-center gap-1.5 rounded-full border px-3 py-1.5"
          aria-pressed={tab === filter} onClick={() => setFilter(tab)}>
          {tab === "favorites" && <Star size={15} fill="currentColor" aria-hidden="true" />}
          {labels[tab]} · {count}</button>;
      })}
      </div>
      <label className="app-soft-control ml-auto flex min-h-10 min-w-0 max-w-full flex-1 basis-48 items-center gap-2 rounded-xl border px-3 sm:max-w-72">
        <Search size={16} aria-hidden="true" /><input type="search" className="min-w-0 flex-1 bg-transparent" value={query}
          onChange={e => setQuery(e.target.value)} placeholder={t("inventory.projectName", "Project name")} aria-label={t("inventory.projectName", "Project name")} />
      </label>
    </div>
    {tagOptions.length > 0 && <div className="project-tag-row flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1 basis-52"><TagFilter options={tagOptions} active={activeTag} select={setTag} /></div>
    </div>}
    {view === "library" && filter === "all" && !activeTag && !query.trim() && !palette && <Suspense fallback={null}>
      <RecentProjects scope={scope} visible={visible} visibleAms={visibleAms} groups={groups} albums={albums} labels={labels}
        setPalette={setPalette} openRun={openRun} summaries={summaries} ams={ams} runLabel={runLabel}
        visibleCount={modelCount(visible, groups)} />
    </Suspense>}
    {starError && <FeedbackBanner tone="danger" compact>{saveError}</FeedbackBanner>}
    <WasteReport sources={visible.map(({ project, displayName, history, round }) => ({
      label: (displayName || project.filename) + " · " + runLabel + " " + (round + 1), prints: history.prints,
    }))} />
    {!visible.length && !visibleAms.length && <div className="surface-card flex min-h-64 flex-col items-center justify-center gap-3 rounded-2xl p-6 text-center">
      <Box className="text-sky-600 dark:text-sky-300" size={44} />
      {query || activeTag || filter !== "all" ? <button type="button" className={control} onClick={() => { setFilter("all"); setTag(""); setQuery(""); }}>{labels.all}</button> : <p className="max-w-md">{t("inventory.emptyModels", "Import a saved 3MF file or open AMS Studio to plan a project.")}</p>}
    </div>}
    {(visible.length > 0 || visibleAms.length > 0) && <Suspense fallback={loading}>
      <ProjectCards scope={scope} db={db} visible={visible} groups={groups} visibleAms={visibleAms} albums={albums}
        labels={labels} favorites={favorites} tagOptions={tagOptions} toggleModel={toggleModel}
        reviews={snapshot?.scope === scope && snapshot.generation === source.clientTargetGeneration ? snapshot.reviews : undefined}
        updateAms={updateAms} setPalette={setPalette} openRun={openRun} changed={() => setEntries(old => [...old])} />
    </Suspense>}
    </>}
    </ProjectNavigation>
    </Suspense>
  </TagPalette.Provider>;
}
