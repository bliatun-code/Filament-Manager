import {
  buildDiagnosticCaptureSession,
  buildDiagnosticChartFieldOptions,
  buildDiagnosticChartPoints,
  buildDiagnosticDisplayTrays,
  buildDiagnosticFallbackSummary,
  buildDiagnosticSignalQualityBuckets,
  countChangedDiagnosticFields,
  countDiagnosticIdentitySignals,
  countReviewDiagnosticTrays,
  diagnosticTraySnapshotKey,
  extractDiagnosticTraySnapshots,
  filterDiagnosticFields,
  groupDiagnosticFields,
  isDiagnosticAmsReadInProgress,
  latestDiagnosticCaptureSeenAt,
  sortDiagnosticFields,
  type DiagnosticCaptureSession,
  type DiagnosticFieldGroup,
  type DiagnosticFilterKey,
  type DiagnosticSortKey,
} from "../lib/diagnostic_capture";
import {
  formatDisplayInteger,
  formatDisplayPercent,
  type NumberDisplayLocale,
} from "../lib/number_display";
import type {
  BambuLiveIntegrationSettings,
  BambuLiveObservedState,
  MasterCatalogRow,
  PrinterAmsSlotRow,
} from "../lib/tauri_client";
import type { NormalizedSpoolWithMasterRow } from "../lib/spool_row_normalization";
import {
  buildSettingsBambuLiveDiagnosticTrayCards,
  formatSettingsBambuLiveSummaryTrayIndexLabel,
} from "./settings_bambu_live_tray_model";
export {
  buildSettingsBambuLiveAmsWeightLabel,
  buildSettingsBambuLiveDiagnosticTrayCard,
  buildSettingsBambuLiveDiagnosticTrayCards,
  buildSettingsBambuLiveInventoryCandidateCards,
  buildSettingsBambuLiveInventoryMatchDescription,
  buildSettingsBambuLiveInventoryMatchPresentation,
  buildSettingsBambuLiveNozzleRangeLabel,
  buildSettingsBambuLiveObservedRfid,
  parseSettingsBambuLivePresetName,
  buildSettingsBambuLivePresetSignalLabel,
  buildSettingsBambuLiveTrayDisplayText,
  buildSettingsBambuLiveTrayLabels,
  buildSettingsBambuLiveTrayReviewState,
  formatSettingsBambuLiveMqttTrayIndexLabel,
  formatSettingsBambuLiveSlotIndexLabel,
  formatSettingsBambuLiveSummaryTrayIndexLabel,
  resolveSettingsBambuLiveCapturedTraySnapshot,
} from "./settings_bambu_live_tray_model";

type TranslateFn = (key: string, fallback: string) => string;
type FormatDateTimeFn = (value: string) => string;

type BuildSettingsBambuLiveDiagnosticsModelInput = {
  catalogRows?: MasterCatalogRow[];
  diagnosticFilter: DiagnosticFilterKey;
  diagnosticSession: DiagnosticCaptureSession | null;
  diagnosticSort: DiagnosticSortKey;
  formatDateTime: FormatDateTimeFn;
  liveConfig: BambuLiveIntegrationSettings | null;
  locale?: NumberDisplayLocale;
  printerSlots?: PrinterAmsSlotRow[];
  selectedChartFieldPath?: string | null;
  spoolRows: NormalizedSpoolWithMasterRow[];
  t: TranslateFn;
};

type SettingsBambuLiveSummarySource = {
  activeAmsIndex?: number | null;
  activeTrayIndex?: number | null;
  amsHumidityIndex?: number | null;
  amsHumidityPercent?: number | null;
  amsStatusCode?: number | null;
  amsStatusMain?: number | null;
  amsStatusSub?: number | null;
  jobStateCode?: number | null;
  gcodeState?: string | null;
  progressPercent?: number | null;
  remainingMinutes?: number | null;
};

