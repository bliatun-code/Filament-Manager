import { companionIcon } from "./companion_icons.js";
import { filterSpoolsBySearch } from "./companion_logic.js";
import { renderFilamentSpool, renderPrinterImage } from "./companion_visuals.js";
import {
  formatInventoryDisplayTitle,
  formatPlacementLabel,
  formatRollReference,
  formatStatusLabel,
} from "./formatters.js";
import { t } from "./companion_i18n.js";
import { formatLocaleNumber } from "./locale_format.js";
import { isBorrowedInOwnership } from "./companion_domain.js";
import { parsePrinterObservationTime, renderMissingTareNotice } from "./companion_spool_weight.js";
import {
  printerBrandCssVars,
  styleObjectToString,
  suggestSwatchHex,
  swatchCssBackground,
} from "./companion_theme.js";
import {
  buildLiveInventoryCandidateRows,
  liveSlotObservedRfid,
  observedRollConflictsWithAssignment,
  rowMatchesLiveBambuSlot,
  slotRfidReviewIsCurrent,
  unknownSlotObservation,
} from "./companion_live_rfid_candidates.js";
import { formatPrinterSlotLabelForModel } from "./printer_slot_labels.js";
import { integratedAmsForModel, isIntegratedAmsUnit } from "./printer_ams_catalog.js";
import { describePrintTool } from "./printer_print_tool.js";
import {
  renderCompanionActionButton,
  renderCompanionStateCard,
  renderDetailField,
  renderFormActionBlock,
  renderSwatchListRow,
  renderSwatchSelectionCard,
  renderRemainingTrack,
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

function formatAmsTemperature(value, locale, precise) {
  const parsed = finiteNumber(value);
  if (parsed == null || parsed < -20 || parsed > 80) {
    return "";
  }
  return precise ? formatLocaleNumber(parsed, locale, { style: "unit", unit: "celsius", maximumFractionDigits: 1 })
    : formatTemperature(parsed);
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
  const hasClimate = slot => slot?.live_ams_temperature_c != null || slot?.live_ams_humidity_index != null ||
    slot?.live_ams_humidity_percent != null;
  const climate = hasClimate(source) ? source : liveSlots.find(hasClimate);
  const percent = finiteNumber(climate?.live_ams_humidity_percent);
  const humidityPercent = percent !== null && percent >= 0 && percent <= 100
    ? formatLocaleNumber(percent / 100, locale, { style: "percent" }) : "";
  const amsTemp = formatAmsTemperature(climate?.live_ams_temperature_c, locale, !!humidityPercent);
  const humidity = humidityPercent ? null : buildAmsHumidityTelemetry(climate?.live_ams_humidity_index, locale);
  const hasTelemetry =
    showJobTiming ||
    Boolean(progress) ||
    Boolean(remaining) ||
    Boolean(nozzle) ||
    Boolean(bed) ||
    Boolean(amsTemp) ||
    Boolean(humidityPercent) ||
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
    humidityPercent,
    nozzle,
    progress,
    remaining,
    stateLabel,
  };
}

