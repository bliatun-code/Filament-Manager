import { integratedAmsForUnit } from "../../../src-tauri/companion_browser/printer_ams_catalog.js";
import {
  amsDisplayPercent,
  deriveAmsRemainingGrams,
  saneAmsRemainingGrams,
  saneAmsRemainingPercent,
  saneAmsSpoolWeight,
} from "./ams_weight_estimate";
import { parseDateTimeMs } from "./date_time";
import { liveTrayMatchesSlot } from "./printer_live_display";
import { resolveSpoolTareWeight } from "./spool_weight";
import type {
  BambuLiveIntegrationSettings,
  BambuLiveObservedTray,
  PrinterAmsSlotRow,
  SpoolWithMasterRow,
} from "./tauri_client";

export const AMS_WEIGHT_ESTIMATE_MAX_AGE_MS = 10 * 60 * 1000;
export const AMS_WEIGHT_ESTIMATE_FUTURE_SKEW_MS = 5_000;
export const AMS_WEIGHT_ESTIMATE_MAX_BASIS_G = 100_000;

export type AcceptableAmsWeightEstimate = {
  spoolId: string;
  remainingGrams: number;
  remainingPercent: number;
  trayWeightG: number;
  tareWeightG: number;
  calculatedTotalWeightG: number;
  weightSeenAt: string;
  expectedCurrentGrams: number | null;
};

export function canOfferAmsWeightEstimateFromSource(
  source: "LIVE" | "CACHED" | "OFFLINE",
  liveConfig: BambuLiveIntegrationSettings | null | undefined,
): boolean {
  const amsReadingBits = liveConfig?.observed_state?.ams_reading_bits?.trim() ?? "";
  return Boolean(
    source === "LIVE" &&
      liveConfig?.enabled === true &&
      liveConfig.observed_state?.online === true &&
      liveConfig.observed_state.mqtt_connected === true &&
      (!amsReadingBits || amsReadingBits === "0"),
  );
}

export function buildAcceptableAmsWeightEstimate(
  slot: PrinterAmsSlotRow,
  row: SpoolWithMasterRow,
  tray: BambuLiveObservedTray | null | undefined,
  nowMs = Date.now(),
): AcceptableAmsWeightEstimate | null {
  const assignedSpoolId = slot.spool_id?.trim() ?? "";
  const targetSpoolId = row.spool.id.trim();
  if (
    !assignedSpoolId ||
    assignedSpoolId !== targetSpoolId ||
    !tray
  ) {
    return null;
  }
  if (
    slot.live_match_status !== "clear_match" ||
    slot.live_matched_inventory_mode !== "exact_rfid" ||
    slot.live_matched_inventory_spool_id?.trim() !== targetSpoolId ||
    tray.match_status !== "clear_match" ||
    tray.matched_inventory_mode !== "exact_rfid" ||
    tray.matched_inventory_spool_id?.trim() !== targetSpoolId
  ) {
    return null;
  }

  const reading = freshAmsWeightReading(slot, tray, nowMs);
  if (!reading) return null;
  const tareWeightG = resolveSpoolTareWeight(
    row.spool.spool_tare_weight_g,
    row.master.vendor,
  );
  return {
    spoolId: targetSpoolId,
    ...reading,
    tareWeightG,
    calculatedTotalWeightG: reading.remainingGrams + tareWeightG,
    expectedCurrentGrams: saneAmsRemainingGrams(slot.spool_remaining_g),
  };
}

