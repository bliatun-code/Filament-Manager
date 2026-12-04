import type {
  BambuLiveIntegrationEntry,
  BambuLiveObservedTray,
  MasterCatalogRow,
  PrinterAmsSlotRow,
  PrinterOverviewRow,
  SpoolWithMasterRow,
} from "./tauri_client";
import {
  buildBambuLiveCatalogMatchResult,
  type BambuLiveCatalogMatchResult,
} from "./bambu_live_catalog_match";
import { buildBambuLiveObservedInventoryMatchInput } from "./bambu_live_observed_match";
import type { Locale } from "./i18n";
import { parseDateTimeMs } from "./date_time";
import { normalizeHexColor } from "./color_utils";
import {
  buildBambuUnknownRfidInventoryDecision,
  inventorySwatchConflicts,
  materialFamily,
  type InventoryMatchResult,
} from "./inventory_match";
import {
  compareObservedTimestamps,
  findLiveTrayForSlot,
  formatDateTime,
  formatRelativeAge,
  isOlderThanMinutes,
  isRecentPrinterJobActivity,
  isUnknownLiveRfid,
  liveActiveTrayMatchesSlot,
  liveTrayDisagreesWithTag,
  liveTrayIdentity,
  liveUnknownMatchesSlotOverride,
} from "./printer_live_display";

type TranslateFn = (key: string, fallback?: string) => string;

function freshSlotReading(at?: string | null, clearedAt?: string | null): boolean {
  const time = parseDateTimeMs(at);
  if (time == null || (clearedAt && time <= (parseDateTimeMs(clearedAt) ?? Infinity))) return false;
  const age = Date.now() - time;
  return age >= -5000 && age <= 10 * 60_000;
}

export function freshUnknownSlotRfid(slot: PrinterAmsSlotRow, tray?: BambuLiveObservedTray | null): string | null {
  return tray?.loaded && isUnknownLiveRfid(tray) && freshSlotReading(tray.last_identity_seen_at, slot.live_cache_cleared_at)
    ? liveTrayIdentity(tray) : null;
}

export function isCurrentSlotRfidReview(slot: PrinterAmsSlotRow, current: BambuLiveObservedTray | null | undefined, reviewed: BambuLiveObservedTray): boolean {
  const reviewedAt = reviewed.last_identity_seen_at;
  const tag = freshUnknownSlotRfid(slot, current);
  return !!tag && tag.toUpperCase() === liveTrayIdentity(reviewed).toUpperCase() &&
    freshSlotReading(reviewedAt, slot.live_cache_cleared_at) &&
    (parseDateTimeMs(reviewedAt) ?? Infinity) <= Date.now() &&
    (compareObservedTimestamps(reviewedAt, current?.last_identity_seen_at) ?? 1) <= 0 &&
    (!current?.last_empty_seen_at || (compareObservedTimestamps(reviewedAt, current.last_empty_seen_at) ?? -1) > 0);
}

// The printer's heartbeat can continue long after the last physical AMS reading.
function trayMetadataTime(config: BambuLiveIntegrationEntry["config"] | null, tray: BambuLiveObservedTray) {
  if (tray.last_metadata_seen_at) return tray.last_metadata_seen_at;
  const raw = config?.observed_state?.raw_payload_json;
  if (!raw || typeof raw !== "object" || !("_bfm_observed_fields" in raw)) return null;
  const clocks = raw._bfm_observed_fields;
  if (!clocks || typeof clocks !== "object") return null;
  const value = (clocks as Record<string, unknown>)[`ams_${tray.ams_index ?? 0}_tray_${tray.tray_index}_metadata_at`];
  return typeof value === "string" ? value : null;
}

