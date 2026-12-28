import { companionOverlayStatus } from "./companion_runtime_state.js";
import { hasSpoolTimeline, renderSelectedSpoolDetailBody } from "./detail_content.js";
import { t } from "./companion_i18n.js";
import {
  isSpoolStatusAssigned,
  isSpoolStatusUnavailableForPrinterSlot,
} from "./companion_domain.js";
import {
  escapeHtml,
  formatDate,
  formatGrams,
  formatInventoryDisplayTitle,
  formatPlacementLabel,
  ownershipLabel,
  sortSpoolRowsAlphabetically,
} from "./formatters.js";
import {
  renderLoanCreateTaskSheetBody,
  renderLoanPickerTaskSheetBody,
  renderLoanReturnTaskSheetBody,
  renderLoansShell,
} from "./loans_shell.js";
import { renderReadOnlyNotice } from "./companion_read_only.js";
import { renderPrintersShell } from "./printers_shell.js";
import {
  formatPrinterSlotLabel,
  renderPrinterPickerTaskSheetBody,
  renderPrinterWeightTaskSheetBody,
} from "./printer_workspace.js";
import { renderSettingsShell } from "./settings_shell.js";
import {
  COMPANION_ROOT_FLOW_PANEL_ID,
  companionRootFlowTabId,
  renderCompanionStateCard,
  renderDesktopRail,
  renderDetailModalShell,
  renderPhoneBottomNav,
  renderTaskSheetShell,
  renderTopbar,
  renderTrustedLanPairingApp,
} from "./shell_chrome.js";
import {
  renderAddFilamentTaskSheetBody,
  renderStorageShell,
} from "./storage_shell.js";

function createRootFlowItems(state) {
  const locale = state.locale || "en";
  return [
    {
      flow: "storage",
      label: t(locale, "nav.storage", "Inventory"),
    },
    {
      flow: "loans",
      label: t(locale, "nav.loans", "Loans"),
      meta: t(locale, "nav.activeCount", "{count} active", { count: state.activeLoans.length }),
      compactMeta: `${state.activeLoans.length}`,
    },
    {
      flow: "printers",
      label: t(locale, "nav.printers", "Printers"),
      meta: t(locale, "nav.configuredCount", "{count} configured", { count: state.printers.length }),
      compactMeta: `${state.printers.length}`,
    },
    {
      flow: "settings",
      label: t(locale, "nav.settings", "Settings"),
      meta: state.apiReady
        ? t(locale, "nav.trustedLanSession", "Trusted-LAN session")
        : t(locale, "nav.disconnected", "Disconnected"),
      compactMeta: state.apiReady ? "On" : "Off",
    },
  ];
}

function renderWorkflowShell(options) {
  const { state, loanRows, spools, activePrinter, selectedSpool, formatGrams } = options;

  if (state.activeRootFlow === "printers") {
    return renderPrintersShell({
      state,
      activePrinter,
      printerSpoolOptions: options.printerSpoolOptions,
      escapeHtml,
      formatGrams,
    });
  }

  if (state.activeRootFlow === "loans") {
    return renderLoansShell({
      state,
      loanRows,
      loanSummary: options.loanSummary,
      loanSpoolOptions: options.loanSpoolOptions,
      selectedSpool,
      escapeHtml,
      formatDate,
      formatGrams,
    });
  }

  if (state.activeRootFlow === "settings") {
    const locale = state.locale || "en";
    return renderSettingsShell({
      state,
      connectionSummary: [
        state.apiReady && !state.connectionUnavailable
          ? t(locale, "settings.connected", "Connected")
          : t(locale, "settings.disconnected", "Disconnected"),
        t(locale, "nav.spoolCount", "{count, plural, one {# spool} other {# spools}}", {
          count: state.spools.length,
        }),
        t(locale, "nav.printerCount", "{count, plural, one {# printer} other {# printers}}", {
          count: state.printers.length,
        }),
        t(
          locale,
          "nav.activeLoanCount",
          "{count, plural, one {# active loan} other {# active loans}}",
          { count: state.activeLoans.length },
        ),
      ].join(" · "),
      escapeHtml,
    });
  }

  return renderStorageShell({
    state,
    spools,
    selectedSpool,
    escapeHtml,
    formatGrams,
    formatPlacementLabel: (value) => formatPlacementLabel(value, state.locale),
    ownershipLabel: (spool) => ownershipLabel(spool, state.locale),
  });
}

