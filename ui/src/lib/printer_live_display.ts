import {
  buildSwatchActionButtonStyle,
  buildSwatchSurfaceStyle,
  swatchRgba,
  type SwatchSurfaceStrength,
} from "./color_utils";
import { parseDateTimeMs } from "./date_time";
import { parseSpoolStatus } from "./inventory_domain";
import {
  formatDisplayInteger,
  type NumberDisplayLocale,
} from "./number_display";
import type {
  BambuLiveIntegrationEntry,
  BambuLiveObservedTray,
  PrinterAmsSlotRow,
} from "./tauri_client";
import type { ResolvedTheme } from "./theme_mode";
export { formatDateTime } from "./date_time";
export { commandErrorText } from "./error_text";
export { formatGrams } from "./weight_display";

type TranslateFn = (key: string, fallback?: string) => string;
const BAMBU_PRIMARY_EXTERNAL_TRAY_INDEX = 255;
const BAMBU_SECONDARY_EXTERNAL_TRAY_INDEX = 254;
const LIGHT_PRINTER_SWATCH_SURFACE_BORDER = "rgba(100, 116, 139, 0.42)";
const LIGHT_PRINTER_SWATCH_HOVER_BORDER = "rgba(2, 132, 199, 0.86)";
const LIGHT_PRINTER_SWATCH_SELECTED_BORDER = "rgba(2, 132, 199, 0.94)";

export function formatRelativeAge(
  raw: string | null | undefined,
  t: TranslateFn,
  locale: NumberDisplayLocale = "en",
): string | null {
  const parsedMs = parseDateTimeMs(raw);
  if (parsedMs == null) {
    return null;
  }
  const diffMs = Date.now() - parsedMs;
  const diffMinutes = Math.max(0, Math.round(diffMs / 60000));
  if (diffMinutes < 1) {
    return t("common.justNow", "just now");
  }
  if (diffMinutes < 60) {
    return `${formatDisplayInteger(diffMinutes, locale)} ${t("common.minutes", "min")}`;
  }
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) {
    return `${formatDisplayInteger(diffHours, locale)} ${t("common.hoursShort", "h")}`;
  }
  const diffDays = Math.round(diffHours / 24);
  return `${formatDisplayInteger(diffDays, locale)} ${t("common.daysShort", "d")}`;
}

export function isOlderThanMinutes(raw?: string | null, minutes = 10): boolean {
  const parsedMs = parseDateTimeMs(raw);
  if (parsedMs == null) {
    return true;
  }
  return Date.now() - parsedMs > minutes * 60_000;
}

export function isRecentPrinterJobActivity(raw?: string | null): boolean {
  const time = typeof raw === "string" ? parseDateTimeMs(raw) : null;
  return time !== null && Math.abs(Date.now() - time) <= 5 * 60_000;
}

export function compareObservedTimestamps(
  left?: string | null,
  right?: string | null,
): number | null {
  const leftValue = parseDateTimeMs(left);
  const rightValue = parseDateTimeMs(right);
  if (leftValue == null || rightValue == null) {
    return null;
  }
  return leftValue - rightValue;
}

export { swatchCssBackground, toSwatchColor } from "./color_utils";

