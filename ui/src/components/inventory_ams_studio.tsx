import { AlertTriangle, Check, Layers } from "lucide-react";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { moveColor, planRows, type AmsPlan } from "../lib/inventory_ams_plan";
import type { StockShade } from "../lib/inventory_color_map";
import type { InventorySpool } from "../lib/inventory_list_model";
import type { InventoryPrinterSlotOption } from "../lib/use_inventory_printer_slots";
import { formatDisplayGrams } from "../lib/number_display";
import { FilamentSpoolVisual } from "./filament_spool_visual";
import { InventorySwatchChip } from "./inventory_swatch_chip";

function slotCode(index: number) {
  return `A${index + 1}`;
}

export type StudioAssignments = {
  assigned: ReadonlyMap<string, InventoryPrinterSlotOption>;
  slotLabels: ReadonlyMap<string, string>;
};

export function InventoryAmsStudio({ palette, material, plan, reservations, onChange, assigned, slotLabels }: StudioAssignments & {
  palette: StockShade[];
  material: string;
  plan: AmsPlan;
  reservations: ReadonlyMap<string, number>;
  onChange: (plan: AmsPlan) => void;
}) {
  const { t, locale } = useI18n();
  const rows = planRows(plan, palette, material, reservations);
  const materials = new Set(rows.flatMap(row => row?.roll?.material ? [row.roll.material] : []));
  const grams = (value?: number | null) =>
    value == null || !Number.isFinite(value) ? "—" : formatDisplayGrams(value, locale, { maximumFractionDigits: 2 });
  const count = rows.filter(row => row?.roll).length;
  const slot = t("printers.slot", "Slot");
  const needed = t("inventory.amsNeeded", "Needed (g)");
  const select = t("printers.selectRoll", "Select roll");
  const missing = t("inventory.shadeMissing", "Not in stock");
  const field = "app-control-focus app-soft-control min-h-10 w-full min-w-0 rounded-lg border px-2 text-sm";
  function location(roll: InventorySpool) {
    const current = assigned.get(roll.id);
    if (current) return slotLabels.get(current.slotId) ?? current.printerName;
    return roll.status === "ASSIGNED" ? t("inventory.statusAssigned", "Assigned") : roll.location;
  }
  return (
    <section className="min-w-0" data-testid="ams-studio">
      <div className="rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-2 sm:p-3">
        <div className="mb-2 flex items-center justify-between gap-2 px-1">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Layers size={16} aria-hidden="true" />
            {t("inventory.amsStudio", "AMS Studio")}
          </h3>
          <span className="text-xs tabular-nums">{t("inventory.rolls", "Rolls")} · {count}/{palette.length || rows.length}</span>
        </div>
        <ol className="grid grid-cols-4 gap-1 sm:gap-2">
          {rows.map((row, i) => {
            const color = row?.shade.key;
            const remaining = row?.roll?.remainingGrams;
            const initial = row?.roll?.initialWeightGrams;
            const fraction = remaining != null && initial && initial > 0 ? Math.min(1, remaining / initial) : null;
            return <li key={i} className="min-w-0 rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-data-card-base)] p-1 text-center text-xs sm:p-2">
              <strong className="block">{slotCode(i)}</strong>
              <div className="mx-auto grid aspect-square w-full max-w-20 place-items-center">
                {color ? <FilamentSpoolVisual color={color} className="h-auto w-full" /> :
                  <span className="text-xl opacity-50" aria-label={t("printers.emptySlot", "Empty slot")}>—</span>}
              </div>
              {row && <>
                {fraction != null && <div className="mb-1 h-2 overflow-hidden rounded-full bg-slate-500/25" aria-hidden="true">
                  <InventorySwatchChip swatchColor={color} className="block h-full rounded-full" style={{ width: `${fraction * 100}%` }} />
                </div>}
                <span className="block truncate font-semibold">{row.roll?.colorName || row.shade.rolls[0]?.colorName || color}</span>
                <span className="flex flex-wrap items-center justify-center gap-1 tabular-nums">
                  {row.balance != null && row.balance < 0 && <AlertTriangle size={12} aria-hidden="true" />}
                  {grams(remaining)}
                </span>
              </>}
            </li>;
          })}
        </ol>
        <p className="mt-2 px-1 text-xs leading-5">{t("inventory.amsPlanHint", "Virtual plan only. Save a project to keep the setup. Your printer stays unchanged.")}</p>
      </div>
      {!palette.length && <p className="mt-3 text-sm">{t("inventory.paletteHint", "Choose up to four colors. The first sets the background.")}</p>}
      {materials.size > 1 && <p role="status" className="mt-3 flex items-center gap-2 text-xs font-semibold">
        <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
        {t("inventory.amsMixed", "Different materials selected. Check print compatibility.")}
      </p>}
      <div className="mt-2 divide-y divide-[var(--app-theme-subtle-border)]">
        {rows.map((row, i) => {
          if (!row) return null;
          const { shade, choices, roll, input, balance } = row;
          const key = shade.key;
          const name = roll?.colorName || shade.rolls[0]?.colorName || key;
          const description = [name, roll && location(roll),
            roll?.ownershipType === "BORROWED_IN" && t("inventory.borrowedIn", "Borrowed in")].filter(Boolean).join(" · ");
          return (
            <div key={key} className="grid grid-cols-[4rem_minmax(0,1fr)_5.5rem] items-start gap-2 py-2">
              <label className="min-w-0 text-xs">
                <span className="mb-1 flex min-h-5 items-center gap-1">
                  <InventorySwatchChip swatchColor={key} className="size-4 rounded-full" />{slot}
                </span>
                <select className={field} aria-label={`${slot} · ${name}`} value={i}
                  onChange={event => onChange(moveColor(plan, i, Number(event.target.value)))}>
                  {rows.map((_, index) => <option key={index} value={index}>{slotCode(index)}</option>)}
                </select>
              </label>
              <div className="col-span-3 row-start-2 min-w-0 text-xs sm:col-span-1 sm:col-start-2 sm:row-start-1">
                <div className="mb-1 min-h-5 leading-5 [overflow-wrap:anywhere]">{description}</div>
                <select className={field} aria-label={`${select} · ${slotCode(i)}`} value={roll?.id ?? ""}
                  disabled={!choices.length} onChange={event => onChange({ ...plan, rolls: { ...plan.rolls, [key]: event.target.value } })}>
                  <option disabled value="">{choices.length ? select : missing}</option>
                  {choices.map(item => <option key={item.id} value={item.id}>
                    {[item.material, formatSpoolReference(item.id), grams(item.remainingGrams), item.vendor, item.filamentName, choices.length > 1 && location(item)].filter(Boolean).join(" · ")}
                  </option>)}
                </select>
                {row.reserved > 0 && <p className="mt-1 font-semibold">
                  {t("inventory.projectReserved", "Reserved")} · {grams(row.reserved)}
                </p>}
              </div>
              <label className="col-span-2 col-start-2 row-start-1 min-w-0 text-xs sm:col-span-1 sm:col-start-3">
                <span className="mb-1 block min-h-5 leading-5 [overflow-wrap:anywhere]">{needed}</span>
                <input className={field} inputMode="decimal" placeholder="—" maxLength={10}
                  aria-label={`${needed} · ${slotCode(i)}`} disabled={!choices.length} value={input}
                  onChange={event => {
                    const value = event.target.value;
                    if (/^\d*([.,]\d{0,2})?$/.test(value)) onChange({ ...plan, grams: { ...plan.grams, [key]: value } });
                  }} />
              </label>
              {roll && input && <span role="status" className={`col-span-3 flex items-center justify-end gap-1 text-xs font-semibold ${balance != null && balance < 0 ? "text-rose-700 dark:text-rose-300" : ""}`}>
                {balance == null ? t("common.unknown", "Unknown") : balance < 0 ? <><AlertTriangle size={14} aria-hidden="true" />
                  {t("inventory.amsShort", "Short by {weight}", { weight: grams(-balance) })}</> :
                  <><Check size={14} aria-hidden="true" />{t("inventory.remaining", "Remaining")} · {grams(balance)}</>}
              </span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
