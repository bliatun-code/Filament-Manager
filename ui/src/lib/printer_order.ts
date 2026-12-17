import { useMemo } from "react";
import type { ClientHostTargetInput } from "./host_write_target";
import {
  MAX_LOCAL_PREFERENCE_LENGTH,
  readVersionedLocalPreference,
  writeVersionedLocalPreference,
  type LocalPreferenceStorage,
} from "./local_preference_storage";
import type { PrinterOverviewRow } from "./tauri_printer_client";

// This is a display preference, independent of the active printer and its slots.
export function printerOrderKey({
  clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration,
}: ClientHostTargetInput & { clientReadOnly: boolean }): string | null {
  const library = clientLibraryId?.trim();
  const host = clientReadOnly ? clientHostBaseUrl?.trim() : null;
  if (!library || (clientReadOnly && !host) || clientTargetGeneration == null ||
      !Number.isSafeInteger(clientTargetGeneration) || clientTargetGeneration < 0) return null;
  return "filament-manager:printer-order:" + JSON.stringify([host, library, clientTargetGeneration]);
}

const version = 1;

function normalize(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(id => typeof id === "string" && id.trim()) ||
      new Set(value).size !== value.length ||
      JSON.stringify({ value, version }).length > MAX_LOCAL_PREFERENCE_LENGTH) return null;
  return value;
}

export function readPrinterOrder(key: string | null, storage?: LocalPreferenceStorage): string[] {
  return key ? readVersionedLocalPreference({ key, version, normalize, fallback: [], storage }) : [];
}

export function savePrinterOrder(key: string, value: string[], storage?: LocalPreferenceStorage) {
  return writeVersionedLocalPreference({ key, value, version, normalize, storage });
}

type IdentifiedPrinter = { id: string } | { printer: { id: string } };

export function applyPrinterOrder<T extends IdentifiedPrinter>(rows: T[], order: string[]): T[] {
  if (!order.length || rows.length < 2) return rows;
  const positions = new Map(order.map((id, index) => [id, index]));
  const rank = (row: T) => positions.get("printer" in row ? row.printer.id : row.id) ?? order.length;
  // Stable sort leaves new printers in the library's order after the saved ones.
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

export function usePrinterDisplayOrder(rows: PrinterOverviewRow[], key: string | null) {
  const order = useMemo(() => readPrinterOrder(key), [key]);
  return useMemo(() => applyPrinterOrder(rows, order), [rows, order]);
}
