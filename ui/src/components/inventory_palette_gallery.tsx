import { useState, type ReactNode } from "react";
import { Bookmark, Trash2 } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { SavedPalette } from "../lib/inventory_palette_library";
import { PaletteArtwork } from "./inventory_palette_preview";
import { InventorySwatchChip } from "./inventory_swatch_chip";

export function PaletteGallery<T extends SavedPalette>({ entries, onLoad, onDelete, summary }: {
  summary?: (entry: T) => ReactNode;
  entries: T[];
  onLoad: (entry: T) => void;
  onDelete: (entry: T) => void;
}) {
  const { t } = useI18n();
  const [removing, setRemoving] = useState<string>();
  const remove = summary ? t("inventory.moveToTrash", "Move to Trash") : t("common.remove", "Remove");
  return (
    <div className={`mt-3 grid max-h-[45dvh] gap-3 overflow-y-auto p-1 sm:grid-cols-2 ${summary ? "md:max-h-[max(16rem,calc(100dvh-17rem))]" : "md:max-h-[56dvh]"}`}>
      {entries.map(entry => (
        <article key={entry.name} className="min-w-0 rounded-xl border border-[var(--app-theme-subtle-border)] p-2">
          <button type="button" onClick={() => onLoad(entry)} className="app-control-focus block w-full rounded-xl text-left">
            <PaletteArtwork colors={entry.colors} motif={entry.motif} />
            <strong className="mt-2 block px-1 text-sm [overflow-wrap:anywhere]">{entry.name}</strong>
          </button>
          {summary && <div className="mt-2 px-1">{summary(entry)}</div>}
          <div className="mt-1 flex min-h-9 flex-wrap items-center gap-2">
            {removing === entry.name ? <>
              <button type="button" className="app-soft-control app-control-focus rounded-lg border px-2 py-2 text-xs"
                onClick={() => setRemoving(undefined)}>{t("common.cancel", "Cancel")}</button>
              <button type="button" className="app-control-focus rounded-lg px-2 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300"
                onClick={() => { onDelete(entry); setRemoving(undefined); }}>{remove}</button>
            </> : <>
              {entry.colors.map(color => <InventorySwatchChip key={color} swatchColor={color} title={color} className="size-6 rounded-full" />)}
              <button type="button" className="app-control-focus ml-auto rounded-lg p-2 hover:bg-slate-500/10"
                aria-label={`${remove} · ${entry.name}`} onClick={() => setRemoving(entry.name)}>
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </>}
          </div>
        </article>
      ))}
    </div>
  );
}

export function SavePalette({ entries, onSave, disabled }: {
  entries: SavedPalette[];
  onSave: (name: string) => boolean;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const duplicate = entries.some(item => item.name.toLowerCase() === name.trim().toLowerCase());
  const label = t("inventory.paletteName", "Palette name");
  return (
    <form className="mt-4 border-t border-[var(--app-theme-subtle-border)] pt-3"
      onSubmit={event => {
        event.preventDefault();
        if (!disabled && name.trim() && !duplicate && onSave(name.trim())) setName("");
      }}>
      <div className="flex gap-2">
        <input className="app-soft-control app-control-focus min-w-0 flex-1 rounded-lg border px-3 text-sm" maxLength={60}
          aria-label={label} placeholder={label} value={name} onChange={event => setName(event.target.value)} />
        <button type="submit" disabled={disabled || !name.trim() || duplicate}
          className="app-primary-action app-control-focus inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm font-semibold disabled:opacity-50">
          <Bookmark size={15} aria-hidden="true" />{t("common.save", "Save")}
        </button>
      </div>
      {duplicate && <p role="status" className="mt-2 text-xs">{t("inventory.paletteConflict", "Choose another name.")}</p>}
    </form>
  );
}