export function printerSwatchSurfaceStyle(
  raw: string | null | undefined,
  tone: "panel" | "inset",
  resolvedTheme: ResolvedTheme,
) {
  const darkTheme = resolvedTheme === "dark";
  const strength =
    darkTheme
      ? tone === "panel"
        ? {
            top: 0.15,
            mid: 0.065,
            bottom: 0.022,
            base: "var(--app-theme-data-panel-base)",
            shadow: 0.24,
            border: 0.44,
            ambientShadow: "rgba(2, 6, 23, 0.5)",
            inset: "rgba(255, 255, 255, 0.03)",
          }
        : {
            top: 0.28,
            mid: 0.14,
            bottom: 0.06,
            base: "var(--app-theme-data-inset-base)",
            shadow: 0.34,
            border: 0.4,
            ambientShadow: "rgba(2, 6, 23, 0.44)",
            inset: "rgba(255, 255, 255, 0.028)",
          }
      : tone === "panel"
        ? {
            top: 0.075,
            mid: 0.03,
            bottom: 0.01,
            base: "rgba(252, 254, 255, 0.96)",
            shadow: 0.16,
            border: 0.18,
            ambientShadow: "rgba(148, 163, 184, 0.08)",
            inset: "rgba(255, 255, 255, 0.8)",
          }
        : {
            top: 0.105,
            mid: 0.045,
            bottom: 0.018,
            base: "rgba(253, 254, 255, 0.97)",
            shadow: 0.18,
            border: 0.16,
            ambientShadow: "rgba(148, 163, 184, 0.08)",
            inset: "rgba(255, 255, 255, 0.8)",
          };

  return {
    ...buildSwatchSurfaceStyle(raw, strength satisfies SwatchSurfaceStrength, {
      midStop: darkTheme ? "24%" : "40%",
      bottomStop: darkTheme ? "66%" : "74%",
      shadowGeometry: "0 16px 34px -30px",
      ...(darkTheme ? {} : { borderColor: LIGHT_PRINTER_SWATCH_SURFACE_BORDER }),
    }),
    "--app-swatch-muted-text": darkTheme ? "rgb(241, 245, 249)" : "rgb(30, 41, 59)",
  };
}

export function printerSwatchInteractiveInsetStyle(
  raw: string | null | undefined,
  resolvedTheme: ResolvedTheme,
  emphasis: "default" | "hovered" | "selected" = "default",
) {
  const base = printerSwatchSurfaceStyle(raw, "inset", resolvedTheme);
  if (emphasis === "selected") {
    if (resolvedTheme === "light") {
      return {
        ...base,
        borderColor: LIGHT_PRINTER_SWATCH_SELECTED_BORDER,
        boxShadow: `${base.boxShadow}, 0 0 0 2px rgba(14, 165, 233, 0.24), 0 16px 30px -24px rgba(2, 132, 199, 0.3)`,
      } as const;
    }
    return {
      ...base,
      borderColor: swatchRgba(raw, 0.56),
      boxShadow: `${base.boxShadow}, 0 0 0 1px rgba(226, 232, 240, 0.1), 0 16px 30px -24px ${swatchRgba(raw, 0.44)}`,
    } as const;
  }
  if (emphasis === "hovered" && resolvedTheme === "light") {
    return {
      ...base,
      borderColor: LIGHT_PRINTER_SWATCH_HOVER_BORDER,
      boxShadow: `${base.boxShadow}, 0 0 0 1px rgba(14, 165, 233, 0.22), 0 14px 26px -24px rgba(2, 132, 199, 0.24)`,
    } as const;
  }
  return base;
}

export function printerSwatchActionButtonStyle(
  raw: string | null | undefined,
  resolvedTheme: ResolvedTheme,
) {
  return buildSwatchActionButtonStyle(raw, resolvedTheme);
}

export function formatPrinterSpoolStatusLabel(
  status: string | null | undefined,
  t: TranslateFn,
): string {
  switch (parseSpoolStatus(status)) {
    case "IN_STOCK":
      return t("inventory.statusInStock", "In stock");
    case "ASSIGNED":
      return t("inventory.statusAssigned", "Assigned");
    case "BORROWED":
      return t("inventory.statusBorrowed", "Loaned out");
    case "EMPTY":
      return t("inventory.statusEmpty", "Empty");
    case "LOST":
      return t("inventory.statusLost", "Lost");
    case "MISSING":
      return t("inventory.statusMissing", "Missing");
    case "DELETED":
      return t("inventory.statusDeleted", "Deleted");
    default:
      return status?.trim() || t("common.unknown", "Unknown");
  }
}

