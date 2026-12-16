import { integratedAmsForModel, isIntegratedAmsUnit } from "./printer_profiles";

type Slot = { printerName: string; printerModel: string; amsId: string; slotIndex: number };
type RackGroup<T> = {
  rack: NonNullable<ReturnType<typeof integratedAmsForModel>>;
  amsId: string;
  printerName: string;
  items: T[];
};

// A non-contiguous selection (e.g. only RFID-capable slots) must keep its
// hardware positions. IDs belong to the Host, never derive one from array order.
export function groupIntegratedAmsSlots<T extends Slot>(slots: readonly T[]) {
  const groups = new Map<string, RackGroup<T>>();
  const other: T[] = [];
  for (const slot of slots) {
    const rack = integratedAmsForModel(slot.printerModel);
    const { amsId, printerName } = slot;
    if (!rack || !isIntegratedAmsUnit(rack, amsId) || slot.slotIndex < 1 || slot.slotIndex > rack.slots) {
      other.push(slot);
      continue;
    }
    const group = groups.get(amsId) ?? { rack, amsId, printerName, items: [] as T[] };
    group.items.push(slot);
    groups.set(amsId, group);
  }
  return { racks: Array.from(groups.values()), other };
}
