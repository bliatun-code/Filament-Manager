import { materialFamily } from "../lib/inventory_match";
import { useI18n } from "../lib/i18n";
import { CircleDashed } from "lucide-react";
import { FilamentSpoolVisual } from "./filament_spool_visual";
import { formatPrinterSlotLabelForModel, integratedAmsForModel, isExternalSlotId, isIntegratedAmsUnit, sortPrinterSlotsExtLast } from "../lib/printer_profiles";
import { IntegratedAmsRack } from "./integrated_ams_rack";
import { describePrintTool } from "../../../src-tauri/companion_browser/printer_print_tool.js";
import { formatDateTime } from "../lib/printer_live_display";
import type { observedPrinterSlots } from "../lib/printer_slot_display";
import type { PrinterAmsSlotRow, SpoolWithMasterRow } from "../lib/tauri_client";
import { InventorySwatchChip } from "./inventory_swatch_chip";

type PrinterSlotSummaryStripProps = {
  model: string;
  slots: PrinterAmsSlotRow[];
  observations?: ReturnType<typeof observedPrinterSlots>;
  detailed?: boolean;
  showTools?: boolean;
  activeSlotIds?: ReadonlySet<string>;
  onSelectSlot?: (slotId: string) => void;
  findSpoolById: (spoolId?: string | null) => SpoolWithMasterRow | null;
};

export function PrinterSlotSummaryStrip(props: PrinterSlotSummaryStripProps) {
  if (!props.detailed) return <SlotGroup {...props} />;
  const units = new Map<string, PrinterAmsSlotRow[]>();
  for (const slot of sortPrinterSlotsExtLast(props.slots)) {
    if (isExternalSlotId(slot.ams_id) && !slot.spool_id && !props.observations?.has(slot.slot_id)) continue;
    const group = units.get(slot.ams_id) ?? [];
    group.push(slot);
    units.set(slot.ams_id, group);
  }
  return (
    <div className="printer-slot-racks">
      {Array.from(units, ([id, slots]) => <SlotGroup key={id} {...props} slots={slots} />)}
    </div>
  );
}

function SlotGroup({
  model,
  slots,
  observations,
  detailed = false,
  showTools = false,
  activeSlotIds,
  onSelectSlot,
  findSpoolById,
}: PrinterSlotSummaryStripProps) {
  const { t, locale } = useI18n();
  const visibleSlots = slots.flatMap((slot) => {
    const physical = observations?.get(slot.slot_id);
    const slotLabel = formatPrinterSlotLabelForModel(t, model, slot);
    if (!slot.spool_id && !physical) {
      if (!detailed) return [];
      const material = t("inventory.unassigned", "Unassigned");
      return [{ slot, slotLabel, material, colorName: "", swatchColor: null, title: `${slotLabel} · ${material}`, stale: false }];
    }
    if (physical) {
      const {tray, fresh, seenAt} = physical;
      const colorName = tray.color_hex ?? "";
      const type = tray.filament_type?.trim();
      const name = tray.filament_name?.trim();
      const material = type && materialFamily(name) !== materialFamily(type) ? type : name || type || "—";
      const signal = fresh ? t("settings.bambuLiveAmsLabel", "AMS")
        : `${t("printers.lastKnownLive", "Last live update")} · ${formatDateTime(seenAt, locale)}`;
      const title = [slotLabel, material, colorName, signal].filter(Boolean).join(" · ");
      return [{slot, colorName, material, slotLabel, swatchColor: tray.color_hex ?? null, title, stale: !fresh}];
    }
    const spool = findSpoolById(slot.spool_id);
    const material = slot.spool_material?.trim() || spool?.master.material.trim() || "—";
    const filamentName =
      slot.spool_filament_name?.trim() || spool?.master.filament_name.trim() || material;
    const colorName = slot.spool_color_name?.trim() || spool?.master.color_name.trim() || "";
    const swatchColor = slot.spool_hex_color || spool?.master.hex_color || null;
    const title = [slotLabel, filamentName, colorName].filter(Boolean).join(" · ");
    return [{ slot, colorName, material, slotLabel, swatchColor, title, stale: false }];
  });

  if (visibleSlots.length === 0) {
    return null;
  }

  const rack = detailed && integratedAmsForModel(model);
  if (rack && isIntegratedAmsUnit(rack, slots[0].ams_id) && slots.every(slot => slot.slot_index >= 1 && slot.slot_index <= rack.slots)) {
    return <IntegratedAmsRack rack={rack} onSelect={onSelectSlot}
      slots={visibleSlots.map(({ slot, slotLabel, title, material, colorName, swatchColor, stale }) => {
        const feeding = activeSlotIds?.has(slot.slot_id);
        const tool = showTools ? describePrintTool(slot, rack, locale, t) : null;
        const empty = !slot.spool_id && !observations?.has(slot.slot_id);
        const vacant = empty && tool && slot.live_loaded === false;
        const display = vacant ? t("printers.emptySlot", "Empty slot") : material;
        const detail = feeding ? t("inventory.statusInUse", "In use")
          : stale ? t("printers.lastKnownLive", "Last live update") : colorName;
        return {
          id: slot.slot_id, index: slot.slot_index, color: swatchColor, material: display, detail, feeding, stale,
          title: [vacant ? `${slotLabel} · ${display}` : title, feeding && detail, tool?.label].filter(Boolean).join(" · "),
          empty, tool,
        };
      })}
    />;
  }

  return (
    <ul
      className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
      aria-label={detailed ? undefined : t("printers.loadedSlots", "Loaded slots")}
    >
      {visibleSlots.map(({ slot, colorName, material, slotLabel, swatchColor, title, stale }) => (
        <li
          key={slot.slot_id}
          className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white/55 px-1.5 py-1 shadow-sm dark:border-slate-700 dark:bg-slate-950/30 dark:shadow-none"
          title={title}
          data-feeding={activeSlotIds?.has(slot.slot_id) || undefined}
        >
          {detailed && (slot.spool_id || observations?.has(slot.slot_id)
            ? <FilamentSpoolVisual color={swatchColor} className="printer-rack-spool" />
            : <CircleDashed className="printer-rack-vacancy" size={24} aria-hidden="true" />)}
          {(slot.spool_id || observations?.has(slot.slot_id)) && <InventorySwatchChip
            className={detailed ? "printer-rack-swatch" : "h-7 w-5 rounded-md"}
            swatchColor={swatchColor}
            title={colorName || material}
            tone="current"
          />}
          <span className="min-w-0 pr-0.5 leading-tight [overflow-wrap:anywhere]">
            <span className="block text-[11px] font-medium tracking-wide text-slate-500 dark:text-slate-400">
              {slotLabel}
            </span>
            <span className="mt-0.5 block text-[13px] font-semibold text-slate-800 dark:text-slate-100">
              {material}
            </span>
            {detailed && colorName && <span className="mt-0.5 block text-xs text-slate-600 dark:text-slate-300">{colorName}</span>}
            {activeSlotIds?.has(slot.slot_id) && <span className="mt-1 block text-xs font-medium">{t("inventory.statusInUse", "In use")}</span>}
            {stale && <span className="mt-1 block text-xs">{t("printers.lastKnownLive", "Last live update")}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