/** Physical roll to display when there is no assignment, or current AMS evidence contradicts it. */
export function observedSlotFilament(
  slot: PrinterAmsSlotRow, tray: BambuLiveObservedTray | null,
  config: BambuLiveIntegrationEntry["config"] | null, liveSource: boolean,
) {
  if (!liveSource || !tray?.loaded || tray.match_status === "profile_cleared") return null;
  if (config ? !config.enabled || !config.observed_state?.online || !config.observed_state.mqtt_connected
    : slot.live_mqtt_connected !== true) return null;
  const hasTag = !!liveTrayIdentity(tray);
  const tagTime = hasTag ? tray.last_identity_seen_at : null;
  const metadataTime = trayMetadataTime(config, tray);
  const seenAt = (compareObservedTimestamps(tagTime, metadataTime) ?? 0) > 0
    ? tagTime : metadataTime ?? tagTime;
  const stamp = parseDateTimeMs(seenAt);
  if (!seenAt || stamp == null || stamp > Date.now() + 5000 ||
      (slot.live_cache_cleared_at && stamp <= (parseDateTimeMs(slot.live_cache_cleared_at) ?? Infinity))) return null;
  const observation = {tray, seenAt, fresh: freshSlotReading(seenAt)};
  if (!slot.spool_id) return observation;
  if (tray.matched_inventory_mode === "exact_rfid" && tray.matched_inventory_spool_id === slot.spool_id) return null;
  if (liveUnknownMatchesSlotOverride(slot, tray)) return null;
  const color = normalizeHexColor(tray.color_hex, {uppercase:true});
  if (!hasTag && color && !slot.rfid_override_tray_uuid &&
      color === normalizeHexColor(slot.rfid_override_color_hex, {uppercase:true})) return null;
  const material = materialFamily(tray.filament_type);
  const assignedMaterial = materialFamily(slot.spool_material);
  if (tagTime && liveTrayDisagreesWithTag(tray, slot.spool_rfid_tag)) return observation;
  if (material && assignedMaterial && material !== assignedMaterial) return observation;
  if (tray.matched_inventory_spool_id) return tray.matched_inventory_spool_id === slot.spool_id ? null : observation;
  const candidates = tray.candidate_spool_ids ?? [];
  if (candidates.length) return candidates.includes(slot.spool_id) ? null : observation;
  return tray.match_status === "no_clear_match" && inventorySwatchConflicts(tray.color_hex, slot.spool_hex_color)
    ? observation : null;
}

export function observedSlotWeightIsFresh(slot: PrinterAmsSlotRow, tray: BambuLiveObservedTray): boolean {
  return freshSlotReading(tray.last_weight_seen_at, slot.live_cache_cleared_at) &&
    (compareObservedTimestamps(tray.last_weight_seen_at, tray.last_empty_seen_at) ?? 1) > 0;
}

export function observedPrinterSlots(
  printer: PrinterOverviewRow, integrations: Record<string, BambuLiveIntegrationEntry["config"]>,
  allowOverviewTray: boolean, source: "LIVE" | "CACHED" | "OFFLINE",
) {
  const observations = new Map<string, NonNullable<ReturnType<typeof observedSlotFilament>>>();
  if (source !== "LIVE") return observations;
  for (const slot of printer.slots) {
    const {liveConfig, tray} = findLiveTrayForSlot(
      printer.printer.id, slot, integrations, allowOverviewTray && slot.live_mqtt_connected !== false, source,
    );
    const observation = observedSlotFilament(slot, tray, liveConfig, true);
    if (observation) observations.set(slot.slot_id, observation);
  }
  return observations;
}

export type PrinterSlotDisplayState = {
  effectiveLiveTray: BambuLiveObservedTray | null;
  liveMatchedSpool: SpoolWithMasterRow | null;
  lastLiveIdentityAt: string | null;
  liveIdentityFresh: boolean;
  liveSignalEnabled: boolean;
  liveSlotInUse: boolean;
  liveIdentityLabel: string | null;
  unknownLiveRfid: boolean;
  rfidOverridden: boolean;
  showManualLabel: boolean;
  liveObservedAge: string | null;
  liveObservedAtLabel: string | null;
  duplicateRfidRolls: SpoolWithMasterRow[];
  liveInventoryMatch: InventoryMatchResult;
  liveSuggestedInventoryMatch: InventoryMatchResult;
  liveCatalogMatch: BambuLiveCatalogMatchResult;
  slotSwatchHex: string | null;
};

