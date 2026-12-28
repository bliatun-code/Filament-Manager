import { useEffect, useRef, useState } from "react";

import type { InventoryWorkspaceView } from "../components/inventory_workspace_navigation";
import {
  chooseDesktopVisualQaLoanSpool,
  chooseDesktopVisualQaSpoolId,
  type resolveDesktopVisualQaScenario,
} from "./desktop_visual_qa_scenario";
import type { InventorySpool } from "./inventory_list_model";
import type { useInventoryAddWorkflow } from "./use_inventory_add_workflow";

type AddWorkflow = ReturnType<typeof useInventoryAddWorkflow>;

type UseInventoryDesktopVisualQaInput = Pick<
  AddWorkflow["modalProps"],
  "onBambuBatchInputChange" | "onCatalogQueryChange" | "onCreateModeChange"
> & Pick<AddWorkflow, "addModalActive" | "openAddModal" | "resetPurchaseQueue"> & {
  assignedSpoolIds: ReadonlySet<string>;
  historyLoading: boolean;
  loading: boolean;
  loanTrackingCandidates: InventorySpool[];
  openLabelSheet: () => Promise<void> | void;
  openLoanTrackingModal: (spool: InventorySpool | null) => void;
  openPurchaseQueue: () => void;
  scenario: ReturnType<typeof resolveDesktopVisualQaScenario>;
  selectRoll: (spoolId: string) => void;
  selectedSpool: InventorySpool | null;
  selectedSpoolQrLoading: boolean;
  selectedSpoolRfidSlotCount: number;
  selectedSpoolSupportsRfidCapture: boolean;
  setActiveWorkspaceView: (view: InventoryWorkspaceView) => void;
  showRollHistory: boolean;
  showRollModal: boolean;
  spools: InventorySpool[];
  startRfidCapture: () => void;
  tauriAvailable: boolean;
  usageLoading: boolean;
  visibleHistoryRowCount: number;
};