function renderDetailModal(options) {
  const {
    state,
    detailBusyLabel,
    findAssignedSlotForSpool,
    loanActionState,
    openingSpoolLabel,
    selectedSpool,
    selectionClearedAfterBorrowedInHandBack,
    formatGrams,
  } = options;
  const selectedDetailSpoolId = String(state.selectedDetail?.spool?.spool?.id || "").trim();
  const selectedSpoolId = String(selectedSpool?.spool?.id || "").trim();
  const detailMatchesSelection =
    Boolean(selectedSpoolId) && Boolean(selectedDetailSpoolId) && selectedDetailSpoolId === selectedSpoolId;

  let body = "";
  if (state.detailBusy && !detailMatchesSelection && !(state.detailRefreshing && selectedSpool)) {
    const localizedSpoolNoun = t(state.locale || "en", "detail.spoolHeading", "Spool").toLowerCase();
    body = renderCompanionStateCard({
      className: "detail-empty-card detail-loading",
      escapeHtml,
      icon: "refresh",
      message: openingSpoolLabel(state.selectedSpoolId, { noun: localizedSpoolNoun }),
    });
  } else if (!selectedSpool) {
    const locale = state.locale || "en";
    body = `
      <div class="empty-card detail-empty-card">
        <div class="detail-empty-copy">
          <div class="list-title">${escapeHtml(
            selectionClearedAfterBorrowedInHandBack
              ? t(locale, "detail.noSelectedSpool", "No selected spool")
              : t(locale, "detail.selectSpool", "Select a spool"),
          )}</div>
          <div class="section-copy">
            ${
              selectionClearedAfterBorrowedInHandBack
                ? escapeHtml(
                    t(
                      locale,
                      "detail.borrowedInRemovedHint",
                      "The last borrowed-in spool was removed from inventory after hand-back. Pick another spool from Inventory to continue.",
                    ),
                  )
                : escapeHtml(
                    t(
                      locale,
                      "detail.selectSpoolHint",
                      "Choose a spool from Inventory, Loans, or Printers to inspect it here.",
                    ),
                  )
            }
          </div>
        </div>
      </div>
    `;
  } else {
    const rfidCaptureSources = [];
    const printerRows = Array.isArray(state.printers) ? state.printers : [];
    for (const printerRow of printerRows) {
      for (const slot of Array.isArray(printerRow?.slots) ? printerRow.slots : []) {
        const observedRfid = String(slot?.live_tray_uuid || slot?.live_observed_rfid_tag || "").trim();
        const hasLiveSignal =
          Boolean(slot?.live_loaded) ||
          Boolean(slot?.live_tray_uuid) ||
          Boolean(slot?.live_observed_rfid_tag) ||
          Boolean(slot?.live_match_status) ||
          Boolean(slot?.live_mqtt_connected);
        if (!hasLiveSignal) {
          continue;
        }
        rfidCaptureSources.push({
          slotId: String(slot.slot_id || "").trim(),
          printerId: String(printerRow?.printer?.id || "").trim(),
          printerName: String(printerRow?.printer?.name || "").trim(),
          slotLabel: formatPrinterSlotLabel(slot, state.locale || "en", printerRow?.printer?.model || ""),
          rfidTag: observedRfid || "",
          observedAt: String(slot?.live_last_identity_seen_at || slot?.live_printer_last_seen_at || "").trim(),
          filamentLabel:
            formatInventoryDisplayTitle(
              slot?.live_filament_type,
              slot?.live_filament_name,
              slot?.live_tray_id_name,
              state.locale || "en",
            ) || "",
          statusLabel:
            slot?.live_match_status === "unknown_rfid"
              ? t(state.locale || "en", "printers.liveMatchUnknownRfid", "RFID not registered")
              : slot?.live_matched_inventory_mode === "exact_rfid"
                ? t(state.locale || "en", "printers.liveMatchClear", "Live inventory match")
                : slot?.live_match_status || slot?.live_match_note
                  ? t(state.locale || "en", "printers.liveMatchNoClear", "No clear inventory match")
                  : t(state.locale || "en", "printers.liveObserved", "Live observed"),
        });
      }
    }
    body = renderSelectedSpoolDetailBody({
      selectedSpool,
      selectedDetail: detailMatchesSelection ? state.selectedDetail : null,
      detailFeedback: "",
      busy: state.busy || state.detailBusy,
      compactDetail: state.layoutMode === "phone",
      findAssignedSlotForSpool,
      loanActionState,
      escapeHtml,
      formatDate,
      formatGrams,
      formatPlacementLabel: (value) => formatPlacementLabel(value, state.locale),
      ownershipLabel: (spool) => ownershipLabel(spool, state.locale),
      rfidCaptureSources,
      locale: state.locale || "en",
    });
  }

  const status = companionOverlayStatus(state);
  const missingTimeline = selectedSpool && !state.detailBusy &&
    (!detailMatchesSelection || !hasSpoolTimeline(state.selectedDetail));
  return renderDetailModalShell({
    status: missingTimeline && !status
      ? { tone: "error", message: t(state.locale || "en", "status.detailLoadFailed", "Failed to load spool detail.") }
      : status,
    retryDetail: Boolean(missingTimeline),
    retryDisabled: state.busy,
    layoutMode: state.layoutMode,
    locale: state.locale,
    selectedSpool,
    detailBusy: state.detailBusy,
    detailBusyLabel: state.detailRefreshing
      ? t(state.locale || "en", "shell.refreshing", "Refreshing...")
      : detailMatchesSelection ? detailBusyLabel : "",
    body,
    escapeHtml,
  });
}