export function formatPrinterSpoolStatusTone(status?: string | null) {
  switch (parseSpoolStatus(status)) {
    case "ASSIGNED":
      return "success";
    case "IN_STOCK":
      return "info";
    case "BORROWED":
      return "warning";
    case "EMPTY":
      return "neutral";
    case "LOST":
    case "MISSING":
    case "DELETED":
      return "danger";
    default:
      return "neutral";
  }
}

export function liveTrayIdentity(tray?: BambuLiveObservedTray | null): string {
  return [tray?.tray_uuid, tray?.observed_rfid_tag].map(value => value?.trim())
    .find(value => value && !/^0+$/.test(value)) ?? "";
}

export function liveTrayDisagreesWithTag(tray: BambuLiveObservedTray | null | undefined, saved?: string | null): boolean {
  const tag = saved?.trim().toUpperCase();
  return Boolean(tag && !/^0+$/.test(tag) && liveTrayIdentity(tray) &&
    ![tray?.tray_uuid, tray?.observed_rfid_tag].some(value => value?.trim().toUpperCase() === tag));
}

export function isUnknownLiveRfid(tray?: BambuLiveObservedTray | null): boolean {
  return Boolean(liveTrayIdentity(tray) && tray?.match_status === "unknown_rfid");
}

export function liveUnknownMatchesSlotOverride(
  slot: PrinterAmsSlotRow,
  tray?: BambuLiveObservedTray | null,
): boolean {
  const observedTrayUuid = liveTrayIdentity(tray);
  const observedColorHex = (tray?.color_hex ?? "").trim();
  const overrideTrayUuid = (slot.rfid_override_tray_uuid ?? "").trim();
  const overrideColorHex = (slot.rfid_override_color_hex ?? "").trim();
  return Boolean(
    observedTrayUuid &&
      observedColorHex &&
      overrideTrayUuid &&
      overrideColorHex &&
      observedTrayUuid.localeCompare(overrideTrayUuid, undefined, { sensitivity: "accent" }) ===
        0 &&
      observedColorHex.localeCompare(overrideColorHex, undefined, { sensitivity: "accent" }) ===
        0,
  );
}

function isExternalSlot(slot: PrinterAmsSlotRow): boolean {
  return (slot.ams_id ?? "").trim().toLowerCase().endsWith("_ext");
}

