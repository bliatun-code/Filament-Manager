import { companionIcon } from "./companion_icons.js";
import { renderFilamentSpool, renderPrinterImage } from "./companion_visuals.js";
import {
  formatInventoryDisplayTitle,
  formatPlacementLabel,
  formatRollReference,
  formatStatusLabel,
} from "./formatters.js";
import { t } from "./companion_i18n.js";
import { isBorrowedInOwnership } from "./companion_domain.js";
import { parsePrinterObservationTime } from "./companion_spool_weight.js";
import {
  printerBrandCssVars,
  styleObjectToString,
  suggestSwatchHex,
  swatchCssBackground,
} from "./companion_theme.js";
import {
  buildLiveInventoryCandidateRows,
  liveSlotObservedRfid,
  rowMatchesLiveBambuSlot,
} from "./companion_live_rfid_candidates.js";
import { formatPrinterSlotLabelForModel } from "./printer_slot_labels.js";
import {
  renderCompanionActionButton,
  renderCompanionStateCard,
  renderDetailField,
  renderFormActionBlock,
  renderSwatchListRow,
  renderSwatchSelectionCard,
  renderSwatchSurface,
} from "./shell_chrome.js";

export function formatPrinterSlotLabel(slot, locale = "en", printerModel = "") {
  return formatPrinterSlotLabelForModel(slot, locale, printerModel);
}