type BuildSettingsBambuLiveDiagnosticMetricCardsInput = {
  captureSessionLastSeenAt: string | null;
  captureSessionSeededAt: string | null;
  captureSessionStartedAt: string | null;
  changedFieldCount: number;
  formatDateTime: FormatDateTimeFn;
  identityFieldCount: number;
  t: TranslateFn;
};

const NO_LIVE_STATUS_DURING_POLL_NOTE =
  "Connected, but no live MQTT status arrived during this poll.";
const WAITING_FOR_STATUS_BURST_NOTE =
  "Connected, waiting for the next MQTT status burst.";

export function settingsPrinterJobStateLabel(state: string | null | undefined, t: TranslateFn): string {
  switch (state?.trim().toUpperCase()) {
    case "RUNNING": return t("printers.liveTelemetryPrinting", "Printing");
    case "PAUSE": case "PAUSED": return t("printers.liveTelemetryPaused", "Paused");
    case "PREPARE": case "SLICING": return t("printers.liveTelemetryPreparing", "Preparing");
    case "FINISH": case "FINISHED": return t("statistics.completed", "Completed");
    case "FAILED": return t("printers.failed", "Failed");
    case "IDLE": case "STOP": case "STOPPED": case "CANCELLED": return t("printers.liveTelemetryIdle", "Idle");
    default: return t("common.unknown", "Unknown");
  }
}

function buildSettingsBambuLiveSummaryParts(
  source: SettingsBambuLiveSummarySource,
  t: TranslateFn,
  locale: NumberDisplayLocale,
): string[] {
  const parts: string[] = [];
  if (source.progressPercent != null) {
    parts.push(formatDisplayPercent(source.progressPercent, locale, 1));
  }
  if (source.remainingMinutes != null) {
    parts.push(`${formatDisplayInteger(source.remainingMinutes, locale)} min`);
  }
  if (source.activeTrayIndex != null) {
    parts.push(
      formatSettingsBambuLiveSummaryTrayIndexLabel(
        source.activeTrayIndex,
        t,
        source.activeAmsIndex,
      ),
    );
  }
  const percent = source.amsHumidityPercent;
  const humidity = percent != null && percent >= 0 && percent <= 100
    ? formatDisplayPercent(percent, locale)
    : source.amsHumidityIndex != null ? formatDisplayInteger(source.amsHumidityIndex, locale) : null;
  if (humidity) {
    parts.push(`${t("settings.bambuLiveSummaryAmsHumidity", "AMS humidity")} ${humidity}`);
  }
  if (source.jobStateCode != null || source.gcodeState) {
    parts.push(
      `${t("settings.bambuLiveSummaryJobState", "Job state")}: ${settingsPrinterJobStateLabel(source.gcodeState, t)}`,
    );
  }
  if (source.amsStatusCode != null) {
    const statusValue =
      source.amsStatusMain != null && source.amsStatusSub != null
        ? `${formatDisplayInteger(source.amsStatusMain, locale)}/${formatDisplayInteger(
            source.amsStatusSub,
            locale,
          )}`
        : formatDisplayInteger(source.amsStatusCode, locale);
    parts.push(`${t("settings.bambuLiveSummaryAmsStatus", "AMS status")} ${statusValue}`);
  }
  return parts;
}

export function buildSettingsBambuLiveFallbackSummaryParts(
  diagnosticFields: DiagnosticCaptureSession["fields"],
  t: TranslateFn,
  locale: NumberDisplayLocale = "en",
): string[] {
  const fallbackSummary = buildDiagnosticFallbackSummary(diagnosticFields);
  return buildSettingsBambuLiveSummaryParts(
    {
      activeTrayIndex: fallbackSummary.activeTrayIndex,
      activeAmsIndex: fallbackSummary.activeAmsIndex,
      amsHumidityIndex: fallbackSummary.amsHumidityIndex,
      amsHumidityPercent: fallbackSummary.amsHumidityPercent,
      amsStatusCode: fallbackSummary.amsStatusCode,
      amsStatusMain: fallbackSummary.amsStatusMain,
      amsStatusSub: fallbackSummary.amsStatusSub,
      jobStateCode: fallbackSummary.jobStateCode,
      gcodeState: diagnosticFields.find(field => ["_bfm_job.gcode_state", "gcode_state", "print.gcode_state"].includes(field.path))?.valueText.replace(/^"|"$/g, ""),
      progressPercent: fallbackSummary.progressPercent,
      remainingMinutes: fallbackSummary.remainingMinutes,
    },
    t,
    locale,
  );
}

