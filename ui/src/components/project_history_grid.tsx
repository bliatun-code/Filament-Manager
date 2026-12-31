import { Archive, ChevronDown, Layers, Printer } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams } from "../lib/number_display";
import type { galleryRuns } from "../lib/project_gallery";
import { projectUsage } from "../lib/project_history";
import { historyGroups } from "../lib/project_history_identity";
import { hasCapturedIdentity } from "../lib/project_model_identity";
import { InventorySwatchChip } from "./inventory_swatch_chip";

type Item = Pick<ReturnType<typeof galleryRuns>[number], "row" | "displayName" | "status" | "historyPrinter" | "project" | "round" | "history">;

export function ProjectGrid({ children, grouped = false }: { children: ReactNode[]; grouped?: boolean }) {
  // Explicit count keeps the width in sync when filtering removes adjacent cards in WebKit.
  return children.length ? <div data-cards={children.length}
    className={"project-card-grid grid gap-4" + (grouped ? " p-3 pt-0" : "")}>{children}</div> : null;
}

export default function ProjectHistoryGrid({ items, children }: { items: Item[]; children: ReactNode[] }) {
  const { t, locale } = useI18n();
  // Two different verified designs can have exactly the same title.
  const { repeated } = historyGroups(items.filter(item => !hasCapturedIdentity(item.row)));
  const nested = new Set(repeated.flatMap(([, rows]) => rows));
  const singles = items.filter(item => !nested.has(item));
  const cards = new Map(items.map((item, i) => [item, children[i]]));
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  return <>
    {repeated.length > 0 && <details open className="group/history space-y-2">
      <summary className="app-control-focus flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg font-semibold">
        <ChevronDown size={17} className="-rotate-90 group-open/history:rotate-0" aria-hidden="true" />
        {t("inventory.samePrintName", "Prints with the same name")} · {repeated.length}
      </summary>
      <div className="grid items-start gap-2 lg:grid-cols-2">
        {repeated.map(([key, rows]) => {
          const prints = rows.flatMap(item => item.history.prints);
          const times = prints.map(print => print.at);
          if (!times.length) return rows.map(row => cards.get(row));
          const first = date.format(Math.min(...times));
          const last = date.format(Math.max(...times));
          const usage = projectUsage(prints);
          const colors = [...new Set(prints.flatMap(print => print.run?.colors ?? []))].slice(0, 6);
          const minutes = Math.round(usage.seconds / 60);
          return <details key={key} data-testid="history-group" className="group rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] open:col-span-full">
            <summary className="app-control-focus grid min-h-16 cursor-pointer list-none grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 rounded-2xl p-3">
              <span className="row-span-2 inline-flex min-h-10 items-center gap-2 rounded-xl bg-sky-500/10 px-3 font-bold tabular-nums">
                <Layers size={17} aria-hidden="true" />{rows.length}×
              </span>
              <span className="min-w-0">
                <strong className="block">{rows[0].displayName}</strong>
                <span className="text-xs">{rows[0].historyPrinter?.name ?? rows[0].project.printer} · {first}{first !== last && " – " + last}</span>
              </span>
              <span className="col-start-2 row-start-2 flex flex-wrap items-center gap-3 text-xs tabular-nums empty:hidden">
                {colors.length > 0 && <span className="flex gap-1">{colors.map(color =>
                  <InventorySwatchChip key={color} className="size-4 rounded-full border" swatchColor={color} />)}</span>}
                {usage.weighed === usage.count && usage.count > 0 && <span>{usage.estimated && "≈ "}{formatDisplayGrams(usage.grams, locale, { maximumFractionDigits: 2 })}</span>}
                {minutes > 0 && usage.timed === usage.count && <span>{minutes >= 60 && Math.floor(minutes / 60) + " " + t("common.hoursShort", "h") + " "}{minutes % 60} {t("common.minutes", "min")}</span>}
              </span>
              <ChevronDown size={18} aria-hidden="true" className="col-start-3 row-span-2 row-start-1 group-open:rotate-180" />
            </summary>
            <ProjectGrid grouped>{rows.map(row => cards.get(row))}</ProjectGrid>
          </details>;
        })}
      </div>
    </details>}
    <ProjectGrid>{singles.map(row => cards.get(row))}</ProjectGrid>
  </>;
}

export function ProjectArtwork({ images, colors, label, archived, printer }: {
  images: { index: number; image?: string | null }[]; colors: (string | null)[]; label: string; archived: boolean; printer?: string | null;
}) {
  if (!images.length && printer) return <span className="flex min-h-14 w-full min-w-0 items-center gap-2 rounded-xl bg-sky-500/10 px-3 pr-24">
    <Printer size={18} aria-hidden="true" className="shrink-0" />
    <span className="min-w-0 truncate font-semibold">{printer}</span>
    <span className="flex -space-x-1">{colors.slice(0, 4).map(color =>
      <InventorySwatchChip key={color} title={color ?? undefined} className="size-4 rounded-full border" swatchColor={color} />)}</span>
  </span>;
  const single = images.length === 1 && images[0].image;
  return <span className={"project-art relative block w-full overflow-hidden rounded-xl " + (images.length ? "bg-slate-200" : "project-art-empty")}>
    {single && <img alt="" aria-hidden="true" loading="lazy" decoding="async" className="project-art-backdrop" src={"data:image/png;base64," + single} />}
    <span className={"relative grid size-full auto-rows-fr items-center justify-items-center " + (images.length > 1 ? "grid-cols-2" : "")}>
      {!images.length && <Layers size={32} aria-hidden="true" className="opacity-60" />}
      {images.map(p => <img key={p.index} alt="" loading="lazy" decoding="async" className="size-full min-h-0 min-w-0 object-contain" src={"data:image/png;base64," + p.image} />)}
    </span>
    {(archived || label) && <span className="absolute left-2 top-2 flex w-fit max-w-[calc(100%-7rem)] items-center gap-1 rounded-lg bg-slate-950/85 px-2 py-1 text-xs font-semibold text-white">
      {archived && <Archive size={13} aria-hidden="true" />}{label}
    </span>}
    {colors.length > 0 && <span className="absolute bottom-2 right-2 flex gap-1 rounded-full bg-white/95 px-2 py-1">
      {colors.slice(0,8).map(c => <InventorySwatchChip key={c} title={c ?? undefined} className="size-3.5 rounded-full border" swatchColor={c} />)}
    </span>}
  </span>;
}
