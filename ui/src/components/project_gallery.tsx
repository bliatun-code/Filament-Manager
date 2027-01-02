import { AlbumUsage, ProjectAlbum } from "./project_album";
import { ProjectTags, TagFilter } from "./project_tags";
import { tagKey, uniqueTags } from "../lib/project_tags";
import { nameSearch } from "../lib/name_search";
import { projectTitle } from "../lib/project_name";
import type { Album, Albums } from "../lib/project_photos";
import { BookOpen, ArrowUpRight, Images, Layers, Maximize2, Search } from "lucide-react";
import { createPortal } from "react-dom";
import { useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import { galleryMonths, type GalleryCard, type GalleryRun } from "../lib/project_gallery";
import { AppModal } from "./app_modal";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { ModalHeader } from "./modal_chrome";

const control = "app-control-focus app-soft-control inline-flex min-h-10 min-w-0 items-center gap-2 rounded-xl border px-3 text-sm font-semibold";
type Open = (item: GalleryRun, trigger: HTMLButtonElement) => void;

function GalleryTile({ scrapbook, card, open, featured, album }: { scrapbook: boolean; album?: Album; card: GalleryCard; open: Open; featured: boolean }) {
  const { t, locale } = useI18n();
  const { project } = card;
  const [selected, setSelected] = useState<number>();
  const cover = t("inventory.modelCover", "Cover");
  const plate = t("printers.jobPlate", "Build plate");
  const personal = album?.images.map((image, i) => ({
    index: -1 - i, image, label: t("inventory.projectPhotos", "Project photos") + " " + (i + 1),
  })) ?? [];
  const photos = [
    ...(project.cover ? [{ index: 0, image: project.cover, label: cover }] : []),
    ...project.plates.filter(p => card.plates.has(p.index)).map(p => ({
      index: p.index, image: p.image, label: plate + " " + p.index + " · " + card.plates.get(p.index) + "×",
    })),
    ...personal,
  ];
  const main = (album?.cover != null && personal[album.cover]) ||
    (scrapbook && !project.cover && personal[0]) || photos.find(p => p.image);
  const photo = photos.find(p => p.index === selected);
  const title = projectTitle(project.filename, card.displayName);
  const label = t("inventory.openProject", "Open project");
  const runs = [...card.runs.values()].sort((a, b) => b.round - a.round);
  const date = new Date(card.at).toLocaleDateString(locale, { day: "numeric", month: "short" });
  const close = () => setSelected(undefined);
  const links = <div className="flex flex-wrap gap-2">
    {runs.map(run => <button key={run.round} type="button" className={control + " grow justify-between"}
      data-project-link={card.key + ":" + run.round} onClick={e => open(run, e.currentTarget)}>
      {runs.length === 1 && !run.past ? label : t("inventory.productionRun", "Production run") + " " + (run.round + 1)}
      <ArrowUpRight size={16} aria-hidden="true" />
    </button>)}
  </div>;
  return <article data-testid="gallery-card" className={"surface-card min-w-0 overflow-hidden rounded-2xl !p-0 " +
    (featured ? "grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:items-center" : "flex flex-col")}>
    <button type="button" aria-haspopup="dialog" aria-label={(main && main.index < 0 ? main.label : t("inventory.threePreview", "Preview 3MF")) + " · " + title + " · " + date}
      className={"app-control-focus group relative grid aspect-[4/3] w-full place-items-center overflow-hidden focus-visible:-outline-offset-4 " +
        (main?.image ? "bg-gradient-to-br from-slate-100 to-slate-300" : "project-art-empty")}
      onClick={() => setSelected(main?.index ?? photos[0]?.index)}>
      {main?.image ? <img alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-contain motion-safe:transition-transform motion-safe:group-hover:scale-105"
        src={"data:image/png;base64," + main.image} /> : <Layers className="text-slate-500" size={46} />}
      <span className="absolute top-3 left-3 rounded-lg bg-slate-950/80 px-2 py-1 text-xs font-semibold text-white">{date}</span>
      <Maximize2 aria-hidden="true" className="absolute right-3 bottom-3 rounded-full bg-slate-950/75 p-2 text-white" size={34} />
    </button>
    <div className="flex min-w-0 grow flex-col gap-3 p-4">
      <h4 className={featured ? "text-xl font-semibold" : "font-semibold"} title={project.filename}>{title}</h4>
      <ProjectTags tags={card.tags} />
      {scrapbook && <AlbumUsage prints={card.prints} />}
      {scrapbook && personal.length > 0 && <div className="flex flex-wrap gap-2">
        {photos.filter(p => p.image && p.index <= 0 && p.index !== main?.index).map(p =>
          <button key={p.index} type="button" aria-haspopup="dialog" onClick={() => setSelected(p.index)}
            className="app-control-focus rounded-xl border border-[var(--app-theme-subtle-border)] bg-slate-200 p-1">
            <img className="h-20 w-24 rounded-lg object-contain" loading="lazy" alt={p.label}
              src={"data:image/png;base64," + p.image} />
          </button>)}
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>{t("inventory.projectCompleted", "Completed")} · {card.count}</span>
        <span className="flex flex-wrap gap-1">{[...card.colors].slice(0, 10).map(color =>
          <InventorySwatchChip key={color} title={color} swatchColor={color} className="size-4 rounded-full" />)}</span>
      </div>
      <div className="mt-auto flex flex-wrap gap-1.5">
        {photos.filter(p => p.index > 0).map(p => <button key={p.index} type="button" aria-haspopup="dialog"
          className="app-control-focus flex min-h-10 flex-col items-center justify-center gap-1 rounded-lg border border-[var(--app-theme-subtle-border)] p-1.5 text-xs hover:bg-sky-500/10"
          aria-label={p.label + " · " + p.index + " · " + card.plates.get(p.index) + "×"} onClick={() => setSelected(p.index)}>
          {featured && p.image && <img alt="" loading="lazy" className="size-16 rounded-md bg-slate-200 object-contain"
            src={"data:image/png;base64," + p.image} />}
          <span className="flex items-center gap-1.5"><Layers size={14} aria-hidden="true" />{p.index} · {card.plates.get(p.index)}×</span>
        </button>)}
      </div>
      {links}
    </div>
    {photo && createPortal(<AppModal closeOnBackdrop onBackdropClose={close}
      panelClassName="app-modal-panel max-h-[calc(100dvh-3rem)] w-full max-w-3xl overflow-y-auto overscroll-contain rounded-2xl border [overflow-wrap:anywhere]">
      <ModalHeader title={title} subtitle={project.filename} closeLabel={t("common.close", "Close")} onClose={close} />
      <div className="space-y-3 p-4">
        <div className="grid h-[min(50dvh,68vw,510px)] place-items-center rounded-xl bg-slate-200">
          {photo.image ? <img className="h-[min(50dvh,68vw,510px)] w-full object-contain" alt={photo.label}
            src={"data:image/png;base64," + photo.image} /> : <Layers size={48} className="text-slate-500" />}
        </div>
        <div className="flex flex-wrap gap-2">{photos.map(p =>
          <button key={p.index} className={control + " aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]"}
            type="button" aria-pressed={photo.index === p.index} onClick={() => setSelected(p.index)}>{p.label}</button>)}</div>
        {links}
      </div>
    </AppModal>, document.body)}
  </article>;
}

const cardName = (card: ReturnType<typeof galleryMonths>[number]["cards"][number]) =>
  card.project.filename + " " + (card.displayName ?? "");

export default function ProjectGallery({ albumCard, setAlbumCard, tag, setTag, albums, runs, open, year, setYear, query, setQuery }: {
  albumCard: string | null; setAlbumCard: (key: string | null) => void;
  tag: string; setTag: (tag: string) => void;
  albums?: Albums; runs: GalleryRun[]; open: Open; year: string; setYear: (value: string) => void;
  query: string; setQuery: (value: string) => void;
}) {
  const { t, locale } = useI18n();
  const months = useMemo(() => galleryMonths(runs), [runs]);
  const years = [...new Set(months.map(m => String(m.year)))];
  const current = years.includes(year) ? year : "";
  const options = uniqueTags(months.flatMap(m => m.cards.flatMap(c => c.tags ?? []))).sort((a, b) => a.localeCompare(b, locale));
  const activeTag = options.some(label => tagKey(label) === tag) ? tag : "";
  const found = nameSearch(query, months.flatMap(m => m.cards.map(cardName)));
  const filtered = months.filter(m => !current || String(m.year) === current).map(m => ({
    ...m, cards: m.cards.filter(c => (!activeTag || c.tags?.some(label => tagKey(label) === activeTag)) &&
      found(cardName(c))),
  })).filter(m => m.cards.length);
  const selected = albumCard === null ? undefined :
    filtered.flatMap(m => m.cards).find(card => card.key === albumCard) ?? filtered[0]?.cards[0];
  const visible = selected ? filtered.filter(m => m.cards.includes(selected)) : filtered;
  const format = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
  const search = t("inventory.projectName", "Project name");
  const all = t("inventory.galleryYears", "All years");
  return <section data-testid="project-gallery" className="space-y-6">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="sr-only">{t("inventory.projectGallery", "Project gallery")}</h2>
      <button type="button" className={control + " aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]"}
        aria-pressed={albumCard !== null} onClick={() => setAlbumCard(albumCard === null ? filtered[0]?.cards[0].key ?? "" : null)}>
        <BookOpen size={16} aria-hidden="true" />{t("inventory.projectAlbum", "Project album")}
      </button>
      <select className={control} value={current} aria-label={all} onChange={e => setYear(e.target.value)}>
        <option value="">{all}</option>{years.map(y => <option key={y}>{y}</option>)}
      </select>
      <label className={control + " max-w-full"}>
        <Search size={16} aria-hidden="true" /><input className="app-control-focus min-w-0 bg-transparent" type="search" aria-label={search}
          placeholder={search} value={query} onChange={e => setQuery(e.target.value)} />
      </label>
    </div>
    <TagFilter options={options} active={activeTag} select={setTag} />
    {!filtered.length && <div className="surface-card grid min-h-56 place-content-center justify-items-center gap-3 rounded-2xl p-5 text-center">
      <Images size={38} className="text-sky-600 dark:text-sky-300" />
      <p>{months.length ? t("statistics.noFilamentFilterMatch", "No rows match current filters.") :
        t("inventory.galleryEmpty", "Projects with accepted prints appear here.")}</p>
    </div>}
    {selected && <ProjectAlbum months={filtered} albums={albums} selected={selected} select={setAlbumCard} />}
    {visible.map(({ month, cards }) => <section key={month} className="space-y-3">
      <h3 aria-live="polite" className="flex items-center gap-3 text-lg font-semibold">
        {format.format(month)}<span className="rounded-full bg-teal-500/10 px-2 py-1 text-xs">{cards.length}</span>
        <span aria-hidden="true" className="h-px grow bg-[var(--app-theme-subtle-border)]" />
      </h3>
      {selected && <GalleryTile key={selected.key} scrapbook featured album={albums?.get(selected.project.digest!)}
        card={selected} open={open} />}
      <div className={!selected && cards.length === 1 ? "max-w-4xl" : "grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"}>
        {cards.filter(card => card !== selected).map(card => <GalleryTile scrapbook={!!selected} album={albums?.get(card.project.digest ?? "")} key={card.key} card={card} open={open} featured={cards.length === 1} />)}
      </div>
    </section>)}
  </section>;
}