function parseInternalAmsUnitIndex(amsId: string | null | undefined): number | null {
  const match = (amsId ?? "").trim().toLowerCase().match(/_ams_(\d+)$/);
  if (!match) {
    return null;
  }
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function supportsFlatBambuLiveTray(slot: PrinterAmsSlotRow): boolean {
  return !isExternalSlot(slot) && (parseInternalAmsUnitIndex(slot.ams_id) ?? 1) === 1;
}

export function isBambuExternalTrayIndex(trayIndex: number | null | undefined): boolean {
  return (
    trayIndex === BAMBU_PRIMARY_EXTERNAL_TRAY_INDEX ||
    trayIndex === BAMBU_SECONDARY_EXTERNAL_TRAY_INDEX
  );
}

export function liveActiveTrayMatchesSlot(
  slot: PrinterAmsSlotRow,
  activeTrayIndex: number | null | undefined,
  activeAmsIndex?: number | null,
): boolean {
  if (isExternalSlot(slot)) {
    // Legacy ams.tray_now uses 254 for external feed and 255 for unloaded.
    return activeAmsIndex == null && activeTrayIndex === 254;
  }
  if (typeof activeAmsIndex === "number" && typeof activeTrayIndex === "number") {
    return parseInternalAmsUnitIndex(slot.ams_id) === activeAmsIndex + 1 && activeTrayIndex === slot.slot_index - 1;
  }
  return supportsFlatBambuLiveTray(slot) && activeTrayIndex === slot.slot_index - 1;
}

export function liveTrayMatchesSlot(
  slot: PrinterAmsSlotRow | { ams_id?: string; amsId?: string; slot_index?: number; slotIndex?: number },
  tray: Pick<BambuLiveObservedTray, "ams_index" | "tray_index">,
): boolean {
  const amsId = "ams_id" in slot ? slot.ams_id : slot.amsId;
  const slotIndex = "slot_index" in slot ? slot.slot_index : slot.slotIndex;
  if (slotIndex == null) {
    return false;
  }
  if ((amsId ?? "").trim().toLowerCase().endsWith("_ext")) {
    return isBambuExternalTrayIndex(tray.tray_index);
  }
  if (typeof tray.ams_index === "number") {
    return parseInternalAmsUnitIndex(amsId) === tray.ams_index + 1 && slotIndex === tray.tray_index + 1;
  }
  return (parseInternalAmsUnitIndex(amsId) ?? 1) === 1 && slotIndex === tray.tray_index + 1;
}

function findBambuExternalLiveTray(
  trays: BambuLiveObservedTray[] | null | undefined,
): BambuLiveObservedTray | null {
  return (
    trays?.find((candidate) => candidate.tray_index === BAMBU_PRIMARY_EXTERNAL_TRAY_INDEX) ??
    trays?.find((candidate) => candidate.tray_index === BAMBU_SECONDARY_EXTERNAL_TRAY_INDEX) ??
    null
  );
}

export function resolveLiveConnectionIndicator(
  liveConfig: BambuLiveIntegrationEntry["config"] | null,
  slots: PrinterAmsSlotRow[],
  t: TranslateFn,
) {
  if (!liveConfig?.enabled) {
    return null;
  }

  const observedState = liveConfig.observed_state ?? null;
  const lastSeenAt = observedState?.last_seen_at ?? null;
  const stale = isOlderThanMinutes(lastSeenAt, 2);
  let slotLastSeenAt: string | null = null;
  let slotMqttConnected = false;

  for (const slot of slots) {
    if (slot.live_mqtt_connected === true) {
      slotMqttConnected = true;
    }
    const candidateLastSeenAt = slot.live_printer_last_seen_at ?? null;
    if (!candidateLastSeenAt) {
      continue;
    }
    if (
      slotLastSeenAt == null ||
      (compareObservedTimestamps(candidateLastSeenAt, slotLastSeenAt) ?? 0) > 0
    ) {
      slotLastSeenAt = candidateLastSeenAt;
    }
  }

  const slotStale = isOlderThanMinutes(slotLastSeenAt, 2);
  const connectedViaSlotSnapshot = slotMqttConnected && !slotStale;

  if ((observedState?.mqtt_connected && !stale) || connectedViaSlotSnapshot) {
    return {
      tone: "success" as const,
      label: t("printers.liveConnectionConnected", "Live connected"),
    };
  }

  if (lastSeenAt || slotLastSeenAt) {
    return {
      tone: "warning" as const,
      label: t("printers.liveConnectionIdle", "Live idle"),
    };
  }

  return {
    tone: "neutral" as const,
    label: t("printers.liveConnectionWaiting", "Live waiting"),
  };
}

function slotLiveTrayFallback(
  slot: PrinterAmsSlotRow,
  allowOverviewTray: boolean,
  clientPrinterSource: "LIVE" | "CACHED" | "OFFLINE",
): BambuLiveObservedTray | null {
  if (!allowOverviewTray || clientPrinterSource !== "LIVE") {
    return null;
  }
  if (
    !slot.live_last_identity_seen_at &&
    !slot.live_last_metadata_seen_at &&
    !slot.live_tray_uuid &&
    !slot.live_observed_rfid_tag &&
    !slot.live_match_status
  ) {
    return null;
  }
  const trayIndex = isExternalSlot(slot)
    ? BAMBU_PRIMARY_EXTERNAL_TRAY_INDEX
    : slot.slot_index - 1;
  return {
    ams_index: isExternalSlot(slot) ? null : (parseInternalAmsUnitIndex(slot.ams_id) ?? 1) - 1,
    tray_index: trayIndex,
    loaded: slot.live_loaded ?? Boolean(slot.live_tray_uuid || slot.live_observed_rfid_tag),
    filament_type: slot.live_filament_type ?? null,
    filament_name: slot.live_filament_name ?? null,
    color_hex: slot.live_color_hex ?? null,
    tray_weight_g: slot.live_tray_weight_g ?? null,
    remaining_percent: slot.live_remaining_percent ?? null,
    remaining_grams: slot.live_remaining_grams ?? null,
    ...(slot.live_weight_seen_at && {last_weight_seen_at: slot.live_weight_seen_at}),
    observed_rfid_tag: slot.live_observed_rfid_tag ?? null,
    tray_uuid: slot.live_tray_uuid ?? null,
    chip_id: slot.live_chip_id ?? null,
    tray_info_idx: slot.live_tray_info_idx ?? null,
    tray_id_name: slot.live_tray_id_name ?? null,
    nozzle_temp_min_c: slot.live_nozzle_temp_min_c ?? null,
    nozzle_temp_max_c: slot.live_nozzle_temp_max_c ?? null,
    last_identity_seen_at: slot.live_last_identity_seen_at ?? null,
    ...(slot.live_last_metadata_seen_at && {last_metadata_seen_at: slot.live_last_metadata_seen_at}),
    last_empty_seen_at: null,
    empty_observation_count: null,
    matched_inventory_spool_id: slot.live_matched_inventory_spool_id ?? null,
    matched_inventory_mode: slot.live_matched_inventory_mode ?? null,
    match_status: slot.live_match_status ?? null,
    match_note: slot.live_match_note ?? null,
    ...(slot.live_candidate_spool_ids && {candidate_spool_ids: slot.live_candidate_spool_ids}),
  };
}

export function findLiveTrayForSlot(
  printerId: string,
  slot: PrinterAmsSlotRow,
  bambuLiveIntegrations: Record<string, BambuLiveIntegrationEntry["config"]>,
  allowOverviewTray: boolean,
  clientPrinterSource: "LIVE" | "CACHED" | "OFFLINE",
): {
  liveConfig: BambuLiveIntegrationEntry["config"] | null;
  tray: BambuLiveObservedTray | null;
} {
  const liveConfig = bambuLiveIntegrations[printerId] ?? null;
  const state = liveConfig?.observed_state;
  const tray = isExternalSlot(slot) ? findBambuExternalLiveTray(state?.trays)
    : state?.trays.find(candidate => liveTrayMatchesSlot(slot, candidate));
  const connected = !!(liveConfig?.enabled && state?.online && state.mqtt_connected && slot.live_mqtt_connected);
  const overview = slotLiveTrayFallback(slot, allowOverviewTray || connected, clientPrinterSource);
  if (connected && tray && overview && !liveTrayIdentity(tray) && !liveTrayIdentity(overview)) {
    // Settings and overview are independent reads. Keep each palette and its ranked rolls together.
    const reportOrder = compareObservedTimestamps(slot.live_printer_last_seen_at, state?.last_seen_at);
    if (tray.match_status === "profile_cleared" || overview.match_status === "profile_cleared") {
      return {liveConfig, tray: (reportOrder ?? 0) > 0 ? overview : tray};
    }
    const sparse = tray.loaded && !tray.color_hex && !tray.filament_type && !tray.last_metadata_seen_at
      && (!tray.tray_info_idx || tray.tray_info_idx === overview.tray_info_idx);
    const previousPalette = sparse && overview.loaded && overview.last_metadata_seen_at &&
      (!tray.last_empty_seen_at || (compareObservedTimestamps(overview.last_metadata_seen_at, tray.last_empty_seen_at) ?? 0) > 0);
    const overviewHasNewerTray = (reportOrder ?? 0) > 0 && (!overview.loaded ||
      (overview.last_metadata_seen_at && (compareObservedTimestamps(overview.last_metadata_seen_at, tray.last_metadata_seen_at) ?? 0) >= 0));
    if (overviewHasNewerTray || previousPalette) {
      return {liveConfig, tray: overview};
    }
  }
  return {liveConfig, tray: tray ?? overview};
}
