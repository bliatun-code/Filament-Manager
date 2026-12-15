import { ArrowUpRight, ChevronLeft, ChevronRight, History, Layers } from "lucide-react";
import { useEffect, useState } from "react";
import { AlbumUsage } from "../components/project_album";
import { useI18n } from "../lib/i18n";
import { paletteStorageKey } from "../lib/inventory_palette_library";
import { galleryRuns, onThisDay, type AlbumLink, type GalleryCard } from "../lib/project_gallery";
import { listModels } from "../lib/project_library";
import { projectTitle } from "../lib/project_name";
import { albumCover, projectAlbumFor } from "../lib/project_photos";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";

function MemoryImage({ scope, card }: { scope: string; card: GalleryCard }) {
  const [photo, setPhoto] = useState<string>();
  const { project } = card;
  useEffect(() => {
    let current = true;
    void projectAlbumFor(scope, project.digest!).then(album => {
      if (current) setPhoto(albumCover(album) ?? album?.images[0]);
    }).catch(() => { /* The saved model remains available without a photo. */ });
    return () => { current = false; };
  }, [scope, project.digest]);
  const image = photo || project.cover || project.plates.find(p => card.plates.has(p.index) && p.image)?.image;
  return <div className="grid h-36 w-full shrink-0 place-items-center overflow-hidden rounded-xl bg-slate-200 sm:w-48">
    {image ? <img alt="" className="h-36 w-full object-contain" src={"data:image/png;base64," + image} /> :
      <Layers aria-hidden="true" className="text-slate-500" size={42} />}
  </div>;
}

export default function DashboardMemory({ target, open }: {
  target: WishlistPurchaseTarget; open: (link: AlbumLink) => void;
}) {
  const { t, locale } = useI18n();
  const scope = paletteStorageKey(target.library_id, target.mode === "CLIENT", target.host_base_url, target.target_generation);
  const [cards, setCards] = useState<GalleryCard[]>([]);
  const [position, setPosition] = useState(0);
  useEffect(() => {
    if (!scope) return;
    let timer: number;
    let day = "";
    let request = 0;
    function refresh() {
      const now = new Date();
      const id = ++request;
      day = now.toDateString();
      window.clearTimeout(timer);
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
      setCards([]);
      setPosition(0);
      void listModels(scope!).then(models => {
        if (request === id) setCards(onThisDay(galleryRuns(models, scope!), now));
      }).catch(() => { /* Optional local memories never block the dashboard. */ });
    }
    const resume = () => { if (day !== new Date().toDateString()) refresh(); };
    refresh();
    window.addEventListener("focus", resume);
    window.addEventListener("fm-models-changed", refresh);
    return () => {
      request++;
      window.clearTimeout(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("fm-models-changed", refresh);
    };
  }, [scope]);
  const card = cards[position];
  if (!scope || !card) return null;
  const title = t("inventory.onThisDay", "On this day");
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long" });
  const name = (item: GalleryCard) => projectTitle(item.project.filename, item.displayName);
  const previous = (position + cards.length - 1) % cards.length;
  const next = (position + 1) % cards.length;
  const control = "app-control-focus grid size-10 place-items-center rounded-full border border-white/30 hover:bg-white/15";
  return <section data-testid="dashboard-memory" aria-label={title}
    className="mt-4 flex min-w-0 flex-col gap-4 rounded-2xl bg-gradient-to-br from-slate-950 via-slate-900 to-teal-950 p-4 text-white [overflow-wrap:anywhere] sm:flex-row sm:items-center">
    <MemoryImage key={card.key} scope={scope} card={card} />
    <div className="min-w-0 grow space-y-2" aria-live="polite" aria-atomic="true">
      <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-teal-200">
        <History size={17} aria-hidden="true" />{title} · {date.format(card.at)}
      </h2>
      <h3 className="text-xl font-semibold">{name(card)}</h3>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span>{t("inventory.projectCompleted", "Completed")} · {card.count}</span>
        <AlbumUsage prints={card.prints} />
      </div>
      {card.prints.some(p => p.run?.filaments?.length) &&
        <p className="text-xs text-slate-200">{[...new Set(card.prints.flatMap(p => p.run?.filaments ?? []))].join(" · ")}</p>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3 sm:max-w-56 sm:flex-col">
      <button type="button" className="app-control-focus inline-flex min-h-10 items-center gap-2 rounded-xl bg-teal-200 px-3 text-sm font-semibold text-slate-950 hover:bg-teal-100"
        onClick={() => open({ scope, generation: target.target_generation, card: card.key })}>
        {t("inventory.projectAlbum", "Project album")}<ArrowUpRight size={16} aria-hidden="true" />
      </button>
      {cards.length > 1 && <div className="flex items-center gap-3 text-xs tabular-nums">
        <button className={control} type="button" aria-label={"← " + name(cards[previous]) + " · " + date.format(cards[previous].at)}
          onClick={() => setPosition(previous)}><ChevronLeft size={18} aria-hidden="true" /></button>
        {position + 1} / {cards.length}
        <button className={control} type="button" aria-label={"→ " + name(cards[next]) + " · " + date.format(cards[next].at)}
          onClick={() => setPosition(next)}><ChevronRight size={18} aria-hidden="true" /></button>
      </div>}
    </div>
  </section>;
}
