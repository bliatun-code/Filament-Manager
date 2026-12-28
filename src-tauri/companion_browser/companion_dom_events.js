import { routeCompanionClickAction } from "./companion_click_router.js";
import { routeCompanionInputChange } from "./companion_input_router.js";
import { routeCompanionSubmitAction } from "./companion_submit_router.js";
import { updateCompanionWeightPreviews } from "./companion_spool_weight.js";

const OVERLAY_OPENING_ACTIONS = new Set([
  "start-printer-slot-assignment",
  "start-printer-weight-update",
  "toggle-borrowed-in-form",
  "toggle-add-spool-form",
  "toggle-loan-return",
  "start-loan-create",
  "start-loan-picker",
  "select-loan-spool",
  "open-current-detail",
  "select-spool",
  "inspect-slot-spool",
  "open-loan-spool",
  "assign-selected-spool",
]);

function isNamedFormControl(target) {
  if (!target || typeof target.name !== "string") {
    return false;
  }

  const tagName = String(target.tagName || target.nodeName || "").toUpperCase();
  return tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT";
}

function isFormElementLike(target) {
  if (!target || typeof target.getAttribute !== "function") {
    return false;
  }

  const tagName = String(target.tagName || target.nodeName || "").toUpperCase();
  return tagName === "FORM";
}

function focusRootFlowControl(documentRef, control) {
  const id = String(control?.getAttribute?.("id") || "").trim();
  const renderedControl = id ? documentRef?.getElementById?.(id) : null;
  const focusTarget = renderedControl || control;
  if (typeof focusTarget?.focus !== "function") {
    return;
  }
  try {
    focusTarget.focus({ preventScroll: true });
  } catch {
    focusTarget.focus();
  }
}

function handleRootFlowKeydown(event, options) {
  if (event?.defaultPrevented || event?.altKey || event?.ctrlKey || event?.metaKey || event?.shiftKey) return false;
  const key = event?.key;
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key)) return false;

  const tabSelector = '[role="tab"][data-action="set-root-flow"]';
  const tab = event.target?.closest?.(tabSelector);
  const current = tab || event.target?.closest?.('button[data-action="set-root-flow"]');
  const group = current?.closest?.(tab ? '[role="tablist"]' : ".desktop-rail-nav, .phone-bottom-nav");
  if (!group) return false;
  const vertical = group.classList?.contains("desktop-rail-nav");
  const forward = vertical ? "ArrowDown" : "ArrowRight";
  const backward = vertical ? "ArrowUp" : "ArrowLeft";
  if (![forward, backward, "Home", "End"].includes(key)) return false;

  const buttons = Array.from(group.querySelectorAll(tab ? tabSelector : 'button[data-action="set-root-flow"]'))
    .filter(button => !button.disabled && button.getAttribute?.("aria-disabled") !== "true");
  const index = buttons.indexOf(current);
  if (index < 0) return false;
  const step = key === forward ? 1 : -1;
  const nextIndex = key === "Home" ? 0 : key === "End" ? buttons.length - 1
    : (index + step + buttons.length) % buttons.length;
  const nextTab = buttons[nextIndex];
  // Only the tablet tablist changes view on focus. Navigation buttons use native activation.
  if (!tab) {
    event.preventDefault?.();
    nextTab.focus();
    return true;
  }
  const nextFlow = String(nextTab?.getAttribute?.("data-root-flow") || "").trim();
  if (!nextFlow) {
    return false;
  }

  event.preventDefault?.();
  options.setRootFlow(nextFlow);
  focusRootFlowControl(options.documentRef, nextTab);
  return true;
}

function resetInventorySearch(options) {
  options.clearInventorySearch();
  // Rendering replaces the field, so restore focus on the new input.
  options.documentRef?.getElementById?.("companion-inventory-search")?.focus();
}

