import { isOlderThanMinutes, isRecentPrinterJobActivity } from "./printer_live_display";
import { normalizePrinterJobDetails } from "./printer_job_details";
import { printerColorConflict, type PrinterColorConflict } from "./printer_color_conflict";
import {
  formatDisplayCelsius,
  formatDisplayInteger,
  formatDisplayPercent,
  type NumberDisplayLocale,
} from "./number_display";
import type { BambuLiveIntegrationSettings } from "./tauri_client";

type TranslateFn = (key: string, fallback?: string) => string;

export type PrinterLiveTelemetryState = "printing" | "preparing" | "paused" | "active" | "idle" | "unknown";

export type PrinterLiveHumidityTelemetry = {
  index: number;
  letter: string;
  label: string;
  toneLabel: string;
  scale: Array<{ letter: string; active: boolean }>;
};

export type PrinterLiveTelemetry = {
  state: PrinterLiveTelemetryState;
  stateLabel: string;
  jobName: string | null;
  jobDetails: ReturnType<typeof normalizePrinterJobDetails>;
  colorConflict?: PrinterColorConflict;
  progressLabel: string | null;
  remainingLabel: string | null;
  nozzleTempLabel: string | null;
  bedTempLabel: string | null;
  humidity: PrinterLiveHumidityTelemetry | null;
  humidityPercentLabel: string | null;
  amsTempLabel: string | null;
};

const HUMIDITY_LETTERS = ["A", "B", "C", "D", "E"] as const;

function finiteNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatTemperature(
  value: number | null | undefined,
  locale: NumberDisplayLocale,
): string | null {
  const parsed = finiteNumber(value);
  if (parsed == null) {
    return null;
  }
  return formatDisplayCelsius(parsed, locale);
}

function formatAmsTemperature(
  value: number | null | undefined,
  locale: NumberDisplayLocale,
  precise: boolean,
): string | null {
  const parsed = finiteNumber(value);
  if (parsed == null || parsed < -20 || parsed > 80) {
    return null;
  }
  return formatDisplayCelsius(parsed, locale, precise ? 1 : 0);
}

function formatPercent(
  value: number | null | undefined,
  locale: NumberDisplayLocale,
): string | null {
  const parsed = finiteNumber(value);
  if (parsed == null) {
    return null;
  }
  return formatDisplayPercent(Math.max(0, Math.min(100, parsed)), locale);
}