function formatLiveRemainingPercent(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? `${value}%` : "";
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatTemperature(value) {
  const parsed = finiteNumber(value);
  return parsed == null ? "" : `${Math.round(parsed)} °C`;
}

function formatAmsTemperature(value) {
  const parsed = finiteNumber(value);
  if (parsed == null || parsed < -20 || parsed > 80) {
    return "";
  }
  return formatTemperature(parsed);
}

function formatRemainingMinutes(value, locale) {
  const parsed = finiteNumber(value);
  if (parsed == null || parsed < 0) {
    return "";
  }
  const minutes = Math.round(parsed);
  if (minutes < 60) {
    return `${minutes} ${t(locale, "common.minutes", "min")}`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0
    ? `${hours} ${t(locale, "common.hoursShort", "h")}`
    : `${hours} ${t(locale, "common.hoursShort", "h")} ${remainingMinutes} ${t(locale, "common.minutes", "min")}`;
}

const HUMIDITY_LETTERS = ["A", "B", "C", "D", "E"];

function normalizeAmsHumidityIndex(value) {
  const parsed = finiteNumber(value);
  if (parsed == null) {
    return null;
  }
  const rounded = Math.round(parsed);
  if (rounded < 1 || rounded > HUMIDITY_LETTERS.length) {
    return null;
  }
  return HUMIDITY_LETTERS.length + 1 - rounded;
}

function buildAmsHumidityTelemetry(value, locale) {
  const index = normalizeAmsHumidityIndex(value);
  if (index == null) {
    return null;
  }
  return {
    letter: HUMIDITY_LETTERS[index - 1],
    tone:
      index <= 2
        ? t(locale, "printers.liveHumidityDry", "Dry")
        : index === 3
          ? t(locale, "printers.liveHumidityMiddle", "Mid")
          : t(locale, "printers.liveHumidityWet", "Wet"),
    scale: HUMIDITY_LETTERS.map((letter, letterIndex) => ({
      letter,
      active: letterIndex + 1 <= index,
    })),
  };
}

function buildPrinterLiveTelemetry(activePrinter, locale) {
  const slots = Array.isArray(activePrinter?.slots) ? activePrinter.slots : [];
  const liveSlots = slots.filter(hasLivePrinterSignal);
  if (liveSlots.length === 0) {
    return null;
  }
  const source =
    liveSlots.find((slot) => Boolean(slot?.live_is_active)) ||
    liveSlots.find(
      (slot) =>
        slot?.live_progress_percent != null ||
        slot?.live_nozzle_temp_c != null ||
        slot?.live_bed_temp_c != null ||
        slot?.live_ams_humidity_index != null,
    ) ||
    liveSlots[0];
  const printCapableNozzle =
    finiteNumber(source?.live_nozzle_temp_c) != null && source.live_nozzle_temp_c >= 200;
  const hasJobTiming = source?.live_progress_percent != null || source?.live_remaining_minutes != null;
  const showJobTiming = printCapableNozzle && hasJobTiming;
  const progress = showJobTiming ? formatLiveRemainingPercent(source?.live_progress_percent) : "";
  const remaining = showJobTiming ? formatRemainingMinutes(source?.live_remaining_minutes, locale) : "";
  const nozzle = formatTemperature(source?.live_nozzle_temp_c);
  const bed = formatTemperature(source?.live_bed_temp_c);
  const amsTemp = formatAmsTemperature(source?.live_ams_temperature_c);
  const humidity = buildAmsHumidityTelemetry(source?.live_ams_humidity_index, locale);
  const hasTelemetry =
    showJobTiming ||
    Boolean(progress) ||
    Boolean(remaining) ||
    Boolean(nozzle) ||
    Boolean(bed) ||
    Boolean(amsTemp) ||
    Boolean(humidity);
  if (!hasTelemetry) {
    return null;
  }
  const stateLabel = showJobTiming
    ? t(locale, "printers.liveTelemetryPrinting", "Printing")
    : t(locale, "printers.liveBadge", "Live");

  return {
    amsTemp,
    bed,
    humidity,
    nozzle,
    progress,
    remaining,
    stateLabel,
  };
}

function renderPrinterLiveTelemetry(telemetry, locale, escapeHtml) {
  if (!telemetry) {
    return "";
  }
  const progressParts = [telemetry.progress, telemetry.remaining].filter(Boolean).join(" · ");
  const humidityScale = telemetry.humidity
    ? telemetry.humidity.scale
        .map(
          (item) =>
            `<span class="printer-live-humidity-step${item.active ? " is-active" : ""}" aria-hidden="true"></span>`,
        )
        .join("")
    : "";
  const metrics = [
    {
      label: t(locale, "printers.liveTelemetryNozzle", "Nozzle"),
      value: telemetry.nozzle,
      icon: companionIcon("nozzle"),
    },
    {
      label: t(locale, "printers.liveTelemetryBed", "Bed"),
      value: telemetry.bed,
      icon: companionIcon("bed"),
    },
  ].filter((item) => item.value);

  return `
    <div class="printer-live-strip">
      ${progressParts ? `<span class="printer-live-state">${escapeHtml(telemetry.stateLabel)}</span>` : ""}
      ${progressParts ? `<span class="printer-live-muted">${escapeHtml(progressParts)}</span>` : ""}
      ${metrics
        .map(
          (metric) => `
            <span class="printer-live-divider" aria-hidden="true"></span>
            <span class="printer-live-metric">
              <span class="printer-live-icon" aria-hidden="true">${metric.icon}</span>
              <span class="printer-live-label">${escapeHtml(metric.label)}</span>
              <strong>${escapeHtml(metric.value)}</strong>
            </span>
          `,
        )
        .join("")}
      ${
        telemetry.humidity
          ? `
            <span class="printer-live-divider" aria-hidden="true"></span>
            <span class="printer-live-metric printer-live-humidity">
              <span class="printer-live-icon" aria-hidden="true">${companionIcon("humidity")}</span>
              <span class="printer-live-label">${escapeHtml(t(locale, "printers.liveTelemetryAmsHumidityShort", "AMS"))}</span>
              <strong>${escapeHtml(telemetry.humidity.letter)}</strong>
              <span class="printer-live-muted">${escapeHtml(telemetry.humidity.tone)}</span>
              <span class="printer-live-humidity-scale">${humidityScale}</span>
              ${telemetry.amsTemp ? `<span class="printer-live-muted">${escapeHtml(telemetry.amsTemp)}</span>` : ""}
            </span>
          `
          : ""
      }
    </div>
  `;
}

export function renderPrinterPickerTaskSheetBody(options) {
  const { state, printerSpoolOptions, escapeHtml, formatGrams } = options;
  const locale = state.locale || "en";
  const pendingSlotTarget = state.pendingPrinterSlotTarget || null;

  if (!pendingSlotTarget) {
    return renderCompanionStateCard({
      escapeHtml,
      message: t(locale, "printers.chooseSlotFirst", "Choose a slot first."),
      tone: "info",
    });
  }

  const searchTerm = String(state.printerSpoolSearch || "").trim().toLowerCase();
  const availableCount = printerSpoolOptions.length;
  const filteredOptions = printerSpoolOptions.filter((row) => {
    const haystack = [
      row.master.material,
      row.master.filament_name,
      row.master.color_name,
      row.master.vendor,
      row.spool.id,
      row.location_name,
      row.home_location_name,
      row.spool.location_id,
      row.spool.home_location_id,
      row.spool.qr_code,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return !searchTerm || haystack.includes(searchTerm);
  });
  const visibleRows = filteredOptions.slice(0, 18);

  return `
    <div class="stack printer-spool-picker printer-picker-sheet">
      <div class="meta-line">${escapeHtml(t(locale, "printers.readyToLoad", "{count} ready to load", { count: availableCount }))}</div>
      <label class="search-field" for="companion-printer-spool-search">
        <span class="search-field-label visually-hidden">${escapeHtml(t(locale, "printers.pickerPlaceholder", "Search by material, color, vendor, or reference"))}</span>
        <input
          id="companion-printer-spool-search"
          class="search-input"
          name="printer-spool-search"
          type="search"
          value="${escapeHtml(state.printerSpoolSearch)}"
          placeholder="${escapeHtml(t(locale, "printers.pickerPlaceholder", "Search by material, color, vendor, or reference"))}"
          autocomplete="off"
        />
      </label>
      <div class="dense-list printer-spool-picker-list">
        ${
          visibleRows.length > 0
            ? visibleRows
                .map((row) => {
                  const swatch =
                    row.master.hex_color ||
                    suggestSwatchHex(
                      row.master.color_name,
                      row.master.filament_name,
                      row.master.vendor,
                      row.master.material,
                    );
                  const rowMeta = [
                    row.master.vendor,
                    formatRollReference(row.spool, locale),
                    row.spool.location_id
                      ? formatPlacementLabel(row.location_name || row.spool.location_id, locale)
                      : "",
                    row.spool.home_location_id &&
                    row.spool.home_location_id !== row.spool.location_id
                      ? `${t(locale, "storage.homeLocationShort", "Home")}: ${formatPlacementLabel(row.home_location_name || row.spool.home_location_id, locale)}`
                      : "",
                  ]
                    .filter(Boolean)
                  return renderSwatchListRow({
                    action: "assign-selected-spool",
                    attributes: {
                      "data-spool-id": row.spool.id,
                      "data-printer-id": pendingSlotTarget.printerId,
                      "data-printer-name": pendingSlotTarget.printerName,
                      "data-slot-id": pendingSlotTarget.slotId,
                      "data-slot-index": pendingSlotTarget.slotIndex,
                      "data-slot-label":
                        pendingSlotTarget.slotLabel ||
                        `${t(locale, "printers.slot", "Slot")} ${pendingSlotTarget.slotIndex || "?"}`,
                    },
                    className: "printer-picker-row",
                    escapeHtml,
                    meta: rowMeta,
                    metaClassName: "printer-picker-row-meta",
                    swatch,
                    title: formatInventoryDisplayTitle(
                      row.master.material,
                      row.master.filament_name,
                      row.master.color_name,
                      locale,
                    ),
                    weight: formatGrams(row.spool.remaining_g),
                  });
                })
                .join("")
            : renderCompanionStateCard({
                escapeHtml,
                message: t(locale, "printers.noReadyMatch", "No ready-to-load spools matched this search."),
              })
        }
      </div>
    </div>
  `;
}

export function renderPrinterWeightTaskSheetBody(options) {
  const { state, activeTaskSheet, escapeHtml, formatGrams } = options;
  const locale = state.locale || "en";
  const task = activeTaskSheet || null;

  if (!task || task.type !== "printer-weight") {
    return renderCompanionStateCard({
      escapeHtml,
      message: t(locale, "printers.chooseSlotFirst", "Choose a slot first."),
      tone: "info",
    });
  }

  const printerLabel = [task.printerName, task.slotLabel].filter(Boolean).join(" · ");
  const currentSpoolMeta = [task.currentVendor, task.currentReference, formatGrams(task.currentRemainingWeight)]
    .filter(Boolean)
    .join(" · ");
  const currentPlacementLabel = formatPlacementLabel(task.currentLocationLabel || task.currentLocationId, locale);
  const targetSpoolMeta = [task.targetVendor, task.targetReference, formatGrams(task.targetRemainingWeight)]
    .filter(Boolean)
    .join(" · ");
  const targetPlacementLabel = formatPlacementLabel(task.targetLocationLabel || task.targetLocationId, locale);
  const mode = String(task.mode || "update").trim();
  const requiresOutgoing =
    Boolean(task.currentSpoolId) && task.outgoingWeightConfirmed !== true && (mode === "clear" || (mode === "assign" && task.currentSpoolId !== task.targetSpoolId));
  const requiresIncoming = mode === "assign" && Boolean(task.targetSpoolId) && task.incomingWeightRequired !== false;
  const defaultCurrentMeasuredWeight =
    mode === "update" && task.currentMeasuredWeight != null && task.currentMeasuredWeight !== ""
      ? task.currentMeasuredWeight
      : mode === "update" && task.currentRemainingWeight != null && task.currentRemainingWeight !== ""
        ? task.currentRemainingWeight
        : "";
  const defaultIncomingMeasuredWeight =
    task.targetMeasuredWeight != null && task.targetMeasuredWeight !== ""
      ? task.targetMeasuredWeight
      : task.targetRemainingWeight != null && task.targetRemainingWeight !== ""
        ? task.targetRemainingWeight
        : "";
  const weightPreview = (inputName, tare, total) => `
    <div id="printer-${inputName}-preview" class="metric-card" data-weight-preview="measurement" data-weight-input="${inputName}" data-tare-weight="${escapeHtml(tare || 0)}" aria-live="polite">
      <div class="metric-label">${escapeHtml(t(locale, "storage.filament", "Filament"))}</div>
      <div class="metric-value">${total === "" ? "—" : `${escapeHtml(formatGrams(Number(total) || 0))} − ${escapeHtml(formatGrams(Number(tare) || 0))} = ${escapeHtml(formatGrams(Math.max(0, (Number(total) || 0) - (Number(tare) || 0))))}`}</div>
    </div>`;
  const submitLabel =
    mode === "clear"
      ? t(locale, "printers.clearSlot", "Clear slot")
      : mode === "assign"
        ? t(locale, "printers.loadFilament", "Load filament")
        : t(locale, "detail.saveWeight", "Save weight");

  return `
    <div class="stack printer-weight-sheet">
      ${
        task.currentSpoolId
          ? renderSwatchSelectionCard({
              badges: [t(locale, "format.inUse", "In use")],
              className: "detail-section-card printer-weight-summary",
              escapeHtml,
              meta: [printerLabel, currentSpoolMeta, currentPlacementLabel],
              swatch: task.currentSwatchColor,
              title: task.currentSpoolTitle || t(locale, "detail.spoolDetailsFallback", "Spool details"),
            })
          : ""
      }
      ${
        requiresIncoming
          ? renderSwatchSelectionCard({
              badges: [t(locale, "printers.loadTarget", "Load target")],
              className: "detail-section-card printer-weight-summary",
              escapeHtml,
              meta: [printerLabel, targetSpoolMeta, targetPlacementLabel],
              swatch: task.targetSwatchColor,
              title: task.targetSpoolTitle || t(locale, "detail.spoolDetailsFallback", "Spool details"),
            })
          : ""
      }

      <form class="stack detail-form" data-action="printer-slot-operation-form">
        ${
          mode === "update"
            ? renderDetailField({
                escapeHtml,
                label: t(locale, "detail.measuredWeightGrams", "Measured total weight (g)"),
                body: `<input
                  class="weight-input"
                  name="current-grams"
                  aria-describedby="printer-current-grams-preview"
                  type="number"
                  min="0"
                  step="1"
                  value="${escapeHtml(defaultCurrentMeasuredWeight)}"
                  ${state.busy ? "disabled" : ""}
                />${weightPreview("current-grams", task.currentTareWeight, defaultCurrentMeasuredWeight)}`,
              })
            : ""
        }
        ${
          requiresOutgoing
            ? renderDetailField({
                escapeHtml,
                label: t(locale, "detail.outgoingMeasuredWeight", "Outgoing total weight incl. spool (g)"),
                body: `<input
                  class="weight-input"
                  name="outgoing-grams"
                  aria-describedby="printer-outgoing-grams-preview"
                  type="number"
                  min="0"
                  step="1"
                  value="${escapeHtml(defaultCurrentMeasuredWeight)}"
                  ${state.busy ? "disabled" : ""}
                />${weightPreview("outgoing-grams", task.currentTareWeight, defaultCurrentMeasuredWeight)}`,
              })
            : ""
        }
        ${
          requiresIncoming
            ? renderDetailField({
                escapeHtml,
                label: t(locale, "detail.measuredWeightGrams", "Measured total weight (g)"),
                body: `<input
                  class="weight-input"
                  name="incoming-grams"
                  aria-describedby="printer-incoming-grams-preview"
                  type="number"
                  min="0"
                  step="1"
                  value="${escapeHtml(defaultIncomingMeasuredWeight)}"
                  ${state.busy ? "disabled" : ""}
                />${weightPreview("incoming-grams", task.targetTareWeight, defaultIncomingMeasuredWeight)}`,
              })
            : ""
        }
        ${renderFormActionBlock({
          escapeHtml,
          actions: renderCompanionActionButton({
            type: "submit",
            disabled: state.busy,
            escapeHtml,
            label: submitLabel,
          }),
        })}
      </form>
    </div>
  `;
}

export function renderPrinterRoster(printers, activePrinterId, escapeHtml, locale = "en") {
  if (printers.length <= 0) {
    return renderCompanionStateCard({
      escapeHtml,
      message: t(locale, "printers.noPrinters", "No printers configured yet."),
    });
  }

  return printers
    .map((row) => {
      const active = row.printer.id === activePrinterId;
      const brandToneStyle = styleObjectToString(printerBrandCssVars(row.printer.model));
      return `
        <button
          class="printer-roster-item${brandToneStyle ? " printer-brand-surface" : ""}"
          type="button"
          data-action="select-printer"
          data-printer-id="${escapeHtml(row.printer.id)}"
          data-active="${active ? "true" : "false"}"
          ${brandToneStyle ? `style="${escapeHtml(brandToneStyle)}"` : ""}
        >
          ${renderPrinterImage(row.printer.model, (row.slots || []).some(slot => !String(slot.ams_id).endsWith("_ext")))}
          <div class="printer-roster-inline">
            <div class="printer-roster-inline-main">
              <span class="printer-roster-name">${escapeHtml(row.printer.name)}</span>
              <span class="printer-roster-separator" aria-hidden="true">·</span>
              <span class="printer-roster-model">${escapeHtml(row.printer.model)}</span>
            </div>
          </div>
        </button>
      `;
    })
    .join("");
}

function hasLivePrinterSignal(slot) {
  return slot?.live_mqtt_connected !== false &&
    Boolean(slot?.live_mqtt_connected || slot?.live_printer_last_seen_at || slot?.live_loaded);
}

function observedTrayLoaded(slot) {
  if (slot.live_mqtt_connected === false) return null;
  if (slot.live_cache_cleared_at) {
    const clearedAt = parsePrinterObservationTime(slot.live_cache_cleared_at);
    const trayReadings = [slot.live_last_identity_seen_at, slot.live_weight_seen_at];
    if (!trayReadings.some((value) => parsePrinterObservationTime(value) > clearedAt)) return null;
  }
  return slot.live_loaded ?? (liveSlotObservedRfid(slot) ? true : null);
}

function formatLiveSlotStatus(slot, locale) {
  if (slot.live_match_status === "unknown_rfid") {
    return t(locale, "printers.liveMatchUnknownRfid", "RFID not registered");
  }
  if (slot.live_matched_inventory_mode === "exact_rfid") {
    return t(locale, "printers.liveMatchClear", "Live inventory match");
  }
  if (slot.live_match_status || slot.live_match_note) {
    return t(locale, "printers.liveMatchNoClear", "No clear inventory match");
  }
  return t(locale, "printers.liveObserved", "Live observed");
}

function renderLiveInventoryCandidateRows(slot, spoolRows, activePrinter, locale, escapeHtml, formatGrams) {
  const candidates = buildLiveInventoryCandidateRows(slot, spoolRows);
  if (candidates.length === 0) {
    return "";
  }
  const observedRfid = liveSlotObservedRfid(slot);
  const observedAt = String(slot?.live_last_identity_seen_at || slot?.live_printer_last_seen_at || "").trim();
  const intro = t(
    locale,
    "printers.liveCandidate",
    "{count, plural, one {One inventory roll looks like this live Bambu roll. Save RFID to bind it permanently.} other {# inventory rolls look like this live Bambu roll. Choose the correct row to save RFID.}}",
    { count: candidates.length },
  );
  return `
    <div class="slot-live-candidates">
      <div class="slot-live-candidates-label">${escapeHtml(intro)}</div>
      ${candidates
        .map((row) => {
          const swatch =
            row.master.hex_color ||
            suggestSwatchHex(
              row.master.color_name,
              row.master.filament_name,
              row.master.vendor,
              row.master.material,
            );
          const title = formatInventoryDisplayTitle(
            row.master.material,
            row.master.filament_name,
            row.master.color_name,
            locale,
          );
          const isBorrowedIn = isBorrowedInOwnership(row?.spool?.ownership_type);
          const ownerName = String(row?.spool?.owner_name || "").trim();
          const ownershipLabel =
            isBorrowedIn
              ? ownerName
                ? `${t(locale, "storage.borrowedInAction", "Borrowed-in")} · ${ownerName}`
                : t(locale, "storage.borrowedInAction", "Borrowed-in")
              : null;
          const meta = [
            formatRollReference(row.spool, locale),
            formatGrams(row.spool.remaining_g),
            ownershipLabel,
          ]
            .filter(Boolean)
            .join(" · ");
          return `
            <button
              class="slot-live-candidate-row"
              type="button"
              data-action="save-live-rfid-candidate"
              data-printer-id="${escapeHtml(activePrinter?.printer?.id || "")}"
              data-slot-id="${escapeHtml(slot?.slot_id || "")}"
              data-spool-id="${escapeHtml(row.spool.id)}"
              data-rfid-tag="${escapeHtml(observedRfid)}"
              data-rfid-observed-at="${escapeHtml(observedAt)}"
            >
              <span class="swatch-dot" style="background:${escapeHtml(swatchCssBackground(swatch))};"></span>
              <span class="slot-live-candidate-main">
                <span class="slot-live-candidate-title">${escapeHtml(title)}</span>
                <span class="slot-live-candidate-meta">${escapeHtml(meta)}</span>
              </span>
              <span class="slot-live-candidate-action">${escapeHtml(t(locale, "printers.saveCandidateRfid", "Save RFID"))}</span>
            </button>
          `;
        })
        .join("")}
    </div>
  `;
}

function observedCatalogColorName(slot, masters) {
  const labels = new Map();
  for (const master of masters || []) {
    if (!rowMatchesLiveBambuSlot(slot, {spool:{status:"IN_STOCK",rfid_tag:null},master})) continue;
    let label = String(master.color_name || "").replace(/\s*\(\d{4,}\)\s*/g, "").trim();
    const profile = String(master.filament_name || "").trim();
    if (profile && label.toLowerCase().startsWith(`${profile.toLowerCase()} `)) {
      label = label.slice(profile.length).trim();
    }
    if (label) labels.set(label.toLowerCase(),label);
  }
  // Colour is a visual hint; it does not identify or register a physical roll.
  return labels.size === 1 ? [...labels.values()][0] : "";
}

function renderSlotCards(options) {
  const { activePrinter, state, printerSpoolOptions = [], escapeHtml, formatGrams } = options;
  const locale = state.locale || "en";

  const slots = Array.isArray(activePrinter?.slots) ? activePrinter.slots : [];
  if (slots.length <= 0) {
    return renderCompanionStateCard({
      escapeHtml,
      message: t(locale, "printers.noSlots", "No slots configured for this printer."),
    });
  }

  return slots
    .map((slot) => {
      const slotLabel = formatPrinterSlotLabel(slot, locale, activePrinter?.printer?.model || "");
      const materialBits = formatInventoryDisplayTitle(
        slot.spool_material,
        slot.spool_filament_name,
        slot.spool_color_name,
        locale,
      );
      const slotIsPendingTarget =
        !slot.spool_id &&
        Boolean(state.pendingPrinterSlotTarget) &&
        String(state.pendingPrinterSlotTarget.slotId || "") === String(slot.slot_id || "");
      const slotSwatch = slot.spool_id
        ? slot.spool_hex_color ||
          suggestSwatchHex(
            slot.spool_color_name,
            slot.spool_filament_name,
            slot.spool_vendor,
            slot.spool_material,
          )
        : slot.live_color_hex ||
          suggestSwatchHex(slot.live_filament_name, slot.live_filament_type, "", slot.live_filament_type) ||
          "#ced8e3";
      const observedLoaded = observedTrayLoaded(slot);
      const loaded = observedLoaded ?? Boolean(slot.spool_id);
      const slotHasLiveLoaded = !slot.spool_id && loaded;
      const slotUsesSwatchSurface = slot.spool_id || slotHasLiveLoaded;
      const liveMaterialBits = formatInventoryDisplayTitle(
        slot.live_filament_type,
        slot.live_filament_name,
        observedCatalogColorName(slot, state.catalogMasters),
        locale,
      );
      const slotContentTitle = slot.spool_id
        ? materialBits
        : slotHasLiveLoaded
          ? liveMaterialBits || t(locale, "printers.liveDetected", "Live filament detected")
          : t(locale, "printers.empty", "Empty");
      const slotContentColor = slotUsesSwatchSurface ? swatchCssBackground(slotSwatch) : "";
      const slotSummary = slot.spool_id
        ? [formatStatusLabel(slot.spool_status || "ASSIGNED", locale), formatRollReference({ id: slot.spool_id }, locale)]
            .filter(Boolean)
            .join(" · ")
        : slotHasLiveLoaded
          ? formatLiveSlotStatus(slot, locale)
        : slotIsPendingTarget
          ? t(locale, "printers.loadTarget", "Load target")
          : t(locale, "printers.openSlot", "Open slot");
      const slotMeta = slot.spool_id
        ? formatGrams(slot.spool_remaining_g)
        : slotHasLiveLoaded
          ? [
              formatLiveRemainingPercent(slot.live_remaining_percent),
              slot.live_is_active ? t(locale, "printers.activeSlot", "Active slot") : "",
              slot.live_last_identity_seen_at ? t(locale, "printers.liveMatchLastKnown", "Showing last known identity") : "",
            ]
              .filter(Boolean)
              .join(" · ")
        : slotIsPendingTarget
          ? t(locale, "printers.chooseBelow", "Choose filament below.")
          : t(locale, "printers.loadHere", "Load a spool here.");
      const candidateRows = observedLoaded ? renderLiveInventoryCandidateRows(
        slot,
        printerSpoolOptions,
        activePrinter,
        locale,
        escapeHtml,
        formatGrams,
      ) : "";
      const slotStateLabel = slot.spool_id
        ? (loaded ? t(locale, "printers.loaded", "Loaded") : t(locale, "detail.notLoaded", "Not loaded"))
        : slotHasLiveLoaded
          ? t(locale, "printers.liveBadge", "Live")
          : t(locale, "printers.empty", "Empty");
      const slotStateTone = slot.spool_id || slotHasLiveLoaded ? "info" : "neutral";

      return renderSwatchSurface({
        tag: "article",
        surfaceClass: "",
        className: `slot-card ${slotUsesSwatchSurface ? "slot-card-loaded" : "slot-card-empty"}`,
        attributes: {
          "data-slot-selected": "false",
          "data-slot-targeted": slotIsPendingTarget ? "true" : "false",
          "data-slot-loaded": loaded ? "true" : "false",
        },
        escapeHtml,
        swatch: slotUsesSwatchSurface ? slotSwatch : "",
        body: `
          <div class="slot-card-head">
            <div>
              <div class="list-title">${escapeHtml(slotLabel)}</div>
            </div>
            <span class="inline-signal slot-card-state" data-tone="${escapeHtml(slotStateTone)}">${escapeHtml(slotStateLabel)}</span>
          </div>
          <div class="slot-filament-body">
          ${slotUsesSwatchSurface ? renderFilamentSpool(slotSwatch) : ""}
          <div class="slot-filament-copy">${slotUsesSwatchSurface ? `<div class="slot-content-line swatch-line">
            ${slotUsesSwatchSurface ? `<span class="swatch-dot" style="background:${escapeHtml(slotContentColor)}"></span>` : ""}
            <span>${escapeHtml(slotContentTitle)}</span>
          </div>` : ""}
          ${slotUsesSwatchSurface || slotIsPendingTarget ? `<div class="muted slot-card-subtitle">${escapeHtml(slotSummary)}</div>` : ""}
          <div class="meta-line slot-card-meta">${escapeHtml(slotMeta)}</div>
          </div></div>
          ${candidateRows}
          <div class="slot-actions">
          ${slotHasLiveLoaded && !slot.spool_id && slot.live_match_status === "unknown_rfid" ? renderCompanionActionButton({
            variant:"secondary", className:"slot-button", escapeHtml,
            label:t(locale,"storage.addSpool","Add spool"),
            attributes:{"data-action":"add-live-catalog-spool", "data-printer-id":activePrinter.printer.id,"data-slot-id":slot.slot_id},
          }) : ""}
            ${
              slot.spool_id
                ? `
                  ${renderCompanionActionButton({
                    className: "slot-button slot-button-primary",
                    attributes: {
                      "data-action": "start-printer-weight-update",
                      "data-printer-task-mode": "update",
                      "data-printer-id": activePrinter.printer.id,
                      "data-printer-name": activePrinter.printer.name,
                      "data-slot-id": slot.slot_id,
                      "data-slot-index": slot.slot_index,
                      "data-slot-label": slotLabel,
                      "data-spool-id": slot.spool_id,
                    },
                    escapeHtml,
                    label: t(locale, "printers.updateWeight", "Update weight"),
                  })}
                  ${renderCompanionActionButton({
                    variant: "ghost",
                    className: "slot-button",
                    attributes: {
                      "data-action": "start-printer-weight-update",
                      "data-printer-task-mode": "clear",
                      "data-printer-id": activePrinter.printer.id,
                      "data-printer-name": activePrinter.printer.name,
                      "data-slot-id": slot.slot_id,
                      "data-slot-index": slot.slot_index,
                      "data-slot-label": slotLabel,
                      "data-spool-id": slot.spool_id,
                    },
                    escapeHtml,
                    label: t(locale, "printers.clearSlot", "Clear slot"),
                  })}
                `
                : ""
            }
            ${
              !slot.spool_id
                ? `
                  ${renderCompanionActionButton({
                    className: "slot-button slot-button-primary slot-button-emphasis",
                    attributes: {
                      "data-action": "start-printer-slot-assignment",
                      "data-printer-id": activePrinter.printer.id,
                      "data-printer-name": activePrinter.printer.name,
                      "data-slot-id": slot.slot_id,
                      "data-slot-index": slot.slot_index,
                      "data-slot-label": slotLabel,
                    },
                    escapeHtml,
                    label: t(locale, "printers.loadFilament", "Load filament"),
                  })}
                `
              : ""
            }
          </div>
        `,
      });
    })
    .join("");
}

export function renderPrinterBoard(options) {
  const {
    state,
    activePrinter,
    printerSpoolOptions = [],
    escapeHtml,
    formatGrams,
  } = options;
  const locale = state.locale || "en";

  if (!activePrinter) {
    return renderCompanionStateCard({
      escapeHtml,
      message: t(locale, "printers.choosePrinter", "Choose a printer."),
    });
  }

  const activePrinterSlots = Array.isArray(activePrinter?.slots) ? activePrinter.slots : [];
  const loadedSlots = activePrinterSlots.filter((slot) => observedTrayLoaded(slot) ?? Boolean(slot.spool_id)).length;
  const openSlots = activePrinterSlots.filter((slot) => !slot.spool_id && !observedTrayLoaded(slot)).length;
  const printerHasLiveSignal = activePrinterSlots.some(hasLivePrinterSignal);
  const liveTelemetry = buildPrinterLiveTelemetry(activePrinter, locale);

  return `
    <div class="printer-board-header">
      ${renderPrinterImage(activePrinter.printer.model, activePrinterSlots.some(slot => !String(slot.ams_id).endsWith("_ext")))}
      <div class="printer-board-heading">
        <h3>${escapeHtml(activePrinter.printer.name)}</h3>
        <p class="section-copy">${escapeHtml(activePrinter.printer.model)}</p>
        <div class="meta-line printer-board-meta">
          ${printerHasLiveSignal ? `<span class="printer-live-dot" aria-hidden="true"></span>${escapeHtml(t(locale, "printers.liveBadge", "Live"))} · ` : ""}
          ${escapeHtml(t(locale, "printers.loadedSummary", "{loaded} loaded · {open} open", { loaded: loadedSlots, open: openSlots }))}
        </div>
        ${renderPrinterLiveTelemetry(liveTelemetry, locale, escapeHtml)}
      </div>
    </div>
    <div class="slot-grid compact-slot-grid">
      ${renderSlotCards({
        activePrinter,
        state,
        printerSpoolOptions,
        escapeHtml,
        formatGrams,
      })}
    </div>
  `;
}
