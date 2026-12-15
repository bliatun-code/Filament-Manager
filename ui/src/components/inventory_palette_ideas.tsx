import { Shuffle } from "lucide-react";
import { useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import type { StockShade } from "../lib/inventory_color_map";
import { paletteIdeas } from "../lib/inventory_palette_ideas";
import type { Motif } from "../lib/inventory_palette_library";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { PaletteArtwork } from "./inventory_palette_preview";

export function InventoryPaletteIdeas({ shades, motif, selected, onSelect }: {
  shades: StockShade[];
  motif: Motif;
  selected: string[];
  onSelect: (colors: string[]) => void;
}) {
  const { t } = useI18n();
  const rounds = useMemo(() => paletteIdeas(shades), [shades]);
  const names = useMemo(() => new Map(shades.map(shade => [shade.key, shade.rolls[0]?.colorName || shade.key])), [shades]);
  const [index, setIndex] = useState(0);
  const labels = {
    nature: t("inventory.inspireNature", "Nature"),
    retro: t("inventory.inspireRetro", "Retro"),
    pastel: t("inventory.inspirePastel", "Pastel"),
    neon: t("inventory.inspireNeon", "Neon"),
  };
  if (!rounds.length) return <p role="status" className="mt-4 text-sm">
    {t("inventory.inspireNeedsColors", "Show at least two solid colors in stock to get suggestions.")}
  </p>;
  const page = index % rounds.length;
  return (
    <div className="mt-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs">{t("dashboard.spoolsOnHand", "Spools on hand")} · {shades.reduce((sum, shade) => sum + shade.rolls.length, 0)}</span>
        {rounds.length > 1 && <button type="button" onClick={() => setIndex((page + 1) % rounds.length)}
          className="app-control-focus app-soft-control inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 text-xs font-semibold">
          <Shuffle size={15} aria-hidden="true" />{t("inventory.newIdeas", "New ideas")}
          <span aria-live="polite" className="tabular-nums">{page + 1}/{rounds.length}</span>
        </button>}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        {rounds[page].map(({ style, colors }) => (
          <button key={style} type="button" aria-pressed={colors.join() === selected.join()}
            title={colors.map(color => names.get(color)).join(" · ")}
            onClick={() => onSelect(colors)}
            className="app-control-focus app-soft-control min-w-0 rounded-xl border p-1.5 text-left aria-pressed:ring-2 aria-pressed:ring-[var(--app-theme-accent)] sm:p-2">
            <PaletteArtwork colors={colors} motif={motif} />
            <span className="mt-2 flex flex-wrap items-center justify-between gap-1 px-1 pb-1">
              <strong className="text-sm [overflow-wrap:anywhere]">{labels[style]}</strong>
              <span className="sr-only">{colors.map(color => names.get(color)).join(" · ")}</span>
              <span className="flex gap-1">
                {colors.map(color => <InventorySwatchChip key={color} swatchColor={color}
                  className="size-4 rounded-full sm:size-5" />)}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
