import { parsePrinterObservationTime } from "./companion_spool_weight.js";
import { isSpoolStatusLiveRfidCandidate } from "./companion_domain.js";
import { bambuSupportMaterial } from "./bambu_support_material.js";

function normalizedText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const COMPOSITE_SWATCH_PATTERN = /^(multi|gradient)\((.*)\)$/i;
const LIVE_COLOR_MATCH_DISTANCE = 48;
const MATERIAL_FAMILY_TOKENS = [
  "pla",
  "petg",
  "abs",
  "asa",
  "tpu",
  "pc",
  "pa",
  "cpe",
  "hips",
  "pva",
  "pet",
  "pp",
  "pom",
  "support",
];

function normalizedHex(value) {
  const hex = String(value || "").trim().replace(/^#/, "").toUpperCase();
  if (/^[0-9A-F]{3}$/.test(hex)) {
    return `#${hex
      .split("")
      .map((part) => `${part}${part}`)
      .join("")}`;
  }
  return /^[0-9A-F]{6}$/.test(hex) ? `#${hex}` : "";
}

function materialFamilyFromText(value) {
  const support = bambuSupportMaterial(value);
  if (support) return support;
  const tokens = normalizedText(value).split(" ").filter(Boolean);
  if (tokens.length === 0) {
    return "";
  }
  return (
    MATERIAL_FAMILY_TOKENS.find((family) => tokens.some((token) => token === family)) ||
    MATERIAL_FAMILY_TOKENS.find((family) => tokens.some((token) => token.startsWith(family))) ||
    ""
  );
}

function normalizedSwatchHexes(value) {
  const raw = String(value || "").trim();
  const solid = normalizedHex(raw);
  if (solid) {
    return [solid];
  }
  const compositeMatch = raw.match(COMPOSITE_SWATCH_PATTERN);
  const colorSource = compositeMatch ? compositeMatch[2] : raw;
  return colorSource
    .split(/[;,]/)
    .map(normalizedHex)
    .filter(Boolean);
}

function rgbFromHex(value) {
  const hex = normalizedHex(value).slice(1);
  if (hex.length !== 6) {
    return null;
  }
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  return [red, green, blue].some((channel) => Number.isNaN(channel))
    ? null
    : [red, green, blue];
}

function colorDistance(left, right) {
  const red = left[0] - right[0];
  const green = left[1] - right[1];
  const blue = left[2] - right[2];
  return Math.sqrt(red * red + green * green + blue * blue);
}

function swatchMatchesObservedColor(observedHex, candidateHexes) {
  const observedRgb = rgbFromHex(observedHex);
  if (!observedRgb || candidateHexes.length === 0) {
    return false;
  }
  return candidateHexes.some((candidateHex) => {
    const candidateRgb = rgbFromHex(candidateHex);
    return candidateRgb
      ? colorDistance(observedRgb, candidateRgb) <= LIVE_COLOR_MATCH_DISTANCE
      : false;
  });
}

export function liveSlotObservedRfid(slot) {
  return [slot?.live_tray_uuid, slot?.live_observed_rfid_tag]
    .map(tag => String(tag || "").trim()).find(tag => tag && !/^0+$/.test(tag)) || "";
}

function freshRfidTime(time, now) {
  return Number.isFinite(time) && now - time >= -5000 && now - time <= 10 * 60 * 1000;
}

export function slotRfidReviewIsCurrent(slot, reviewedAt, now = Date.now()) {
  const at = parsePrinterObservationTime(reviewedAt);
  return freshRfidTime(at, now) && at <= parsePrinterObservationTime(slot?.live_last_identity_seen_at) &&
    (!slot?.live_cache_cleared_at || at > parsePrinterObservationTime(slot.live_cache_cleared_at));
}

export function unknownSlotObservation(printerId, slot, assignedSpoolId = null, now = Date.now()) {
  const tag = liveSlotObservedRfid(slot);
  if (!tag || !slot?.live_loaded || slot.live_mqtt_connected !== true ||
      slot.live_match_status !== "unknown_rfid" || (slot.spool_id && slot.spool_id !== assignedSpoolId)) return null;
  const observedAt = slot.live_last_identity_seen_at;
  if (!slotRfidReviewIsCurrent(slot, observedAt, now) ||
      !freshRfidTime(parsePrinterObservationTime(slot.live_printer_last_seen_at), now)) return null;
  return {printer_id: printerId, slot_id: slot.slot_id, rfid_tag: tag, observed_at: observedAt};
}

export function liveSlotHasLoadedRoll(slot) {
  return slot?.live_loaded === true || slot?.loaded === true;
}

// Compare the two identities without treating a manually selected palette or a preset as a tag.
export function observedRollConflictsWithAssignment(slot) {
  if (!slot.spool_id || !slot.live_loaded || !slot.live_mqtt_connected) return false;
  const ids = [slot.live_tray_uuid, slot.live_observed_rfid_tag]
    .map(value => String(value || "").trim().toUpperCase())
    .filter(value => value && !/^0+$/.test(value));
  const color = normalizedHex(slot.live_color_hex);
  const override = String(slot.rfid_override_tray_uuid || "").trim().toUpperCase();
  if (color && color === normalizedHex(slot.rfid_override_color_hex) &&
      (override ? ids.includes(override) : !ids.length)) return false;
  if (ids.length && slot.spool_rfid_tag) {
    return !ids.includes(slot.spool_rfid_tag.trim().toUpperCase());
  }
  if (slot.live_matched_inventory_mode === "exact_rfid" && slot.live_matched_inventory_spool_id) {
    return slot.live_matched_inventory_spool_id !== slot.spool_id;
  }
  const liveMaterial = materialFamilyFromText(slot.live_filament_type);
  const savedMaterial = materialFamilyFromText(slot.spool_material);
  if (liveMaterial && savedMaterial && liveMaterial !== savedMaterial) return true;
  if (!ids.length && slot.live_match_status === "clear_match" &&
      slot.live_matched_inventory_mode === "configured_metadata" && slot.live_matched_inventory_spool_id) {
    return slot.live_matched_inventory_spool_id !== slot.spool_id;
  }
  const colors = normalizedSwatchHexes(slot.spool_hex_color);
  return !!color && colors.length > 0 &&
    (slot.live_match_status === "unknown_rfid" || slot.live_candidate_spool_ids?.some(id => id !== slot.spool_id)) &&
    !swatchMatchesObservedColor(color, colors);
}

export function rowCanReceiveLiveBambuRfid(row) {
  const vendor = normalizedText(row?.master?.vendor);
  return (
    vendor.includes("bambu") &&
    !String(row?.spool?.rfid_tag || "").trim() &&
    isSpoolStatusLiveRfidCandidate(row?.spool?.status)
  );
}

export function rowMatchesLiveBambuSlot(slot, row) {
  if (!rowCanReceiveLiveBambuRfid(row)) {
    return false;
  }
  const liveMaterialFamily = materialFamilyFromText(
    slot?.live_filament_type || slot?.live_filament_name || slot?.live_tray_id_name,
  );
  const rowMaterialFamily = materialFamilyFromText(
    row?.master?.material || row?.master?.filament_name,
  );
  if (!liveMaterialFamily || liveMaterialFamily !== rowMaterialFamily) {
    return false;
  }

  const liveProfile = bambuSupportMaterial(slot?.live_filament_name) ?? normalizedText(slot?.live_filament_name);
  const rowProfile = bambuSupportMaterial(row?.master?.filament_name) ?? normalizedText(row?.master?.filament_name);
  const hasVariant = liveProfile.split(" ").some(token =>
    token.length >= 2 && !MATERIAL_FAMILY_TOKENS.includes(token) && token !== "bambu");
  if (hasVariant && liveProfile !== rowProfile &&
      !` ${rowProfile} `.includes(` ${liveProfile} `) &&
      !` ${liveProfile} `.includes(` ${rowProfile} `)) {
    return false;
  }

  const liveHex = normalizedHex(slot?.live_color_hex);
  const rowHexes = normalizedSwatchHexes(row?.master?.hex_color);
  if (liveHex) {
    return rowHexes.length > 0 ? swatchMatchesObservedColor(liveHex, rowHexes) : false;
  }

  const liveName = normalizedText(slot?.live_filament_name || slot?.live_tray_id_name);
  const rowColor = normalizedText(row?.master?.color_name);
  const rowFilament = normalizedText(row?.master?.filament_name);
  if (!liveName || !rowColor) {
    return false;
  }
  return liveName.includes(rowColor) || rowColor.includes(liveName) || rowFilament.includes(liveName);
}

export function buildLiveInventoryCandidateRows(slot, spoolRows) {
  const observedRfid = liveSlotObservedRfid(slot);
  if (
    slot?.live_match_status !== "unknown_rfid" ||
    !observedRfid ||
    !liveSlotHasLoadedRoll(slot)
  ) {
    return [];
  }

  const rows = Array.isArray(spoolRows) ? spoolRows : [];
  const assignedSpoolId = String(slot?.spool_id || "").trim();
  if (assignedSpoolId) {
    const assignedRow = rows.find(
      (row) => String(row?.spool?.id || "").trim() === assignedSpoolId,
    );
    return assignedRow && rowMatchesLiveBambuSlot(slot, assignedRow) ? [assignedRow] : [];
  }

  const candidates = [];
  const seenIds = new Set();
  const preferredId = String(slot?.live_matched_inventory_spool_id || "").trim();
  if (preferredId) {
    const preferred = rows.find((row) => String(row?.spool?.id || "").trim() === preferredId);
    if (preferred && rowMatchesLiveBambuSlot(slot, preferred)) {
      candidates.push(preferred);
      seenIds.add(preferredId);
    }
  }

  for (const row of rows) {
    const spoolId = String(row?.spool?.id || "").trim();
    if (!spoolId || seenIds.has(spoolId)) {
      continue;
    }
    if (!rowMatchesLiveBambuSlot(slot, row)) {
      continue;
    }
    candidates.push(row);
    seenIds.add(spoolId);
  }

  return candidates;
}