function formatRemainingMinutes(
  value: number | null | undefined,
  t: TranslateFn,
  locale: NumberDisplayLocale,
): string | null {
  const parsed = finiteNumber(value);
  if (parsed == null || parsed < 0) {
    return null;
  }
  const minutes = Math.round(parsed);
  if (minutes < 60) {
    return `${formatDisplayInteger(minutes, locale)} ${t("common.minutes", "min")}`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (remainingMinutes === 0) {
    return `${formatDisplayInteger(hours, locale)} ${t("common.hoursShort", "h")}`;
  }
  return `${formatDisplayInteger(hours, locale)} ${t("common.hoursShort", "h")} ${formatDisplayInteger(remainingMinutes, locale)} ${t("common.minutes", "min")}`;
}

export function normalizeAmsHumidityIndex(value: number | null | undefined): number | null {
  const parsed = finiteNumber(value);
  if (parsed == null) {
    return null;
  }
  const rounded = Math.round(parsed);
  if (rounded < 1 || rounded > HUMIDITY_LETTERS.length) {
    return null;
  }
  // Bambu Studio draws AMS humidity levels from hum_level5 to hum_level1
  // under its Dry -> Wet scale, so the raw firmware level is inverted.
  return HUMIDITY_LETTERS.length + 1 - rounded;
}

export function formatAmsHumidityLetter(value: number | null | undefined): string | null {
  const index = normalizeAmsHumidityIndex(value);
  return index == null ? null : HUMIDITY_LETTERS[index - 1];
}

function humidityToneLabel(index: number, t: TranslateFn): string {
  if (index <= 2) {
    return t("printers.liveHumidityDry", "Dry");
  }
  if (index === 3) {
    return t("printers.liveHumidityMiddle", "Mid");
  }
  return t("printers.liveHumidityWet", "Wet");
}

function buildHumidityTelemetry(
  value: number | null | undefined,
  t: TranslateFn,
): PrinterLiveHumidityTelemetry | null {
  const index = normalizeAmsHumidityIndex(value);
  if (index == null) {
    return null;
  }
  const letter = HUMIDITY_LETTERS[index - 1];
  return {
    index,
    letter,
    label: `${t("printers.liveTelemetryAmsHumidity", "AMS humidity")} ${letter}`,
    toneLabel: humidityToneLabel(index, t),
    scale: HUMIDITY_LETTERS.map((candidate, candidateIndex) => ({
      letter: candidate,
      active: candidateIndex + 1 <= index,
    })),
  };
}

function normalizeGcodeState(value: string | null | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

export function isAbortedGcodeState(value?: string | null): boolean {
  return ["FAILED", "STOP", "STOPPED", "CANCEL", "CANCELED", "CANCELLED", "ABORT", "ABORTED"].includes(normalizeGcodeState(value));
}

function isTerminalGcodeState(value: string): boolean {
  return ["FINISH", "FINISHED", "IDLE"].includes(value) || isAbortedGcodeState(value);
}

function isIdlePrintType(value: string | null | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "idle";
}

function derivePrinterState(
  liveConfig: BambuLiveIntegrationSettings,
): PrinterLiveTelemetryState {
  const observed = liveConfig.observed_state;
  const gcodeState = normalizeGcodeState(observed?.gcode_state);
  const nozzleTemp = finiteNumber(observed?.nozzle_temp_c);
  const printCapableNozzle = nozzleTemp != null && nozzleTemp >= 200;
  const activeProgress =
    observed?.progress_percent != null || observed?.remaining_minutes != null;

  if (isTerminalGcodeState(gcodeState)) {
    return "idle";
  }
  if (gcodeState === "PAUSE" || gcodeState === "PAUSED") {
    return "paused";
  }
  if (gcodeState === "PREPARE" || gcodeState === "PREPARING" || gcodeState === "SLICING") {
    return "preparing";
  }
  if (gcodeState === "RUNNING" || (printCapableNozzle && activeProgress)) {
    return "printing";
  }
  if (isIdlePrintType(observed?.print_type) && !printCapableNozzle) {
    return "idle";
  }
  if (activeProgress) {
    return "active";
  }
  return "idle";
}

function stateLabel(state: PrinterLiveTelemetryState, t: TranslateFn): string {
  switch (state) {
    case "printing":
      return t("printers.liveTelemetryPrinting", "Printing");
    case "preparing":
      return t("printers.liveTelemetryPreparing", "Preparing");
    case "paused":
      return t("printers.liveTelemetryPaused", "Paused");
    case "active":
      return t("printers.liveTelemetryActive", "Active");
    case "idle":
      return t("printers.liveTelemetryIdle", "Idle");
    case "unknown":
      return t("common.unknown", "Unknown");
  }
}

export function buildPrinterLiveTelemetry(
  liveConfig: BambuLiveIntegrationSettings | null,
  t: TranslateFn,
  locale: NumberDisplayLocale = "en",
): PrinterLiveTelemetry | null {
  const observed = liveConfig?.observed_state ?? null;
  if (!liveConfig?.enabled || !observed || isOlderThanMinutes(observed.last_seen_at, 5)) {
    return null;
  }

  // Older Hosts only report last_seen_at. Recent temperature packets on current
  // Hosts can keep the connection fresh long after the last actual job signal.
  const jobActivityStale = observed.job_activity_at !== undefined && !isRecentPrinterJobActivity(observed.job_activity_at);
  const reportedState = derivePrinterState(liveConfig);
  const state = jobActivityStale && reportedState !== "idle" ? "unknown" : reportedState;
  const showProgressDetails = state !== "idle" && state !== "unknown";
  const showJob = showProgressDetails && liveConfig.tls_trust_state === "TRUSTED" &&
    observed.online && observed.mqtt_connected;
  const colorConflict = showJob && printerColorConflict(liveConfig);
  const percent = finiteNumber(observed.ams_humidity_percent);
  const humidityPercentLabel = percent != null && percent >= 0 && percent <= 100
    ? formatDisplayPercent(percent, locale) : null;
  const telemetry: PrinterLiveTelemetry = {
    state,
    stateLabel: stateLabel(state, t),
    jobName: showJob && typeof observed.subtask_name === "string" ? observed.subtask_name.trim() || null : null,
    jobDetails: showJob ? normalizePrinterJobDetails(observed.job_details) : null,
    ...(colorConflict && { colorConflict }),
    progressLabel: showProgressDetails
      ? formatPercent(observed.progress_percent, locale)
      : null,
    remainingLabel: showProgressDetails
      ? formatRemainingMinutes(observed.remaining_minutes, t, locale)
      : null,
    nozzleTempLabel: formatTemperature(observed.nozzle_temp_c, locale),
    bedTempLabel: formatTemperature(observed.bed_temp_c, locale),
    humidity: buildHumidityTelemetry(observed.ams_humidity_index, t),
    humidityPercentLabel,
    amsTempLabel: formatAmsTemperature(observed.ams_temperature_c, locale, humidityPercentLabel != null),
  };

  const hasLiveDetails =
    telemetry.state !== "idle" ||
    telemetry.nozzleTempLabel != null ||
    telemetry.bedTempLabel != null ||
    telemetry.humidity != null ||
    telemetry.humidityPercentLabel != null ||
    telemetry.amsTempLabel != null;

  return hasLiveDetails ? telemetry : null;
}
