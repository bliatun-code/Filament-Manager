import { changeAmsTrash } from "../lib/project_trash";
import { observeProjectEditor, repository } from "../lib/project_repository";
import { forgetAmsProject, rememberProject } from "../lib/project_recents";
import { ArrowRight, Check, FolderOpen, Layers, LayoutDashboard, ListOrdered, Palette, Sparkles, SwatchBook, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { formatFilamentDisplayTitle, formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { readVersionedLocalPreference, writeVersionedLocalPreference } from "../lib/local_preference_storage";
import { emptyShade, nearestShades, printFinishLabels, stockShades, type StockShade } from "../lib/inventory_color_map";
import { isSpoolStatusOnHand } from "../lib/inventory_domain";
import type { InventorySpool } from "../lib/inventory_list_model";
import { formatGrams } from "../lib/weight_display";
import { InventoryNightPlan } from "./inventory_night_plan";
import { nightPlan } from "../lib/inventory_night_plan";
import { InventoryPrintCalendar } from "./inventory_print_calendar";
import { localMinute } from "../lib/inventory_print_calendar";
import { printQueue, queueUnits } from "../lib/inventory_print_queue";
import { resolvePrinterBrandTone } from "../lib/printer_branding";
import type { PrinterOverviewRow } from "../lib/tauri_client";
import { InventoryProductionLive } from "./inventory_production_live";
import { InventoryProduction } from "./inventory_production";
import { InventoryPrintQueue } from "./inventory_print_queue";
import type { InventoryPrinterSlotOption } from "../lib/use_inventory_printer_slots";
import { ProjectBoard, ProjectDemandPanel } from "./inventory_project_board";
import { projectDemand } from "../lib/inventory_project_demand";
import { ProjectEditor } from "./inventory_project_editor";
import { blankProject, projectEstimate, readProjects, saveProjects, type Project, type ProjectDraft } from "../lib/inventory_ams_projects";
import { initialPlan, type AmsPlan } from "../lib/inventory_ams_plan";
import { InventoryAmsStudio, type StudioAssignments } from "./inventory_ams_studio";
import { AppModal } from "./app_modal";
import { paletteSize, paletteStorageKey, readPalettes, savePalettes, type Motif, type SavedPalette } from "../lib/inventory_palette_library";
import { PaletteGallery, SavePalette } from "./inventory_palette_gallery";
import { InventoryPaletteIdeas } from "./inventory_palette_ideas";
import { InventoryPalettePreview } from "./inventory_palette_preview";
import { ColorMapSwatch, ShadeSummary } from "./inventory_print_surface";

const ColorStudio = lazy(() => import("./color_studio").then(m => ({ default: m.ColorStudio })));

function swatchSurface(value: unknown) {
  return value === "printed" || value === "flat" ? value : null;
}

function projectDraft(project: Project): ProjectDraft {
  return { name: project.name, original: project.name,
    hours: String(Math.floor(project.minutes / 60)), minutes: String(project.minutes % 60) };
}

export default function InventoryColorMap({
  initialProject, initialStudio, onPlanned, spools, onClose, onOpen, library, client, host, generation, printers, printerSourceLive, slots, assigned, slotLabels, loanedOut,
}: StudioAssignments & {
  initialProject?: Project | null;
  onPlanned?: (row: import("../lib/project_library").SavedModel) => void;
  initialStudio?: import("../lib/color_studio").StudioAms;
  printers: PrinterOverviewRow[];
  printerSourceLive: boolean;
  slots: InventoryPrinterSlotOption[];
  loanedOut: ReadonlySet<string>;
  library: string | null;
  client: boolean;
  host: string | null;
  generation: number | null;
  spools: InventorySpool[];
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const finishLabels = printFinishLabels(t);
  const [search, setSearch] = useState("");
  const [material, setMaterial] = useState("");
  const [selection, setSelection] = useState<string>();
  const available = useMemo(() => spools.filter(roll => !loanedOut.has(roll.id)), [spools, loanedOut]);
  const materials = useMemo(() => [...new Set(available.filter(row => isSpoolStatusOnHand(row.status))
    .map(row => row.material).filter(Boolean))].sort(), [available]);
  const stock = useMemo(() => stockShades(available), [available]);
  const shades = useMemo(() => search || material ? stockShades(available, search, material) : stock,
    [stock, available, search, material]);
  const [modelScope, setModelScope] = useState<string | null>();
  const [building, setBuilding] = useState(initialProject !== undefined || !!initialStudio);
  const [paletteKeys, setPaletteKeys] = useState<string[]>(initialProject?.colors ?? initialStudio?.keys ?? []);
  const storageKey = paletteStorageKey(library, client, host, generation);
  const surfacePreference = { key: storageKey + ":surface", version: 1, normalize: swatchSurface };
  const [printed, setPrinted] = useState(() => !!storageKey &&
    readVersionedLocalPreference({ ...surfacePreference, fallback: "flat" }) === "printed");
  function toggleSurface() {
    setPrinted(!printed);
    if (storageKey) writeVersionedLocalPreference({ ...surfacePreference, value: printed ? "flat" : "printed" });
  }
  useEffect(() => {
    if (initialProject) rememberProject(storageKey, { kind: "ams", id: initialProject.name });
  }, [storageKey, initialProject]);
  const [entries, setEntries] = useState(() => readPalettes(storageKey));
  const [failed, setFailed] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [readyScope, setReadyScope] = useState<string>();
  useEffect(() => {
    if (!storageKey) return;
    return observeProjectEditor(storageKey, () => {
      setProjects(readProjects(storageKey));
      setReadyScope(storageKey);
    }, () => setFailed(true));
  }, [storageKey]);
  const [draft, setDraft] = useState<ProjectDraft>(() => initialProject ? projectDraft(initialProject) : blankProject);
  const projectsButton = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<"stock" | "gallery" | "ideas" | "ams" | "projects" | "queue" | "production">(initialProject || initialStudio ? "ams" : "stock");
  // Slot order belongs to the set of colors, independent of the artwork order.
  const [plans, setPlans] = useState<Record<string, AmsPlan>>(() => initialProject ? { [JSON.stringify([...initialProject.colors].sort())]: initialProject.plan }
    : initialStudio ? { [JSON.stringify([...initialStudio.keys].sort())]: initialStudio.plan } : {});
  const planId = JSON.stringify([...paletteKeys].sort());
  const plan = plans[planId] ?? initialPlan(paletteKeys);
  const production = building && view === "production";
  const bambuPrinters = printers.filter(row => resolvePrinterBrandTone(row.printer.model) === "bambu");
  const canPlan = projects.some(item => item.stage !== "active" && item.stage !== "completed");
  const queue = view === "queue";
  const showingProjects = view === "projects";
  const studio = view === "ams";
  const gallery = view === "gallery";
  const ideas = view === "ideas";
  const galleryButton = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [motif, setMotif] = useState<Motif>(initialProject?.motif ?? "mountains");
  function persistProjects(next: Project[]) {
    const saved = readyScope === storageKey && saveProjects(storageKey, next);
    setFailed(!saved);
    if (saved) setProjects(next);
    return saved;
  }
  const [moving, setMoving] = useState(false);
  async function trashAms(entry: Project) {
    if (!storageKey || moving || readyScope !== storageKey) return;
    setMoving(true);
    try {
      const db = await repository(storageKey);
      await changeAmsTrash(db, storageKey, { move: entry });
      forgetAmsProject(storageKey, entry.name);
      const next = readProjects(storageKey);
      setFailed(false);
      setProjects(next);
      afterProjectEdit(next);
    } catch { setFailed(true); }
    finally { setMoving(false); }
  }
  function updateProjects(next: Project[], change: { saved: string }) {
    if (!persistProjects(next)) return;
    rememberProject(storageKey, { kind: "ams", id: change.saved });
    afterProjectEdit(next);
  }
  function afterProjectEdit(next: Project[]) {
    setDraft(blankProject);
    setView(next.length ? "projects" : "ams");
    requestAnimationFrame(() => (next.length ? projectsButton : preview).current?.focus());
  }
  function openProject(project: Project) {
    rememberProject(storageKey, { kind: "ams", id: project.name });
    const id = JSON.stringify([...project.colors].sort());
    setPlans(old => ({ ...old, [id]: project.plan }));
    setPaletteKeys(project.colors);
    setMotif(project.motif);
    setDraft(projectDraft(project));
    setSearch("");
    setMaterial("");
    setView("ams");
    requestAnimationFrame(() => preview.current?.focus());
  }
  function updateLibrary(next: SavedPalette[]) {
    const saved = savePalettes(storageKey, next);
    setFailed(!saved);
    if (saved) {
      setEntries(next);
      setView(next.length ? "gallery" : "stock");
      requestAnimationFrame(() => (next.length ? galleryButton : preview).current?.focus());
    }
    return saved;
  }
  // Resolve selections against all on-hand colors so filters only change the picker.
  const allColors = useMemo(() => new Map(stock.map(item => [item.key, item])), [stock]);
  const palette = paletteKeys.map(key => allColors.get(key) ?? emptyShade(key));
  const editing = studio && draft.name.trim() === draft.original ? draft.original : undefined;
  const demand = useMemo(() => projectDemand(projects, allColors, editing), [projects, allColors, editing]);
  const [selectedUnit, setSelectedUnit] = useState<string>();
  const [settings, setSettings] = useState(() => ({ start: localMinute(new Date()), gap: "0" }));
  const units = useMemo(() => queueUnits(slots), [slots]);
  const unit = selectedUnit === undefined ? units[0] : units.find(item => item.key === selectedUnit);
  const initialSlots = useMemo(() => unit?.group.map(slot => slot.spoolId ?? null) ?? [], [unit]);
  const baseline = useMemo(() => building && (queue || production) ? printQueue(projects, allColors, initialSlots) : null,
    [building, queue, production, projects, allColors, initialSlots]);
  const night = useMemo(() => baseline && nightPlan(baseline.queue, initialSlots, settings.start, Number(settings.gap)),
    [baseline, initialSlots, settings]);
  const [accepted, setAccepted] = useState<string>();
  const proposal = night && night.original !== night.best
    ? JSON.stringify([unit?.key, initialSlots, settings, baseline?.queue]) : undefined;
  const active = !!proposal && accepted === proposal;
  const schedule = active && baseline && night ? { ...baseline, queue: night.best.queue } : baseline;
  const visibleSettings = active && night ? { ...settings, start: localMinute(night.best.start) } : settings;
  const original = projects.find(item => item.name === editing);
  const project = studio ? {
    stage: original?.stage,
    favorite: original?.favorite,
    tags: original?.tags,
    name: draft.name, colors: paletteKeys, motif, minutes: Number(draft.hours) * 60 + Number(draft.minutes),
    ...projectEstimate(plan, palette, material),
  } : null;
  const selected = shades.find(shade => shade.key === selection) ?? shades[0];
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = grid.current;
    const current = container?.querySelector('[aria-pressed="true"]');
    if (building || !container || !current) return;
    const observer = new ResizeObserver(() => {
      const bounds = container.getBoundingClientRect();
      const chip = current.getBoundingClientRect();
      if (chip.top < bounds.top || chip.bottom > bounds.bottom) {
        container.scrollTop += chip.top - bounds.top - 4;
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [selected, building, gallery]);
  const similar = !building && selected ? nearestShades(shades, selected) : [];
  const title = t("inventory.colorMap", "Color map");
  const placeholder = t("settings.swatchSearch", "Search vendor, filament, color or ID");
  const unknown = t("common.unknown", "Unknown");
  const name = (shade: StockShade) => shade.key ? shade.rolls[0].colorName || shade.key : unknown;
  const weight = (g?: number | null) => g == null || !Number.isFinite(g) || g < 0 ? unknown : formatGrams(g, "dash", locale);
  const field = "app-control-focus app-soft-control min-h-10 min-w-0 rounded-lg border px-3 text-sm";
  const swatch = (shade: StockShade, small = false) => {
    const slot = palette.findIndex(item => item.key === shade.key);
    const active = building ? slot >= 0 : !small && selected === shade;
    function choose() {
      if (!building) return setSelection(shade.key);
      const keys = palette.map(item => item.key);
      if (active) setPaletteKeys(keys.filter(key => key !== shade.key));
      else if (keys.length < paletteSize && shade.key) setPaletteKeys([...keys, shade.key]);
    }
    const description = [name(shade), shade.key, weight(shade.grams),
      printed && shade.finishes.map(finish => finishLabels[finish]).join(", ")].filter(Boolean).join(" · ");
    return (
      <button key={shade.key} type="button" title={description} aria-label={description}
        aria-pressed={small ? undefined : active} onClick={choose}
        disabled={building && (!shade.key || (!active && palette.length >= paletteSize))}
        className="app-control-focus relative min-w-0 rounded-xl text-center enabled:hover:underline disabled:opacity-50">
        {shade.key ? <ColorMapSwatch shade={shade} className={`rounded-xl ${small ? "h-10" : "h-14"}`} /> :
          <span className="grid h-14 place-items-center rounded-xl border border-dashed">?</span>}
        {active && <span className="absolute right-1 top-1 rounded-full bg-[rgb(255,255,255)] p-1 text-[rgb(15,23,42)] shadow">
          {building ? <span className="block size-4 text-xs font-bold">{slot + 1}</span> : <Check size={14} aria-hidden="true" />}</span>}
        <span className="mt-1 block truncate text-xs font-medium">{small ? name(shade) : weight(shade.grams)}</span>
      </button>
    );
  };

  if (modelScope === storageKey) return <Suspense fallback={<AppModal ariaLabel={title}>{t("common.loading", "Loading...")}</AppModal>}>
    <ColorStudio scope={storageKey} client={client} rolls={available} palette={paletteKeys}
      reservations={readyScope === storageKey ? projectDemand(projects, allColors).reservations : undefined}
      onClose={() => setModelScope(undefined)}
      onPlan={storageKey && readyScope === storageKey ? async (model, file) => {
        const { planStudioProject } = await import("../lib/project_studio");
        const row = await planStudioProject(storageKey, model, file);
        onPlanned?.(row);
      } : undefined}
      onAms={({ keys, plan }) => {
        setPaletteKeys(keys);
        setPlans(old => ({ ...old, [JSON.stringify([...keys].sort())]: plan }));
        setMaterial("");
        setSearch("");
        setDraft(blankProject);
        setView("ams");
        setModelScope(undefined);
      }} />
  </Suspense>;

  return (
    <AppModal ariaLabel={title} closeOnBackdrop onBackdropClose={onClose}
      panelClassName="app-modal-panel w-full max-w-5xl max-h-[calc(100dvh-3rem)] overflow-y-auto overscroll-contain rounded-2xl border p-3 sm:p-6">
      <div className="flex items-center gap-2">
        <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold [overflow-wrap:anywhere] sm:text-xl"><Palette className="hidden sm:block" aria-hidden="true" />{title}</h2>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {!building && projects.length > 0 && <button type="button"
            aria-label={t("inventory.amsProjects", "AMS plans")}
            onClick={() => {
              setBuilding(true);
              setView("projects");
              requestAnimationFrame(() => projectsButton.current?.focus());
            }}
            className="app-control-focus app-soft-control inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl border px-2 text-sm font-semibold sm:px-3">
            <FolderOpen size={17} aria-hidden="true" />
            <span className="hidden sm:inline">{t("inventory.amsProjects", "AMS plans")} · {projects.length}</span>
          </button>}
          <button type="button" data-testid="open-production" aria-label={t("inventory.production", "Production")}
            aria-current={production ? "page" : undefined} onClick={() => {
              setBuilding(true);
              setView(production ? (canPlan ? "queue" : "stock") : "production");
            }}
            className="app-control-focus app-soft-control inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl border px-2 text-sm font-semibold aria-[current=page]:!bg-[var(--app-theme-primary-action-background)] aria-[current=page]:!text-[var(--app-theme-primary-action-text)] sm:px-3">
            <LayoutDashboard size={17} aria-hidden="true" />
            <span className="hidden sm:inline">{t("inventory.production", "Production")}</span>
          </button>
          <button type="button" aria-expanded={building && !production}
            onClick={() => {
              if (production) {
                setView("stock");
                return;
              }
              if (!building && !palette.length && selected?.key) setPaletteKeys([selected.key]);
              setBuilding(!building);
            }}
            className="app-control-focus app-soft-control inline-flex min-h-10 min-w-0 items-center gap-2 rounded-xl border px-2 text-sm [overflow-wrap:anywhere] sm:px-3 font-semibold aria-expanded:!bg-[var(--app-theme-primary-action-background)] aria-expanded:!text-[var(--app-theme-primary-action-text)]">
            <SwatchBook className="hidden sm:block" size={17} aria-hidden="true" />{t("inventory.colorPalette", "Palette")}
          </button>
        </div>
        <button type="button" className="app-control-focus app-soft-control shrink-0 rounded-full border p-2"
          aria-label={t("common.close", "Close")} onClick={onClose}><X size={20} aria-hidden="true" /></button>
      </div>
      {production && schedule ? (
        <InventoryProduction key={storageKey} scope={storageKey} assigned={assigned} schedule={schedule} settings={visibleSettings} stock={allColors} unit={unit?.label}
          onQueue={() => setView("queue")} onLoad={openProject}>
          {(project, renderPlan) => <InventoryProductionLive renderPlan={renderPlan} project={project} printers={bambuPrinters} printerId={canPlan ? unit?.group[0].printerId : undefined}
            gap={Number(visibleSettings.gap)} onStart={start => {
              setSettings({ ...visibleSettings, start });
              setAccepted(undefined);
              setView(canPlan ? "queue" : "ams");
            }}
            source={{ client, clientHostBaseUrl: host, clientLibraryId: library, clientTargetGeneration: generation, printerSourceLive }} />}
        </InventoryProduction>
      ) : <div data-print-texture={printed} className="mt-4 grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(18rem,38%)]">
        <div className="min-w-0">
          {building && <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <button type="button" ref={galleryButton} disabled={!entries.length} aria-expanded={gallery}
              className="app-control-focus app-soft-control min-h-10 grow justify-center rounded-xl border px-2 text-xs font-semibold aria-expanded:!bg-[var(--app-theme-primary-action-background)] aria-expanded:!text-[var(--app-theme-primary-action-text)]"
              onClick={() => setView(gallery ? "stock" : "gallery")}>
              {gallery && <span aria-hidden="true">← </span>}{t("inventory.myPalettes", "My palettes")} · {entries.length}
            </button>
            {gallery && <span className="text-xs">{t("settings.thisDevice", "This device")}</span>}
            <button type="button" aria-expanded={ideas} onClick={() => setView(ideas ? "stock" : "ideas")}
              className="app-control-focus app-soft-control inline-flex min-h-10 grow justify-center items-center gap-1.5 rounded-xl border px-2 text-xs font-semibold aria-expanded:!bg-[var(--app-theme-primary-action-background)] aria-expanded:!text-[var(--app-theme-primary-action-text)]">
              <Sparkles size={17} aria-hidden="true" />{t("inventory.inspireMe", "Inspire me")}
            </button>
            <button type="button" ref={projectsButton} disabled={!projects.length} aria-expanded={showingProjects}
              onClick={() => setView(showingProjects ? "ams" : "projects")}
              className="app-control-focus app-soft-control inline-flex min-h-10 grow justify-center items-center gap-1.5 rounded-xl border px-2 text-xs font-semibold disabled:opacity-60 aria-expanded:!bg-[var(--app-theme-primary-action-background)] aria-expanded:!text-[var(--app-theme-primary-action-text)]">
              <FolderOpen size={17} aria-hidden="true" />{t("inventory.amsProjects", "AMS plans")} · {projects.length}
            </button>
            {canPlan && (
              <button type="button" aria-expanded={queue} onClick={() => setView(queue ? "projects" : "queue")}
                className="app-control-focus app-soft-control inline-flex min-h-10 grow justify-center items-center gap-1.5 rounded-xl border px-2 text-xs font-semibold aria-expanded:!bg-[var(--app-theme-primary-action-background)] aria-expanded:!text-[var(--app-theme-primary-action-text)]">
                <ListOrdered size={17} aria-hidden="true" />{t("inventory.printQueue", "Print queue")}
              </button>
            )}
            <button type="button" aria-expanded={studio}
              onClick={() => {
                if (!studio && !plans[planId]) setPlans(old => ({ ...old, [planId]: initialPlan(paletteKeys) }));
                setView(studio ? "stock" : "ams");
              }}
              className="app-control-focus app-soft-control inline-flex min-h-10 grow justify-center items-center gap-1.5 rounded-xl border px-2 text-xs font-semibold aria-expanded:!bg-[var(--app-theme-primary-action-background)] aria-expanded:!text-[var(--app-theme-primary-action-text)]">
              <Layers size={17} aria-hidden="true" />{t("inventory.amsStudio", "AMS Studio")}
            </button>
          </div>}
          {schedule ? (
            <InventoryPrintQueue plan={schedule} units={units} unit={unit} onSelect={key => { setSelectedUnit(key); setAccepted(undefined); }} onLoad={openProject} />
          ) : building && showingProjects ? (
            <fieldset className="min-w-0" disabled={moving}><ProjectBoard projects={projects} onLoad={openProject}
              onDelete={entry => void trashAms(entry)}
              onStage={(entry, stage) => persistProjects(projects.map(item => item === entry ? { ...item, stage } : item))} /></fieldset>
          ) : building && studio ? (
            <InventoryAmsStudio palette={palette} material={material} assigned={assigned} slotLabels={slotLabels}
              plan={plan} reservations={demand.reservations}
              onChange={plan => setPlans(old => ({ ...old, [planId]: plan }))} />
          ) : building && gallery ? (
            <PaletteGallery entries={entries} onDelete={entry => updateLibrary(entries.filter(item => item !== entry))}
              onLoad={entry => {
                preview.current?.focus();
                setDraft(blankProject);
                setMotif(entry.motif);
                setPaletteKeys(entry.colors);
                setView("stock");
                setSearch("");
                setMaterial("");
              }} />
          ) : <>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(7rem,32%)]">
              <input type="search" value={search} placeholder={placeholder} aria-label={placeholder}
                onChange={event => setSearch(event.target.value)} className={field} />
              <select value={material} onChange={event => setMaterial(event.target.value)}
                className={field} aria-label={t("inventory.material", "Material")}>
                <option value="">{t("inventory.material", "Material")} · {t("common.all", "All")}</option>
                {materials.map(value => <option key={value}>{value}</option>)}
              </select>
            </div>
            {building && ideas ? (
              <InventoryPaletteIdeas key={JSON.stringify([search, material])} shades={shades}
                motif={motif} selected={paletteKeys} onSelect={setPaletteKeys} />
            ) : <>
              <div className="my-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">{t("dashboard.spoolsOnHand", "Spools on hand")} · {shades.reduce((sum, item) => sum + item.rolls.length, 0)}</p>
                <button type="button" aria-pressed={printed} onClick={toggleSurface}
                  title={t("inventory.printTextureHint", "Simulate a 3D-printed top surface. Actual color and finish may vary.")}
                  className="app-control-focus app-soft-control inline-flex min-h-9 max-w-full items-center gap-2 rounded-lg border px-3 text-xs font-semibold [overflow-wrap:anywhere] aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]">
                  <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <rect x="2" y="2" width="16" height="16" rx="4" />
                    <path d="M2 9 9 2M2.5 13.5 13.5 2.5M5 16 16 5M8 18 18 8M13 18 18 13" />
                  </svg>
                  {t("inventory.printTexture", "Print texture")}
                </button>
              </div>
              <div ref={grid} className="grid max-h-[30dvh] grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-3 overflow-y-auto overscroll-contain p-1 md:max-h-[52dvh]">
                {shades.map(shade => swatch(shade))}
              </div>
              {!selected && <p role="status">{t("inventory.noMatch", "No spools match current filters.")}</p>}
            </>}
          </>}
        </div>
        {building ? (
          <div ref={preview} tabIndex={-1} className="min-w-0 outline-none">
            {schedule?.queue.length ? (
              <InventoryPrintCalendar queue={schedule.queue} settings={visibleSettings} demand={demand} onLoad={openProject}
                onChange={value => { setSettings(value); setAccepted(undefined); }}>
                {night && <InventoryNightPlan plan={night} active={active}
                  onToggle={() => setAccepted(active ? undefined : proposal)} />}
              </InventoryPrintCalendar>
            ) : showingProjects || queue ? <ProjectDemandPanel demand={demand} /> : <>
              <InventoryPalettePreview onModel={() => setModelScope(storageKey)} palette={palette} shades={shades} onChange={setPaletteKeys} motif={motif} onMotif={setMotif} printed={printed} />
              {project && <ProjectEditor draft={draft} onDraft={setDraft} projects={projects} project={project}
                disabled={!palette.length || !storageKey}
                onSave={entry => updateProjects([entry, ...projects.filter(item => item.name !== entry.name)], { saved: entry.name })} />}
              <SavePalette entries={entries} disabled={!palette.length || !storageKey}
                onSave={name => updateLibrary([{ name, motif, colors: paletteKeys }, ...entries])} />
            </>}
            {(failed || !storageKey) && <p role="alert" className="mt-2 text-sm">
              {t("inventory.paletteSaveError", "Could not save changes.")}
            </p>}
          </div>
        ) : selected && <section className="min-w-0 rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3 sm:p-4">
          <ShadeSummary shade={selected} printed={printed} name={name(selected)} weight={weight(selected.grams)} />
          {similar.length > 0 && <>
            <h4 className="mb-2 mt-5 text-sm font-semibold">{t("inventory.closestShades", "Closest shades")}</h4>
            <div className="grid grid-cols-4 gap-2">{similar.map(shade => swatch(shade, true))}</div>
          </>}
          <h4 className="mb-2 mt-5 text-sm font-semibold">{t("inventory.rolls", "Rolls")} · {selected.rolls.length}</h4>
          <div className="grid max-h-[30dvh] gap-2 overflow-auto p-1">
            {selected.rolls.map(roll => (
              <button key={roll.id} type="button" onClick={() => onOpen(roll.id)}
                className="app-control-focus app-soft-control flex min-w-0 items-center gap-2 rounded-xl border p-3 text-left text-xs">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <strong className="block">{formatFilamentDisplayTitle(roll.material, roll.filamentName, roll.colorName)}</strong>
                  {[roll.vendor, roll.location, formatSpoolReference(roll.id), roll.ownershipType === "BORROWED_IN" && t("inventory.borrowedIn", "Borrowed in")].filter(Boolean).join(" · ")}
                </span>
                <span className="font-semibold">{weight(roll.remainingGrams)}</span><ArrowRight size={14} aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>}
      </div>}
    </AppModal>
  );
}
