import { Box, Download, FilePlus2, FolderOpen, Layers, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { changedColors, originalColors, variantFilename, type Colors } from "../lib/color_studio";
import { studioProjectPreviews } from "../lib/color_studio_preview";
import { decodeStudioMesh, type Geometry } from "../lib/color_studio_render_math";
import { useI18n } from "../lib/i18n";
import { previewEstimates, samePreviewMaterials } from "../lib/inventory_plate_revision";
import type { InventorySpool } from "../lib/inventory_list_model";
import { downloadProjectModel, inspectProject, studioCopy, studioMesh, type SelectedProject } from "../lib/tauri_project_client";
import { AppModal } from "./app_modal";
import { StudioWorkspace } from "./color_studio_workspace";
import "./color_studio.css";

type Source = { file: File; project: SelectedProject };
export type StudioProps = {
  scope: string | null;
  client?: boolean;
  rolls: InventorySpool[];
  reservations?: ReadonlyMap<string, number>;
  palette?: string[];
  initial?: Source;
  onClose: () => void;
  onPlan?: (project: SelectedProject, file: File) => Promise<void>;
  onAms?: (selection: import("../lib/color_studio").StudioAms) => void;
};

export type StudioModel = Source & { base: Colors; geometry: Geometry; plate: number; preview: SelectedProject; colors: Colors };

export function ColorStudio(props: StudioProps) {
  const { t } = useI18n();
  const [model, setModel] = useState<StudioModel>();
  const [busy, setBusy] = useState(!!props.initial);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const slice = useRef<HTMLInputElement>(null);
  const [initial] = useState(props.initial);
  const [palette] = useState(props.palette);
  const title = t("studio.title", "Color Studio");
  const open = t("studio.open", "Open 3MF");
  const plate = t("printers.jobPlate", "Build plate");
  const unsupported = t("studio.unsliced", "Open an editable 3MF saved in Bambu Studio. A G-code export alone cannot be recolored.");
  const invalid = t("inventory.threeError", "Could not read this Bambu Studio project (max 64 MB).");
  const mismatch = t("inventory.exportMismatch", "Choose a matching .gcode.3mf export with all plates sliced.");
  const loading = t("common.loading", "Loading...");
  const copyLabel = t("inventory.keepModel", "Save a copy of the 3MF in the project library");
  const unconfirmed = t("inventory.projectSyncUnconfirmed", "Project changes are unconfirmed. Refresh the library and check before editing again.");

  // Strict Mode may replay the initial effect. Do not decompress a large model twice.
  useEffect(() => {
    if (!initial) return;
    let current = true;
    void Promise.resolve().then(async () => {
      if (!current) return;
      try {
        const next = await openModel(initial.file, palette, initial.project);
        if (current) setModel(next);
      } catch { if (current) setError(unsupported); }
      finally { if (current) setBusy(false); }
    });
    return () => { current = false; };
  }, [initial, palette, unsupported]);

  async function run(task: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try { await task(); }
    catch (e) {
      if (e instanceof Error && e.message === "PROJECT_UNCONFIRMED") setUncertain(true);
      else if (e instanceof Error && e.message === "PROJECT_IN_TRASH") setError(t("inventory.inTrash", "This project is in Trash. Restore it before importing it again."));
      else setError(failure);
    } finally { setBusy(false); }
  }

  function save(plan: boolean) {
    if (!model) return;
    void run(async () => {
      const { project, file } = await selectedVariant(model);
      if (plan && props.onPlan) {
        await props.onPlan(await studioProjectPreviews(project, file, model), file);
        setNotice(t("inventory.savedModel", "Saved in Projects"));
      } else {
        setNotice(await downloadProjectModel(file.name, await file.arrayBuffer()));
      }
    }, t("studio.copyError", "Could not save this color variant. Use an unsliced Bambu Studio model."));
  }

  function choosePlate(index: number) {
    if (!model || index === model.plate) return;
    void run(async () => {
      const geometry = decodeStudioMesh(await studioMesh(model.file, index));
      setModel({ ...model, geometry, plate: index });
    }, unsupported);
  }

  return <AppModal ariaLabel={title} zIndex={80} onBackdropClose={busy ? undefined : props.onClose}
    panelClassName="app-modal-panel color-studio rounded-2xl border" >
    <input type="file" hidden accept=".3mf" ref={picker} data-testid="studio-file" onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file) void run(async () => setModel(await openModel(file, palette)), file.size > 64 * 1024 * 1024 ? invalid : unsupported);
    }} />
    <input type="file" hidden accept=".gcode.3mf,.3mf" ref={slice} data-testid="studio-slice" onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (model && file) void run(async () => {
        const source = await inspectProject(file, model.project);
        let preview = previewEstimates(model.project, source);
        if (!preview && Object.keys(changedColors(model.base, model.colors)).length) {
          preview = previewEstimates((await selectedVariant(model)).project, source);
        }
        if (!preview) throw new Error("Mismatched G-code");
        setModel({ ...model, preview });
      }, mismatch);
    }} />
    <header className="studio-top">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Box className="shrink-0 text-[var(--app-theme-accent)]" aria-hidden="true" size={25} />
        <div className="min-w-0"><h2 className="text-lg font-semibold">{title}</h2>
          {model && <p className="truncate text-xs" title={model.file.name}>{model.file.name}</p>}
        </div>
      </div>
      {model && <div className="studio-tools">
        <select aria-label={plate} className="studio-button app-soft-control" disabled={busy}
          value={model.plate} onChange={e => choosePlate(Number(e.target.value))}>
          {model.project.plates.map(p => <option value={p.index} key={p.index}>{plate} {p.index}{p.name && " · " + p.name}</option>)}
        </select>
        <button type="button" disabled={busy} className="studio-button app-soft-control" onClick={() => picker.current?.click()}>
          <FolderOpen size={16} aria-hidden="true" />{open}
        </button>
      </div>}
      <button type="button" disabled={busy} className="studio-button app-soft-control" onClick={props.onClose} aria-label={t("common.close", "Close")}><X size={18} /></button>
    </header>
    {!model ? <div className="studio-empty">
      <div className="grid max-w-lg justify-items-center gap-4 px-5 text-center">
        <div className="studio-sample" aria-hidden="true">
          {(palette?.length ? palette : ["#265793", "#f46143", "#f1e7cb", "#efb532"]).map(color =>
            <span key={color} style={{ backgroundColor: color }} />)}
        </div>
        <button type="button" className="studio-button app-primary-action" disabled={busy} onClick={() => picker.current?.click()}>
          <FolderOpen size={19} aria-hidden="true" />{open}
        </button>
        {error !== unsupported && <p className="text-sm">{unsupported}</p>}
      </div>
    </div> :
    <StudioWorkspace key={model.project.digest} {...props} model={model} busy={busy}
      onChange={colors => { setModel({ ...model, colors }); setNotice(""); setError(""); }}
      onSlice={() => slice.current?.click()} onError={setError}>
      {ams => <>
        {props.onAms && <button type="button" disabled={busy || !ams} className="studio-button app-soft-control"
          onClick={() => ams && props.onAms?.(ams)}>
          <Layers size={16} aria-hidden="true" />{t("inventory.amsStudio", "AMS Studio")}
        </button>}
        <button type="button" disabled={busy} className="studio-button app-soft-control" onClick={() => save(false)}>
          <Download size={16} aria-hidden="true" />{t("studio.save", "Save 3MF to Downloads")}
        </button>
        {props.onPlan && <button type="button" data-testid="studio-plan" disabled={busy || uncertain} title={copyLabel}
          className="studio-button app-primary-action" onClick={() => save(true)}>
          <FilePlus2 size={16} aria-hidden="true" />{t("studio.plan", "Plan project")}
        </button>}
      </>}
    </StudioWorkspace>}
    {(busy || error || notice || uncertain) && <div className="studio-status text-sm">
      {busy && <p role="status">{loading}</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {uncertain && <p role="alert">{unconfirmed}</p>}
    </div>}
  </AppModal>;
}

