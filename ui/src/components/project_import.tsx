import { CheckCircle2, FilePlus2, Layers } from "lucide-react";
import { useRef, useState } from "react";
import { repository } from "../lib/project_repository";
import { autoCopy } from "../lib/project_library";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams } from "../lib/number_display";
import { alternativePlate, attachEstimates, replaceModel, withEstimates } from "../lib/inventory_plate_revision";
import { inspectProject, type SelectedProject } from "../lib/tauri_project_client";

async function attachSlice(scope: string, base: SelectedProject, source: SelectedProject, file: File) {
  const db = await repository(scope);
  let merged: SelectedProject | null = null;
  await db.updatePreferences(scope, storage => { merged = attachEstimates(scope, base, source, storage); }, file);
  return merged as SelectedProject | null;
}

export function ProjectImport({ scope, project, onOpen, onClear, onAdopt, library = false, hostVerification = false, control }: {
  scope: string | null; project: SelectedProject | null; onOpen: (project: SelectedProject, original?: File) => void | Promise<void>;
  onAdopt?: (project: SelectedProject, original?: File) => Promise<void>;
  onClear?: () => void; library?: boolean; hostVerification?: boolean; control: string;
}) {
  const { t, locale } = useI18n();
  const picker = useRef<HTMLInputElement>(null);
  const attaching = useRef(false);
  const updating = useRef(false);
  const [keep, setKeep] = useState(() => !!(library && scope && autoCopy(scope)));
  const [model, setModel] = useState<{ source: SelectedProject; file: File }>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<SelectedProject>();
  const pendingFile = useRef<File | undefined>(undefined);
  const [error, setError] = useState<string>();
  const loading = t("common.loading", "Loading...");
  const add = t("inventory.addEstimates", "Add G-code estimates");
  const eligible = project && scope && project.plates.some(p => p.exportKey &&
    (p.grams == null || (project.enriched && p.materials.length > 1 && p.materials.some(m => m.grams == null))));
  const linked = project && (project.enriched || project.slicedDigest || (!project.historyRun && /\.gcode\.3mf$/i.test(project.filename)));
  const update = t("inventory.updateModel", "Update 3MF");
  const uploadHint = hostVerification ? t("printers.jobFile", "G-code file") + " · " +
    t("printers.usageUpload", "Saving sends the file to the paired host for verification.") : undefined;
  const original = t("inventory.keepModel", "Save a copy of the 3MF in the project library");
  const incompatible = t("inventory.modelMismatch", "Choose a compatible 3MF. For changes to printed parts, import a new project.");
  const changedCount = pending && project && pending.plates[0].parts !== project.plates[0].parts;
  return <>
    <input hidden type="file" ref={picker} accept=".3mf" disabled={busy}
      onChange={async event => {
        const file = event.target.files?.[0];
        if (!file) return;
        event.target.value = "";
        const replace = updating.current;
        updating.current = false;
        const base = attaching.current || replace ? project : null;
        setModel(undefined);
        attaching.current = false;
        if (!base) onClear?.();
        setPending(undefined);
        setError(undefined);
        setBusy(true);
        try {
          const document = await inspectProject(file, base);
          try {
            if (replace && base && scope) {
              if (!replaceModel(scope, base, document)) return setError(incompatible);
              setKeep(autoCopy(scope));
              setModel({ source: document, file });
              return;
            }
            const merged = !base ? withEstimates(scope, document)
              : library && scope ? await attachSlice(scope, base, document, file) : attachEstimates(scope, base, document);
            if (!merged && base && onAdopt && file.name.toLowerCase().endsWith(".gcode.3mf") &&
                base.plates.length === 1 && document.plates.length === 1 &&
                base.plates[0].parts && document.plates[0].parts && document.plates[0].image &&
                (base.plates[0].parts !== document.plates[0].parts || alternativePlate(scope, base, document))) {
              pendingFile.current = file;
              setPending(document);
              return;
            }
            if (!merged) return setError(t("inventory.exportMismatch", "Choose a matching .gcode.3mf export with all plates sliced."));
            await onOpen(merged, !base && library && scope && (autoCopy(scope) || /\.gcode\.3mf$/i.test(file.name)) ? file : undefined);
          } catch (error) {
            setError(error instanceof Error && error.message === "PROJECT_IN_TRASH"
              ? t("inventory.inTrash", "This project is in Trash. Restore it before importing it again.")
              : t("inventory.paletteSaveError", "Could not save changes."));
          }
        } catch {
          setError(t("inventory.threeError", "Could not read this Bambu Studio project (max 64 MB)."));
        } finally {
          setBusy(false);
        }
      }} />
    {(!library || !project) && <button type="button" title={uploadHint} aria-description={uploadHint} className={control} disabled={busy} onClick={() => { updating.current = false; attaching.current = false; picker.current?.click(); }}>
      {library ? <FilePlus2 size={17} aria-hidden="true" /> : <Layers size={16} aria-hidden="true" />}
      {busy ? loading : library ? t("inventory.importModel", "Import 3MF") : t("inventory.threePreview", "Preview 3MF")}
    </button>}
    {library && project && <button type="button" data-testid="update-model" className={control} disabled={busy || !onAdopt}
      onClick={() => { attaching.current = false; updating.current = true; picker.current?.click(); }}>
      {project.historyRun && !project.modelDigest || /\.gcode\.3mf$/i.test(project.filename)
        ? t("inventory.importModel", "Import 3MF") : <><CheckCircle2 size={16} className="text-emerald-500" />{update}</>}
    </button>}
    {(library ? project : eligible) && <button type="button" title={uploadHint} aria-description={uploadHint} data-testid="add-estimates" className={control} disabled={busy || (library && !onAdopt)}
      onClick={() => { updating.current = false; attaching.current = true; picker.current?.click(); }}>
      {busy ? loading : linked ? <><CheckCircle2 size={16} className="text-emerald-500" />{t("inventory.updateCode", "Update G-code")}</> : add}
    </button>}
    {model && project && scope && onAdopt && <aside className="surface-card flex min-w-0 basis-full flex-wrap items-center gap-3 rounded-xl p-3">
      {model.source.plates[0].image && <img className="h-24 w-32 rounded-lg bg-slate-200 object-contain" alt=""
        src={"data:image/png;base64," + model.source.plates[0].image} />}
      <div className="min-w-0 flex-1 basis-60">
        <strong>{model.source.filename}</strong>
        <p>{project.printer} → {model.source.printer}</p>
        <p>{t("inventory.exportPartCount", "Parts on plate")} · {project.plates.map(p => p.parts ?? "–").join(", ")} → {model.source.plates.map(p => p.parts ?? "–").join(", ")}</p>
        {linked && !replaceModel(scope, project, model.source)?.enriched && <p>{add}</p>}
      </div>
      <label className="inline-flex min-h-10 items-center gap-2 text-xs">
        <input type="checkbox" disabled={busy} checked={keep} onChange={e => setKeep(e.target.checked)} />{original}
      </label>
      <button type="button" className={control} disabled={busy} onClick={() => setModel(undefined)}>{t("common.cancel", "Cancel")}</button>
      <button type="button" className={control + " app-primary-action"} data-testid="confirm-model" disabled={busy} onClick={async () => {
        const next = replaceModel(scope, project, model.source);
        if (!next) return setError(incompatible);
        setBusy(true);
        try {
          await onAdopt(next, keep ? model.file : undefined);
          setModel(undefined);
          setError(undefined);
        } catch { setError(t("inventory.paletteSaveError", "Could not save changes.")); }
        finally { setBusy(false); }
      }}>{t("inventory.updateProject", "Update project")}</button>
    </aside>}
    {pending && project && onAdopt && <aside className="flex basis-full flex-wrap items-center gap-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3">
      <img src={"data:image/png;base64," + pending.plates[0].image} alt="" className="h-24 w-32 rounded-lg bg-slate-200 object-contain" />
      <div className="min-w-0 flex-1 basis-64 space-y-1">
        <strong role="alert">{t("inventory.exportPlateChanged", "The exported plate differs from the project.")}</strong>
        <p>{pending.filename}</p>
        <p>{project.printer} → {pending.printer}</p>
        <p>{t("inventory.exportPartCount", "Parts on plate")} · {project.plates[0].parts} → {pending.plates[0].parts}
          {pending.plates[0].grams != null && <> · {formatDisplayGrams(pending.plates[0].grams, locale, { maximumFractionDigits: 2 })}</>}</p>
        {changedCount && <p>{t("inventory.exportMismatch", "Choose a matching .gcode.3mf export with all plates sliced.")}</p>}
      </div>
      <button type="button" className={control} disabled={busy} onClick={() => setPending(undefined)}>{t("common.cancel", "Cancel")}</button>
      {!changedCount && <button type="button" className={control} disabled={busy} onClick={async () => {
        const next = alternativePlate(scope, project, pending);
        if (!next) return setError(t("inventory.exportMismatch", "Choose a matching .gcode.3mf export with all plates sliced."));
        setBusy(true);
        try {
          await onAdopt(next, pendingFile.current);
          setPending(undefined);
          setError(undefined);
        } catch {
          setError(t("inventory.paletteSaveError", "Could not save changes."));
        } finally { setBusy(false); }
      }}>{t("inventory.useExportPlate", "Use exported plate")}</button>}
    </aside>}
    {error && <p className="basis-full text-sm" role="alert">{error}</p>}
  </>;
}