export function derivePrinterSlotDisplayState(options: {
  slot: PrinterAmsSlotRow;
  liveConfig: BambuLiveIntegrationEntry["config"] | null;
  liveTray: BambuLiveObservedTray | null;
  spoolRows?: SpoolWithMasterRow[];
  catalogRows?: MasterCatalogRow[];
  selectedTargetSpool: SpoolWithMasterRow | null;
  clientReadOnly: boolean;
  clientPrinterSource: "LIVE" | "CACHED" | "OFFLINE";
  locale: Locale;
  t: TranslateFn;
  findSpoolById: (spoolId?: string | null) => SpoolWithMasterRow | null;
}): PrinterSlotDisplayState {
  const {
    slot,
    liveConfig,
    liveTray,
    spoolRows = [],
    catalogRows = [],
    selectedTargetSpool,
    clientReadOnly,
    clientPrinterSource,
    locale,
    t,
    findSpoolById,
  } = options;
  const isExtSlot = (slot.ams_id ?? "").endsWith("_ext");
  const metadataTime = liveTray ? trayMetadataTime(liveConfig, liveTray) : null;
  const liveEvidenceTime = (compareObservedTimestamps(liveTray?.last_identity_seen_at, metadataTime) ?? 0) > 0
    ? liveTray?.last_identity_seen_at : metadataTime ?? liveTray?.last_identity_seen_at;
  const liveCacheSuppressedByManualClear =
    !isExtSlot &&
    !!slot.live_cache_cleared_at &&
    (
      compareObservedTimestamps(
        liveEvidenceTime ?? liveConfig?.observed_state?.last_seen_at ?? null,
        slot.live_cache_cleared_at,
      ) ?? -1
    ) <= 0;
  const effectiveLiveTray = liveCacheSuppressedByManualClear ? null : liveTray;
  const liveMatchedSpool = findSpoolById(effectiveLiveTray?.matched_inventory_spool_id);
  const lastLiveIdentityAt =
    effectiveLiveTray?.last_identity_seen_at ??
    (isExtSlot ? liveConfig?.observed_state?.last_seen_at ?? null : null);
  const liveIdentityFresh = !isOlderThanMinutes(lastLiveIdentityAt, 10);
  const liveSignalEnabled = clientPrinterSource === "LIVE" && (liveConfig
    ? liveConfig.enabled && liveConfig.observed_state?.online !== false && liveConfig.observed_state?.mqtt_connected !== false
    : clientReadOnly && !!effectiveLiveTray && slot.live_mqtt_connected !== false);
  const activeTrayMatchesSlot =
    Boolean(liveConfig?.enabled) &&
    liveActiveTrayMatchesSlot(
      slot,
      liveConfig?.observed_state?.active_tray_index,
      liveConfig?.observed_state?.active_ams_index,
    );
  const observed = liveConfig?.observed_state;
  const freshActivity = isRecentPrinterJobActivity(observed?.job_activity_at);
  const activePhase = ["RUNNING", "PAUSE", "PAUSED"].includes(observed?.gcode_state?.trim().toUpperCase() ?? "");
  const hasTiming = observed?.progress_percent != null || observed?.remaining_minutes != null;
  const activePrintContext = observed?.online && observed.mqtt_connected &&
    ((hasTiming && (observed.job_activity_at === undefined || freshActivity)) || (freshActivity && activePhase));
  // Settings and overview are independent Host reads and can straddle an AMS change.
  const overviewHasNewerFeeder = slot.live_is_active != null &&
    (compareObservedTimestamps(slot.live_printer_last_seen_at, observed?.last_seen_at) ?? 0) > 0;
  const hasFreshFeederReading = liveConfig?.enabled && observed?.active_tray_index != null &&
    !overviewHasNewerFeeder && !isOlderThanMinutes(observed.last_seen_at, 10);
  const overviewFeederIsFresh = slot.live_printer_last_seen_at
    ? !isOlderThanMinutes(slot.live_printer_last_seen_at, 10) : liveIdentityFresh;
  // Older Hosts also flag EXT for tray_now=255 (unloaded). A bare overview flag
  // on an empty holder cannot identify external filament. Explicit 254 still can.
  const overviewCanShowFeeder = !isExtSlot || Boolean(slot.spool_id || effectiveLiveTray?.loaded || slot.live_loaded);
  const lastLiveActiveAt =
    activeTrayMatchesSlot && activePrintContext
      ? observed?.job_activity_at ?? observed?.last_seen_at ?? null
      : null;
  const liveActiveSignalFresh = !isOlderThanMinutes(lastLiveActiveAt, 10);
  const feederSlotLoaded = overviewHasNewerFeeder ? slot.live_loaded : effectiveLiveTray?.loaded;
  const liveSlotInUse =
    liveSignalEnabled &&
    (isExtSlot || feederSlotLoaded !== false) &&
    ((hasFreshFeederReading && activeTrayMatchesSlot && activePrintContext && liveActiveSignalFresh) ||
      (!hasFreshFeederReading && slot.live_is_active === true && overviewFeederIsFresh && overviewCanShowFeeder));
  const savedRfidTag = slot.spool_rfid_tag?.trim() ?? "";
  const unknownLiveRfid =
    liveIdentityFresh && liveSignalEnabled && isUnknownLiveRfid(effectiveLiveTray);
  const rfidOverridden = unknownLiveRfid && liveUnknownMatchesSlotOverride(slot, effectiveLiveTray);
  const lastLiveObservationAt = liveSlotInUse
    ? (hasFreshFeederReading ? lastLiveActiveAt : slot.live_printer_last_seen_at) ?? lastLiveIdentityAt
    : lastLiveIdentityAt;
  const liveObservedAge = formatRelativeAge(lastLiveObservationAt, t, locale);
  const liveObservedAtLabel = lastLiveObservationAt
    ? formatDateTime(lastLiveObservationAt, locale)
    : null;
  const observedInventoryInput =
    buildBambuLiveObservedInventoryMatchInput(effectiveLiveTray);
  const inventoryDecision = observedInventoryInput
    ? buildBambuUnknownRfidInventoryDecision(spoolRows, observedInventoryInput, {
        enableMetadataCandidates: unknownLiveRfid,
        preferredSpoolId: slot.spool_id ?? null,
      })
    : {
        strictInventoryMatch: { kind: "none" as const, candidates: [] },
        suggestedInventoryMatch: { kind: "none" as const, candidates: [] },
      };
  const liveInventoryMatch = inventoryDecision.strictInventoryMatch;
  const duplicateRfidRolls = liveInventoryMatch.kind === "rfid_exact" && liveInventoryMatch.candidates.length > 1
    ? liveInventoryMatch.candidates : [];
  const liveExactMatch =
    liveSignalEnabled && liveIdentityFresh && effectiveLiveTray?.loaded &&
    effectiveLiveTray.matched_inventory_mode === "exact_rfid" &&
    effectiveLiveTray.matched_inventory_spool_id === slot.spool_id;
  const liveIdentityLabel =
    duplicateRfidRolls.length ? null : liveExactMatch
      ? t("printers.liveRfid", "Live RFID")
      : savedRfidTag
        ? t("inventory.rfidRegistered", "RFID registered")
      : null;
  const showManualLabel =
    !!slot.spool_id &&
    !liveIdentityLabel &&
    !rfidOverridden &&
    liveSignalEnabled &&
    isOlderThanMinutes(lastLiveIdentityAt, 10);
  const liveSuggestedInventoryMatch = inventoryDecision.suggestedInventoryMatch;
  const liveCatalogMatch =
    unknownLiveRfid && liveSuggestedInventoryMatch.candidates.length === 0
      ? buildBambuLiveCatalogMatchResult(catalogRows, effectiveLiveTray)
      : { kind: "none" as const, candidates: [] };
  const slotSwatchHex =
    (liveIdentityFresh ? liveMatchedSpool?.master.hex_color : null) ??
    selectedTargetSpool?.master.hex_color ??
    slot.spool_hex_color ??
    null;

  return {
    effectiveLiveTray,
    liveMatchedSpool,
    lastLiveIdentityAt,
    liveIdentityFresh,
    liveSignalEnabled,
    liveSlotInUse,
    liveIdentityLabel,
    unknownLiveRfid,
    rfidOverridden,
    showManualLabel,
    liveObservedAge,
    liveObservedAtLabel,
    duplicateRfidRolls,
    liveInventoryMatch,
    liveSuggestedInventoryMatch,
    liveCatalogMatch,
    slotSwatchHex,
  };
}