async function selectedVariant(model: StudioModel): Promise<Source> {
  const changes = changedColors(model.base, model.colors);
  if (!Object.keys(changes).length) return { project: model.project, file: model.file };
  const archive = await studioCopy(model.file, changes);
  const fresh = await inspectProject(archive);
  const applied = originalColors(fresh);
  if (!fresh.digest || Object.entries(changes).some(([id, hex]) => applied[Number(id)] !== hex)) throw new Error("Color mismatch");
  const filename = variantFilename(model.file.name, fresh.digest);
  return { project: { ...fresh, filename }, file: new File([archive], filename) };
}

async function openModel(file: File, palette?: string[], saved?: SelectedProject): Promise<StudioModel> {
  if (/\.gcode\.3mf$/i.test(file.name)) throw new Error("Toolpath");
  const project = await inspectProject(file);
  const plate = project.plates.find(p => p.materials.length && p.parts !== 0);
  if (!project.digest || !plate || project.plates.some(p => p.grams != null || p.seconds != null)) throw new Error("Missing editable model");
  const geometry = decodeStudioMesh(await studioMesh(file, plate.index));
  const base = originalColors(project);
  const colors = { ...base };
  plate.materials.forEach(({ id }, i) => {
    const hex = palette?.[i];
    if (base[id] && hex && /^#[0-9a-f]{6}$/i.test(hex)) colors[id] = hex.toUpperCase();
  });
  const preview = saved && (saved.modelDigest ?? saved.digest) === project.digest && samePreviewMaterials(project, saved)
    ? saved : project;
  return { file, project, preview, plate: plate.index, geometry, base, colors };
}
