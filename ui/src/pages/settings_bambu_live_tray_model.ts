import { integratedAmsForUnit } from "../../../src-tauri/companion_browser/printer_ams_catalog.js";
import {
  diagnosticTraySnapshotKey,
  type DiagnosticTraySnapshot,
} from "../lib/diagnostic_capture";
import {
  buildBambuUnknownRfidInventoryDecision,
  translateObservedMatchNote,
  type InventoryMatchResult,
} from "../lib/inventory_match";
import {
  buildBambuLiveCatalogMatchResult,
  type BambuLiveCatalogMatchResult,
} from "../lib/bambu_live_catalog_match";
import { buildBambuLiveObservedInventoryMatchInput } from "../lib/bambu_live_observed_match";
import { formatSpoolReference } from "../lib/display_format";
import { isBorrowedInOwnership } from "../lib/inventory_domain";
import { liveTrayMatchesSlot } from "../lib/printer_live_display";
import {
  formatBambuSettingsProfileSignal,
  parseBambuSettingsProfileName,
  type BambuSettingsProfileNameParts,
} from "../lib/bambu_settings_profiles";
import { saneNozzleSettingTemp } from "../lib/bambu_nozzle_settings";
import {
  formatDisplayInteger,
  formatDisplayNumber,
  formatDisplayPercent,
  type NumberDisplayLocale,
} from "../lib/number_display";
import {
  amsDisplayPercent,
  deriveAmsRemainingGrams,
  formatAmsWeightEstimate,
  saneAmsRemainingGrams,
  saneAmsRemainingPercent,
  saneAmsSpoolWeight,
} from "../lib/ams_weight_estimate";
import type {
  BambuLiveObservedTray,
  MasterCatalogRow,
  PrinterAmsSlotRow,
} from "../lib/tauri_client";
import type { NormalizedSpoolWithMasterRow } from "../lib/spool_row_normalization";
import type { MessageParams } from "../../../src-tauri/companion_browser/message_format.js";

type TranslateFn = (key: string, fallback: string, params?: MessageParams) => string;

type BuildSettingsBambuLiveDiagnosticTrayCardInput = {
  amsReadInProgress: boolean;
  catalogRows?: MasterCatalogRow[];
  capturedTraySnapshot: DiagnosticTraySnapshot | null;
  locale?: NumberDisplayLocale;
  printerSlots?: PrinterAmsSlotRow[];
  spoolRows: NormalizedSpoolWithMasterRow[];
  t: TranslateFn;
  tray: BambuLiveObservedTray;
};

type BuildSettingsBambuLiveDiagnosticTrayCardsInput = {
  amsReadInProgress: boolean;
  catalogRows?: MasterCatalogRow[];
  captureTrayByKey: Map<string, DiagnosticTraySnapshot>;
  displayTrays: BambuLiveObservedTray[];
  locale?: NumberDisplayLocale;
  printerSlots?: PrinterAmsSlotRow[];
  spoolRows: NormalizedSpoolWithMasterRow[];
  t: TranslateFn;
};

const BAMBU_LIVE_SECONDARY_EXTERNAL_TRAY_INDEX = 254;
const BAMBU_LIVE_EXTERNAL_TRAY_INDEX = 255;

type SettingsBambuLiveDiagnosticMatchKind =
  | InventoryMatchResult["kind"]
  | BambuLiveCatalogMatchResult["kind"];

export function buildSettingsBambuLiveInventoryMatchDescription({
  matchKind,
  observedRfid,
  t,
}: {
  matchKind: SettingsBambuLiveDiagnosticMatchKind;
  observedRfid: string | null;
  t: TranslateFn;
}): string {
  if (matchKind === "rfid_exact") {
    return t(
      "settings.bambuLiveInventoryRfidMatch",
      "Exact RFID/AMS identity match against inventory.",
    );
  }
  if (matchKind === "metadata_single") {
    return t(
      "settings.bambuLiveInventoryLikelyMatch",
      "Single likely inventory match from material and live color.",
    );
  }
  if (matchKind === "metadata_multiple") {
    return t(
      "settings.bambuLiveInventoryMultipleMatches",
      "Multiple inventory rolls could match this filament.",
    );
  }
  if (matchKind === "catalog_single") {
    return t(
      "settings.bambuLiveCatalogLikelyMatch",
      "Single likely Bambu catalog match from material and live color.",
    );
  }
  if (matchKind === "catalog_multiple") {
    return t(
      "settings.bambuLiveCatalogMultipleMatches",
      "Multiple Bambu catalog entries could match this filament.",
    );
  }
  if (observedRfid) {
    return t(
      "settings.bambuLiveInventoryNoRfidMatch",
      "Observed RFID/AMS identity did not match anything in inventory.",
    );
  }
  return t("settings.bambuLiveInventoryNoMatch", "No clear inventory match yet.");
}

