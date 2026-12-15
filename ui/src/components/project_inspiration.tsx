import { useMemo } from "react";
import { ArrowUpRight, CalendarDays, FileBox, Lightbulb, NotebookPen, Shuffle, Star } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { useLocalToday } from "../lib/use_local_today";
import type { GalleryRun } from "../lib/project_gallery";
import { inspirationDeck, inspirationSelection } from "../lib/project_inspiration";
import { planKey } from "../lib/inventory_plate_plan";
import { readRoundNote } from "../lib/project_rounds";
import type { Albums } from "../lib/project_photos";
import { ProjectThumbnail } from "./project_thumbnail";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { ProjectTags } from "./project_tags";

function Palette({ colors }: { colors: string[] }) {
  return colors.length ? <span className="inline-flex items-center -space-x-0.5">
    {colors.slice(0, 8).map(color => <InventorySwatchChip key={color} swatchColor={color}
      className="size-5 rounded-full border" title={color} />)}
  </span> : null;
}

export default function ProjectInspiration({ runs, favorites, albums, selected, choose, open }: {
  runs: GalleryRun[]; favorites: Set<string>; albums?: Albums; selected?: string;
  choose: (id: string) => void; open: (item: GalleryRun, trigger: HTMLButtonElement) => void;
}) {
  const { t, locale } = useI18n();
  const today = useLocalToday();
  const deck = useMemo(() => inspirationDeck(runs, albums, favorites, today), [runs, albums, favorites, today]);
  const { current, next, related } = inspirationSelection(deck, selected);
  if (!current) return <div className="surface-card grid justify-items-center gap-3 p-10 text-center text-sm">
    <Lightbulb size={28} aria-hidden="true" />
    {t("inventory.ideaEmpty", "Complete a print to discover ideas from your own projects.")}
  </div>;
  const { item, title, id } = current;
  const note = readRoundNote(planKey(item.row.scope, id), item.round);
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const label = t("inventory.openProject", "Open project");
  const button = "app-control-focus inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold";
  return <section className="min-w-0 space-y-5 [overflow-wrap:anywhere]" data-testid="project-inspiration">
    <article className="surface-card grid overflow-hidden rounded-2xl md:grid-cols-[1.15fr_1fr]">
      <ProjectThumbnail large artwork={current} className="h-64 w-full md:h-full md:min-h-80 md:max-h-[28rem]" />
      <div className="flex min-w-0 flex-col items-start justify-center gap-4 p-5 lg:p-8">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {!current.count ? <><Lightbulb size={17} aria-hidden="true" />{t("inventory.projectPlanned", "Planned")}</> : current.seasonal ? <><CalendarDays size={17} aria-hidden="true" />{t("inventory.ideaSeason", "This month in past years")}</> :
            current.favorite ? <><Star size={17} fill="currentColor" aria-hidden="true" />{t("inventory.quickFavorite", "Favorite")}</> :
              <><Lightbulb size={17} aria-hidden="true" />{t("inventory.ideaHistory", "From your print history")}</>}
        </div>
        <div className="min-w-0 space-y-2">
          <h3 aria-live="polite" aria-atomic="true" className="text-2xl font-semibold tracking-tight lg:text-3xl">{title}</h3>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <time dateTime={new Date(current.last).toISOString()}>{date.format(current.last)}</time>
            {current.count > 0 && <span>{t("inventory.projectCompleted", "Completed")} · {current.count}</span>}
            {current.days.size > 1 && <span>{t("inventory.printDays", "Print days")} · {current.days.size}</span>}
          </p>
        </div>
        {!!current.colors.size && <Palette colors={[...current.colors]} />}
        <ProjectTags tags={item.tags?.slice(0, 4)} />
        {note && <div className="flex w-full min-w-0 gap-2 text-sm leading-relaxed">
          <NotebookPen className="mt-1 shrink-0" size={15} aria-hidden="true" />
          <p className="line-clamp-3 whitespace-pre-line" dir="auto">{note}</p>
        </div>}
        {item.row.originalDigest && item.row.originalDigest === (item.project.modelDigest ?? id) && <span className="flex items-center gap-2 text-xs">
          <FileBox size={15} aria-hidden="true" />{t("inventory.modelSaved", "3MF saved in library")}
        </span>}
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" className={button + " app-primary-action"} data-project-link={id} onClick={e => open(item, e.currentTarget)}>
            {label}<ArrowUpRight size={16} aria-hidden="true" />
          </button>
          {next && <button type="button" className={button + " app-soft-control border"} onClick={() => choose(next.id)}>
            <Shuffle size={16} aria-hidden="true" />{t("inventory.ideaNext", "Show another")}
          </button>}
        </div>
      </div>
    </article>
    {related.length > 0 && <div className="space-y-3">
      <h3 className="font-semibold">{t("inventory.ideaMore", "More from your library")}</h3>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {related.map(({ idea, tag, colors }) => <button type="button" key={idea.id} data-project-link={idea.id} onClick={e => open(idea.item, e.currentTarget)}
          className="surface-card app-control-focus flex min-w-0 items-center gap-3 rounded-2xl p-3 text-left hover:border-[var(--app-theme-accent)]">
          <ProjectThumbnail compactCover artwork={idea} className="size-20 rounded-xl" />
          <span className="min-w-0 flex-1 space-y-1">
            <strong className="line-clamp-2 text-sm">{idea.title}</strong>
            <span className="flex flex-wrap items-center gap-2 text-xs">
              {tag ? <ProjectTags tags={[tag]} /> : colors.length ?
                <>{t("inventory.ideaColors", "Colors in common")}<Palette colors={colors.slice(0, 4)} /></> : date.format(idea.last)}
            </span>
          </span>
          <ArrowUpRight size={16} aria-hidden="true" className="shrink-0" />
        </button>)}
      </div>
    </div>}
  </section>;
}
