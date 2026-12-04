import {
  buildIncomingWeightPrompt,
  buildMeasuredTotalWeightDraft,
  resolveSpoolTareWeightForRow,
  type IncomingWeightPrompt,
  type SlotSwapDraft,
} from "../lib/printer_slot_model";
import type {
  BambuLiveObservedTray,
  PrinterAmsSlotRow,
  SpoolWithMasterRow,
} from "../lib/tauri_client";

export type PreparedSlotWeightDialog = {
  prompt: IncomingWeightPrompt;
  incomingWeightValue: string;
};

export type ClosedSlotWeightDialog = {
  discardSlotId: string | null;
  prompt: null;
  incomingWeightValue: string;
};

export function buildClosedSlotWeightDialog(
  prompt: IncomingWeightPrompt | null,
): ClosedSlotWeightDialog {
  return {
    discardSlotId: prompt?.slotId ?? null,
    prompt: null,
    incomingWeightValue: "",
  };
}

export function discardIncomingWeightSlotDraft(
  current: Record<string, SlotSwapDraft>,
  slotId: string | null | undefined,
): Record<string, SlotSwapDraft> {
  if (!slotId || !(slotId in current)) {
    return current;
  }
  const next = { ...current };
  delete next[slotId];
  return next;
}

export function prepareIncomingWeightDialog(
  printerId: string,
  slot: PrinterAmsSlotRow,
  row: SpoolWithMasterRow,
  liveTray?: BambuLiveObservedTray | null,
  nowMs = Date.now(),
): PreparedSlotWeightDialog {
  const prompt = buildIncomingWeightPrompt(printerId, slot, row, liveTray, nowMs);
  return {
    prompt,
    incomingWeightValue: buildMeasuredTotalWeightDraft(
      row.spool.remaining_g,
      resolveSpoolTareWeightForRow(row),
    ),
  };
}

export function buildUnmeasuredSlotOperation(
  printerId: string, slot: PrinterAmsSlotRow, targetSpoolId: string | null,
) {
  const current = slot.spool_id ?? null;
  if (current === targetSpoolId) return null;
  return {
    printer_id: printerId, slot_id: slot.slot_id,
    expected_current_spool_id: current, target_spool_id: targetSpoolId,
    incoming_measured_total_g: null, outgoing_measured_total_g: null,
  };
}