export function buildSettingsBambuLiveInventoryCandidateCards({
  candidates,
  t,
}: {
  candidates: NormalizedSpoolWithMasterRow[];
  t: TranslateFn;
}) {
  return candidates.slice(0, 3).map((candidate) => {
    const rfidLabel = candidate.spool.rfid_tag?.trim()
      ? t("settings.bambuLiveCandidateRfidSaved", "RFID saved")
      : t("settings.bambuLiveCandidateNoRfidSaved", "No RFID saved");
    const ownerName = candidate.spool.owner_name?.trim();
    const ownershipLabel =
      isBorrowedInOwnership(candidate.spool.ownership_type)
        ? ownerName
          ? `${t("inventory.borrowedIn", "Borrowed in")} · ${ownerName}`
          : t("inventory.borrowedIn", "Borrowed in")
        : null;

    return {
      key: candidate.spool.id,
      subtitle: [rfidLabel, ownershipLabel, candidate.spool.id].filter(Boolean).join(" · "),
      swatchColor: candidate.master.hex_color,
      title: `${candidate.master.filament_name} · ${candidate.master.color_name}`,
    };
  });
}

export function buildSettingsBambuLiveCatalogCandidateCards({
  candidates,
  t,
}: {
  candidates: MasterCatalogRow[];
  t: TranslateFn;
}) {
  return candidates.slice(0, 3).map((candidate) => ({
    key: candidate.id,
    subtitle: candidate.is_discontinued
      ? `${t("common.discontinued", "Discontinued")} · ${candidate.id}`
      : `${t("settings.bambuLiveCatalogCandidate", "Bambu catalog")} · ${candidate.id}`,
    swatchColor: candidate.hex_color,
    title: `${candidate.filament_name} · ${candidate.color_name}`,
  }));
}

function usableRfid(value?: string | null): string | null {
  const rfid = value?.trim();
  return rfid && !/^0+$/.test(rfid) ? rfid : null;
}

export function buildSettingsBambuLiveObservedRfid(
  capturedTraySnapshot: DiagnosticTraySnapshot | null,
  tray?: Pick<BambuLiveObservedTray, "observed_rfid_tag" | "tray_uuid"> | null,
): string | null {
  return usableRfid(tray?.tray_uuid) ?? usableRfid(tray?.observed_rfid_tag) ??
    usableRfid(capturedTraySnapshot?.trayUuid) ?? usableRfid(capturedTraySnapshot?.tagUid);
}

function currentTrayCapture(tray: BambuLiveObservedTray, capture: DiagnosticTraySnapshot | null) {
  if (!tray.loaded || tray.match_status === "profile_cleared" || !capture || capture.trayPresentInAms === false) return null;
  // UUID and tag UID are separate identifiers. Compare the strongest common field.
  for (const [liveField, capturedField] of [
    [tray.tray_uuid, capture.trayUuid],
    [tray.observed_rfid_tag, capture.tagUid],
  ]) {
    const live = usableRfid(liveField);
    const captured = usableRfid(capturedField);
    if (live && captured) return live.toLowerCase() === captured.toLowerCase() ? capture : null;
  }
  // Native metadata candidates describe an untagged roll. An old captured tag belongs
  // to a previous occupant even if we missed the empty-slot report between them.
  const untagged = tray.candidate_spool_ids?.length || tray.match_status === "no_clear_match" ||
    [tray.tray_uuid, tray.observed_rfid_tag].some((value) => /^0+$/.test(value?.trim() ?? ""));
  if (untagged && !buildSettingsBambuLiveObservedRfid(null, tray) && buildSettingsBambuLiveObservedRfid(capture)) {
    return null;
  }
  // An unidentified new roll cannot inherit fields from before a known unload.
  return tray.last_empty_seen_at ? null : capture;
}