function renderTaskSheet(options) {
  const { formatGrams, getPendingWishlistReceipt, loanRows, state } = options;
  const activeTaskSheet = state.activeTaskSheet || null;

  if (!activeTaskSheet || state.detailOpen) {
    return "";
  }

  if (activeTaskSheet.type === "storage-add") {
    return renderTaskSheetShell({
      status: companionOverlayStatus(state),
      layoutMode: state.layoutMode,
      kicker: t(state.locale || "en", "storage.stockEntry", "Stock entry"),
      title: t(state.locale || "en", "storage.addFilament", "Add filament"),
      body: renderAddFilamentTaskSheetBody(state, state.busy, escapeHtml, getPendingWishlistReceipt),
      shellClass: "task-sheet-shell-wide",
      panelClass: "add-filament-sheet",
      locale: state.locale,
      escapeHtml,
    });
  }

  if (activeTaskSheet.type === "loan-return") {
    const loanId = String(activeTaskSheet.loanId || "").trim();
    const loanRow =
      loanRows.find((row) => String(row?.loan?.id || "").trim() === loanId) ||
      state.loanHistory.find((row) => String(row?.loan?.id || "").trim() === loanId) ||
      null;
    const borrowerName =
      loanRow?.loan?.borrower_name ||
      loanRow?.loan?.counterparty_name ||
      t(state.locale || "en", "loans.unknownBorrower", "Unknown");
    const displayTitle = loanRow
      ? formatInventoryDisplayTitle(
          loanRow.material,
          loanRow.filament_name,
          loanRow.color_name,
          state.locale || "en",
        )
      : t(state.locale || "en", "loans.outboundLoan", "Outbound loan");
    return renderTaskSheetShell({
      status: companionOverlayStatus(state),
      layoutMode: state.layoutMode,
      title: t(state.locale || "en", "loans.returnLoan", "Return loan"),
      subtitle: `${displayTitle} · ${borrowerName}`,
      body: renderLoanReturnTaskSheetBody({
        state,
        loanRow,
        escapeHtml,
        formatDate,
        formatGrams,
      }),
      locale: state.locale,
      escapeHtml,
    });
  }

  if (activeTaskSheet.type === "loan-picker") {
    return renderTaskSheetShell({
      status: companionOverlayStatus(state),
      layoutMode: state.layoutMode,
      title: t(state.locale || "en", "detail.lendSpool", "Lend spool"),
      subtitle: t(
        state.locale || "en",
        "loans.loanPickerHelp",
        "Choose a spool to lend out. Loaning is completed when outgoing weight is saved.",
      ),
      body: renderLoanPickerTaskSheetBody({
        state,
        loanSpoolOptions: options.loanSpoolOptions,
        escapeHtml,
        formatGrams,
      }),
      locale: state.locale,
      escapeHtml,
    });
  }

  if (activeTaskSheet.type === "loan-create") {
    const spoolId = String(activeTaskSheet.spoolId || state.selectedSpoolId || "").trim();
    const selectedSpool =
      options.spools.find((row) => String(row?.spool?.id || "").trim() === spoolId) ||
      state.spools.find((row) => String(row?.spool?.id || "").trim() === spoolId) ||
      null;
    const displayTitle = selectedSpool
      ? formatInventoryDisplayTitle(
          selectedSpool.master.material,
          selectedSpool.master.filament_name,
          selectedSpool.master.color_name,
          state.locale || "en",
        )
      : t(state.locale || "en", "detail.lendSpool", "Lend spool");
    return renderTaskSheetShell({
      status: companionOverlayStatus(state),
      layoutMode: state.layoutMode,
      title: t(state.locale || "en", "detail.lendSpool", "Lend spool"),
      subtitle: displayTitle,
      body: renderLoanCreateTaskSheetBody({
        state,
        selectedSpool,
        selectedAssignment: selectedSpool
          ? options.findAssignedSlotForSpool(selectedSpool.spool.id)
          : null,
        escapeHtml,
        formatGrams,
      }),
      locale: state.locale,
      escapeHtml,
    });
  }

  if (activeTaskSheet.type === "printer-picker") {
    const pendingTarget = state.pendingPrinterSlotTarget || activeTaskSheet;
    const slotLabel =
      String(pendingTarget?.slotLabel || "").trim() ||
      `${t(state.locale || "en", "printers.slot", "Slot")} ${pendingTarget?.slotIndex || "?"}`;
    const subtitle = pendingTarget?.printerName
      ? `${pendingTarget.printerName} · ${slotLabel}`
      : t(state.locale || "en", "printers.chooseSlotFirst", "Choose an open slot on the board first.");
    return renderTaskSheetShell({
      status: companionOverlayStatus(state),
      layoutMode: state.layoutMode,
      title: t(state.locale || "en", "printers.loadFilament", "Load filament"),
      subtitle,
      body: renderPrinterPickerTaskSheetBody({
        state,
        printerSpoolOptions: options.printerSpoolOptions,
        escapeHtml,
        formatGrams,
      }),
      locale: state.locale,
      escapeHtml,
    });
  }

  if (activeTaskSheet.type === "printer-weight") {
    const slotLabel =
      String(activeTaskSheet.slotLabel || "").trim() ||
      `${t(state.locale || "en", "printers.slot", "Slot")} ${activeTaskSheet.slotIndex || "?"}`;
    const subtitle = activeTaskSheet.printerName
      ? `${activeTaskSheet.printerName} · ${slotLabel}`
      : slotLabel;
    return renderTaskSheetShell({
      status: companionOverlayStatus(state),
      layoutMode: state.layoutMode,
      title: t(state.locale || "en", "printers.updateWeight", "Update weight"),
      subtitle,
      body: renderPrinterWeightTaskSheetBody({
        state,
        activeTaskSheet,
        escapeHtml,
        formatGrams,
      }),
      locale: state.locale,
      escapeHtml,
    });
  }

  return "";
}