export function buildSettingsBambuLiveObservedSummaryParts(
  observedState: BambuLiveObservedState | null,
  t: TranslateFn,
  locale: NumberDisplayLocale = "en",
): string[] {
  return buildSettingsBambuLiveSummaryParts(
    {
      activeTrayIndex: observedState?.active_tray_index,
      activeAmsIndex: observedState?.active_ams_index,
      amsHumidityIndex: observedState?.ams_humidity_index,
      amsHumidityPercent: observedState?.ams_humidity_percent,
      amsStatusCode: observedState?.ams_status_code,
      amsStatusMain: observedState?.ams_status_main,
      amsStatusSub: observedState?.ams_status_sub,
      jobStateCode: observedState?.job_state_code,
      gcodeState: observedState?.gcode_state,
      progressPercent: observedState?.progress_percent,
      remainingMinutes: observedState?.remaining_minutes,
    },
    t,
    locale,
  );
}

export function buildSettingsBambuLiveStatusNote({
  fallbackSummaryParts,
  observedState,
  observedSummaryParts,
  t,
}: {
  fallbackSummaryParts: string[];
  observedState: BambuLiveObservedState | null;
  observedSummaryParts: string[];
  t: TranslateFn;
}): string | null {
  const rawNote = observedState?.raw_status_note?.trim() ?? "";
  if (!rawNote) {
    return null;
  }
  if (
    observedState?.mqtt_connected &&
    rawNote.toLowerCase().startsWith("failed to connect to printer mqtt")
  ) {
    return null;
  }
  const hasDisplayedContext =
    observedSummaryParts.length > 0 ||
    fallbackSummaryParts.length > 0 ||
    (observedState?.trays?.length ?? 0) > 0 ||
    observedState?.raw_payload_json != null;

  if (rawNote === NO_LIVE_STATUS_DURING_POLL_NOTE) {
    return hasDisplayedContext
      ? t(
          "settings.bambuLiveNoNewStatusPoll",
          "No new MQTT burst arrived in this poll. Showing the last known live state and captured diagnostics.",
        )
      : t(
          "settings.bambuLiveNoLiveStatusPoll",
          "Connected, but no live MQTT status arrived during this poll.",
        );
  }

  if (rawNote === WAITING_FOR_STATUS_BURST_NOTE) {
    return t(
      "settings.bambuLiveWaitingForStatusBurst",
      "Connected, waiting for the next MQTT status burst.",
    );
  }

  return rawNote;
}

export function buildSettingsBambuLiveDiagnosticMetricCards({
  captureSessionLastSeenAt,
  captureSessionSeededAt,
  captureSessionStartedAt,
  changedFieldCount,
  formatDateTime,
  identityFieldCount,
  t,
}: BuildSettingsBambuLiveDiagnosticMetricCardsInput) {
  return [
    {
      key: "started",
      label: t("settings.bambuLiveCaptureStarted", "Capture started"),
      value: captureSessionStartedAt ? formatDateTime(captureSessionStartedAt) : "—",
    },
    {
      key: "lastSeen",
      label: t("settings.bambuLiveCaptureLastUpdate", "Last captured"),
      value: captureSessionLastSeenAt ? formatDateTime(captureSessionLastSeenAt) : "—",
    },
    {
      key: "seededFrom",
      label: t("settings.bambuLiveCaptureSeededFrom", "Seeded from live state"),
      value: captureSessionSeededAt ? formatDateTime(captureSessionSeededAt) : "—",
    },
    {
      key: "changedFields",
      label: t("settings.bambuLiveChangedFields", "Changed fields"),
      value: String(changedFieldCount),
    },
    {
      key: "identitySignals",
      label: t("settings.bambuLiveIdentitySignals", "Identity signals"),
      value: String(identityFieldCount),
    },
  ];
}