export type SettingsBambuLivePresetNameParts = BambuSettingsProfileNameParts;

export const parseSettingsBambuLivePresetName = parseBambuSettingsProfileName;

export function buildSettingsBambuLivePresetSignalLabel({
  capturedTraySnapshot,
  t,
  tray,
}: {
  capturedTraySnapshot: DiagnosticTraySnapshot | null;
  t: TranslateFn;
  tray: BambuLiveObservedTray;
}): string | null {
  const trayInfoIdx =
    tray.tray_info_idx?.trim() || capturedTraySnapshot?.trayInfoIdx?.trim() || "";
  const trayIdName =
    tray.tray_id_name?.trim() || capturedTraySnapshot?.trayIdName?.trim() || "";
  const presetSignal = formatBambuSettingsProfileSignal(trayInfoIdx, trayIdName, {
    nozzleSuffix: t("settings.bambuLivePresetNozzleSuffix", "mm nozzle"),
  });
  if (!presetSignal) {
    return null;
  }
  return `${t("settings.bambuLivePresetSignal", "Filament settings preset")}: ${presetSignal}`;
}

function formatNozzleTemperature(
  value: number,
  locale: NumberDisplayLocale,
): string {
  return formatDisplayNumber(value, locale, {
    maximumFractionDigits: 1,
  });
}

export function buildSettingsBambuLiveAmsWeightLabel({
  capturedTraySnapshot,
  locale = "en",
  t,
  tray,
}: {
  capturedTraySnapshot: DiagnosticTraySnapshot | null;
  locale?: NumberDisplayLocale;
  t: TranslateFn;
  tray: BambuLiveObservedTray;
}): string | null {
  const liveTrayWeightG = saneAmsSpoolWeight(tray.tray_weight_g);
  const capturedTrayWeightG = saneAmsSpoolWeight(capturedTraySnapshot?.trayWeightG);
  const liveRemainingPercent = saneAmsRemainingPercent(tray.remaining_percent);
  const capturedRemainingPercent = saneAmsRemainingPercent(
    capturedTraySnapshot?.remainingPercent,
  );
  const liveRemainingGrams = saneAmsRemainingGrams(tray.remaining_grams);
  const capturedRemainingGrams = saneAmsRemainingGrams(capturedTraySnapshot?.remainingGrams);

  const remainingGrams = liveRemainingGrams ?? capturedRemainingGrams;
  const trayWeightG =
    remainingGrams === liveRemainingGrams
      ? liveTrayWeightG ?? capturedTrayWeightG
      : capturedTrayWeightG ?? liveTrayWeightG;
  const remainingPercent =
    remainingGrams === liveRemainingGrams
      ? liveRemainingPercent ?? capturedRemainingPercent
      : capturedRemainingPercent ?? liveRemainingPercent;
  const unit = tray.ams_index ?? capturedTraySnapshot?.amsIndex;
  const derivedRemainingGrams =
    remainingGrams ?? deriveAmsRemainingGrams(remainingPercent, trayWeightG, unit);

  return formatAmsWeightEstimate({
    basisLabel: t("settings.bambuLiveAmsWeightBasis", "AMS spool basis"),
    estimateLabel: t("settings.bambuLiveAmsWeightEstimate", "AMS estimate"),
    locale,
    remainingGrams: derivedRemainingGrams,
    remainingPercent: amsDisplayPercent(unit, derivedRemainingGrams, trayWeightG, remainingPercent),
    trayWeightG,
  });
}

