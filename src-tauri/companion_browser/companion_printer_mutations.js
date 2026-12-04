import { parseCompanionMeasuredWeight } from "./companion_spool_weight.js";

export function createCompanionPrinterMutations({
  state,
  fetchJson,
  refreshOverview,
  setBusy,
  setStatus,
  render,
  clearDetailFeedback,
  setDetailFeedback,
  tr,
}) {
  let operationInFlight = false;
  async function submitPrinterSlotAssignment(printerId, slotId, spoolId, mutationOptions = {}) {
    const trimmedPrinterId = printerId.trim();
    const trimmedSlotId = slotId.trim();
    const normalizedSpoolId = spoolId.trim();
    const normalizedFeedbackSpoolId = String(mutationOptions.feedbackSpoolId || spoolId || "").trim();
    const normalizedFeedbackLabel = String(mutationOptions.feedbackLabel || "").trim();
    if (!trimmedPrinterId || !trimmedSlotId) {
      setStatus(
        tr("status.printerSlotRequired", "Printer and slot are required for slot updates."),
        "error",
      );
      render();
      return;
    }

    clearDetailFeedback(normalizedFeedbackSpoolId);
    setBusy(true);
    setStatus(
      normalizedSpoolId
        ? tr("status.updatingPrinterSlot", "Updating printer slot assignment...")
        : tr("status.clearingPrinterSlot", "Clearing printer slot..."),
      "default",
    );
    try {
      await fetchJson(
        `/api/v1/printers/${encodeURIComponent(trimmedPrinterId)}/slots/${encodeURIComponent(trimmedSlotId)}/assignment`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": state.csrfToken,
          },
          body: JSON.stringify({
            spool_id: normalizedSpoolId || null,
          }),
        },
      );
      state.activeTaskSheet = null;
      state.pendingPrinterSlotTarget = null;
      state.printerSpoolSearch = "";
      if (normalizedFeedbackSpoolId) {
        state.selectedSpoolId = normalizedFeedbackSpoolId;
      }
      await refreshOverview();
      if (normalizedFeedbackSpoolId) {
        const feedbackMessage = normalizedSpoolId
          ? normalizedFeedbackLabel
            ? tr("status.loadedIntoSlotJustNow", "Loaded into {label} just now.", {
                label: normalizedFeedbackLabel,
              })
            : tr("status.printerSlotAssignedJustNow", "Printer slot assigned just now.")
          : normalizedFeedbackLabel
            ? tr("status.clearedFromSlotJustNow", "Cleared from {label} just now.", {
                label: normalizedFeedbackLabel,
              })
            : tr("status.printerSlotClearedJustNow", "Printer slot cleared just now.");
        setDetailFeedback(normalizedFeedbackSpoolId, feedbackMessage);
      }
      setStatus(
        normalizedSpoolId
          ? tr("status.printerSlotAssigned", "Printer slot assigned.")
          : tr("status.printerSlotCleared", "Printer slot cleared."),
        "success",
      );
    } catch (error) {
      setStatus(error.message || tr("status.printerSlotFailed", "Failed to update printer slot."), "error");
      render();
    } finally {
      setBusy(false);
    }
  }

  async function submitPrinterSlotOperation(measuredTotal, operation = null) {
    if (operationInFlight || state.busy) return;
    const task = operation || state.activeTaskSheet;
    const mode = task?.mode;
    const updating = mode === "update" && task.type === "printer-weight";
    const changing = (mode === "assign" || mode === "clear") && task.type === "printer-slot-change";
    if ((!updating && !changing) || !task.printerId || !task.slotId) return;
    const currentSpoolId = task.currentSpoolId || null;
    const targetSpoolId = updating ? currentSpoolId : mode === "assign" ? task.targetSpoolId : null;
    if (((updating || mode === "clear") && !currentSpoolId) || (mode === "assign" && !targetSpoolId)) return;
    const grams = updating ? parseCompanionMeasuredWeight(measuredTotal) : null;
    if (updating && !Number.isFinite(grams)) {
      setStatus(tr("status.weightInvalid", "Enter a valid non-negative weight in grams."), "error");
      render();
      return;
    }

    operationInFlight = true;
    setBusy(true);
    setStatus(
      mode === "clear"
        ? tr("status.clearingPrinterSlot", "Clearing printer slot...")
        : mode === "assign"
          ? tr("status.updatingPrinterSlot", "Updating printer slot assignment...")
          : tr("status.weightSaving", "Saving weight update..."),
      "default",
    );
    try {
      await fetchJson(
        `/api/v1/printers/${encodeURIComponent(task.printerId)}/slots/${encodeURIComponent(task.slotId)}/operation`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-csrf-token": state.csrfToken },
          body: JSON.stringify({
            expected_current_spool_id: currentSpoolId,
            target_spool_id: targetSpoolId,
            outgoing_measured_total_g: null,
            incoming_measured_total_g: grams,
          }),
        },
      );

      state.activeTaskSheet = null;
      state.pendingPrinterSlotTarget = null;
      state.printerSpoolSearch = "";
      await refreshOverview();
      setStatus(
        mode === "clear"
          ? tr("status.printerSlotCleared", "Printer slot cleared.")
          : mode === "assign"
            ? tr("status.printerSlotAssigned", "Printer slot assigned.")
            : tr("status.printerSlotWeightUpdated", "Printer slot weight updated."),
        "success",
      );
    } catch (error) {
      setStatus(error.message || tr("status.printerSlotFailed", "Failed to update printer slot."), "error");
      render();
    } finally {
      operationInFlight = false;
      setBusy(false);
    }
  }

  return {
    submitPrinterSlotAssignment,
    submitPrinterSlotOperation,
  };
}
