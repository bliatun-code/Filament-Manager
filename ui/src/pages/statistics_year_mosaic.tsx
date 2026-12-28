import { ArrowUpRight, Box, ChevronLeft, ChevronRight, Trophy } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import type { YearTile } from "../lib/print_year";
import { albumCover, projectAlbumFor } from "../lib/project_photos";

type Props = { scope: string; tiles: YearTile[]; open?: (card: string) => void };

function ModelTile({ tile, scope, open, placement, largest }: Omit<Props, "tiles"> & {
  tile: YearTile; placement: string; largest: boolean;
}) {
  const { t } = useI18n();
  const [photo, setPhoto] = useState<string>();
  useEffect(() => {
    let current = true;
    void projectAlbumFor(scope, tile.digest).then(album => {
      if (current) setPhoto(albumCover(album) || album?.images[0]);
    }).catch(() => { /* A missing local album leaves the model preview in place. */ });
    return () => { current = false; };
  }, [scope, tile.digest]);
  const image = photo || tile.image;
  const label = tile.name + " · " + t("printers.jobs", "Jobs") + " · " + tile.count;
  return <button type="button" disabled={!open} title={label} onClick={() => open?.(tile.card)}
    aria-label={t("inventory.projectAlbum", "Project album") + " · " + label}
    className={"app-control-focus group relative min-w-0 overflow-hidden rounded-2xl bg-gradient-to-br text-left focus-visible:-outline-offset-4 " +
      (image ? "from-slate-100 to-slate-300 " : "from-slate-700 to-slate-800 ") + placement}>
    {image ? <img src={"data:image/png;base64," + image} decoding="async" alt=""
      className="absolute inset-0 size-full object-contain motion-safe:transition-transform motion-safe:group-hover:scale-105" /> :
      <Box aria-hidden="true" size={36} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-slate-300" />}
    {largest && <span className="absolute left-2 top-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg bg-slate-950/85 px-2 py-1 text-xs font-semibold text-amber-200">
      <Trophy size={14} className="shrink-0" aria-hidden="true" />{t("inventory.largestProject", "Largest project")}
    </span>}
    <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 bg-gradient-to-t from-slate-950 via-slate-950/75 to-transparent px-2.5 pb-2 pt-6 text-white">
      <span className="min-w-0"><span className={"block truncate font-semibold " + (largest ? "text-base" : "text-xs")}>{tile.name}</span>
        {largest && <span className="text-xs">{t("printers.jobs", "Jobs")} · {tile.count}</span>}
      </span>
      {open && <ArrowUpRight size={16} aria-hidden="true" className="shrink-0" />}
    </span>
  </button>;
}

export function YearMosaic({ tiles, scope, open }: Props) {
  const { t } = useI18n();
  const [page, setPage] = useState(0);
  const pages = Math.ceil(tiles.length / 5);
  const current = Math.min(page, pages - 1);
  const shown = tiles.slice(current * 5, current * 5 + 5);
  const album = t("inventory.projectAlbum", "Project album");
  const control = "app-control-focus grid size-9 place-items-center rounded-full border border-white/30 hover:bg-white/15";
  return <section aria-label={album} data-testid="year-mosaic" className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-teal-100">
      <h3>{album} · {tiles.length}</h3>
      {pages > 1 && <div className="flex items-center gap-3">
        <button type="button" className={control} aria-label={"← " + album} onClick={() => setPage((current + pages - 1) % pages)}>
          <ChevronLeft aria-hidden="true" size={16} /></button>
        <span aria-live="polite">{current + 1} / {pages}</span>
        <button type="button" className={control} aria-label={album + " →"} onClick={() => setPage((current + 1) % pages)}>
          <ChevronRight aria-hidden="true" size={16} /></button>
      </div>}
    </div>
    <div className={"grid gap-2 " + (shown.length > 2 ?
      "grid-cols-2 auto-rows-[120px] sm:grid-cols-4 sm:auto-rows-[144px]" : "auto-rows-[240px] sm:auto-rows-[296px]")}>
      {shown.map((tile, i) => <ModelTile key={tile.digest} scope={scope} tile={tile} open={open} largest={current === 0 && i === 0}
        placement={shown.length <= 2 ? "row-start-1" : i === 0 ? "col-span-2 row-span-2" :
          shown.length === 3 ? "sm:col-span-2" : shown.length === 4 && i === 3 ? "col-span-2" : ""} />)}
    </div>
  </section>;
}