// A new roll can use the observed capacity as an editable default. Accepting
// a correction for an existing roll additionally requires exact RFID above.
export function freshAmsWeightReading(
  slot: PrinterAmsSlotRow,
  tray: BambuLiveObservedTray,
  nowMs = Date.now(),
) {
  if (!slot.live_loaded || !tray.loaded || !liveTrayMatchesSlot(slot, tray)) return null;
  const remainingGrams = saneAmsRemainingGrams(slot.live_remaining_grams);
  const remainingPercent = saneAmsRemainingPercent(slot.live_remaining_percent);
  const trayWeightG = saneAmsSpoolWeight(slot.live_tray_weight_g);
  const weightSeenAt = slot.live_weight_seen_at?.trim() ?? "";
  const weightSeenAtMs = parseDateTimeMs(weightSeenAt);
  const identitySeenAt = slot.live_last_identity_seen_at?.trim() ?? "";
  const identitySeenAtMs = parseDateTimeMs(identitySeenAt);
  const cacheClearedAt = slot.live_cache_cleared_at?.trim() ?? "";
  const cacheClearedAtMs = cacheClearedAt ? parseDateTimeMs(cacheClearedAt) : null;
  if (weightSeenAtMs == null || identitySeenAtMs == null) return null;
  const ageMs = nowMs - weightSeenAtMs;
  const identityAgeMs = nowMs - identitySeenAtMs;
  if (
    remainingGrams == null ||
    trayWeightG == null ||
    trayWeightG > AMS_WEIGHT_ESTIMATE_MAX_BASIS_G ||
    ageMs < -AMS_WEIGHT_ESTIMATE_FUTURE_SKEW_MS ||
    ageMs > AMS_WEIGHT_ESTIMATE_MAX_AGE_MS ||
    identityAgeMs < -AMS_WEIGHT_ESTIMATE_FUTURE_SKEW_MS ||
    identityAgeMs > AMS_WEIGHT_ESTIMATE_MAX_AGE_MS ||
    (cacheClearedAt &&
      (cacheClearedAtMs == null ||
        weightSeenAtMs <= cacheClearedAtMs ||
        identitySeenAtMs <= cacheClearedAtMs))
  ) {
    return null;
  }

  if (
    saneAmsRemainingGrams(tray.remaining_grams) !== remainingGrams ||
    saneAmsSpoolWeight(tray.tray_weight_g) !== trayWeightG
  ) {
    return null;
  }

  const rack = integratedAmsForUnit(tray.ams_index ?? -1);
  if (slot.live_weight_is_direct) {
    if (
      !rack || tray.tray_index < 0 || tray.tray_index >= rack.slots ||
      tray.last_weight_seen_at !== weightSeenAt ||
      !Number.isSafeInteger(remainingGrams) || !Number.isSafeInteger(trayWeightG) ||
      remainingGrams <= 0 || remainingGrams > trayWeightG
    ) return null;
    // AMS 3P/3H can send 24% and 247 g together for a 250 g sample.
    const percentOfRoll = amsDisplayPercent(tray.ams_index, remainingGrams, trayWeightG, null);
    if (percentOfRoll == null) return null;
    return { remainingGrams, remainingPercent: percentOfRoll, trayWeightG, weightSeenAt };
  }
  if (
    remainingPercent == null ||
    saneAmsRemainingPercent(tray.remaining_percent) !== remainingPercent ||
    deriveAmsRemainingGrams(remainingPercent, trayWeightG, tray.ams_index) !== remainingGrams
  ) return null;
  return { remainingGrams, remainingPercent, trayWeightG, weightSeenAt };
}

export function isCurrentAmsWeightEstimate(
  expected: AcceptableAmsWeightEstimate | null | undefined,
  source: "LIVE" | "CACHED" | "OFFLINE",
  liveConfig: BambuLiveIntegrationSettings | null | undefined,
  slot: PrinterAmsSlotRow | null | undefined,
  row: SpoolWithMasterRow | null | undefined,
  tray: BambuLiveObservedTray | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (
    !expected ||
    !slot ||
    !row ||
    !canOfferAmsWeightEstimateFromSource(source, liveConfig)
  ) {
    return false;
  }
  return sameAmsWeightEstimate(
    expected,
    buildAcceptableAmsWeightEstimate(slot, row, tray, nowMs),
  );
}

export function sameAmsWeightEstimate(
  expected: AcceptableAmsWeightEstimate,
  current: AcceptableAmsWeightEstimate | null,
): boolean {
  return Boolean(
    current &&
      current.spoolId === expected.spoolId &&
      current.remainingGrams === expected.remainingGrams &&
      current.remainingPercent === expected.remainingPercent &&
      current.trayWeightG === expected.trayWeightG &&
      current.tareWeightG === expected.tareWeightG &&
      current.expectedCurrentGrams === expected.expectedCurrentGrams &&
      current.weightSeenAt === expected.weightSeenAt,
  );
}
