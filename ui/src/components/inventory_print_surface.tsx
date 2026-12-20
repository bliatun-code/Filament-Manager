import { Layers } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { printFinishLabels, type StockShade } from "../lib/inventory_color_map";
import { InventorySwatchChip } from "./inventory_swatch_chip";

// One tile still represents one colour. Mixed stock has no single representative
// finish, so flag it in the grid and show each surface separately in the detail.
export function ColorMapSwatch({ shade, className }: { shade: StockShade; className: string }) {
  const mixed = shade.finishes.length > 1;
  const finish = mixed ? "standard" : shade.finishes[0] ?? "standard";
  return (
    <span className={`relative block ${className}`} aria-hidden="true">
      <InventorySwatchChip swatchColor={shade.key}
        className={`color-map-swatch print-${finish} block h-full rounded-[inherit]`} />
      {mixed && <Layers size={17} className="color-map-finishes absolute bottom-1 left-1 hidden rounded-md bg-black/70 p-0.5 text-white" />}
    </span>
  );
}

export function ShadeSummary({ shade, printed, name, weight }: {
  shade: StockShade;
  printed: boolean;
  name: string;
  weight: string;
}) {
  const { t } = useI18n();
  const labels = printFinishLabels(t);
  const finishes = printed ? shade.finishes : [];
  const single = finishes.length === 1 ? finishes[0] : undefined;
  // Five finishes fit better as two balanced rows. Four can share a row on desktop.
  const sampleWidth = finishes.length === 5 ? "basis-[30%]" : finishes.length === 4 ? "basis-2/5 sm:basis-0" : "basis-0";
  return (
    <div aria-live="polite">
      <div className="flex items-center gap-3">
        {shade.key && finishes.length < 2 && <InventorySwatchChip swatchColor={shade.key}
          className={`color-map-swatch size-20 rounded-xl sm:size-28 ${single ? `color-map-sample print-${single}` : ""}`} />}
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 className="text-lg font-semibold">{name}</h3>
          <p className="flex items-center gap-1.5 font-mono text-xs">
            {printed && shade.key && <InventorySwatchChip swatchColor={shade.key} className="size-4 rounded" />}
            {shade.key}
          </p>
          <p className="mt-1 text-sm">{t("inventory.remaining", "Remaining")} · <strong>{weight}</strong></p>
          {single && single !== "standard" && <span className="mt-1 inline-block rounded-md border border-[var(--app-theme-subtle-border)] px-2 py-0.5 text-xs font-semibold">
            {labels[single]}
          </span>}
        </div>
      </div>
      {finishes.length > 1 && <ul className="mt-3 flex flex-wrap gap-2">
        {finishes.map(finish => <li key={finish} className={`${sampleWidth} min-w-0 grow text-center text-xs font-medium [overflow-wrap:anywhere]`}>
          <InventorySwatchChip swatchColor={shade.key}
            className={`color-map-swatch color-map-sample print-${finish} mb-1.5 block h-16 rounded-xl`} />
          {labels[finish]}
        </li>)}
      </ul>}
    </div>
  );
}
