import { t } from "./companion_i18n.js";
import { photoPng } from "./project_photo.js";
import { printerBrandCssVars, styleObjectToString } from "./companion_theme.js";
import { renderPrinterBoard, renderPrinterRoster } from "./printer_workspace.js";

export function renderPrintersShell(options) {
  const { state, activePrinter, escapeHtml, formatGrams, printerSpoolOptions = [] } = options;
  const locale = state.locale || "en";
  const printerCount = Array.isArray(state.printers) ? state.printers.length : 0;
  const showPrinterRoster = printerCount > 1;
  const activePrinterToneStyle = styleObjectToString(
    printerBrandCssVars(activePrinter?.printer?.model || ""),
  );

  return `
    <section class="workflow-shell printers-shell">
      <div class="printers-workspace${showPrinterRoster ? " printers-workspace--with-roster" : " printers-workspace--single"}">
        ${
          showPrinterRoster
            ? `
        <div class="surface-panel printer-roster">
          <div class="stack">
            ${renderPrinterRoster(state.printers, state.activePrinterId, escapeHtml, locale)}
          </div>
        </div>
        `
            : ""
        }

        <div class="surface-panel printer-board${activePrinterToneStyle ? " printer-brand-surface" : ""}" ${activePrinterToneStyle ? `style="${escapeHtml(activePrinterToneStyle)}"` : ""}>
          ${renderPrinterBoard({
            state,
            activePrinter,
            printerSpoolOptions,
            escapeHtml,
            formatGrams,
          })}
        </div>
      </div>
      ${renderProjectPhoto(state, escapeHtml)}
    </section>
  `;
}

export function renderProjectPhoto(state, escapeHtml) {
  const locale = state.locale || "en";
  const photo = state.projectPhoto;
  const button = (action, label, primary = false) =>
    `<button class="${primary ? "primary" : "ghost"}-button" type="button" data-photo="${action}" ${photo?.busy ? "disabled" : ""}>${escapeHtml(label)}</button>`;
  return `<section class="surface-panel stack project-photo" aria-busy="${!!photo?.busy}">
    <h3>${escapeHtml(t(locale, "printers.projectPhotos", "Project photos"))}</h3>
    ${photo?.image ? `<img src="data:image/png;base64,${escapeHtml(photo.image)}" alt="">
      <p>${escapeHtml(t(locale, "printers.photoWarning", "HTTP is unencrypted. Only send photos on a trusted network."))}</p>` : ""}
    ${photo?.code ? `<div role="status"><strong>${escapeHtml(photo.code)}</strong>
      <p>${escapeHtml(t(locale, "printers.photoHint", "Enter this one-time code in Project photos on your computer within 10 minutes."))}</p></div>` : ""}
    ${photo?.error ? `<p role="alert">${escapeHtml(photo.image ? t(locale, "errors.unavailable", "The service is temporarily unavailable.") : t(locale, "printers.photoError", "Could not process the photo. Try a smaller JPEG or PNG."))}</p>` : ""}
    <div class="photo-actions">
      ${photo?.image ? button("send", t(locale, "printers.sendPhoto", "Send photo"), true) : photo?.code ? "" :
        button("camera", t(locale, "printers.takePhoto", "Take photo")) + button("file", t(locale, "printers.choosePhoto", "Choose photo"))}
      ${photo ? button("close", t(locale, "shell.close", "Close")) : ""}
    </div>
  </section>`;
}

export function installProjectPhoto({ root, state, fetchJson, render }) {
  root.addEventListener("click", async event => {
    const action = event.target.closest("[data-photo]")?.dataset.photo;
    if (!action || state.projectPhoto?.busy) return;
    if (action === "close") {
      state.projectPhoto = null;
      render();
      return;
    }
    if (action === "send") {
      const photo = state.projectPhoto;
      if (!photo?.image) return;
      photo.busy = true;
      photo.error = false;
      render();
      try {
        const code = await fetchJson("/api/v1/project-photos", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-csrf-token": state.csrfToken },
          body: JSON.stringify(photo.image),
        });
        if (!/^[0-9A-F]{10}$/.test(code)) throw new Error("Invalid code");
        photo.code = code;
        photo.image = null;
        setTimeout(() => {
          if (state.projectPhoto === photo) {
            state.projectPhoto = null;
            render();
          }
        }, 600000);
      } catch {
        photo.error = true;
      } finally {
        photo.busy = false;
        if (state.projectPhoto === photo) render();
      }
      return;
    }
    // A native picker survives a printer refresh while the camera app is open.
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    if (action === "camera") input.setAttribute("capture", "environment");
    const session = state.csrfToken;
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file || session !== state.csrfToken) return;
      const photo = { busy: true };
      state.projectPhoto = photo;
      render();
      try {
        photo.image = await photoPng(file);
      } catch {
        photo.error = true;
      } finally {
        photo.busy = false;
        if (state.projectPhoto === photo) render();
      }
    };
    input.click();
  });
}
