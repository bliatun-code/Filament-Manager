import { integratedAmsForUnit } from "../../../src-tauri/companion_browser/printer_ams_catalog.js";
import { parseMultiMaterialUnitIndex } from "./printer_profiles";
import type { RfidCaptureField, RfidCaptureSummary } from "./inventory_rfid_capture";

export function flattenCaptureFields(value: unknown, prefix = ""): Array<{ path: string; valueText: string }> {
  if (value == null) {
    return prefix ? [{ path: prefix, valueText: "null" }] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      flattenCaptureFields(entry, prefix ? `${prefix}[${index}]` : `[${index}]`),
    );
  }
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, entryValue]) =>
      flattenCaptureFields(entryValue, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [{ path: prefix, valueText: typeof value === "string" ? value : String(value) }];
}

export function normalizeCapturedRfidTag(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? "";
  if (!normalized || /^0+$/.test(normalized)) {
    return null;
  }
  return normalized;
}

export function normalizeCapturedHexColor(value: string | null | undefined): string | null {
  const normalized = value?.trim().replace(/^#/, "") ?? "";
  if (/^[0-9a-f]{8}$/i.test(normalized)) {
    return `#${normalized.slice(0, 6).toUpperCase()}`;
  }
  if (/^[0-9a-f]{6}$/i.test(normalized)) {
    return `#${normalized.toUpperCase()}`;
  }
  return null;
}

export function decodeTrayExistBitsSlotPresence(
  value: string | null | undefined,
  slotIndex: number,
): boolean | null {
  const normalized = value?.trim().replace(/^0x/i, "") ?? "";
  if (!/^[0-9a-f]{1,32}$/i.test(normalized)) {
    return null;
  }
  if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 128) {
    return null;
  }
  const bitIndex = slotIndex - 1;
  const mask = BigInt(`0x${normalized}`);
  return ((mask >> BigInt(bitIndex)) & 1n) === 1n;
}

// A local mask starts at slot one, while the global mask also covers other
// units. A new global report supersedes a cached local one, as on the Host.
export function readTrayMask(
  fields: readonly Pick<RfidCaptureField, "path" | "valueText" | "lastSeenAt">[],
  unit: number | null,
  slotIndex: number,
  key: string,
) {
  const local = fields.find(field => field.path === `ams.ams[${unit}].${key}`);
  const global = fields.find(field => field.path === `ams.${key}`) ??
    fields.find(field => field.path === `_bfm_ams_bits.${key}`);
  const useLocal = local && (!global || Date.parse(local.lastSeenAt) >= Date.parse(global.lastSeenAt));
  const field = useLocal ? local : global;
  const offset = useLocal || unit == null ? 0 : integratedAmsForUnit(unit)?.tray_base ?? unit * 4;
  const bits = field?.valueText.trim() || null;
  return { bits, set: decodeTrayExistBitsSlotPresence(bits, offset + slotIndex), lastSeenAt: field?.lastSeenAt };
}

// Use the wire IDs in capture keys. Sparse MQTT updates need not start with unit
// zero or with its first tray, even when the JSON arrays contain just one item.
export function captureUnit(amsId?: string | null) {
  return (parseMultiMaterialUnitIndex(amsId ?? "") ?? 1) - 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function byId(array: unknown, id: number): Record<string, unknown> | null {
  if (!Array.isArray(array)) return null;
  const matches = array.filter((item, position) => isRecord(item) && String(item.id ?? position) === String(id));
  return matches.length === 1 ? matches[0] : null;
}

export function extractRfidCaptureFields(
  rawPayload: unknown,
  slotIndex: number,
  amsId?: string,
): Array<{ path: string; label: string; valueText: string }> {
  const id = captureUnit(amsId);
  const index = Math.max(0, slotIndex - 1);
  const unitPrefix = `ams.ams[${id}]`;
  const trayPrefix = `${unitPrefix}.tray[${index}]`;
  if (!isRecord(rawPayload)) return [];
  const ams = isRecord(rawPayload.ams) ? rawPayload.ams : {};
  const unit = byId(ams.ams, id);
  const tray = byId(unit?.tray, index);
  const fields = tray ? flattenCaptureFields(tray, trayPrefix) : [];
  function addScalar(path: string, value: unknown) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      fields.push({ path, valueText: String(value) });
    }
  }
  addScalar(`${unitPrefix}.chip_id`, unit?.chip_id);
  for (const key of ["tray_is_bbl_bits", "tray_read_done_bits", "tray_reading_bits", "tray_exist_bits", "ams_exist_bits"]) {
    addScalar(`ams.${key}`, ams[key]);
    addScalar(`${unitPrefix}.${key}`, unit?.[key]);
  }
  addScalar("ams_rfid_status", rawPayload.ams_rfid_status);
  addScalar("ams_status", rawPayload.ams_status);
  return fields.map(({ path, valueText }) => ({
    path,
    valueText,
    label: path.startsWith(`${trayPrefix}.`) ? path.slice(trayPrefix.length + 1) : path,
  }));
}

export function summarizeRfidCapture(fields: RfidCaptureField[], slotIndex: number, amsId?: string): RfidCaptureSummary {
  const unit = captureUnit(amsId);
  const presence = readTrayMask(fields, unit, slotIndex, "tray_exist_bits");
  const trayZeroIndex = Math.max(0, slotIndex - 1);
  const trayPrefix = `ams.ams[${unit}].tray[${trayZeroIndex}]`;
  const fieldMap = new Map(fields.map((field) => [field.path, field.valueText]));
  const trayValue = (name: string): string | null => fieldMap.get(`${trayPrefix}.${name}`)?.trim() || null;
  return {
    rfidTag: normalizeCapturedRfidTag(trayValue("tray_uuid")),
    tagUid: normalizeCapturedRfidTag(trayValue("tag_uid")),
    trayUuid: normalizeCapturedRfidTag(trayValue("tray_uuid")),
    chipId: normalizeCapturedRfidTag(fieldMap.get(`ams.ams[${unit}].chip_id`) ?? null),
    trayInfoIdx: trayValue("tray_info_idx"),
    trayIdName: trayValue("tray_id_name"),
    material: trayValue("tray_type"),
    filamentName: trayValue("tray_sub_brands"),
    colorHex: normalizeCapturedHexColor(trayValue("tray_color")),
    trayWeightG: trayValue("tray_weight"),
    trayColorRaw: trayValue("tray_color"),
    trayExistBits: presence.bits,
    trayPresentInAms: presence.set,
    trayReadDoneBits: readTrayMask(fields, unit, slotIndex, "tray_read_done_bits").bits,
    trayIsBblBits: readTrayMask(fields, unit, slotIndex, "tray_is_bbl_bits").bits,
    amsRfidStatus: fieldMap.get("ams_rfid_status")?.trim() || null,
  };
}
