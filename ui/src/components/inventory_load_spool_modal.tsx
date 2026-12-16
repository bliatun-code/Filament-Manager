import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import type { InventorySpool } from "../lib/inventory_list_model";
import type { InventoryPrinterSlotOption } from "../lib/use_inventory_printer_slots";
import { IntegratedAmsRack } from "./integrated_ams_rack";
import { groupIntegratedAmsSlots } from "../lib/integrated_ams_slots";
import { AppModal } from "./app_modal";
import { inventoryDetailSaveButtonClassName } from "./inventory_detail_panel_class";
import { inventoryModalOverlayClassName } from "./inventory_modal_chrome";
import { ModalFooter, ModalHeader, ModalNotice } from "./modal_chrome";
import { appSoftButtonClassName } from "./ui_class_names";

type InventoryLoadSpoolModalProps = {
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (slotId: string) => void;
  open: boolean;
  slotLabelById: ReadonlyMap<string, string>;
  slots: InventoryPrinterSlotOption[];
  allSlots?: InventoryPrinterSlotOption[];
  spool: InventorySpool | null;
};

export function InventoryLoadSpoolModal(props: InventoryLoadSpoolModalProps) {
  if (!props.open || !props.spool) return null;
  return <InventoryLoadSpoolSession key={props.spool.id} {...props} />;
}

function InventoryLoadSpoolSession({
  busy,
  error,
  onClose,
  onConfirm,
  slotLabelById,
  slots,
  allSlots = slots,
  spool,
}: InventoryLoadSpoolModalProps) {
  const { t } = useI18n();
  const [selectedSlotId, setSelectedSlotId] = useState(() => slots[0]?.slotId ?? "");
  const available = new Set(slots.map(slot => slot.slotId));
  const selectedSlotAvailable = available.has(selectedSlotId);
  const { racks, other } = groupIntegratedAmsSlots(allSlots);

  useEffect(() => {
    if (selectedSlotId && !selectedSlotAvailable) {
      // A refresh must never silently move the user's choice to another printer.
      setSelectedSlotId("");
    }
  }, [selectedSlotAvailable, selectedSlotId]);

  if (!spool) {
    return null;
  }

  return (
    <AppModal
      zIndex={70}
      closeOnBackdrop
      onBackdropClose={busy ? undefined : onClose}
      overlayClassName={inventoryModalOverlayClassName}
      panelClassName="app-modal-panel flex max-h-[calc(100dvh-3rem)] w-[min(92vw,34rem)] flex-col overflow-hidden rounded-2xl border"
    >
      <ModalHeader
        eyebrow={t("inventory.placement", "Placement")}
        title={t("inventory.loadInPrinter", "Load in printer")}
        subtitle={`${spool.vendor} · ${spool.material} · ${spool.colorName}`}
        closeLabel={t("common.close", "Close")}
        disabled={busy}
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {error ? <ModalNotice role="alert" tone="danger" className="mb-4">{error}</ModalNotice> : null}
        {!error && slots.length > 0 && !selectedSlotAvailable ? (
          <ModalNotice role="alert" tone="warning" className="mb-4">
            {t("inventory.error.loadInPrinterStale", "The selected printer slot is no longer available. Refresh and choose another slot.")}
          </ModalNotice>
        ) : null}
        {slots.length === 0 ? (
          <ModalNotice className="mt-4" tone="warning">
            {t("inventory.noAvailablePrinterSlots", "No empty printer slots are available.")}
          </ModalNotice>
        ) : (
          <fieldset className="mt-4 space-y-2 border-0 p-0">
            <legend className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">
              {t("inventory.slotAssignment", "Slot assignment")}
            </legend>
            {racks.map(({ rack, amsId, printerName, items }) =>
              items.some(slot => available.has(slot.slotId)) &&
              <IntegratedAmsRack key={amsId} rack={rack} printerName={printerName}
                onSelect={setSelectedSlotId} selectedId={selectedSlotId}
                slots={items.map(slot => {
                  const empty = !slot.spoolId;
                  const material = empty ? t("printers.emptySlot", "Empty slot") : slot.spoolMaterial ?? "—";
                  return {
                    id: slot.slotId, index: slot.slotIndex, empty, material,
                    title: [slotLabelById.get(slot.slotId), material, slot.spoolColorName].filter(Boolean).join(" · "),
                    color: slot.spoolHexColor, detail: slot.spoolColorName ?? undefined,
                    disabled: busy || !available.has(slot.slotId),
                  };
                })}
              />)}
            {other.filter(slot => available.has(slot.slotId)).map((slot) => {
              const selected = selectedSlotId === slot.slotId;
              return (
                <label
                  key={slot.slotId}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 text-sm transition ${
                    selected
                      ? "app-modal-selected-control"
                      : "app-soft-control"
                  }`}
                >
                  <input
                    type="radio"
                    name="inventory-load-printer-slot"
                    value={slot.slotId}
                    checked={selected}
                    disabled={busy}
                    onChange={() => setSelectedSlotId(slot.slotId)}
                  />
                  <span className="font-semibold">
                    {slotLabelById.get(slot.slotId) ?? `${slot.printerName} · ${slot.slotId}`}
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}
      </div>
      <ModalFooter className="app-modal-footer-surface flex items-center justify-end gap-3 px-5 py-4">
        <button
          type="button"
          className={`${appSoftButtonClassName} px-4 py-2 text-sm`}
          disabled={busy}
          onClick={onClose}
        >
          {t("common.cancel", "Cancel")}
        </button>
        <button
          type="button"
          className={inventoryDetailSaveButtonClassName}
          disabled={busy || !selectedSlotAvailable}
          onClick={() => onConfirm(selectedSlotId)}
        >
          {busy
            ? t("inventory.updatingRoll", "Updating selected roll...")
            : t("inventory.loadInPrinter", "Load in printer")}
        </button>
      </ModalFooter>
    </AppModal>
  );
}