export function buildSettingsBambuLiveSignalQualityBuckets(
  diagnosticFields: DiagnosticCaptureSession["fields"],
  t: TranslateFn,
) {
  return buildDiagnosticSignalQualityBuckets(diagnosticFields).map((bucket) => {
    if (bucket.label === "Stable AMS metadata") {
      return {
        ...bucket,
        description: t(
          "settings.bambuLiveSignalStableDesc",
          "RFID, filament settings, material and tray metadata observed from AMS.",
        ),
        label: t("settings.bambuLiveSignalStable", "Stable AMS metadata"),
      };
    }
    if (bucket.label === "Event-driven AMS signals") {
      return {
        ...bucket,
        description: t(
          "settings.bambuLiveSignalEventDrivenDesc",
          "AMS read and sync status fields that tend to appear around events.",
        ),
        label: t("settings.bambuLiveSignalEventDriven", "Event-driven AMS signals"),
      };
    }
    return {
      ...bucket,
      description: t(
        "settings.bambuLiveSignalContinuousDesc",
        "Fields that look like normal status/telemetry updates during operation.",
      ),
      label: t("settings.bambuLiveSignalContinuous", "Continuous telemetry"),
    };
  });
}

export function buildSettingsBambuLiveDiagnosticGroups({
  diagnosticFields,
  diagnosticFilter,
  diagnosticSort,
  t,
}: {
  diagnosticFields: DiagnosticCaptureSession["fields"];
  diagnosticFilter: DiagnosticFilterKey;
  diagnosticSort: DiagnosticSortKey;
  t: TranslateFn;
}) {
  const filteredDiagnosticFields = filterDiagnosticFields(diagnosticFields, diagnosticFilter);
  const sortedDiagnosticFields = sortDiagnosticFields(filteredDiagnosticFields, diagnosticSort);
  const diagnosticGroups: Array<DiagnosticFieldGroup & { label: string }> = groupDiagnosticFields(
    sortedDiagnosticFields,
  ).map((group) => ({
    ...group,
    label:
      group.key === "print"
        ? t("settings.bambuLiveGroupPrint", "Print & status")
        : group.key === "ams"
          ? t("settings.bambuLiveGroupAms", "AMS")
          : group.key === "tray"
            ? t("settings.bambuLiveGroupTray", "Tray & chip")
            : t("settings.bambuLiveGroupOther", "Other"),
  }));

  return {
    diagnosticGroups,
    sortedDiagnosticFields,
  };
}