export function createCompanionAppShellRenderer(options) {
  const { companionLogic, getPendingWishlistReceipt, state, syncLegacySectionState } = options;
  const localizedFormatGrams = (value) => formatGrams(value, state.locale);
  const {
    canLoadSpoolIntoPrinter,
    detailBusyStatusLabel,
    filteredLoanRows,
    filteredSpools,
    findAssignedSlotForSpool,
    loanActionState,
    loanHistorySummary,
    openingSpoolLabel,
    selectedSpoolRow,
    selectionClearedAfterBorrowedInHandBack,
  } = companionLogic;

  function renderRoot() {
    if (!state.apiReady) {
      return renderTrustedLanPairingApp({
        recovery: state.accessRecovery,
        locale: state.locale,
        busy: state.busy,
        statusTone: state.statusTone,
        statusMessage: state.statusMessage,
        escapeHtml,
      });
    }

    syncLegacySectionState();

    const spools = filteredSpools();
    const loanRows = filteredLoanRows();
    const selectedSpool = selectedSpoolRow();
    const rootFlowItems = createRootFlowItems(state);
    const activeRootFlowItem = rootFlowItems.find((item) => item.flow === state.activeRootFlow) || rootFlowItems[0];
    const activePrinter =
      state.printers.find((row) => row?.printer?.id === state.activePrinterId) ||
      state.printers[0] ||
      null;
    const pendingPrinterTarget = state.pendingPrinterSlotTarget || state.activeTaskSheet || null;
    const currentTargetSlotSpoolId =
      pendingPrinterTarget?.slotId && activePrinter
        ? String(
            activePrinter.slots.find((slot) => String(slot?.slot_id || "").trim() === String(pendingPrinterTarget.slotId || "").trim())
              ?.spool_id || "",
          ).trim()
        : "";
    const printerSpoolOptions = sortSpoolRowsAlphabetically(
      state.spools.filter((row) => {
        if (!row?.spool?.id) {
          return false;
        }
        if (isSpoolStatusUnavailableForPrinterSlot(row.spool.status)) {
          return false;
        }
        if (currentTargetSlotSpoolId && String(row.spool.id).trim() === currentTargetSlotSpoolId) {
          return true;
        }
        if (isSpoolStatusAssigned(row.spool.status)) {
          return false;
        }
        return canLoadSpoolIntoPrinter(row);
      }),
      state.locale,
    );
    const loanSpoolOptions = sortSpoolRowsAlphabetically(
      state.spools.filter((row) => {
        if (!loanActionState(row).allowed) {
          return false;
        }
        return !findAssignedSlotForSpool(String(row?.spool?.id || "").trim());
      }),
      state.locale,
    );
    const selectionCleared = selectionClearedAfterBorrowedInHandBack();
    const detailBusyLabel = detailBusyStatusLabel(selectedSpool?.spool?.id || state.selectedSpoolId);
    const rootContentInert = Boolean(state.activeTaskSheet || state.detailOpen);

    return `
      <div class="companion-shell" data-layout="${escapeHtml(state.layoutMode)}">
        <div class="shell-scaffold" data-layout="${escapeHtml(state.layoutMode)}"${rootContentInert ? ' inert aria-hidden="true"' : ""}>
          ${
            state.layoutMode === "desktop"
              ? renderDesktopRail({
                  locale: state.locale,
                  activeRootFlow: state.activeRootFlow,
                  rootFlowItems,
                  activeLoansCount: state.activeLoans.length,
                  escapeHtml,
                })
              : ""
          }

          <div class="shell-main">
            ${renderTopbar({
              layoutMode: state.layoutMode,
              locale: state.locale,
              activeRootFlow: state.activeRootFlow,
              activeRootFlowItem,
              rootFlowItems,
              busy: state.busy,
              statusMessage: state.statusMessage,
              statusTone: state.statusTone,
              escapeHtml,
            })}
            ${renderReadOnlyNotice(state, escapeHtml)}
            <div
              class="workflow-stage"
              ${
                state.layoutMode === "tablet"
                  ? `id="${COMPANION_ROOT_FLOW_PANEL_ID}" role="tabpanel" aria-labelledby="${escapeHtml(companionRootFlowTabId(state.activeRootFlow))}" tabindex="0"`
                  : ""
              }
            >
              ${
                state.layoutMode !== "phone" && activeRootFlowItem.flow !== "storage"
                  ? `<h1 class="sr-only">${escapeHtml(activeRootFlowItem.label)}</h1>`
                  : ""
              }
              ${renderWorkflowShell({
                state,
                loanRows,
                loanSummary: loanHistorySummary(),
                spools,
                activePrinter,
                printerSpoolOptions,
                loanSpoolOptions,
                formatGrams: localizedFormatGrams,
              })}
            </div>
            ${
              state.layoutMode === "phone"
                ? renderPhoneBottomNav({
                    activeRootFlow: state.activeRootFlow,
                    rootFlowItems,
                    locale: state.locale,
                    escapeHtml,
                  })
                : ""
            }
          </div>
        </div>
        ${
          state.activeTaskSheet
            ? renderTaskSheet({
                state,
                getPendingWishlistReceipt,
                loanRows,
                spools,
                loanSpoolOptions,
                printerSpoolOptions,
                findAssignedSlotForSpool,
                formatGrams: localizedFormatGrams,
              })
            : ""
        }
        ${
          state.detailOpen
            ? renderDetailModal({
                state,
                detailBusyLabel,
                findAssignedSlotForSpool,
                loanActionState,
                openingSpoolLabel,
                selectedSpool,
                selectionClearedAfterBorrowedInHandBack: selectionCleared,
                formatGrams: localizedFormatGrams,
              })
            : ""
        }
      </div>
    `;
  }

  return {
    renderRoot,
  };
}
