import { PosterTemplates } from "./statistics_poster_templates";
import { projectPrints } from "../lib/project_analysis";
import { selectedPoster } from "../lib/poster_selection";
import { reportFormats } from "../lib/use_report_formats";
import { Check, Download, ExternalLink, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppModal } from "../components/app_modal";
import { ModalHeader } from "../components/modal_chrome";
import { useI18n } from "../lib/i18n";
import { exportLabelPng } from "../lib/tauri_inventory_client";
import { openExportedLabelFile } from "../lib/tauri_label_file_client";
import { albumsFor } from "../lib/project_photos";
import { PosterProjects } from "./statistics_poster_projects";
import { initialPoster, posterThemes, renderYearPoster, type PosterData, type PosterOptions } from "../lib/year_poster";

export default function YearPoster({ data, close }: { data: PosterData; close: () => void }) {
  const { t, locale } = useI18n();
  const history = useRef<ReturnType<typeof projectPrints> | null>(null);
  const [options, setOptions] = useState<PosterOptions>(() => initialPoster(data.tiles));
  const [loadingAlbums, setLoadingAlbums] = useState(false);
  const [restore, setRestore] = useState(0);
  const [preview, setPreview] = useState<string | null>();
  const [pending, setPending] = useState(true);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const title = t("inventory.yearPoster", "Year poster");
  const empty = options.subset && !options.selected.length;
  const selectedLabel = t("inventory.posterSelected", "Selected projects");
  const headline = options.headline.trim() || (options.subset ? selectedLabel : data.title);
  useEffect(() => {
    if (empty) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      async function render() {
        if (!options.subset) return renderYearPoster(data, options, signal);
        history.current ??= projectPrints(data.scope);
        const prints = await history.current;
        signal.throwIfAborted();
        const subset = selectedPoster(data, options.selected, prints, { t, locale }, reportFormats({ t, locale }));
        return renderYearPoster(subset, options, signal);
      }
      void render().then(url => {
        if (!signal.aborted) { setPreview(url); setPending(false); }
      }, () => { if (!signal.aborted) { history.current = null; setPreview(null); setPending(false); } });
    }, 160);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [data, options, empty, t, locale]);
  function change(update: Partial<PosterOptions>) {
    if (lock.current) return;
    setPending(true);
    if (update.subset !== undefined || update.selected?.length === 0 || preview === null || ("albums" in update && !update.albums) || update.names === false) setPreview(undefined);
    setSaved("");
    setError("");
    setOptions(current => {
      const next = { ...current, ...update };
      if (next.selected[0] !== current.selected[0] || next.albums !== current.albums) next.cover = undefined;
      return next;
    });
  }
  async function togglePhotos() {
    if (options.albums) {
      change({ albums: undefined });
      return;
    }
    setLoadingAlbums(true);
    try {
      const albums = await albumsFor(data.scope);
      change({ albums });
    } catch {
      setError(t("inventory.projectReadError", "Could not open the project library."));
    } finally {
      setLoadingAlbums(false);
    }
  }
  async function save() {
    if (!preview || pending || loadingAlbums || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (saved) await openExportedLabelFile(saved);
      else setSaved(await exportLabelPng(preview, "filament-manager-" + data.year));
    } catch {
      setError(saved ? t("errors.savedLabelFileOpenFailed", "The saved label file could not be opened. Open it from Downloads, or save it again.") :
        t("errors.exportWriteFailed", "The export could not be saved."));
      if (saved) setSaved("");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const dismiss = () => { if (!lock.current) close(); };
  return createPortal(<AppModal closeOnBackdrop onBackdropClose={dismiss}
    panelClassName="app-modal-panel max-h-[calc(100dvh-3rem)] w-full max-w-5xl overflow-y-auto overscroll-contain rounded-2xl border [overflow-wrap:anywhere]">
    <ModalHeader title={title + " · " + data.year} subtitle="A4 · 2480 × 3508 px · 300 dpi"
      closeLabel={t("common.close", "Close")} onClose={dismiss} />
    <div className="grid items-start gap-5 p-4 text-sm md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:p-6">
      <div className="grid min-w-0 place-items-center md:sticky md:top-5">
        {empty ? <p role="status" className="p-4">{t("inventory.posterSelected", "Selected projects")} · 0/5</p> : preview ? <img data-testid={pending ? undefined : "poster-preview"} aria-busy={pending} src={preview} alt={headline + " · " + data.year}
          className="max-h-[42dvh] md:max-h-[min(72dvh,740px)] max-w-full rounded-md object-contain shadow-lg aria-busy:opacity-60" /> :
          <div className="grid h-48 place-items-center" role={preview === null ? "alert" : "status"}>
            {preview === null ? t("inventory.posterError", "Could not create the poster.") : t("common.loading", "Loading...")}
          </div>}
      </div>
      <div className="min-w-0 space-y-3">
        <fieldset disabled={busy || loadingAlbums} className="min-w-0 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold">{t("settings.appearance", "Appearance")}</span>
            <button type="button" className="app-control-focus inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs hover:bg-slate-500/10"
              onClick={() => { change({ ...initialPoster(data.tiles), albums: undefined, cover: undefined }); setRestore(n => n + 1); }}>
              <RotateCcw size={14} aria-hidden="true" />{t("common.restore", "Restore")}
            </button>
          </div>
          <PosterTemplates key={restore} data={data} options={options}
            apply={value => change({ ...value, albums: undefined, cover: undefined })} />
          <label className="block text-xs font-semibold">{t("inventory.posterHeadline", "Headline")}
            <input type="text" maxLength={56} className="app-control-focus app-soft-control mt-1 block min-h-10 w-full rounded-lg border px-3 text-sm"
              placeholder={options.subset ? selectedLabel : data.title} value={options.headline} onChange={e => change({ headline: e.target.value })} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {[false, true].map(light => <button key={String(light)} type="button" aria-pressed={options.light === light}
              onClick={() => change({ light })}
              className="app-control-focus app-soft-control min-h-10 rounded-xl border px-2 font-semibold aria-pressed:ring-2 aria-pressed:ring-teal-500">
              {light ? t("settings.light", "Light") : t("settings.dark", "Dark")}
            </button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-xs font-semibold max-sm:w-full">{t("inventory.colorPalette", "Palette")}</span>
            {posterThemes.map((theme, i) => {
              const color = options.light ? theme.print : theme.accent;
              return <button type="button" key={theme.dark} aria-pressed={options.theme === i}
                aria-label={t("inventory.colorPalette", "Palette") + " " + (i + 1) + " · " + color}
                className="app-control-focus grid size-9 place-items-center rounded-full border border-slate-400/40 aria-pressed:ring-2 aria-pressed:ring-teal-500 aria-pressed:ring-offset-1"
                style={{ background: options.light ? theme.light : theme.dark, color }}
                onClick={() => change({ theme: i })}>
                {options.theme === i ? <Check size={18} aria-hidden="true" /> : <span className="size-4 rounded-full bg-current" />}
              </button>;
            })}
          </div>
          {data.tiles.length > 0 && <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={loadingAlbums || !!options.albums}
              onChange={() => void togglePhotos()} />{t("inventory.projectPhotos", "Project photos")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={options.names}
              onChange={e => change({ names: e.target.checked })} />{t("inventory.projectName", "Project name")}</label>
          </div>}
          {(data.tiles.length > 0 || options.subset) && <div className="flex flex-wrap gap-1 rounded-xl bg-slate-400/10 p-1">
            {[false, true].map(subset => <button type="button" key={String(subset)}
              className="app-control-focus min-h-9 grow rounded-lg px-2 text-xs font-semibold aria-pressed:bg-[var(--app-theme-primary-action-background)] aria-pressed:text-[var(--app-theme-primary-action-text)]"
              aria-pressed={options.subset === subset} onClick={() => change({ subset })}>
              {subset ? selectedLabel : t("inventory.posterYear", "Full year")}
            </button>)}
          </div>}
          {data.tiles.length > 0 && <PosterProjects key={restore} data={data} options={options} change={change} />}
        </fieldset>
        {saved && <p role="status" className="text-xs">{saved}</p>}
        {error && <p role="alert">{error}</p>}
        <button type="button" disabled={busy || pending || loadingAlbums || preview === undefined} onClick={() => preview === null ? change({}) : void save()}
          className="app-control-focus app-primary-action inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-3 py-2 font-semibold disabled:opacity-60">
          {saved ? <ExternalLink size={17} aria-hidden="true" /> : <Download size={17} aria-hidden="true" />}
          {preview === null ? t("common.refresh", "Refresh") :
            saved ? (busy ? t("inventory.labelOpeningSavedFile", "Opening file...") : t("inventory.labelOpenSavedFile", "Open saved file")) :
              busy ? t("inventory.labelSaving", "Saving PNG...") : t("inventory.labelSaveDownloads", "Save PNG to Downloads")}
        </button>
      </div>
    </div>
  </AppModal>, document.body);
}