export function buildSettingsBambuLiveNozzleRangeLabel({
  capturedTraySnapshot,
  locale = "en",
  t,
  tray,
}: {
  capturedTraySnapshot: DiagnosticTraySnapshot | null;
  locale?: NumberDisplayLocale;
  t: TranslateFn;
  tray?: Pick<BambuLiveObservedTray, "nozzle_temp_max_c" | "nozzle_temp_min_c"> | null;
}): string | null {
  const min = saneNozzleSettingTemp(tray?.nozzle_temp_min_c) ??
    saneNozzleSettingTemp(capturedTraySnapshot?.nozzleTempMinC);
  const max = saneNozzleSettingTemp(tray?.nozzle_temp_max_c) ??
    saneNozzleSettingTemp(capturedTraySnapshot?.nozzleTempMaxC);
  const hasMin = min != null;
  const hasMax = max != null;
  if (!hasMin && !hasMax) {
    return null;
  }

  const label = t("settings.bambuLiveNozzleRange", "Nozzle range");
  if (hasMin && hasMax) {
    return `${label}: ${formatNozzleTemperature(min, locale)}-${formatNozzleTemperature(max, locale)} C`;
  }
  if (hasMin) {
    return `${label}: min ${formatNozzleTemperature(min, locale)} C`;
  }
  if (hasMax && max != null) {
    return `${label}: max ${formatNozzleTemperature(max, locale)} C`;
  }
  return null;
}

export function buildSettingsBambuLiveTrayDisplayText({
  locale = "en",
  t,
  tray,
}: {
  locale?: NumberDisplayLocale;
  t: TranslateFn;
  tray: BambuLiveObservedTray;
}) {
  const remainingPercent = amsDisplayPercent(tray.ams_index, tray.remaining_grams, tray.tray_weight_g, tray.remaining_percent);
  return {
    detailText:
      [
        tray.filament_type,
        remainingPercent != null
          ? formatDisplayPercent(remainingPercent, locale, 1)
          : null,
      ]
        .filter(Boolean)
        .join(" · ") || "—",
    statusText: tray.loaded && tray.match_status !== "profile_cleared"
      ? tray.filament_name || tray.filament_type || t("settings.bambuLiveTrayLoaded", "Loaded")
      : t("settings.bambuLiveTrayEmptyUnknown", "Empty / unknown"),
  };
}

export function buildSettingsBambuLiveInventoryMatchPresentation({
  capturedTraySnapshot,
  primaryCatalogMatch,
  primaryInventoryMatch,
  t,
  tray,
}: {
  capturedTraySnapshot: DiagnosticTraySnapshot | null;
  primaryCatalogMatch?: MasterCatalogRow | null;
  primaryInventoryMatch: NormalizedSpoolWithMasterRow | null;
  t: TranslateFn;
  tray: BambuLiveObservedTray;
}) {
  return {
    matchLabel: primaryInventoryMatch
      ? `${primaryInventoryMatch.master.filament_name} · ${primaryInventoryMatch.master.color_name}`
      : primaryCatalogMatch
        ? `${primaryCatalogMatch.filament_name} · ${primaryCatalogMatch.color_name}`
      : t("settings.bambuLiveNoInventoryMatch", "No clear inventory match"),
    matchSwatchColor: primaryInventoryMatch
      ? primaryInventoryMatch.master.hex_color
      : primaryCatalogMatch
        ? primaryCatalogMatch.hex_color
      : tray.color_hex ?? capturedTraySnapshot?.colorHex,
  };
}

export function buildSettingsBambuLiveTrayReviewState({
  amsReadInProgress,
  observedRfid,
  t,
  tray,
}: {
  amsReadInProgress: boolean;
  t: TranslateFn;
  tray: BambuLiveObservedTray;
  observedRfid?: string | null;
}) {
  const hasReview =
    !amsReadInProgress &&
    tray.match_status &&
    tray.match_status !== "clear_match" &&
    tray.match_status !== "unknown_from_printer" &&
    tray.match_status !== "profile_cleared";
  const currentRfid = observedRfid ?? buildSettingsBambuLiveObservedRfid(null, tray);
  const rawNote = tray.match_note?.trim();
  const legacyIdentityNote = rawNote && (
    /last known (?:RFID\/AMS |tray )identity/i.test(rawNote) ||
    rawNote === "rfid_mismatch"
  );
  const note = !currentRfid && (tray.match_status === "unknown_from_printer" || legacyIdentityNote)
    ? null : rawNote;
  const translatedNote = note
    ? translateObservedMatchNote(note, (key, fallback, params) => t(key, fallback ?? "", params))
    : null;
  return {
    hasReview: Boolean(hasReview),
    matchNote: amsReadInProgress ? null : translatedNote,
    reviewTitle: translatedNote ?? (hasReview ? t("settings.diagnosticsNeedsAttention", "Needs attention") : ""),
  };
}