export function buildSettingsBambuLiveDiagnosticsModel({
  catalogRows = [],
  diagnosticFilter,
  diagnosticSession,
  diagnosticSort,
  formatDateTime,
  liveConfig,
  locale = "en",
  printerSlots,
  selectedChartFieldPath,
  spoolRows,
  t,
}: BuildSettingsBambuLiveDiagnosticsModelInput) {
  const observedState = liveConfig?.observed_state ?? null;
  const diagnosticFields = diagnosticSession?.fields ?? [];
  const diagnosticChartFields = buildDiagnosticChartFieldOptions(diagnosticFields);
  const selectedDiagnosticChartField =
    diagnosticChartFields.find((option) => option.path === selectedChartFieldPath)?.path ??
    diagnosticChartFields[0]?.path ??
    null;
  const diagnosticChartPoints = buildDiagnosticChartPoints(
    diagnosticSession,
    selectedDiagnosticChartField,
  );
  const captureTraySnapshots = extractDiagnosticTraySnapshots(diagnosticFields);
  const captureTrayByKey = new Map(
    captureTraySnapshots.map((tray) => [
      diagnosticTraySnapshotKey(tray.amsIndex, tray.trayIndex),
      tray,
    ]),
  );
  const displayTrays = buildDiagnosticDisplayTrays(
    observedState?.trays ?? [],
    diagnosticFields,
    locale,
  );
  const captureSessionStartedAt = diagnosticSession?.startedAt ?? null;
  const captureSessionSeededAt = diagnosticSession?.seededFromObservedAt ?? null;
  const captureSessionLastSeenAt = latestDiagnosticCaptureSeenAt(
    diagnosticSession,
    diagnosticFields,
  );
  const changedFieldCount = countChangedDiagnosticFields(diagnosticFields);
  const identityFieldCount = countDiagnosticIdentitySignals(diagnosticFields);
  const amsReadInProgress = isDiagnosticAmsReadInProgress(diagnosticFields);
  const signalQualityBuckets = buildSettingsBambuLiveSignalQualityBuckets(diagnosticFields, t);
  const fallbackSummaryParts = buildSettingsBambuLiveFallbackSummaryParts(
    diagnosticFields,
    t,
    locale,
  );
  const observedSummaryParts = buildSettingsBambuLiveObservedSummaryParts(
    observedState,
    t,
    locale,
  );
  const statusNote = buildSettingsBambuLiveStatusNote({
    fallbackSummaryParts,
    observedState,
    observedSummaryParts,
    t,
  });
  const { diagnosticGroups, sortedDiagnosticFields } = buildSettingsBambuLiveDiagnosticGroups({
    diagnosticFields,
    diagnosticFilter,
    diagnosticSort,
    t,
  });
  const reviewTrayCount = countReviewDiagnosticTrays(observedState?.trays ?? []);
  const diagnosticMetricCards = buildSettingsBambuLiveDiagnosticMetricCards({
    captureSessionLastSeenAt,
    captureSessionSeededAt,
    captureSessionStartedAt,
    changedFieldCount,
    formatDateTime,
    identityFieldCount,
    t,
  });
  const diagnosticTrayCards = buildSettingsBambuLiveDiagnosticTrayCards({
    amsReadInProgress,
    catalogRows,
    captureTrayByKey,
    displayTrays,
    locale,
    printerSlots,
    spoolRows,
    t,
  });

  return {
    amsReadInProgress,
    diagnosticChartFields,
    diagnosticChartPoints,
    diagnosticFields,
    diagnosticGroups,
    diagnosticMetricCards,
    diagnosticTrayCards,
    fallbackSummaryParts,
    observedState,
    observedSummaryParts,
    reviewTrayCount,
    selectedDiagnosticChartField,
    signalQualityBuckets,
    statusNote,
    sortedDiagnosticFields,
  };
}

export function createSettingsBambuLiveCaptureSession(
  liveConfig: BambuLiveIntegrationSettings | null,
): DiagnosticCaptureSession {
  return buildDiagnosticCaptureSession(liveConfig?.observed_state ?? null);
}

export type SettingsBambuLiveDiagnosticsModel = ReturnType<
  typeof buildSettingsBambuLiveDiagnosticsModel
>;

export type SettingsBambuLiveDiagnosticTrayCard = ReturnType<
  typeof buildSettingsBambuLiveDiagnosticsModel
>["diagnosticTrayCards"][number];

export type SettingsBambuLiveDiagnosticMetricCard = ReturnType<
  typeof buildSettingsBambuLiveDiagnosticsModel
>["diagnosticMetricCards"][number];

export type SettingsBambuLiveSignalQualityBucket = ReturnType<
  typeof buildSettingsBambuLiveDiagnosticsModel
>["signalQualityBuckets"][number];

export type SettingsBambuLiveDiagnosticGroup = ReturnType<
  typeof buildSettingsBambuLiveDiagnosticsModel
>["diagnosticGroups"][number];