export function handleCompanionKeydownEvent(event, options) {
  if (options.overlayFocusLifecycle?.handleKeydown?.(event)) {
    return true;
  }
  if (event?.key === "Escape" && event.target?.id === "companion-inventory-search" &&
      !event.isComposing && !event.defaultPrevented && options.state.search &&
      !options.state.detailOpen && !options.state.activeTaskSheet) {
    event.preventDefault();
    resetInventorySearch(options);
    return true;
  }
  if (handleRootFlowKeydown(event, options)) {
    return true;
  }
  if (event?.key === "Escape" && options.state.detailOpen) {
    options.closeDetailModal();
    return true;
  }
  if (event?.key === "Escape" && options.state.activeTaskSheet) {
    options.closeActiveTaskSheet();
    return true;
  }
  return false;
}

export function handleCompanionClickEvent(event, options) {
  const target = event?.target?.closest?.("[data-action]");
  if (!target) {
    return false;
  }

  const action = target.getAttribute("data-action");
  if (action === "clear-catalog-search") {
    const field = options.documentRef.getElementById("companion-filament-catalog-search");
    if (!field || field.disabled) return false;
    field.focus({ preventScroll: true });
    field.value = "";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  if (action === "wishlist-receive-all") {
    const field = target.form?.elements.namedItem("received-quantity");
    if (!field || field.disabled || target.disabled) return false;
    field.value = field.max;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  if (OVERLAY_OPENING_ACTIONS.has(action)) {
    options.overlayFocusLifecycle?.rememberOpener?.(target);
  }
  return routeCompanionClickAction(action, target, {
    refresh: () => void options.refreshOverview(),
    showMoreInventory: options.showMoreInventory,
    showMoreLoans: options.showMoreLoans,
    showMoreLoanPicker: options.showMoreLoanPicker,
    showMorePrinterPicker: options.showMorePrinterPicker,
    setRootFlow: (nextFlow) => {
      options.setRootFlow(nextFlow);
      focusRootFlowControl(options.documentRef, target);
    },
    startPrinterSlotAssignment: options.startPrinterSlotAssignment,
    startPrinterWeightUpdate: options.startPrinterWeightUpdate,
    toggleBorrowedInForm: options.toggleBorrowedInForm,
    openLiveCatalogSpool: options.openLiveCatalogSpool,
    setAddSpoolSource: options.setAddSpoolSource,
    setCatalogStatusFilter: options.setCatalogStatusFilter,
    setFilamentOwnership: options.setFilamentOwnership,
    selectCatalogMaster: options.selectCatalogMaster,
    setThemeMode: options.setThemeMode,
    setLocale: options.setLocale,
    startLoanPicker: options.startLoanPicker,
    toggleLoanReturn: options.toggleLoanReturn,
    startLoanCreate: options.startLoanCreate,
    selectPrinter: options.selectPrinter,
    closeDetailModal: options.closeDetailModal,
    closeActiveTaskSheet: options.closeActiveTaskSheet,
    openCurrentDetail: () => {
      if (options.state.selectedSpoolId) {
        options.openSpoolDetail(options.state.selectedSpoolId, {
          rootFlow: options.state.activeRootFlow,
        });
      }
    },
    clearInventorySearch: () => resetInventorySearch(options),
    showAllLoans: () => {
      options.showAllLoans();
      options.documentRef?.querySelector?.('[data-loan-status="ALL"]')?.focus({ preventScroll: true });
    },
    // Rendering replaces the buttons, so keep keyboard focus on the chosen filter.
    setLoanStatusFilter: (filter) => {
      options.setLoanStatusFilter(filter);
      options.documentRef?.querySelector?.('[data-loan-status][aria-pressed="true"]')?.focus({ preventScroll: true });
    },
    setWishlistQueueFilter: options.setWishlistQueueFilter,
    openStorageSpool: (spoolId) => {
      options.openSpoolDetail(spoolId, { rootFlow: "storage" });
    },
    openPrinterSpool: (spoolId) => {
      options.openSpoolDetail(spoolId, { rootFlow: "printers" });
    },
    openLoanSpool: (spoolId) => {
      options.openSpoolDetail(spoolId, { rootFlow: "loans" });
    },
    submitPrinterSlotAssignment: (...args) => void options.submitPrinterSlotAssignment(...args),
    submitLiveSlotCandidateRfidUpdate: (...args) => void options.submitLiveSlotCandidateRfidUpdate(...args),
    submitWishlistStatus: (...args) => void options.submitWishlistStatus(...args),
    retryWishlistStock: (...args) => void options.retryWishlistStock(...args),
    reconcileWishlistStock: (...args) => void options.reconcileWishlistStock(...args),
    submitWishlistDelete: (...args) => void options.submitWishlistDelete(...args),
  });
}

export function handleCompanionInputEvent(event, options) {
  const target = event?.target;
  if (!isNamedFormControl(target)) {
    return false;
  }

  if (["grams", "grams-out", "returned-grams", "current-grams"].includes(target.name)) {
    updateCompanionWeightPreviews(target.form, options.state.locale || "en");
    return true;
  }

  return routeCompanionInputChange(target.name, target.value, {
    setInventorySearch: (value) => {
      options.state.search = value;
      options.state.inventoryRenderLimit = 150;
      options.render();
    },
    setLoanSearch: (value) => {
      options.state.loanSearch = value;
      options.state.loanRenderLimit = 150;
      if (options.state.activeTaskSheet?.type === "loan-return") {
        options.state.activeTaskSheet = null;
      }
      options.state.expandedLoanReturnId = "";
      options.render();
    },
    setLoanPickerSearch: (value) => {
      options.state.loanPickerSearch = value;
      options.state.loanPickerRenderLimit = 150;
      options.render();
    },
    setPrinterSpoolSearch: options.setPrinterSpoolSearch,
    setLocale: options.setLocale,
    setBorrowedInDraftField: options.setBorrowedInDraftField,
    render: options.render,
  });
}

export function handleCompanionChangeEvent(event, options) {
  const target = event?.target;
  if (!target || typeof target.name !== "string") {
    return false;
  }

  if (target.name === "inventory-filter") {
    options.setInventoryFilter(target.value);
    return true;
  }
  return false;
}

export function handleCompanionSubmitEvent(event, options) {
  const form = event?.target;
  if (!isFormElementLike(form)) {
    return false;
  }

  const action = form.getAttribute("data-action");
  event.preventDefault?.();
  const data = (options.createFormData ?? ((target) => new FormData(target)))(form);
  return routeCompanionSubmitAction(action, data, {
    submitWeightUpdate: (...args) => void options.submitWeightUpdate(...args),
    submitTareWeightUpdate: (...args) => void options.submitTareWeightUpdate(...args),
    submitPrinterSlotOperation: (...args) => void options.submitPrinterSlotOperation(...args),
    submitSpoolDetailsUpdate: (...args) => void options.submitSpoolDetailsUpdate(...args),
    submitSpoolRfidUpdate: (...args) => void options.submitSpoolRfidUpdate(...args),
    submitSpoolLoan: (...args) => void options.submitSpoolLoan(...args),
    submitSpoolLoanReturn: (...args) => void options.submitSpoolLoanReturn(...args),
    submitManualSpoolRegistration: (...args) => void options.submitManualSpoolRegistration(...args),
    submitWishlistCreate: (...args) => void options.submitWishlistCreate(...args),
    submitWishlistStock: (...args) => void options.submitWishlistStock(...args),
    submitBorrowedInUpdate: (...args) => void options.submitBorrowedInUpdate(...args),
    submitBorrowedInHandBack: (...args) => void options.submitBorrowedInHandBack(...args),
  });
}

export function installCompanionDomEvents(options) {
  const keydownHandler = (event) => {
    handleCompanionKeydownEvent(event, options);
  };
  const clickHandler = (event) => {
    handleCompanionClickEvent(event, options);
  };
  const inputHandler = (event) => {
    handleCompanionInputEvent(event, options);
  };
  const changeHandler = (event) => {
    handleCompanionChangeEvent(event, options);
  };
  const submitHandler = (event) => {
    handleCompanionSubmitEvent(event, options);
  };

  options.documentRef.addEventListener("keydown", keydownHandler);
  options.root.addEventListener("click", clickHandler);
  options.root.addEventListener("input", inputHandler);
  options.root.addEventListener("change", changeHandler);
  options.root.addEventListener("submit", submitHandler);

  return {
    keydownHandler,
    clickHandler,
    inputHandler,
    changeHandler,
    submitHandler,
  };
}