function renderProject(project, plateIndex, locale, escapeHtml) {
  if (!project) return "";
  const { expires_at, required, covered, next, change_at, rolls } = project;
  if (!Number.isSafeInteger(expires_at) || expires_at <= Date.now() || expires_at > Date.now() + 60_000 ||
      !Number.isSafeInteger(required) || required < 1 || !Number.isSafeInteger(covered) ||
      covered < 0 || covered > required || !Array.isArray(rolls)) return "";
  const title = escapeHtml(t(locale, "printers.projects", "Projects"));
  const number = value => escapeHtml(formatLocaleNumber(value, locale));
  const plate = Number.isSafeInteger(plateIndex) && plateIndex > 0 ? formatLocaleNumber(plateIndex, locale) : null;
  const activity = !plate ? ""
    : project.phase === "printing" ? t(locale, "printers.printingPlate", "Printing plate {plate}", { plate })
    : project.phase === "preparing" ? t(locale, "printers.preparingPlate", "Preparing plate {plate}", { plate })
    : project.phase === "paused" ? t(locale, "printers.pausedPlate", "Plate {plate} paused", { plate })
    : "";
  const time = Number.isSafeInteger(change_at) && change_at > Date.now() && change_at <= 8.64e15
    ? new Intl.DateTimeFormat(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(change_at) : "";
  const upcoming = Number.isSafeInteger(next) && next > 0
    ? `<strong>${escapeHtml(t(locale, "printers.plateNext", "Next plate"))} · ${number(next)}</strong>
      ${time ? `<span>${escapeHtml(t(locale, "printers.plateChange", "Build plate change"))} · ${escapeHtml(time)}</span>` : ""}
      ${rolls.map(roll => {
        if (typeof roll?.reference !== "string" || typeof roll.load !== "boolean" ||
            typeof roll.color !== "string" || !/^#[a-f0-9]{6}$/i.test(roll.color)) return "";
        const label = roll.load ? t(locale, "printers.queueLoads", "Roll loads") : t(locale, "printers.loaded", "Loaded");
        return `<span>${escapeHtml(label)} <i style="background:${roll.color}"></i> ${escapeHtml(roll.reference)}</span>`;
      }).join("")}`
    : "";
  const hold = project.hold === "review"
    ? `<strong>${escapeHtml(t(locale, "printers.checkUpcomingPlates", "Check upcoming plates"))}</strong>`
    : project.hold === "current_print" && !upcoming
      ? `<span class="printer-project-wait">${companionIcon("clock")} ${escapeHtml(t(locale, "printers.plateNext", "Next plate"))} · ${escapeHtml(t(locale, "printers.waitingForPrint", "Waiting for current print"))}</span>` : "";
  const reminder = time && next > 0 && project.reminder === true;
  return `<section class="printer-project${reminder ? " is-due" : ""}" data-project-expires-at="${expires_at}">
    ${reminder ? companionIcon("clock") : ""}<strong>${title}${activity ? " · " + escapeHtml(activity) : ""}</strong>
    <b>${number(covered)}/${number(required)}</b>
    <progress aria-label="${title}" max="${required}" value="${covered}"></progress>
    ${upcoming}${hold}
  </section>`;
}

function renderActivePrinterJob(job, locale, escapeHtml, project) {
  const activityAt = parsePrinterObservationTime(job?.last_seen_at);
  const age = Date.now() - activityAt;
  if (!Number.isFinite(age) || Math.abs(age) > 5 * 60_000) return "";

  const integer = (value, minimum) => Number.isSafeInteger(value) && value >= minimum
    ? formatLocaleNumber(value, locale)
    : "";
  const validLayers = job.current_layer == null || job.total_layers == null || job.current_layer <= job.total_layers;
  const current = validLayers && integer(job.current_layer, 0);
  const total = validLayers && integer(job.total_layers, 1);
  const fields = [
    [t(locale, "printers.jobFile", "G-code file"), job.gcode_file],
    [t(locale, "printers.plannedFilament", "Planned filament"), Number.isFinite(job.planned_weight_g) && job.planned_weight_g >= 0
      ? formatLocaleNumber(job.planned_weight_g, locale, { style: "unit", unit: "gram", maximumFractionDigits: 2 }) : ""],
    [t(locale, "printers.jobPlate", "Build plate"), integer(job.plate_index, 1)],
    current
      ? [t(locale, "printers.jobLayer", "Layer"), total ? `${current} / ${total}` : current]
      : [t(locale, "printers.jobTotalLayers", "Total layers"), total],
  ].filter(([, value]) => value);
  if (!job.name && !fields.length) return "";
  return `<div class="printer-active-job" data-job-expires-at="${activityAt + 5 * 60_000}">
    ${job.name ? `<strong>${escapeHtml(job.name)}</strong>` : ""}
    ${fields.length ? `<dl>${fields.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>` : ""}
    ${renderProject(project, job.plate_index, locale, escapeHtml)}
  </div>`;
}

export function schedulePrinterJobExpiry(root, previousTimer) {
  clearTimeout(previousTimer);
  const card = root.querySelector(".printer-active-job[data-job-expires-at]");
  if (!card) return null;
  return setTimeout(() => card.remove(), Math.max(0, Number(card.dataset.jobExpiresAt) - Date.now()));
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
        telemetry.humidity || telemetry.humidityPercent || telemetry.amsTemp
          ? `
            <span class="printer-live-divider" aria-hidden="true"></span>
            <span class="printer-live-metric printer-live-humidity">
              <span class="printer-live-icon" aria-hidden="true">${companionIcon("humidity")}</span>
              <span class="printer-live-label">${escapeHtml(t(locale, "printers.liveTelemetryAmsHumidityShort", "AMS"))}</span>
              ${telemetry.humidityPercent ? `<strong>${escapeHtml(telemetry.humidityPercent)}</strong>` : ""}
              ${telemetry.humidity ? `<strong>${escapeHtml(telemetry.humidity.letter)}</strong>
              <span class="printer-live-muted">${escapeHtml(telemetry.humidity.tone)}</span>
              <span class="printer-live-humidity-scale">${humidityScale}</span>` : ""}
              ${telemetry.amsTemp ? `<span class="printer-live-muted">${escapeHtml(telemetry.amsTemp)}</span>` : ""}
            </span>
          `
          : ""
      }
      ${telemetry.progress ? `<span class="printer-live-progress" aria-hidden="true"><span style="width:${telemetry.progress}"></span></span>` : ""}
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

  const printer = state.printers?.find(row => row.printer?.id === pendingSlotTarget.printerId);
  const slot = printer?.slots?.find(row => row.slot_id === pendingSlotTarget.slotId);
  const reviewed = pendingSlotTarget.observation;
  const observation = unknownSlotObservation(pendingSlotTarget.printerId, slot);
  if (reviewed || observation || pendingSlotTarget.reviewUnknownRfid || slot?.live_match_status === "unknown_rfid") {
    if (!observation || (reviewed && (reviewed.rfid_tag !== observation.rfid_tag ||
        !slotRfidReviewIsCurrent(slot, reviewed.observed_at)))) {
      return renderCompanionStateCard({escapeHtml, message: t(locale, "status.rfidLiveCandidateStale",
        "Refresh Companion data; the live slot identity changed before RFID could be saved.")});
    }
    const candidates = renderLiveInventoryCandidateRows(slot, printerSpoolOptions, printer, locale, escapeHtml, formatGrams);
    return `<div class="stack printer-picker-sheet">${candidates}${renderCatalogAddButton(printer, slot, locale, escapeHtml)}</div>`;
  }

  const matches = filterSpoolsBySearch(printerSpoolOptions, state.printerSpoolSearch, locale);
  const resultCount = state.printerSpoolSearch?.trim()
    ? t(locale, "nav.spoolCount", "{count, plural, one {# spool} other {# spools}}", { count: matches.length })
    : t(locale, "printers.readyToLoad", "{count} ready to load", { count: printerSpoolOptions.length });
  const alternatives = (slot?.live_candidate_spool_ids || []).filter(id => id !== slot.spool_id);
  const rank = new Map(alternatives.map((id, index) => [id, index]));
  const filteredOptions = rank.size
    ? [...matches].sort((a, b) => (rank.get(a.spool.id) ?? rank.size) - (rank.get(b.spool.id) ?? rank.size))
    : matches;
  const visibleRows = filteredOptions.slice(0, Math.max(18, state.printerPickerRenderLimit || 18));

  return `
    <div class="stack printer-spool-picker printer-picker-sheet">
      <div class="meta-line" role="status">${escapeHtml(resultCount)}</div>
      <label class="search-field" for="companion-printer-spool-search">
          ${companionIcon("search")}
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
                .map((row, index) => {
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
                  const candidate = rank.has(row.spool.id);
                  const heading = candidate && index === 0 ? t(locale, "printers.suggestedRolls", "Suggested rolls")
                    : !candidate && index > 0 && rank.has(visibleRows[index - 1].spool.id) ? t(locale, "printers.otherRolls", "Other rolls") : "";
                  return (heading ? `<div class="meta-line">${escapeHtml(heading)}</div>` : "") + renderSwatchListRow({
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
                    showSpool: true,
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
                    weightRow: row,
                  });
                })
                .join("")
            : renderCompanionStateCard({
                escapeHtml,
                message: t(locale, "printers.noReadyMatch", "No ready-to-load spools matched this search."),
              })
        }
      </div>
      ${visibleRows.length < filteredOptions.length ? renderCompanionActionButton({
        variant: "ghost", attributes: { "data-action": "show-more-printer-picker" },
        className: "companion-load-more", escapeHtml,
        label: `+${Math.min(36, filteredOptions.length - visibleRows.length)} · ${visibleRows.length}/${filteredOptions.length}`,
      }) : ""}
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

  const currentSpoolMeta = [task.currentVendor, task.currentReference].filter(Boolean).join(" · ");
  const currentRow = state.spools?.find(row => row.spool.id === task.currentSpoolId);
  const currentPlacementLabel = formatPlacementLabel(task.currentLocationLabel || task.currentLocationId, locale);
  const defaultCurrentMeasuredWeight = task.currentMeasuredWeight ?? "";
  const weightPreview = (inputName, tare, total) => `
    <div id="printer-${inputName}-preview" class="metric-card" data-weight-preview="measurement" data-weight-input="${inputName}" data-tare-weight="${escapeHtml(tare || 0)}" aria-live="polite">
      <div class="metric-label">${escapeHtml(t(locale, "storage.filament", "Filament"))}</div>
      <div class="metric-value">${total === "" ? "—" : `${escapeHtml(formatGrams(Number(total) || 0))} − ${escapeHtml(formatGrams(Number(tare) || 0))} = ${escapeHtml(formatGrams(Math.max(0, (Number(total) || 0) - (Number(tare) || 0))))}`}</div>
    </div>`;
  return `
    <div class="stack printer-weight-sheet">
      ${
        task.currentSpoolId
          ? renderSwatchSelectionCard({
              showSpool: true,
              aside: `<div class="printer-saved-weight">
                <span>${escapeHtml(t(locale, "detail.now", "Now"))}</span>
                <strong>${escapeHtml(formatGrams(task.currentRemainingWeight))}</strong>
                ${renderRemainingTrack(currentRow)}
              </div>`,
              className: "detail-section-card printer-weight-summary",
              escapeHtml,
              meta: [currentSpoolMeta, currentPlacementLabel],
              swatch: task.currentSwatchColor,
              title: task.currentSpoolTitle || t(locale, "detail.spoolDetailsFallback", "Spool details"),
            })
          : ""
      }
      <form class="stack detail-form" data-action="printer-slot-operation-form">
        ${renderDetailField({
          escapeHtml,
          label: t(locale, "detail.measuredWeightGrams", "Measured total weight (g)"),
          body: `<input class="weight-input" name="current-grams" aria-describedby="printer-current-grams-preview"
            type="number" min="0" step="1" value="${escapeHtml(defaultCurrentMeasuredWeight)}"
            ${state.busy ? "disabled" : ""} />${weightPreview("current-grams", task.currentTareWeight, defaultCurrentMeasuredWeight)}`,
        })}
        ${renderMissingTareNotice({ spool_tare_weight_g: task.currentSavedTareWeight }, task.currentVendor, { escapeHtml, locale })}
        ${renderFormActionBlock({
          escapeHtml,
          actions: renderCompanionActionButton({
            type: "submit",
            disabled: state.busy,
            escapeHtml,
            label: t(locale, "detail.saveWeight", "Save weight"),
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
          aria-pressed="${active}"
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
  if (slot.live_mqtt_connected === false || slot.live_match_status === "profile_cleared") return null;
  if (slot.live_cache_cleared_at) {
    const clearedAt = parsePrinterObservationTime(slot.live_cache_cleared_at);
    const trayReadings = [slot.live_last_identity_seen_at, slot.live_last_metadata_seen_at, slot.live_weight_seen_at];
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

function renderCatalogAddButton(printer, slot, locale, escapeHtml) {
  return renderCompanionActionButton({
    variant: "secondary", className: "slot-button", escapeHtml,
    label: [t(locale, "storage.addSpool", "Add spool"), t(locale, "storage.vendorBambu", "Bambu")].join(" · "),
    attributes: {"data-action": "add-live-catalog-spool", "data-printer-id": printer.printer.id, "data-slot-id": slot.slot_id},
  });
}

function renderLiveInventoryCandidateRows(slot, spoolRows, activePrinter, locale, escapeHtml, formatGrams) {
  if (!unknownSlotObservation(activePrinter?.printer?.id, slot, slot?.spool_id)) return "";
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

function renderAmsMap(rack, cells, escapeHtml) {
  if (!rack || !cells.length) return "";
  const ordered = cells.sort((a, b) => (a.index % 2) - (b.index % 2) || a.index - b.index);
  return `<div class="ams-map" data-capacity="${rack.slots}">
    <div class="ams-map-heading"><strong>${escapeHtml(rack.name)}</strong>
      <span>${ordered.filter(s => s.loaded).length} / ${ordered.length}</span></div>
    <ol aria-label="${escapeHtml(rack.name)}">
      ${ordered.map(({index, title, color, material, detail, loaded, feeding, tool}) => `
        <li data-ams-slot="${index}" ${loaded ? "" : "data-empty"} ${feeding ? "data-feeding" : ""}
            style="grid-column:${index} / span 2; grid-row:${index % 2 + 1}">
          <button type="button" class="ams-map-cell" data-action="focus-printer-slot"
              data-slot-index="${index}" aria-label="${escapeHtml(title)}" title="${escapeHtml(title)}">
            <span class="ams-map-number">${index}</span>
            ${loaded ? renderFilamentSpool(color) : '<span class="ams-map-vacancy" aria-hidden="true"></span>'}
            <span class="ams-map-copy"><strong>${escapeHtml(material || "—")}</strong>
              ${detail ? `<span>${escapeHtml(detail)}</span>` : ""}
              ${tool ? `<span class="ams-map-tool" data-tool="${escapeHtml(tool.status)}">${escapeHtml(tool.compact)}</span>` : ""}
            </span>
          </button>
        </li>`).join("")}
    </ol>
  </div>`;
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

  const rack = integratedAmsForModel(activePrinter.printer.model);
  const cells = [];
  const cards = slots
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
      const observedLoaded = observedTrayLoaded(slot);
      const tool = describePrintTool(slot, rack, locale, (key, fallback) => t(locale, key, fallback));
      const loaded = observedLoaded ?? Boolean(slot.spool_id);
      const now = Date.now();
      const observedAt = Math.max(...[slot.live_last_identity_seen_at, slot.live_last_metadata_seen_at]
        .map(parsePrinterObservationTime).filter(Number.isFinite));
      const conflicts = observedLoaded && Number.isFinite(observedAt) && observedAt <= now + 5000 &&
        observedRollConflictsWithAssignment(slot);
      const weightAt = parsePrinterObservationTime(slot.live_weight_seen_at);
      const showAmsGrams = Number.isFinite(slot.live_remaining_grams) &&
        now - weightAt >= -5000 && now - weightAt <= 10 * 60 * 1000;
      const integratedSample = isIntegratedAmsUnit(rack, slot.ams_id) &&
        slot.live_tray_weight_g > 0 && slot.live_tray_weight_g !== 1000;
      const showAssigned = Boolean(slot.spool_id) && !conflicts;
      const slotHasLiveLoaded = !showAssigned && loaded;
      const needsUntaggedRollSelection = slotHasLiveLoaded && slot.live_mqtt_connected === true &&
        !liveSlotObservedRfid(slot) && slot.live_match_status !== "unknown_rfid" &&
        now - observedAt >= -5000 && now - observedAt <= 10 * 60 * 1000 &&
        (!slot.live_cache_cleared_at || observedAt > parsePrinterObservationTime(slot.live_cache_cleared_at));
      const slotUsesSwatchSurface = showAssigned || slotHasLiveLoaded;
      const slotSwatch = showAssigned
        ? slot.spool_hex_color ||
          suggestSwatchHex(slot.spool_color_name, slot.spool_filament_name, slot.spool_vendor, slot.spool_material)
        : slot.live_color_hex ||
          suggestSwatchHex(slot.live_filament_name, slot.live_filament_type, "", slot.live_filament_type) ||
          "#ced8e3";
      const liveMaterialBits = formatInventoryDisplayTitle(
        slot.live_filament_type,
        slot.live_filament_name,
        observedCatalogColorName(slot, state.catalogMasters),
        locale,
      );
      const slotContentTitle = showAssigned
        ? materialBits
        : slotHasLiveLoaded
          ? liveMaterialBits || t(locale, "printers.liveDetected", "Live filament detected")
          : t(locale, "printers.empty", "Empty");
      const slotContentColor = slotUsesSwatchSurface ? swatchCssBackground(slotSwatch) : "";
      const autoSelected = slot.live_can_correct_estimated_assignment && !slot.spool_rfid_tag && slot.live_matched_inventory_mode !== "exact_rfid";
      const slotSummary = showAssigned
        ? [
              autoSelected ? t(locale, "printers.autoSelected", "Auto-selected") : formatStatusLabel(slot.spool_status || "ASSIGNED", locale),
              formatRollReference({ id: slot.spool_id }, locale),
            ]
            .filter(Boolean)
            .join(" · ")
        : slotHasLiveLoaded
          ? formatLiveSlotStatus(slot, locale)
        : slotIsPendingTarget
          ? t(locale, "printers.loadTarget", "Load target")
          : t(locale, "printers.openSlot", "Open slot");
      const activeSlotLabel = loaded && slot.live_is_active ? t(locale, "printers.activeSlot", "Active slot") : "";
      const slotMeta = showAssigned
        ? [formatGrams(slot.spool_remaining_g), activeSlotLabel].filter(Boolean).join(" · ")
        : slotHasLiveLoaded
          ? [
              conflicts || integratedSample || slot.live_weight_is_direct ? (showAmsGrams
                ? `${t(locale, "detail.usageSourceAmsEstimate", "AMS estimate")} · ${formatGrams(slot.live_remaining_grams)}`
                : "") : formatLiveRemainingPercent(slot.live_remaining_percent),
              activeSlotLabel,
              (conflicts ? now - observedAt > 10 * 60 * 1000 : slot.live_last_identity_seen_at) ? t(locale, "printers.liveMatchLastKnown", "Showing last known identity") : "",
            ]
              .filter(Boolean)
              .join(" · ")
        : slotIsPendingTarget
          ? t(locale, "printers.chooseBelow", "Choose filament below.")
          : tool?.status === "missing" ? "" : t(locale, "printers.loadHere", "Load a spool here.");
      const candidateRows = observedLoaded && !conflicts ? renderLiveInventoryCandidateRows(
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
      const index = Number(slot.slot_index);
      const mapped = rack && isIntegratedAmsUnit(rack, slot.ams_id) && Number.isInteger(index) && index >= 1 && index <= rack.slots;
      if (mapped) {
        cells.push({
          index,
          title: [slotLabel, slotContentTitle, slotMeta, tool?.label].filter(Boolean).join(" · "),
          tool,
          loaded, feeding: Boolean(activeSlotLabel), color: slotSwatch,
          material: loaded ? (showAssigned ? slot.spool_material : slot.live_filament_type) : slotStateLabel,
          detail: activeSlotLabel || (loaded && showAssigned ? slot.spool_color_name : ""),
        });
      }

      return renderSwatchSurface({
        tag: "article",
        surfaceClass: "",
        className: `slot-card ${slotUsesSwatchSurface ? "slot-card-loaded" : "slot-card-empty"}`,
        attributes: {
          "data-slot-selected": "false",
          "data-slot-targeted": slotIsPendingTarget ? "true" : "false",
          "data-slot-loaded": loaded ? "true" : "false",
          "data-ams-target": mapped ? String(index) : null,
          tabindex: mapped ? "-1" : null,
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
          ${slotMeta ? `<div class="meta-line slot-card-meta">${escapeHtml(slotMeta)}</div>` : ""}
          ${tool ? `<div class="meta-line slot-card-meta printer-tool-detail">${escapeHtml(tool.label)}</div>` : ""}
          ${conflicts ? `<div class="muted slot-card-subtitle">${escapeHtml([
            t(locale, "format.assigned", "Assigned"), materialBits, formatRollReference({ id: slot.spool_id }, locale),
          ].filter(Boolean).join(" · "))}</div>` : ""}
          </div></div>
          ${candidateRows}
          <div class="slot-actions">
          ${slotHasLiveLoaded && unknownSlotObservation(activePrinter.printer.id, slot)
            ? renderCatalogAddButton(activePrinter, slot, locale, escapeHtml) : ""}
            ${
              slot.spool_id
                ? `
                  ${showAssigned ? renderCompanionActionButton({
                    disabled: state.busy,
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
                  }) : ""}
                  ${renderCompanionActionButton({
                    disabled: state.busy,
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
              !slot.spool_id || needsUntaggedRollSelection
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
                    label: needsUntaggedRollSelection
                      ? t(locale, "detail.selectSpool", "Select a spool")
                      : t(locale, "printers.loadFilament", "Load filament"),
                  })}
                `
              : ""
            }
          </div>
        `,
      });
    })
    .join("");
  return renderAmsMap(rack, cells, escapeHtml) + cards;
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
  const rack = integratedAmsForModel(activePrinter.printer.model);
  const rackSlots = activePrinterSlots.filter(slot => isIntegratedAmsUnit(rack, slot.ams_id));
  const summarySlots = rackSlots.length ? rackSlots : activePrinterSlots;
  const loadedSlots = summarySlots.filter((slot) => observedTrayLoaded(slot) ?? Boolean(slot.spool_id)).length;
  const openSlots = summarySlots.filter((slot) => !slot.spool_id && !observedTrayLoaded(slot)).length;
  const printerHasLiveSignal = activePrinterSlots.some(hasLivePrinterSignal);
  const liveTelemetry = buildPrinterLiveTelemetry(activePrinter, locale);

  return `
    <div class="printer-board-header">
      ${renderPrinterImage(activePrinter.printer.model, activePrinterSlots.some(slot => !String(slot.ams_id).endsWith("_ext")))}
      <div class="printer-board-heading">
        <h2>${escapeHtml(activePrinter.printer.name)}</h2>
        <p class="section-copy">${escapeHtml(activePrinter.printer.model)}</p>
        <div class="meta-line printer-board-meta">
          ${printerHasLiveSignal ? `<span class="printer-live-dot" aria-hidden="true"></span>${escapeHtml(t(locale, "printers.liveBadge", "Live"))} · ` : ""}
          ${escapeHtml(t(locale, "printers.loadedSummary", "{loaded} loaded · {open} open", { loaded: loadedSlots, open: openSlots }))}
        </div>
        ${renderActivePrinterJob(activePrinter.active_job, locale, escapeHtml, activePrinter.project)}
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