export function formatSettingsBambuLiveMqttTrayIndexLabel(
  trayIndex: number,
  t: TranslateFn,
): string {
  if (trayIndex === BAMBU_LIVE_EXTERNAL_TRAY_INDEX) {
    return t("settings.bambuLiveMqttExternalTrayLabel", "MQTT external tray");
  }
  if (trayIndex === BAMBU_LIVE_SECONDARY_EXTERNAL_TRAY_INDEX) {
    return t(
      "settings.bambuLiveMqttSecondaryExternalTrayLabel",
      "MQTT secondary external tray",
    );
  }
  return `${t("settings.bambuLiveMqttTrayLabel", "MQTT tray")} ${trayIndex}`;
}

export function formatSettingsBambuLiveSlotIndexLabel(
  trayIndex: number,
  t: TranslateFn,
): string {
  if (trayIndex === BAMBU_LIVE_EXTERNAL_TRAY_INDEX) {
    return t("settings.bambuLiveExternalSlotLabel", "External slot");
  }
  if (trayIndex === BAMBU_LIVE_SECONDARY_EXTERNAL_TRAY_INDEX) {
    return t("settings.bambuLiveSecondaryExternalSlotLabel", "Secondary external slot");
  }
  return `${t("settings.bambuLiveSlotLabel", "Slot")} ${trayIndex + 1}`;
}

export function formatSettingsBambuLiveSummaryTrayIndexLabel(
  trayIndex: number,
  t: TranslateFn,
  amsIndex?: number | null,
): string {
  // Active feeder values use ams.tray_now, independently of virtual tray IDs.
  if (trayIndex === 255) {
    return t("settings.bambuLiveNoActiveTray", "No active tray");
  }
  if (trayIndex === 254) {
    return amsIndex == null
      ? t("settings.bambuLiveSummaryExternalTray", "External tray")
      : t("common.unknown", "Unknown");
  }
  if (typeof amsIndex === "number") {
    const name = integratedAmsForUnit(amsIndex)?.name ?? `${t("settings.bambuLiveAmsLabel", "AMS")} ${amsIndex + 1}`;
    return `${name} · ${formatSettingsBambuLiveSlotIndexLabel(
      trayIndex,
      t,
    )}`;
  }
  return `${t("settings.bambuLiveSummaryTray", "Tray")} ${trayIndex}`;
}

export function buildSettingsBambuLiveTrayLabels({
  observedRfid,
  t,
  tray,
}: {
  observedRfid: string | null;
  t: TranslateFn;
  tray: BambuLiveObservedTray;
}) {
  const trayKeyPrefix = typeof tray.ams_index === "number" ? `ams-${tray.ams_index}` : "legacy";
  return {
    key: `live-tray-${trayKeyPrefix}-${tray.tray_index}`,
    mqttTrayLabel: formatSettingsBambuLiveMqttTrayIndexLabel(tray.tray_index, t),
    observedRfidLabel: observedRfid
      ? `${t("settings.bambuLiveObservedRfidIdentity", "Observed RFID/AMS identity")}: ${observedRfid}`
      : null,
    slotLabel:
      typeof tray.ams_index === "number"
        ? formatSettingsBambuLiveSummaryTrayIndexLabel(tray.tray_index, t, tray.ams_index)
        : formatSettingsBambuLiveSlotIndexLabel(tray.tray_index, t),
  };
}

export function resolveSettingsBambuLiveCapturedTraySnapshot({
  captureTrayByKey,
  tray,
}: {
  captureTrayByKey: Map<string, DiagnosticTraySnapshot>;
  tray: BambuLiveObservedTray;
}): DiagnosticTraySnapshot | null {
  const exactKey = diagnosticTraySnapshotKey(tray.ams_index, tray.tray_index);
  const exact = captureTrayByKey.get(exactKey);
  if (exact || (tray.ams_index != null && tray.ams_index !== 0)) {
    return exact ?? null;
  }
  // Legacy unscoped captures describe the first AMS. Both formats use MQTT tray IDs.
  const alternateKey = diagnosticTraySnapshotKey(tray.ams_index == null ? 0 : null, tray.tray_index);
  return captureTrayByKey.get(alternateKey) ?? null;
}