/** Opens the view that a screenshot run asks for. Does nothing in normal use. */
export function useInventoryDesktopVisualQa({
  addModalActive,
  assignedSpoolIds,
  historyLoading,
  loading,
  loanTrackingCandidates,
  onBambuBatchInputChange,
  onCatalogQueryChange,
  onCreateModeChange,
  openAddModal,
  openLabelSheet,
  openLoanTrackingModal,
  openPurchaseQueue,
  resetPurchaseQueue,
  scenario,
  selectRoll,
  selectedSpool,
  selectedSpoolQrLoading,
  selectedSpoolRfidSlotCount,
  selectedSpoolSupportsRfidCapture,
  setActiveWorkspaceView,
  showRollHistory,
  showRollModal,
  spools,
  startRfidCapture,
  tauriAvailable,
  usageLoading,
  visibleHistoryRowCount,
}: UseInventoryDesktopVisualQaInput) {
  const [stage, setStage] = useState<
    | "pending"
    | "add-esun-opened"
    | "detail-opened"
    | "danger-confirmation-requested"
    | "detail-section-opened"
    | "done"
  >(() => (scenario ? "pending" : "done"));
  const labelSheetOpened = useRef(false);

  useEffect(() => {
    if (
      scenario !== "settings-inventory-label-sheet" ||
      labelSheetOpened.current ||
      !tauriAvailable ||
      loading
    ) {
      return;
    }
    labelSheetOpened.current = true;
    void openLabelSheet();
  }, [scenario, loading, openLabelSheet, tauriAvailable]);

  useEffect(() => {
    if (!scenario || stage !== "pending" || loading) {
      return;
    }

    if (scenario === "inventory-overview" || scenario === "loans-overview" ||
        scenario === "return-loan" || scenario === "return-inbound-loan") {
      setStage("done");
      return;
    }

    if (scenario === "inventory-locations") {
      setActiveWorkspaceView("LOCATIONS");
      setStage("done");
      return;
    }

    if (scenario === "wishlist-queue") {
      resetPurchaseQueue("ON_ORDER");
      openPurchaseQueue();
      setStage("done");
      return;
    }

    if (
      scenario === "add-filament" ||
      scenario === "bambu-batch-add"
    ) {
      if (scenario === "bambu-batch-add") {
        onBambuBatchInputChange("40500\n40200\n65103");
      } else if (scenario === "add-filament") {
        onCreateModeChange("esun");
      }
      openAddModal();
      setStage(
        scenario === "add-filament" ? "add-esun-opened" : "done",
      );
      return;
    }

    if (scenario === "loan-out") {
      if (loanTrackingCandidates.length === 0) {
        return;
      }
      openLoanTrackingModal(chooseDesktopVisualQaLoanSpool(loanTrackingCandidates));
      setStage("done");
      return;
    }

    const spoolId = chooseDesktopVisualQaSpoolId(
      spools,
      assignedSpoolIds,
      scenario,
    );
    if (!spoolId) {
      return;
    }

    selectRoll(spoolId);
    setStage(
      scenario === "rfid-capture" ||
        scenario === "selected-roll-label" ||
        scenario === "selected-roll-history" ||
        scenario === "selected-roll-danger-zone"
        ? "detail-opened"
        : "done",
    );
  }, [
    assignedSpoolIds,
    scenario,
    stage,
    loading,
    loanTrackingCandidates,
    onBambuBatchInputChange,
    onCreateModeChange,
    openAddModal,
    openPurchaseQueue,
    openLoanTrackingModal,
    resetPurchaseQueue,
    selectRoll,
    setActiveWorkspaceView,
    spools,
  ]);

  useEffect(() => {
    if (
      scenario !== "add-filament" ||
      stage !== "add-esun-opened" ||
      !addModalActive
    ) {
      return;
    }
    onCatalogQueryChange("Dark Blue");
    setStage("done");
  }, [
    addModalActive,
    scenario,
    stage,
    onCatalogQueryChange,
  ]);

  useEffect(() => {
    if (scenario !== "rfid-capture" || stage !== "detail-opened") {
      return;
    }
    if (!showRollModal || !selectedSpool) {
      return;
    }
    if (!selectedSpoolSupportsRfidCapture || selectedSpoolRfidSlotCount === 0) {
      return;
    }
    startRfidCapture();
    setStage("done");
  }, [
    scenario,
    stage,
    startRfidCapture,
    selectedSpool,
    selectedSpoolRfidSlotCount,
    selectedSpoolSupportsRfidCapture,
    showRollModal,
  ]);

  useEffect(() => {
    if (stage !== "detail-opened" || !showRollModal || !selectedSpool) {
      return;
    }

    if (scenario === "selected-roll-label") {
      const target = document.querySelector<HTMLElement>("#inventory-label-builder");
      const preview = target?.querySelector("img");
      if (!target || !preview || selectedSpoolQrLoading) {
        return;
      }
      const timer = window.setTimeout(() => {
        const scrollContainer = target.closest<HTMLElement>("[data-inventory-detail-scroll]");
        if (scrollContainer) {
          const targetOffset =
            scrollContainer.scrollTop +
            target.getBoundingClientRect().top -
            scrollContainer.getBoundingClientRect().top;
          scrollContainer.scrollTop = Math.max(0, targetOffset - 20);
        } else {
          target.scrollIntoView({ behavior: "auto", block: "center" });
        }
        setStage("done");
      }, 250);
      return () => window.clearTimeout(timer);
    }

    if (scenario === "selected-roll-history") {
      const toggle = document.querySelector<HTMLButtonElement>("#inventory-roll-history-toggle");
      if (!toggle) {
        return;
      }
      if (toggle.getAttribute("aria-expanded") !== "true") {
        toggle.click();
      }
      setStage("detail-section-opened");
      return;
    }

    if (scenario === "selected-roll-danger-zone") {
      const panel = document.querySelector<HTMLElement>("#inventory-danger-zone-panel");
      if (!panel) {
        return;
      }
      if (panel instanceof HTMLDetailsElement) {
        panel.open = true;
      }
      const frame = window.requestAnimationFrame(() => {
        const markEmptyRequest = document.querySelector<HTMLButtonElement>(
          "#inventory-mark-empty-request",
        );
        if (!markEmptyRequest) {
          return;
        }
        markEmptyRequest.click();
        setStage("danger-confirmation-requested");
      });
      return () => window.cancelAnimationFrame(frame);
    }
  }, [
    scenario,
    stage,
    selectedSpool,
    selectedSpoolQrLoading,
    showRollModal,
  ]);

  useEffect(() => {
    if (
      scenario !== "selected-roll-danger-zone" ||
      stage !== "danger-confirmation-requested"
    ) {
      return;
    }
    if (!document.querySelector("#inventory-mark-empty-confirmation")) {
      return;
    }
    setStage("detail-section-opened");
  }, [scenario, stage]);

  useEffect(() => {
    if (
      stage !== "detail-section-opened" &&
      stage !== "done"
    ) {
      return;
    }
    if (
      scenario === "selected-roll-history" &&
      (historyLoading ||
        usageLoading ||
        selectedSpoolQrLoading ||
        !showRollHistory ||
        visibleHistoryRowCount === 0)
    ) {
      return;
    }

    const targetSelector =
      scenario === "selected-roll-history"
        ? "#inventory-roll-history-panel"
        : scenario === "selected-roll-danger-zone"
          ? "#inventory-danger-zone-panel"
          : null;
    if (!targetSelector) {
      return;
    }
    const target = document.querySelector<HTMLElement>(targetSelector);
    if (!target) {
      return;
    }

    const scrollContainer = target.closest<HTMLElement>("[data-inventory-detail-scroll]");
    const scrollToTarget = () => {
      if (scrollContainer) {
        const targetOffset =
          scrollContainer.scrollTop +
          target.getBoundingClientRect().top -
          scrollContainer.getBoundingClientRect().top;
        scrollContainer.scrollTop = Math.max(0, targetOffset - 16);
      } else {
        target.scrollIntoView({ behavior: "auto", block: "start" });
      }
    };
    let scheduledFrameId: number | null = null;
    const scheduleScrollToTarget = () => {
      if (scheduledFrameId !== null) {
        window.cancelAnimationFrame(scheduledFrameId);
      }
      scheduledFrameId = window.requestAnimationFrame(() => {
        scheduledFrameId = null;
        scrollToTarget();
      });
    };

    scrollToTarget();
    window.addEventListener("resize", scheduleScrollToTarget);
    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(scheduleScrollToTarget);
    if (scrollContainer) {
      resizeObserver?.observe(scrollContainer);
    }
    resizeObserver?.observe(target);

    const timerIds =
      stage === "detail-section-opened"
        ? [150, 450, 900].map((delay) =>
            window.setTimeout(() => {
              scrollToTarget();
              if (delay === 900) {
                setStage("done");
              }
            }, delay),
          )
        : [];
    return () => {
      timerIds.forEach((timerId) => window.clearTimeout(timerId));
      window.removeEventListener("resize", scheduleScrollToTarget);
      resizeObserver?.disconnect();
      if (scheduledFrameId !== null) {
        window.cancelAnimationFrame(scheduledFrameId);
      }
    };
  }, [
    scenario,
    stage,
    historyLoading,
    selectedSpoolQrLoading,
    showRollHistory,
    usageLoading,
    visibleHistoryRowCount,
  ]);
}
