import { ArrowDown, ArrowUp, ChevronDown, ListOrdered, RotateCcw } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { applyPrinterOrder, readPrinterOrder, savePrinterOrder } from "../lib/printer_order";
import { hasConfiguredMultiMaterial } from "../lib/printer_profiles";
import type { PrinterAmsSlotRow, PrinterRow } from "../lib/tauri_printer_client";
import { PrinterModelPreview } from "./printer_model_preview";
import { appSoftButtonClassName } from "./ui_class_names";

type Props = {
  storageKey: string;
  printers: PrinterRow[];
  slots: Map<string, PrinterAmsSlotRow[]>;
};

export function SettingsPrinterOrder({ storageKey, printers, slots }: Props) {
  const { t } = useI18n();
  const [order, setOrder] = useState(() => readPrinterOrder(storageKey));
  const [failed, setFailed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const rows = applyPrinterOrder(printers, order);
  const title = t("printers.orderTitle", "Printer order");
  const reset = t("printers.defaultOrder", "Default order");

  useLayoutEffect(() => {
    const button = trigger.current;
    if (!button) return;
    trigger.current = null;
    // A move to the edge disables the arrow. Keep keyboard focus with the
    // printer, or on the disclosure when the reset button becomes disabled.
    const anchor = button.closest("li") ?? button.closest("details")?.querySelector("summary");
    (button.disabled ? anchor : button)?.focus({ preventScroll: true });
    anchor?.scrollIntoView({ block: "nearest" });
  }, [order]);

  function save(ids: string[], message: string, button: HTMLButtonElement) {
    const saved = savePrinterOrder(storageKey, ids);
    setFailed(!saved);
    if (!saved) return;
    trigger.current = button;
    setOrder(ids);
    setAnnouncement(message);
  }

  function move(index: number, delta: number, button: HTMLButtonElement) {
    const next = index + delta;
    const ids = rows.map(row => row.id);
    [ids[index], ids[next]] = [ids[next], ids[index]];
    save(ids, `${rows[index].name} · ${next + 1} / ${rows.length}`, button);
  }

  return (
    <details className="settings-printer-order group rounded-xl border bg-[var(--app-theme-data-card-base)] text-sm">
      <summary className="app-control-focus flex cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 [&::-webkit-details-marker]:hidden">
        <ListOrdered size={18} aria-hidden="true" className="shrink-0 text-[var(--app-theme-accent)]" />
        <span className="min-w-0 flex-1 items-center gap-4 sm:flex">
          <strong className="font-semibold">{title}</strong>
          <span className="block truncate text-[13px] text-[var(--app-theme-control-placeholder)] group-open:hidden">
            {rows.map(row => row.name).join(" → ")}
          </span>
        </span>
        <ChevronDown size={16} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="px-4 pb-3">
        <p className="mb-2 text-[13px] text-[var(--app-theme-control-placeholder)]">
          {t("printers.orderHint", "Applies to Dashboard and Printers on this device. Changes are saved automatically.")}
        </p>
        <ol aria-label={title}>
          {rows.map(({ id, name, model }, index) => {
            const up = t("printers.moveUp", "Move {name} up", { name });
            const down = t("printers.moveDown", "Move {name} down", { name });
            return (
              <li key={id} tabIndex={-1} className="flex items-center gap-2 border-t py-2 sm:gap-3">
                <span className="w-5 shrink-0 text-center font-semibold tabular-nums">{index + 1}</span>
                <div className="hidden w-12 shrink-0 sm:block" aria-hidden="true">
                  <PrinterModelPreview model={model} hasMultiMaterial={hasConfiguredMultiMaterial(slots.get(id) ?? [])} compact />
                </div>
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <strong className="block font-semibold">{name}</strong>
                  <span className="text-xs text-[var(--app-theme-control-placeholder)]">{model}</span>
                </div>
                <button type="button" aria-label={up} title={up} disabled={index === 0}
                  className={`${appSoftButtonClassName} size-10 shrink-0 disabled:opacity-35`}
                  onClick={event => move(index, -1, event.currentTarget)}>
                  <ArrowUp size={17} aria-hidden="true" />
                </button>
                <button type="button" aria-label={down} title={down} disabled={index === rows.length - 1}
                  className={`${appSoftButtonClassName} size-10 shrink-0 disabled:opacity-35`}
                  onClick={event => move(index, 1, event.currentTarget)}>
                  <ArrowDown size={17} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ol>
        <button type="button" className={`${appSoftButtonClassName} mt-2 min-h-9 gap-2 px-3 text-[13px] disabled:opacity-50`}
          disabled={!order.length} onClick={event => save([], reset, event.currentTarget)}>
          <RotateCcw size={15} aria-hidden="true" className="shrink-0" />{reset}
        </button>
        <span role="status" className="sr-only">{announcement}</span>
        {failed && <p role="alert" className="mt-2 text-rose-700 dark:text-rose-300">
          {t("printers.orderSaveError", "Could not save the printer order on this device.")}
        </p>}
      </div>
    </details>
  );
}