export function buildSettingsBambuLiveDiagnosticTrayCard({
  amsReadInProgress,
  catalogRows = [],
  capturedTraySnapshot: capturedTray,
  locale = "en",
  printerSlots = [],
  spoolRows,
  t,
  tray,
}: BuildSettingsBambuLiveDiagnosticTrayCardInput) {
  const capturedTraySnapshot = currentTrayCapture(tray, capturedTray);
  const observedRfid = buildSettingsBambuLiveObservedRfid(capturedTraySnapshot, tray);
  const preferredSlot = printerSlots.find((slot) => liveTrayMatchesSlot(slot, tray));
  const observedMatchInput =
    buildBambuLiveObservedInventoryMatchInput(tray.loaded ? tray : null, {
      rfid: observedRfid,
      material: capturedTraySnapshot?.filamentType ?? null,
      filamentName: capturedTraySnapshot?.filamentName ?? null,
      colorHex: capturedTraySnapshot?.colorHex ?? null,
    }) ?? (observedRfid ? { rfid: observedRfid } : null);
  // Use the Host's material/profile/color ranking for untagged rolls. A palette color
  // can differ from the catalog swatch, so recomputing locally can hide its candidate.
  const rankedIds = tray.loaded && !observedRfid ? tray.candidate_spool_ids : undefined;
  const lookup = (id: string) => spoolRows.find((row) => row.spool.id === id);
  const inventoryMatch: InventoryMatchResult<NormalizedSpoolWithMasterRow> = rankedIds?.length
    ? {
        kind: rankedIds.length === 1 ? "metadata_single" : "metadata_multiple",
        candidates: rankedIds.map(lookup).filter((row) => row != null),
      }
    : observedMatchInput
      ? buildBambuUnknownRfidInventoryDecision(spoolRows, { ...observedMatchInput, rfid: observedRfid }, {
          enableMetadataCandidates: Boolean(observedRfid),
          preferredSpoolId: preferredSlot?.spool_id ?? null,
        }).suggestedInventoryMatch
      : { kind: "none", candidates: [] };
  const inventoryIds = rankedIds?.length ? rankedIds : inventoryMatch.candidates.map((row) => row.spool.id);
  const primaryId = inventoryIds[0];
  const primaryInventoryMatch = inventoryMatch.candidates.find((row) => row.spool.id === primaryId) ?? null;
  const assignedId = preferredSlot?.spool_id;
  const assignmentDiffers = Boolean(assignedId && inventoryIds.length && !inventoryIds.includes(assignedId));
  const assignedMaster = assignedId ? lookup(assignedId)?.master : null;
  const assignment = assignedId && (inventoryMatch.kind !== "rfid_exact" || assignmentDiffers)
    ? {
        label: t("inventory.slotAssignment", "Slot assignment"),
        value: [
          preferredSlot?.spool_filament_name ?? assignedMaster?.filament_name,
          preferredSlot?.spool_color_name ?? assignedMaster?.color_name,
          formatSpoolReference(assignedId),
        ].filter(Boolean).join(" · "),
      }
    : null;
  const catalogTray: BambuLiveObservedTray = {
    ...tray,
    color_hex: tray.color_hex ?? capturedTraySnapshot?.colorHex ?? null,
    filament_name: tray.filament_name ?? capturedTraySnapshot?.filamentName ?? null,
    filament_type: tray.filament_type ?? capturedTraySnapshot?.filamentType ?? null,
  };
  const catalogMatch =
    observedRfid && inventoryMatch.candidates.length === 0
      ? buildBambuLiveCatalogMatchResult(catalogRows, catalogTray)
      : { kind: "none" as const, candidates: [] };
  const primaryCatalogMatch = catalogMatch.candidates[0] ?? null;
  const activeMatchKind =
    inventoryMatch.kind !== "none" ? inventoryMatch.kind : catalogMatch.kind;
  const matchDescription = buildSettingsBambuLiveInventoryMatchDescription({
    matchKind: activeMatchKind,
    observedRfid,
    t,
  });
  const presetSignalLabel = buildSettingsBambuLivePresetSignalLabel({
    capturedTraySnapshot,
    t,
    tray,
  });
  const amsWeightLabel = buildSettingsBambuLiveAmsWeightLabel({
    capturedTraySnapshot,
    locale,
    t,
    tray,
  });
  const nozzleRangeLabel = buildSettingsBambuLiveNozzleRangeLabel({
    capturedTraySnapshot,
    locale,
    t,
    tray,
  });
  const { detailText, statusText } = buildSettingsBambuLiveTrayDisplayText({
    locale,
    t,
    tray,
  });
  const presentation = buildSettingsBambuLiveInventoryMatchPresentation({
    capturedTraySnapshot,
    primaryCatalogMatch,
    primaryInventoryMatch,
    t,
    tray,
  });
  const review = buildSettingsBambuLiveTrayReviewState({
    amsReadInProgress,
    observedRfid,
    t,
    tray,
  });
  const { key, mqttTrayLabel, observedRfidLabel, slotLabel } = buildSettingsBambuLiveTrayLabels({
    observedRfid,
    t,
    tray,
  });

  return {
    assignment,
    suggestionLabel: assignmentDiffers && inventoryMatch.kind !== "rfid_exact"
      ? t("printers.suggestedRolls", "Suggested rolls")
      : null,
    candidateCountText:
      inventoryMatch.kind === "metadata_multiple"
        ? `${formatDisplayInteger(inventoryIds.length, locale)} ${t("settings.bambuLiveCandidateCount", "candidates")}`
        : catalogMatch.kind === "catalog_multiple"
          ? `${formatDisplayInteger(catalogMatch.candidates.length, locale)} ${t("settings.bambuLiveCatalogCandidateCount", "catalog entries")}`
        : null,
    candidates:
      inventoryMatch.kind !== "none"
        ? buildSettingsBambuLiveInventoryCandidateCards({
            candidates: inventoryMatch.candidates,
            t,
          })
        : buildSettingsBambuLiveCatalogCandidateCards({
            candidates: catalogMatch.candidates,
            t,
          }),
    detailText,
    hasMoreCandidates:
      inventoryMatch.kind !== "none"
        ? inventoryIds.length > 3
        : catalogMatch.candidates.length > 3,
    hasReview: review.hasReview || (!amsReadInProgress && assignmentDiffers),
    key,
    matchDescription,
    matchKind: activeMatchKind,
    showCandidateCards:
      inventoryMatch.kind === "metadata_single" ||
      inventoryMatch.kind === "metadata_multiple" ||
      catalogMatch.kind === "catalog_single" ||
      catalogMatch.kind === "catalog_multiple",
    matchLabel: primaryId && !primaryInventoryMatch
      ? formatSpoolReference(primaryId)
      : assignmentDiffers && primaryId
        ? `${presentation.matchLabel} · ${formatSpoolReference(primaryId)}`
        : presentation.matchLabel,
    matchNote: review.matchNote,
    matchSwatchColor: presentation.matchSwatchColor,
    amsWeightLabel,
    mqttTrayLabel,
    nozzleRangeLabel,
    observedRfidLabel,
    presetSignalLabel,
    reviewTitle: review.reviewTitle || (assignmentDiffers ? t("settings.diagnosticsNeedsAttention", "Needs attention") : ""),
    slotLabel,
    statusText,
  };
}

export function buildSettingsBambuLiveDiagnosticTrayCards({
  amsReadInProgress,
  catalogRows = [],
  captureTrayByKey,
  displayTrays,
  locale = "en",
  printerSlots,
  spoolRows,
  t,
}: BuildSettingsBambuLiveDiagnosticTrayCardsInput) {
  return displayTrays.map((tray) => {
    const capturedTraySnapshot = resolveSettingsBambuLiveCapturedTraySnapshot({
      captureTrayByKey,
      tray,
    });
    return buildSettingsBambuLiveDiagnosticTrayCard({
      amsReadInProgress,
      catalogRows,
      capturedTraySnapshot,
      locale,
      printerSlots,
      spoolRows,
      t,
      tray,
    });
  });
}
