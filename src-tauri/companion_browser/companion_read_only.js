import { t } from "./companion_i18n.js";

export const READ_ONLY_HEADER = "x-fm-read-only";
export const READ_ONLY_CODE = "companion.read_only";

// The Host refuses every change from a read-only device. These lists only keep
// the page from offering what would be refused.
export const CHANGING_ACTIONS = Object.freeze([
  "start-printer-slot-assignment",
  "start-printer-weight-update",
  "assign-selected-spool",
  "save-live-rfid-candidate",
  "toggle-borrowed-in-form",
  "toggle-add-spool-form",
  "add-live-catalog-spool",
  "wishlist-update-status",
  "wishlist-receipt-retry",
  "wishlist-receipt-reviewed",
  "wishlist-delete",
  "toggle-loan-return",
  "start-loan-create",
  "start-loan-picker",
  "select-loan-spool",
]);

// These forms also show what is saved, so they stay on the page without a way
// to send them. Every other form is removed.
export const INFORMATIVE_FORMS = Object.freeze([
  "update-tare-weight-form",
  "update-spool-details-form",
  "update-spool-rfid-form",
  "update-borrowed-in-form",
]);

// Public answers, such as the health check, carry no header and say nothing
// about this device. They can arrive after the answers that do.
export function noteReadOnlyAccess(session, response, code = "") {
  const access = response.headers?.get?.(READ_ONLY_HEADER);
  if (access === "1" || code === READ_ONLY_CODE) {
    session.readOnly = true;
  } else if (access === "0") {
    session.readOnly = false;
  }
}

export function applyReadOnlyAccess(root, readOnly) {
  if (!readOnly) return;
  const changing = CHANGING_ACTIONS.map((action) => `[data-action="${action}"]`);
  root.querySelectorAll([...changing, ".project-photo"].join(",")).forEach((element) => element.remove());
  root.querySelectorAll("form[data-action]").forEach((form) => {
    if (!INFORMATIVE_FORMS.includes(form.getAttribute("data-action"))) {
      form.remove();
      return;
    }
    form.setAttribute("data-read-only", "");
    form.querySelectorAll('button, input[type="submit"]').forEach((button) => button.remove());
    form.querySelectorAll("input, select, textarea").forEach((control) => {
      control.disabled = true;
    });
  });
}

export function renderReadOnlyNotice(state, escapeHtml) {
  if (!state.readOnly || !state.apiReady) return "";
  return `<p class="read-only-notice" role="note">${escapeHtml(
    t(
      state.locale || "en",
      "errors.companionReadOnly",
      "This device has read-only access. Make changes on the computer that holds the library.",
    ),
  )}</p>`;
}
