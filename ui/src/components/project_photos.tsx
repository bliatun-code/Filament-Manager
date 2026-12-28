import { ContentState } from "./feedback_content";
import { Crop, Images, Smartphone, Upload } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { photoPng } from "../../../src-tauri/companion_browser/project_photo.js";
import { useI18n } from "../lib/i18n";
import type { LibrarySyncPageState } from "../lib/library_sync_state";
import type { PhotoCrop } from "../lib/project_photo_crop";
import { cropPhoto, removePhoto, saveAlbum, type Album } from "../lib/project_photos";
import { takeProjectPhoto } from "../lib/tauri_project_client";

const PhotoEditor = lazy(() => import("./project_photo_crop"));
const control = "app-control-focus app-soft-control inline-flex min-h-10 min-w-0 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold disabled:opacity-50";

export function ProjectPhotos({ source, album, onSave }: {
  source: LibrarySyncPageState; album: Album; onSave: (album: Album) => void;
}) {
  const { t } = useI18n();
  const file = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [preview, setPreview] = useState("");
  const [editing, setEditing] = useState<number | "preview">();
  const [draft, setDraft] = useState<PhotoCrop>();
  const crop = editing === "preview" ? draft : editing === undefined ? undefined : album.crops?.[editing];
  const cropLabel = t("inventory.cropPhoto", "Crop photo");
  function cropButton(index: number | "preview") {
    return <button type="button" className={control} aria-haspopup="dialog"
      onClick={() => { setEditing(index); setError(""); }}>
      <Crop size={16} aria-hidden="true" />{cropLabel}
    </button>;
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<number>();
  const normalized = code.replace(/\s/g, "").toUpperCase();
  const title = t("inventory.projectPhotos", "Project photos");
  const cover = t("inventory.modelCover", "Cover");
  const useCover = t("inventory.usePhoto", "Use as cover");
  const cancel = t("common.cancel", "Cancel");
  const remove = t("common.remove", "Remove");
  const fromPhone = t("inventory.photoCode", "Companion code");
  const base_url = source.clientReadOnly ? source.clientHostBaseUrl : null;
  const expected_library_id = source.clientLibraryId;
  const target_generation = source.clientTargetGeneration;
  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setRemoving(undefined);
    setError("");
    try { await action(); } catch { setError(failure); } finally { setBusy(false); }
  }
  function save(next: Album) {
    void run(async () => {
      onSave(await saveAlbum(next));
      setPreview("");
      setDraft(undefined);
    }, t("inventory.paletteSaveError", "Could not save changes."));
  }
  function add(asCover: boolean) {
    save({ ...album, images: [...album.images, preview], cover: asCover ? album.images.length : album.cover });
  }
  return <details className="surface-card rounded-2xl" data-testid="project-photos">
    <summary className="app-control-focus cursor-pointer font-semibold">
      <Images size={18} className="mx-2 inline" aria-hidden="true" />{title} · {album.images.length}
    </summary>
    <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3" aria-busy={busy}>
      {preview ? <div className="space-y-2">
        <img className="max-h-[40dvh] w-full rounded-xl object-contain" src={"data:image/png;base64," + preview} alt={title} />
        <div className="flex flex-wrap gap-2">
          {cropButton("preview")}
          <button className={control} type="button" onClick={() => add(true)}>{useCover}</button>
          <button className={control} type="button" onClick={() => add(false)}>{t("common.save", "Save")}</button>
          <button className={control} type="button" onClick={() => { setPreview(""); setDraft(undefined); setError(""); }}>{cancel}</button>
        </div>
      </div> : <div className="flex flex-wrap items-end gap-3">
        <input hidden type="file" ref={file} accept="image/*" onChange={event => {
          const chosen = event.target.files?.[0];
          event.target.value = "";
          if (chosen) void run(async () => setPreview(await photoPng(chosen)),
            t("inventory.photoError", "Could not process the photo. Try a smaller JPEG or PNG."));
        }} />
        <button type="button" className={control} onClick={() => file.current?.click()}>
          <Upload size={16} />{t("inventory.choosePhoto", "Choose photo")}
        </button>
        {expected_library_id && target_generation != null && (!source.clientReadOnly || (base_url && source.clientHostWritePaired)) &&
          <form className="flex min-w-0 flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            if (!/^[A-F0-9]{10}$/.test(normalized) || busy) return;
            void run(async () => {
              setPreview(await takeProjectPhoto({ base_url, expected_library_id, target_generation }, normalized));
              setCode("");
            }, t("inventory.photoMissing", "Photo unavailable. Check the code or send the photo again."));
          }}>
            <label className="grid gap-1 text-xs">{fromPhone}
              <input className={control + " w-40 font-mono uppercase"} value={code} maxLength={16}
                autoComplete="off" spellCheck={false} onChange={e => setCode(e.target.value)} />
            </label>
            <button type="submit" className={control} disabled={!/^[A-F0-9]{10}$/.test(normalized)}>
              <Smartphone size={16} />{t("inventory.getPhoto", "Get photo")}
            </button>
          </form>}
      </div>}
      {busy && <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}
      {error && <p role="alert">{error}</p>}
      {!!album.images.length && !preview && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {album.images.map((image, i) => <article key={i} className="min-w-0 space-y-2">
          <img className="h-48 w-full rounded-xl bg-slate-500/10 object-contain" src={"data:image/png;base64," + image}
            loading="lazy" alt={title + " " + (i + 1)} />
          <div className="flex flex-wrap items-center gap-2">
            {removing === i ? <>
              <button type="button" className={control} onClick={() => save(removePhoto(album, i))}>{remove}?</button>
              <button type="button" className={control} onClick={() => setRemoving(undefined)}>{cancel}</button>
            </> : <>
              {cropButton(i)}
              {album.cover === i && <strong className="text-xs">{cover}</strong>}
              <button className={control} type="button" onClick={() => save({ ...album, cover: album.cover === i ? null : i })}>
                {album.cover === i ? t("common.restore", "Restore") + " · 3MF" : useCover}
              </button>
              <button className={control} type="button" onClick={() => setRemoving(i)}>{remove}</button>
            </>}
          </div>
        </article>)}
      </div>}
    </fieldset>
    {editing !== undefined && <Suspense fallback={<ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}>
      <PhotoEditor source={crop?.source ?? (editing === "preview" ? preview : album.images[editing])}
        initial={crop?.frame} preview={editing === "preview"} close={() => setEditing(undefined)}
        apply={async (png, next) => {
          if (editing === "preview") {
            // Before first upload only send the chosen pixels to the library.
            setPreview(png);
            setDraft(next);
          } else {
            onSave(await saveAlbum(cropPhoto(album, editing, png, next)));
          }
        }} />
    </Suspense>}
  </details>;
}
