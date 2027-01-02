import { Box, Crown, Star } from "lucide-react";
import { useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import { planKey } from "../lib/inventory_plate_plan";
import { isModelFavorite } from "../lib/project_library";
import { nameSearch } from "../lib/name_search";
import { chooseTile, posterImage, posterLimit, type PosterData, type PosterOptions } from "../lib/year_poster";

export function PosterProjects({ data, options, change }: {
  data: PosterData; options: PosterOptions; change: (update: Partial<PosterOptions>) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const { selected, albums } = options;
  const favorites = useMemo(() => data.tiles.filter(tile => isModelFavorite(planKey(data.scope, tile.digest))), [data]);
  const available = data.tiles;
  const picks = favorites.slice(0, posterLimit);
  const searchable = available.length > posterLimit;
  const found = nameSearch(query, available.map(tile => tile.name));
  const rows = searchable ? available.filter(tile => found(tile.name)) : available;
  const main = selected[0];
  const photos = main && albums?.get(main.digest)?.images;
  const cover = t("inventory.modelCover", "Cover");
  const search = t("inventory.projectName", "Project name");
  return <div className="min-w-0 space-y-2" data-testid="poster-projects">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{t("nav.projects", "Projects")} · {selected.length}/{posterLimit}</strong>
      {picks.length > 0 && <button type="button" onClick={() => { setQuery(""); change({ selected: picks, cover: undefined }); }}
        className="app-control-focus app-soft-control inline-flex min-h-9 items-center gap-1 rounded-lg border px-2 text-xs">
        <Star size={15} className="fill-amber-400 text-amber-600" aria-hidden="true" />
        {t("inventory.projectFavorites", "Favorites")} · {picks.length}
      </button>}
    </div>
    <p className="text-xs">{options.subset ? t("inventory.posterSelectedHint", "Includes failed and rejected prints from the selected projects in this year.") : t("inventory.posterSelection", "Choose up to five projects. The figures cover the full year.")}</p>
    {searchable && <input className="app-control-focus app-soft-control min-h-9 w-full rounded-lg border px-2"
      type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label={search} placeholder={search} />}
    <ul className="max-h-56 space-y-1 xl:max-h-72 overflow-y-auto p-1">
      {rows.map(tile => {
        const index = selected.indexOf(tile);
        const isMain = index === 0;
        const image = isMain && options.cover || posterImage(tile, albums);
        const label = (isMain ? cover : t("inventory.usePhoto", "Use as cover")) + " · " + tile.name;
        return <li key={tile.digest} className="flex min-w-0 items-center gap-1">
          <button type="button" aria-pressed={index >= 0} disabled={index < 0 && selected.length >= posterLimit}
            className="app-control-focus flex min-w-0 grow items-center gap-2 rounded-lg border border-transparent p-1 text-left text-xs disabled:opacity-50 aria-pressed:border-teal-500/60 aria-pressed:bg-teal-500/10"
            onClick={() => change({ selected: chooseTile(selected, tile) })}>
            {image ? <img className="size-10 shrink-0 rounded-md bg-slate-200 object-contain" alt="" loading="lazy" src={"data:image/png;base64," + image} /> : <Box aria-hidden="true" className="size-10 shrink-0 p-2" />}
            <span className="min-w-0 grow">{tile.name}</span>
            {favorites.includes(tile) && <Star size={14} aria-hidden="true" className="shrink-0 fill-amber-400 text-amber-600" />}
            {index >= 0 && <b aria-hidden="true" className="px-1">{index + 1}</b>}
          </button>
          <button type="button" aria-pressed={isMain} aria-label={label} title={label}
            className="app-control-focus grid size-10 shrink-0 place-items-center rounded-lg hover:bg-teal-500/10 aria-pressed:bg-teal-500/20"
            disabled={index < 0 && selected.length >= posterLimit}
            onClick={() => change({ selected: chooseTile(selected, tile, true) })}>
            <Crown size={18} className={isMain ? "fill-amber-400 text-amber-700" : ""} aria-hidden="true" />
          </button>
        </li>;
      })}
    </ul>
    {!rows.length && <p className="text-xs">{t("statistics.noFilamentFilterMatch", "No rows match current filters.")}</p>}
    {main && photos?.length ? <div className="space-y-1">
      <div className="text-xs font-semibold">{cover} · {main.name}</div>
      <div className="flex gap-2 overflow-x-auto p-1">
        {[main.image, ...photos].map((image, i) => image && <button type="button" key={i}
          className="app-control-focus shrink-0 rounded-lg bg-slate-200 aria-pressed:ring-2 aria-pressed:ring-teal-500"
          aria-pressed={(options.cover || posterImage(main, albums)) === image}
          onClick={() => change({ cover: image })}>
          <img alt={i ? t("inventory.projectPhotos", "Project photos") + " " + i : "3MF"}
            className="size-14 rounded-lg object-contain" src={"data:image/png;base64," + image} />
        </button>)}
      </div>
    </div> : null}
  </div>;
}
