import { BookOpen, Clock, Flag, Layers, Weight } from "lucide-react";
import { useEffect, useRef } from "react";
import { useI18n } from "../lib/i18n";
import { albumTimeline, type GalleryCard, type galleryMonths } from "../lib/project_gallery";
import { projectUsage } from "../lib/project_history";
import { projectTitle } from "../lib/project_name";
import type { Albums } from "../lib/project_photos";
import { useReportFormats } from "../lib/use_report_formats";

export function AlbumUsage({ prints }: Pick<GalleryCard, "prints">) {
  const { t } = useI18n();
  const { grams, duration } = useReportFormats();
  const total = projectUsage(prints);
  const coverage = (n: number) => n === total.count ? "" : " (" + n + "/" + total.count + ")";
  return <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold tabular-nums">
    {total.weighed > 0 && <span className="inline-flex items-center gap-1.5">
      <Weight size={16} aria-hidden="true" /><span className="sr-only">{t("printers.used", "Used")}</span>
      {total.estimated ? "≈ " : ""}{grams(total.grams)}{coverage(total.weighed)}
    </span>}
    {total.timed > 0 && <span className="inline-flex items-center gap-1.5">
      <Clock size={16} aria-hidden="true" /><span className="sr-only">{t("inventory.printDuration", "Print time")}</span>
      {duration(total.seconds)}{coverage(total.timed)}
    </span>}
  </div>;
}

export function ProjectAlbum({ months, albums, selected, select }: {
  months: ReturnType<typeof galleryMonths>; albums?: Albums; selected: GalleryCard; select: (key: string) => void;
}) {
  const { t, locale } = useI18n();
  const { prints, milestones } = albumTimeline(months);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const month = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" });
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rail = strip.current;
    const button = rail?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (rail && button) rail.scrollLeft = button.offsetLeft - (rail.clientWidth - button.offsetWidth) / 2;
  }, [selected.key, months.length]);
  return <section data-testid="project-album" className="min-w-0 space-y-4 rounded-3xl bg-gradient-to-br from-slate-950 via-slate-900 to-teal-950 p-4 text-white sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <div className="flex items-center gap-2 text-sm font-semibold text-teal-200">
          <BookOpen aria-hidden="true" size={18} />{t("inventory.projectAlbum", "Project album")}
        </div>
        <h3 className="mt-1 text-xl font-bold sm:text-2xl">{date.formatRange(prints[0].at, prints[prints.length - 1].at)}</h3>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="text-sm font-semibold">{t("inventory.projectCompleted", "Completed")} · {prints.length}</span>
        <AlbumUsage prints={prints} />
      </div>
    </div>
    <div ref={strip} className="relative flex gap-3 overflow-x-auto p-1 pb-3">
      {months.map(group => {
        const active = group.cards.includes(selected);
        const card = active ? selected : group.cards[0];
        const album = albums?.get(card.project.digest!);
        const image = (album?.cover != null && album.images[album.cover]) || card.project.cover || album?.images[0] ||
          card.project.plates.find(p => card.plates.has(p.index) && p.image)?.image;
        return <button key={group.month} type="button" aria-pressed={active} onClick={() => select(card.key)}
          className="app-control-focus w-32 shrink-0 rounded-xl bg-white/10 p-1.5 text-left text-xs font-semibold hover:bg-white/20 aria-pressed:bg-teal-200 aria-pressed:text-slate-950 aria-pressed:ring-2 aria-pressed:ring-teal-300">
          <span className="grid h-20 place-items-center overflow-hidden rounded-lg bg-slate-200">
            {image ? <img src={"data:image/png;base64," + image} alt="" loading="lazy" className="h-20 w-full object-contain" /> :
              <Layers size={32} className="text-slate-500" aria-hidden="true" />}
          </span>
          <span className="mt-1.5 block px-1 capitalize">{month.format(group.month)}</span>
        </button>;
      })}
    </div>
    <div className="flex gap-2 overflow-x-auto p-1">
      {milestones.map(({ number, at, card }) => <button key={number} type="button" onClick={() => select(card.key)}
        className="app-control-focus inline-flex shrink-0 items-center gap-2 rounded-full border border-white/20 px-3 py-2 text-xs hover:bg-white/10">
        <Flag size={14} aria-hidden="true" className="text-amber-300" />
        <b>#{number}</b>{date.format(at)} · <span className="max-w-36 truncate">{projectTitle(card.project.filename, card.displayName)}</span>
      </button>)}
    </div>
  </section>;
}
