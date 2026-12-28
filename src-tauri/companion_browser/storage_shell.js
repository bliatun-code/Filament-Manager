import { catalogCodeQuery, filterCatalogBySearchTerms } from "./search_terms.js";
import { renderFilamentSpool } from "./companion_visuals.js";
import { companionIcon } from "./companion_icons.js";
import { MAX_WISHLIST_RECEIPT_QUANTITY } from "./wishlist_receipt_attempt.js";
import {
  formatInventoryDisplayTitle,
  formatRollReference,
  formatStatusLabel,
  sortCatalogMastersAlphabetically,
} from "./formatters.js";
import {
  bambuFilamentCodeLookupRequiresExplicitSelection,
  buildBambuFilamentCodeLookup,
  catalogMasterMatchesBambuFilamentCode,
} from "./bambu_filament_code_lookup.js";
import { suggestSwatchHex, toSwatchColor } from "./companion_theme.js";
import { t } from "./companion_i18n.js";
import { isBorrowedInOwnership, normalizeDomainToken, parseSpoolStatus } from "./companion_domain.js";
import { inventoryFilterCounts, normalizeInventoryFilter } from "./companion_logic.js";
import {
  renderCompanionActionButton,
  renderCompanionStateCard,
  renderDetailField,
  renderFilterChipButton,
  renderFormActionBlock,
  renderSelectionBanner,
  renderSegmentedControl,
  renderSwatchListRow,
  renderPurchaseReceiptMetadataFields,
  renderSwatchSelectionCard,
  renderSwatchSurface,
} from "./shell_chrome.js";

function catalogMatchesSource(master, source) {
  const vendor = String(master?.vendor || "").trim().toLowerCase();
  if (source === "esun") {
    return vendor.includes("esun");
  }
  if (source === "manual") {
    return false;
  }
  return vendor.includes("bambu");
}

function resolveAddSheetState(state, getPendingWishlistReceipt) {
  const draft = state.borrowedInDraft || {};
  const source = String(draft.source || "bambu").trim().toLowerCase();
  const rawCatalogSearch = String(draft.catalogSearch || "").trim();
  const catalogSearch = rawCatalogSearch.toLowerCase();
  const catalogStatusFilter = String(draft.catalogStatusFilter || "ACTIVE").trim().toUpperCase();
  const catalogMasters = Array.isArray(state.catalogMasters) ? state.catalogMasters : [];
  const bambuCodeLookup =
    source === "bambu" ? buildBambuFilamentCodeLookup(catalogMasters, catalogCodeQuery(rawCatalogSearch)) : null;
  const candidates = catalogMasters.filter((master) => {
    if (!catalogMatchesSource(master, source)) return false;
    if (catalogStatusFilter === "DISCONTINUED") return Boolean(master.is_discontinued);
    if (catalogStatusFilter !== "ACTIVE" || !master.is_discontinued) return true;
    return bambuCodeLookup?.status === "discontinued_only" &&
      catalogMasterMatchesBambuFilamentCode(master, bambuCodeLookup.code);
  });
  const visibleCatalogMasters = sortCatalogMastersAlphabetically(
    bambuCodeLookup?.code
      ? candidates.filter(master => catalogMasterMatchesBambuFilamentCode(master, bambuCodeLookup.code) ||
          `${master.material} ${master.filament_name} ${master.color_name} ${master.vendor}`.toLowerCase().includes(catalogSearch))
      : filterCatalogBySearchTerms(candidates, rawCatalogSearch),
    state.locale,
  );
  const selectedMasterId = String(draft.selectedMasterId || "").trim();
  const explicitSelectedMaster =
    source === "manual"
      ? null
      : visibleCatalogMasters.find((master) => master.id === selectedMasterId) || null;
  const bambuCodeRequiresExplicitSelection =
    source === "bambu" && bambuFilamentCodeLookupRequiresExplicitSelection(bambuCodeLookup);
  const selectedMaster =
    (source === "manual"
      ? null
      : explicitSelectedMaster ||
        (bambuCodeRequiresExplicitSelection ? null : visibleCatalogMasters[0] || null));
  const material =
    source === "manual"
      ? String(draft.material || "").trim()
      : String(selectedMaster?.material || "").trim();
  const filamentName =
    source === "manual"
      ? String(draft.filamentName || "").trim()
      : String(selectedMaster?.filament_name || "").trim();
  const colorName =
    source === "manual"
      ? String(draft.colorName || "").trim()
      : String(selectedMaster?.color_name || "").trim();
  const vendor =
    source === "manual"
      ? String(draft.manualVendor || "").trim() || "Generic"
      : String(selectedMaster?.vendor || "").trim();
  const previewHex =
    String(draft.hexColor || "").trim() ||
    selectedMaster?.hex_color ||
    suggestSwatchHex(colorName, filamentName, vendor, material);
  const wishlistItems = Array.isArray(state.wishlistItems) ? state.wishlistItems : [];
  const wishlistFilter = String(draft.wishlistFilter || "ALL").trim().toUpperCase();
  const visibleWishlistItems = wishlistItems.filter((item) =>
    wishlistFilter === "ALL" || item.status === wishlistFilter || getPendingWishlistReceipt(item.id),
  );

  return {
    draft,
    source,
    bambuCodeLookup,
    catalogStatusFilter,
    visibleCatalogMasters,
    selectedMaster,
    material,
    filamentName,
    colorName,
    vendor,
    previewHex,
    wishlistFilter,
    visibleWishlistItems,
    wishlistSummary: {
      all: wishlistItems.length,
      wishlist: wishlistItems.filter((item) => item.status === "WISHLIST").length,
      onOrder: wishlistItems.filter((item) => item.status === "ON_ORDER").length,
      received: wishlistItems.filter((item) => item.status === "RECEIVED").length,
    },
    requiresCatalogSelection: source !== "manual" && !selectedMaster,
  };
}

function renderSelectionHiddenInputs(selection, escapeHtml) {
  return `
    <input type="hidden" name="filament-source" value="${escapeHtml(selection.source)}" />
    <input type="hidden" name="filament-master-id" value="${escapeHtml(selection.selectedMaster?.id || "")}" />
    <input type="hidden" name="filament-material" value="${escapeHtml(selection.material)}" />
    <input type="hidden" name="filament-name" value="${escapeHtml(selection.filamentName)}" />
    <input type="hidden" name="filament-color-name" value="${escapeHtml(selection.colorName)}" />
    <input type="hidden" name="filament-vendor" value="${escapeHtml(selection.vendor)}" />
    <input type="hidden" name="filament-hex-color" value="${escapeHtml(selection.previewHex)}" />
  `;
}

export function renderAddFilamentTaskSheetBody(state, busy, escapeHtml, getPendingWishlistReceipt = () => null) {
  const locale = state.locale || "en";
  const selection = resolveAddSheetState(state, getPendingWishlistReceipt);
  const draft = selection.draft;
  const previewTitle = formatInventoryDisplayTitle(
    selection.material || t(locale, "storage.material", "Material"),
    selection.filamentName || t(locale, "storage.filament", "Filament"),
    selection.colorName || t(locale, "storage.color", "Color"),
    locale,
  );
  const previewMeta = [
    selection.vendor || t(locale, "storage.vendor", "Vendor"),
    selection.selectedMaster?.default_weight ? `${selection.selectedMaster.default_weight} g` : "",
  ].filter(Boolean);
  const isBorrowedIn = isBorrowedInOwnership(draft.ownershipType);
  const catalogSelectionMissing = selection.requiresCatalogSelection;
  const observedRegistration = Boolean(state.activeTaskSheet?.observation);
  const selectionBadge = catalogSelectionMissing
    ? t(locale, "storage.chooseCatalogRow", "Choose a catalog row")
    : t(locale, "storage.selected", "Selected");
  const wishlistRows = selection.visibleWishlistItems
    .map((item) => {
      const linkedMaster = (Array.isArray(state.catalogMasters) ? state.catalogMasters : []).find(
        (master) => master.id === item.master_id,
      );
      const itemSwatch = linkedMaster?.hex_color || suggestSwatchHex(item.color_name, item.filament_name, item.vendor, item.material);
      const pendingReceipt = getPendingWishlistReceipt(item.id);
      const pendingReceiptDescriptionId = `wishlist-receipt-description-${encodeURIComponent(item.id)}`;
      return renderSwatchSurface({
        className: "add-spool-wishlist-row",
        escapeHtml,
        swatch: itemSwatch,
        body: `
          <div class="add-spool-wishlist-row-head">
            ${renderFilamentSpool(itemSwatch)}
            <div class="stack add-spool-wishlist-row-copy">
              <div class="list-title">${escapeHtml(
                formatInventoryDisplayTitle(item.material, item.filament_name, item.color_name, locale),
              )}</div>
              <div class="list-subtitle">${escapeHtml(item.vendor || "Generic")} · ${escapeHtml(
                `${t(locale, "storage.quantity", "Qty")} ${item.quantity}`,
              )}</div>
            </div>
            <span class="pill" data-status="${escapeHtml(item.status)}">${escapeHtml(
              item.status === "ON_ORDER"
                ? t(locale, "storage.onOrder", "On order")
                : item.status === "RECEIVED"
                  ? t(locale, "storage.received", "Received")
                  : t(locale, "storage.wishlist", "Wishlist"),
            )}</span>
          </div>
          ${item.note ? `<div class="section-copy add-spool-wishlist-note">${escapeHtml(item.note)}</div>` : ""}
          <div class="pill-row add-spool-wishlist-actions">
            ${renderCompanionActionButton({
              variant: "ghost",
              disabled: busy || item.status === "WISHLIST",
              attributes: {
                "data-action": "wishlist-update-status",
                "data-wishlist-id": item.id,
                "data-wishlist-status": "WISHLIST",
                "aria-pressed": String(item.status === "WISHLIST"),
              },
              escapeHtml,
              label: t(locale, "storage.wishlist", "Wishlist"),
            })}
            ${renderCompanionActionButton({
              variant: "ghost",
              disabled: busy || item.status === "ON_ORDER",
              attributes: {
                "data-action": "wishlist-update-status",
                "data-wishlist-id": item.id,
                "data-wishlist-status": "ON_ORDER",
                "aria-pressed": String(item.status === "ON_ORDER"),
              },
              escapeHtml,
              label: t(locale, "storage.onOrder", "On order"),
            })}
            ${
              pendingReceipt
                ? `<div class="wishlist-receipt-form">
                    <p class="section-copy" id="${escapeHtml(pendingReceiptDescriptionId)}">${escapeHtml(pendingReceipt.requiresReview
                      ? t(locale, "errors.wishlistReceiptCheckHost", "Check the order on the Host before receiving any remaining rolls.")
                      : t(locale, "errors.wishlistReceiptPending", "The receipt is unconfirmed. Retry with the same quantity and purchase details."))}</p>
                    ${renderCompanionActionButton({
                      disabled: busy,
                      attributes: {
                        "data-action": pendingReceipt.requiresReview ? "wishlist-receipt-reviewed" : "wishlist-receipt-retry",
                        "data-wishlist-id": item.id,
                        "aria-describedby": pendingReceiptDescriptionId,
                      },
                      escapeHtml,
                      label: pendingReceipt.requiresReview
                        ? t(locale, "errors.wishlistReceiptReviewed", "I checked the order on the Host")
                        : t(locale, "storage.stockNow", "Stock now"),
                    })}
                  </div>`
                : item.status !== "RECEIVED"
                ? `<form class="wishlist-receipt-form" data-action="wishlist-stock-form" data-form-key="wishlist-stock:${escapeHtml(item.id)}">
                    <input name="wishlist-id" type="hidden" value="${escapeHtml(item.id)}" />
                    <div class="wishlist-receipt-primary">
                      <label class="wishlist-receipt-quantity">
                        <span class="sr-only">${escapeHtml(t(locale, "storage.quantity", "Qty"))}</span>
                        <input
                          class="weight-input"
                          name="received-quantity"
                          type="number"
                          required
                          min="1"
                          max="${Math.min(MAX_WISHLIST_RECEIPT_QUANTITY, Math.max(1, Number(item.quantity) || 1))}"
                          step="1"
                          value="1"
                          aria-label="${escapeHtml(t(locale, "storage.quantity", "Qty"))}"
                          ${busy ? "disabled" : ""}
                        />
                      </label>
                      ${item.quantity > 1 && item.quantity <= MAX_WISHLIST_RECEIPT_QUANTITY ? renderCompanionActionButton({
                        attributes: { "data-action": "wishlist-receive-all" },
                        disabled: busy,
                        escapeHtml,
                        variant: "ghost",
                        label: t(locale, "storage.allCatalog", "All"),
                      }) : ""}
                      ${renderCompanionActionButton({
                        disabled: busy,
                        swatch: true,
                        escapeHtml,
                        label: t(locale, "storage.stockNow", "Stock now"),
                        type: "submit",
                      })}
                    </div>
                    <details class="wishlist-receipt-details" data-collapsible="wishlist-receipt:${escapeHtml(item.id)}">
                      <summary>${escapeHtml(
                        t(
                          locale,
                          "purchaseReceipt.optionalSummary",
                          "Purchase details (optional)",
                        ),
                      )}</summary>
                      ${renderPurchaseReceiptMetadataFields({
                        locale,
                        escapeHtml,
                        busy,
                        context: "wishlist",
                      })}
                    </details>
                  </form>`
                : ""
            }
            ${renderCompanionActionButton({
              variant: "ghost",
              disabled: busy,
              attributes: {
                "data-action": "wishlist-delete",
                "data-wishlist-id": item.id,
              },
              escapeHtml,
              label: t(locale, "storage.remove", "Remove"),
            })}
          </div>
        `,
      });
    })
    .join("");

  return `
    <div class="stack add-spool-sheet">
${observedRegistration ? "" : `      <details class="surface-card add-spool-section detail-collapsible" data-collapsible="wishlist-queue">
        <summary class="detail-collapsible-summary">
          <span>${escapeHtml(t(locale, "storage.wishlistQueue", "Wishlist / order queue"))}</span>
          <span class="wishlist-count">${selection.wishlistSummary.all}</span>
        </summary>
        <div class="detail-collapsible-body">
          <span class="detail-history-summary">${escapeHtml(
            t(locale, "storage.wishlistQueueHelp", "Move items between wishlist, on-order, and received, or stock them directly now."),
          )}</span>
          <div class="pill-row add-spool-filter-row">
            ${[
              ["ALL", `${t(locale, "storage.allCatalog", "All")} ${selection.wishlistSummary.all}`],
              ["WISHLIST", `${t(locale, "storage.wishlist", "Wishlist")} ${selection.wishlistSummary.wishlist}`],
              ["ON_ORDER", `${t(locale, "storage.onOrder", "On order")} ${selection.wishlistSummary.onOrder}`],
              ["RECEIVED", `${t(locale, "storage.received", "Received")} ${selection.wishlistSummary.received}`],
            ]
              .map(
                ([filter, label]) =>
                  renderFilterChipButton({
                    active: selection.wishlistFilter === filter,
                    attributes: {
                      "data-action": "set-wishlist-filter",
                      "data-wishlist-filter": filter,
                      "aria-pressed": String(selection.wishlistFilter === filter),
                    },
                    className: "add-spool-filter-button",
                    escapeHtml,
                    label,
                  }),
              )
              .join("")}
          </div>

          <div class="dense-list add-spool-wishlist-list">
            ${
              selection.visibleWishlistItems.length > 0
                ? wishlistRows
                : renderCompanionStateCard({
                    escapeHtml,
                    message: selection.wishlistSummary.all > 0
                      ? t(locale, "storage.noWishlistMatch", "No wishlist items match this filter.")
                      : t(locale, "storage.noWishlistItems", "No wishlist items yet."),
                  })
            }
          </div>
        </div>
      </details>`}
      <section class="surface-card add-spool-section">
        <div class="add-spool-source-head">
          ${observedRegistration ? escapeHtml(t(locale, "storage.vendorBambu", "Bambu")) : renderSegmentedControl({
            action: "set-filament-source",
            activeValue: selection.source,
            columns: 3,
            escapeHtml,
            items: [
              { value: "bambu", label: t(locale, "storage.vendorBambu", "Bambu") },
              { value: "esun", label: t(locale, "storage.vendorEsun", "eSUN") },
              { value: "manual", label: t(locale, "storage.vendorGeneric", "Generic") },
            ],
            valueAttribute: "data-filament-source",
          })}
        </div>

        ${
          selection.source === "manual"
            ? `
              <div class="borrowed-in-grid add-spool-grid">
                ${renderDetailField({
                  escapeHtml,
                  label: t(locale, "storage.vendor", "Vendor"),
                  body: `<input
                    class="text-input"
                    name="filament-manual-vendor"
                    type="text"
                    value="${escapeHtml(String(draft.manualVendor || ""))}"
                    placeholder="${escapeHtml(t(locale, "storage.vendorPlaceholder", "Bambu, eSUN, Generic..."))}"
                  />`,
                })}
                ${renderDetailField({
                  escapeHtml,
                  label: t(locale, "storage.material", "Material"),
                  body: `<input
                    class="text-input"
                    name="filament-material"
                    type="text"
                    value="${escapeHtml(String(draft.material || ""))}"
                    placeholder="${escapeHtml(t(locale, "storage.materialPlaceholder", "PLA, PETG, TPU..."))}"
                  />`,
                })}
                ${renderDetailField({
                  escapeHtml,
                  label: t(locale, "storage.filamentName", "Filament name"),
                  body: `<input
                    class="text-input"
                    name="filament-name"
                    type="text"
                    value="${escapeHtml(String(draft.filamentName || ""))}"
                    placeholder="${escapeHtml(t(locale, "storage.filamentNamePlaceholder", "Basic, Matte, Prototype..."))}"
                  />`,
                })}
                ${renderDetailField({
                  escapeHtml,
                  label: t(locale, "storage.color", "Color"),
                  body: `<input
                    class="text-input"
                    name="filament-color-name"
                    type="text"
                    value="${escapeHtml(String(draft.colorName || ""))}"
                    placeholder="${escapeHtml(t(locale, "storage.colorPlaceholder", "Blue, White, Carbon..."))}"
                  />`,
                })}
                ${renderDetailField({
                  escapeHtml,
                  label: t(locale, "storage.swatch", "Swatch"),
                  body: `<input
                    class="swatch-input"
                    name="filament-hex-color"
                    type="color"
                    value="${escapeHtml(toSwatchColor(selection.previewHex))}"
                  />`,
                })}
              </div>
            `
            : `
              <div class="stack add-spool-catalog-block">
                <div class="inventory-search-control">
                  <label class="search-field" for="companion-filament-catalog-search">
                    <span class="search-field-label visually-hidden">${escapeHtml(
                      selection.source === "bambu"
                        ? t(locale, "storage.catalogSearchBambu", "Search material, color, or filament code")
                        : t(locale, "storage.catalogSearch", "Search material, filament, color, or vendor"),
                    )}</span>
                    <input
                      id="companion-filament-catalog-search"
                      class="search-input"
                      name="filament-catalog-search"
                      type="search"
                      value="${escapeHtml(String(draft.catalogSearch || ""))}"
                      placeholder="${escapeHtml(
                        selection.source === "bambu"
                          ? t(locale, "storage.catalogSearchBambu", "Search material, color, or filament code")
                          : t(locale, "storage.catalogSearch", "Search material, filament, color, or vendor"),
                      )}"
                      autocomplete="off"
                    />
                  </label>
                  ${draft.catalogSearch ? `
                    <button type="button" data-action="clear-catalog-search"
                      aria-label="${escapeHtml(t(locale, "storage.clearSearch", "Clear search"))}">
                      ${companionIcon("close")}
                    </button>` : ""}
                </div>
                ${selection.bambuCodeLookup?.code && catalogSelectionMissing && selection.visibleCatalogMasters.length ? `
                  <div class="catalog-code-review" role="status">
                    <strong>${escapeHtml(selection.bambuCodeLookup.code)}</strong>
                    ${escapeHtml(selectionBadge)} (${selection.visibleCatalogMasters.length})
                  </div>` : ""}
                <div class="dense-list add-spool-catalog-list">
                  ${
                    selection.visibleCatalogMasters.length > 0
                      ? selection.visibleCatalogMasters
                          .map((master) => {
                            const selected = selection.selectedMaster?.id === master.id;
                            const badges = [
                              selected ? t(locale, "storage.selected", "Selected") : "",
                              master.is_discontinued
                                ? t(locale, "storage.discontinued", "Discontinued")
                                : "",
                            ].filter(Boolean);
                            return renderSwatchListRow({
                              action: "select-master",
                              active: selected,
                              attributes: { "data-master-id": master.id, "aria-pressed": String(selected) },
                              badges,
                              className: "add-spool-catalog-row",
                              meta: [master.hex_color, master.default_weight ? `${master.default_weight} g` : ""],
                              escapeHtml,
                              swatch: master.hex_color,
                              title: formatInventoryDisplayTitle(
                                master.material,
                                master.filament_name,
                                master.color_name,
                                locale,
                              ),
                            });
                          })
                          .join("")
                      : renderCompanionStateCard({
                          escapeHtml,
                          icon: "emptySearch",
                          message: t(locale, "storage.noCatalogMatches", "No catalog entries match this vendor filter."),
                        })
                  }
                </div>
              </div>
            `
        }
      </section>

      ${renderSwatchSelectionCard({
        showSpool: !catalogSelectionMissing,
        badges: [selectionBadge],
        body: `
        <form class="stack add-spool-action-form" data-action="add-spool-form">
          ${renderSelectionHiddenInputs(selection, escapeHtml)}
          <input type="hidden" name="filament-ownership-type" value="${escapeHtml(
            isBorrowedIn ? "BORROWED_IN" : "OWNED",
          )}" />

          <div class="stack add-spool-section-head">
            <div class="list-title">${escapeHtml(t(locale, "storage.addSpool", "Add spool"))}</div>
          </div>

          ${renderSegmentedControl({
            action: "set-filament-ownership",
            className: "add-spool-ownership-control",
            activeValue: isBorrowedIn ? "BORROWED_IN" : "OWNED",
            escapeHtml,
            items: [
              { value: "OWNED", label: t(locale, "storage.owned", "Owned") },
              { value: "BORROWED_IN", label: t(locale, "storage.borrowedInAction", "Borrowed-in") },
            ],
            valueAttribute: "data-ownership-type",
          })}

          ${
            isBorrowedIn
              ? `
                <div class="borrowed-in-grid add-spool-grid">
                  ${renderDetailField({
                    escapeHtml,
                    label: t(locale, "storage.borrowedFrom", "Borrowed from"),
                    body: `<input
                      class="text-input"
                      name="filament-owner-name"
                      type="text"
                      autocomplete="name"
                      value="${escapeHtml(String(draft.ownerName || ""))}"
                      placeholder="${escapeHtml(
                        t(locale, "storage.borrowedFromPlaceholder", "Owner or counterparty name"),
                      )}"
                    />`,
                  })}
                  ${renderDetailField({
                    escapeHtml,
                    label: t(locale, "storage.ownerContactOptional", "Owner contact (optional)"),
                    body: `<input
                      class="text-input"
                      name="filament-owner-contact"
                      type="text"
                      autocomplete="email"
                      value="${escapeHtml(String(draft.ownerContact || ""))}"
                      placeholder="${escapeHtml(
                        t(locale, "storage.ownerContactPlaceholder", "Phone, email, or handle"),
                      )}"
                    />`,
                  })}
                </div>
              `
              : ""
          }

          <div class="borrowed-in-grid add-spool-grid">
            ${renderDetailField({
              escapeHtml,
              label: t(locale, "storage.startingWeight", "Starting weight (grams)"),
              body: `<input
                class="weight-input"
                name="filament-initial-weight"
                type="number"
                min="0"
                step="1"
                value="${escapeHtml(String(draft.initialWeight || selection.selectedMaster?.default_weight || 1000))}"
              />`,
            })}
            ${renderDetailField({
              escapeHtml,
              label: t(locale, "storage.homeLocationOptional", "Home location (optional)"),
              body: `<input
                class="text-input"
                name="filament-location"
                type="text"
                value="${escapeHtml(String(draft.location || ""))}"
                placeholder="${escapeHtml(t(locale, "storage.homeLocationPlaceholder", "Shelf, bin, drawer, cart..."))}"
              />`,
            })}
            ${
              isBorrowedIn
                ? renderDetailField({
                    className: "borrowed-in-field-wide",
                    escapeHtml,
                    label: t(locale, "storage.noteOptional", "Note (optional)"),
                    body: `<textarea
                      class="detail-textarea borrowed-note-textarea"
                      name="filament-note"
                      rows="3"
                      placeholder="${escapeHtml(t(locale, "storage.notePlaceholder", "Return timing or other context"))}"
                    >${escapeHtml(String(draft.note || ""))}</textarea>`,
                  })
                : ""
            }
          </div>

          ${renderFormActionBlock({
            className: "utility-sheet-actions",
            escapeHtml,
            actions: renderCompanionActionButton({
              type: "submit",
              swatch: true,
              disabled: busy || catalogSelectionMissing,
              escapeHtml,
              label: observedRegistration
                ? [t(locale, "storage.addSpool", "Add spool"), t(locale, "printers.saveCandidateRfid", "Save RFID")].join(" · ")
                : isBorrowedIn
                  ? t(locale, "storage.registerBorrowedIn", "Register borrowed-in spool")
                  : t(locale, "storage.addSpoolToInventory", "Add spool to inventory"),
            }),
          })}
        </form>

${observedRegistration ? "" : `        <div class="add-spool-action-divider"></div>

        <form class="stack add-spool-action-form" data-action="wishlist-item-form">
          ${renderSelectionHiddenInputs(selection, escapeHtml)}

          <div class="stack add-spool-section-head">
            <div class="list-title">${escapeHtml(t(locale, "storage.addToWishlist", "Add to wishlist / order"))}</div>
          </div>

          <div class="borrowed-in-grid add-spool-grid">
            ${renderDetailField({
              escapeHtml,
              label: t(locale, "storage.quantity", "Qty"),
              body: `<input
                class="weight-input"
                name="wishlist-quantity"
                type="number"
                min="1"
                step="1"
                value="${escapeHtml(String(draft.wishlistQuantity || "1"))}"
              />`,
            })}
            ${renderDetailField({
              className: "borrowed-in-field-wide",
              escapeHtml,
              label: t(locale, "storage.noteOptional", "Note (optional)"),
              body: `<input
                class="text-input"
                name="wishlist-note"
                type="text"
                value="${escapeHtml(String(draft.wishlistNote || ""))}"
                placeholder="${escapeHtml(t(locale, "storage.notePlaceholder", "Return timing or other context"))}"
              />`,
            })}
          </div>

          ${renderFormActionBlock({
            className: "utility-sheet-actions",
            escapeHtml,
            actions: renderCompanionActionButton({
              variant: "secondary",
              type: "submit",
              swatch: true,
              disabled: busy || catalogSelectionMissing,
              escapeHtml,
              label: t(locale, "storage.addCurrentSelectionToWishlist", "Add current selection to wishlist"),
            }),
          })}
        </form>`}
        `,
        className: "add-spool-section add-spool-selection-card",
        escapeHtml,
        meta: previewMeta,
        swatch: selection.previewHex,
        title: previewTitle,
      })}

    </div>
  `;
}

function renderSelectedSpoolHiddenBanner(
  selectedSpool,
  hasLoanHistory,
  escapeHtml,
  formatGrams,
  formatPlacementLabel,
  locale = "en",
) {
  const displayTitle = formatInventoryDisplayTitle(
    selectedSpool.master.material,
    selectedSpool.master.filament_name,
    selectedSpool.master.color_name,
    locale,
  );
  const locationId = selectedSpool.spool.location_id || "";
  const homeLocationId = selectedSpool.spool.home_location_id || "";
  const locationLabel = selectedSpool.location_name || locationId;
  const homeLocationLabel = selectedSpool.home_location_name || homeLocationId;
  const summaryItems = [
    formatRollReference(selectedSpool.spool, locale),
    formatGrams(selectedSpool.spool.remaining_g),
    locationLabel ? formatPlacementLabel(locationLabel, locale) : "",
    homeLocationId &&
    homeLocationId !== locationId
      ? `${t(locale, "storage.homeLocationShort", "Home")}: ${formatPlacementLabel(homeLocationLabel, locale)}`
      : "",
  ].filter(Boolean);
  return renderSelectionBanner({
    actions: `
      ${
        hasLoanHistory
          ? renderCompanionActionButton({
              variant: "ghost",
              attributes: { "data-action": "set-root-flow", "data-root-flow": "loans" },
              escapeHtml,
              label: t(locale, "loans.title", "Loans"),
            })
          : ""
      }
      ${renderCompanionActionButton({
        variant: "ghost",
        attributes: { "data-action": "open-current-detail" },
        escapeHtml,
        label: t(locale, "detail.openDetail", "Detail"),
      })}
    `,
    className: "storage-hidden-banner",
    escapeHtml,
    message: t(locale, "storage.hiddenSelectedBody", "{title} stays selected for detail, slots, and loans.", {
      title: displayTitle,
    }),
    summary: summaryItems,
    swatch: selectedSpool.master.hex_color || "",
    title: t(locale, "storage.hiddenSelectedTitle", "Selected spool hidden"),
  });
}

function renderSpoolRows(options) {
  const {
    state,
    spools,
    escapeHtml,
    formatGrams,
    formatPlacementLabel,
    ownershipLabel,
  } = options;
  const locale = state.locale || "en";

  if (spools.length <= 0) {
    const searching = Boolean(state.search.trim());
    const filtering = normalizeInventoryFilter(state.inventoryFilter) !== "ALL";
    return renderCompanionStateCard({
      escapeHtml,
      icon: searching || filtering ? "emptySearch" : "storage",
      message: filtering
        ? t(locale, "storage.noFilterMatch", "No spools match current filters.")
        : searching
        ? t(locale, "storage.noMatch", "No local spools matched the current search.")
        : t(locale, "nav.spoolCount", "{count, plural, one {# spool} other {# spools}}", { count: 0 }),
    });
  }

  const renderLimit = Math.max(150, Number(state.inventoryRenderLimit) || 150);
  const renderedSpools = spools.slice(0, renderLimit);
  const selected = state.selectedSpoolId
    ? spools.find((row) => row.spool.id === state.selectedSpoolId)
    : null;
  if (selected && !renderedSpools.some((row) => row.spool.id === selected.spool.id)) {
    renderedSpools.push(selected);
  }

  const rowsMarkup = renderedSpools
    .map((row) => {
      const active = row.spool.id === state.selectedSpoolId;
      const swatch = row.master.hex_color || "#ced8e3";
      const displayTitle = formatInventoryDisplayTitle(
        row.master.material,
        row.master.filament_name,
        row.master.color_name,
        locale,
      );
      const subtitleBits = [
        row.master.vendor || t(locale, "loans.unknownVendor", "Unknown vendor"),
        formatRollReference(row.spool, locale),
      ]
        .filter(Boolean)
        .join(" · ");
      const metaBits = [
        row.spool.location_id
          ? formatPlacementLabel(row.location_name || row.spool.location_id, locale)
          : "",
        row.spool.home_location_id && row.spool.home_location_id !== row.spool.location_id
          ? `${t(locale, "storage.homeLocationShort", "Home")}: ${formatPlacementLabel(row.home_location_name || row.spool.home_location_id, locale)}`
          : "",
        row.spool.owner_name
          ? t(locale, "loans.borrowedFrom", "Borrowed from {name}", { name: row.spool.owner_name })
          : "",
      ].filter(Boolean);
      const rowBadges = [];
      const rowStatus = parseSpoolStatus(row.spool.status) || normalizeDomainToken(row.spool.status);
      if (rowStatus && rowStatus !== "IN_STOCK") {
        rowBadges.push(formatStatusLabel(rowStatus, locale));
      }
      if (isBorrowedInOwnership(row.spool.ownership_type)) {
        rowBadges.push(ownershipLabel(row.spool));
      }
      return renderSwatchListRow({
        action: "select-spool",
        showSpool: true,
        active,
        attributes: { "data-spool-id": row.spool.id },
        badges: rowBadges,
        escapeHtml,
        meta: metaBits,
        subtitle: subtitleBits,
        swatch,
        title: displayTitle,
        weight: formatGrams(row.spool.remaining_g),
        weightRow: row,
      });
    })
    .join("");
  if (renderedSpools.length >= spools.length) {
    return rowsMarkup;
  }
  const nextVisible = Math.min(spools.length, renderLimit + 150);
  return `${rowsMarkup}${renderCompanionActionButton({
    variant: "ghost",
    attributes: { "data-action": "show-more-inventory" },
    className: "companion-load-more",
    escapeHtml,
    label: `+${nextVisible - renderLimit} · ${nextVisible}/${spools.length}`,
  })}`;
}

function renderInventoryFilters(state, locale, escapeHtml) {
  const selected = normalizeInventoryFilter(state.inventoryFilter);
  const counts = inventoryFilterCounts(state);
  const choices = [
    ["ALL", t(locale, "loans.allFilter", "All {count}", { count: counts.ALL })],
    ["LOW", `${t(locale, "storage.filterLow", "Low stock")} ${counts.LOW}`],
    ["LOANED", `${t(locale, "format.loanedOut", "Loaned out")} ${counts.LOANED}`],
    ["ASSIGNED", `${t(locale, "format.assigned", "Assigned")} ${counts.ASSIGNED}`],
  ].filter(([name]) => name === "ALL" || name === selected || counts[name] > 0);
  if (choices.length < 2) return "";
  return `
        <select class="text-input inventory-filter" name="inventory-filter" aria-label="${escapeHtml(t(locale, "storage.filterAria", "Filters"))}">
          ${choices.map(([name, label]) =>
            `<option value="${name}"${name === selected ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        </select>`;
}

export function renderStorageShell(options) {
  const {
    state,
    spools,
    selectedSpool,
    escapeHtml,
    formatGrams,
    formatPlacementLabel,
    ownershipLabel,
  } = options;
  const locale = state.locale || "en";

  const selectedSpoolVisible = selectedSpool
    ? spools.some((row) => row.spool.id === selectedSpool.spool.id)
    : false;
  const hasLoanHistory = Boolean(
    selectedSpool &&
      state.loanHistory.some((row) => row.loan.spool_id === selectedSpool.spool.id),
  );

  return `
    <section class="workflow-shell storage-shell">
      <div class="storage-controls">
        <div class="workflow-header">
          <div class="workflow-header-copy">
            <h1${state.layoutMode === "phone" ? "" : ' class="sr-only"'}>${escapeHtml(t(locale, "storage.title", "Inventory"))}</h1>
            <div class="workflow-header-summary" role="status">
              ${escapeHtml(state.search.trim()
                ? t(locale, "nav.spoolCount", "{count, plural, one {# spool} other {# spools}}", { count: spools.length })
                : t(locale, "nav.visibleCount", "{count} visible", { count: spools.length }))}
            </div>
          </div>
        </div>
        <div class="inventory-search-control">
          <label class="search-field toolbar-search" for="companion-inventory-search">
            ${companionIcon("search")}
            <span class="search-field-label visually-hidden">${escapeHtml(t(locale, "storage.searchPlaceholder", "Search filament, color, owner, or placement"))}</span>
            <input
              id="companion-inventory-search"
              class="search-input"
              name="inventory-search"
              type="search"
              value="${escapeHtml(state.search)}"
              placeholder="${escapeHtml(t(locale, "storage.searchShortPlaceholder", "Search inventory"))}"
              autocomplete="off"
            />
          </label>
          ${state.search ? `
            <button type="button" data-action="clear-inventory-search"
              aria-label="${escapeHtml(t(locale, "storage.clearSearch", "Clear search"))}">
              ${companionIcon("close")}
            </button>` : ""}
        </div>
        ${renderInventoryFilters(state, locale, escapeHtml)}
        <div class="toolbar-actions">
          ${renderCompanionActionButton({
            disabled: state.busy,
            attributes: { "data-action": "toggle-add-spool-form" },
            escapeHtml,
            label: t(locale, "storage.addSpool", "Add spool"),
          })}
        </div>
      </div>

      ${
        selectedSpool && (state.search.trim() || normalizeInventoryFilter(state.inventoryFilter) !== "ALL") && !selectedSpoolVisible
          ? renderSelectedSpoolHiddenBanner(
              selectedSpool,
              hasLoanHistory,
              escapeHtml,
              formatGrams,
              formatPlacementLabel,
              locale,
            )
          : ""
      }

      <div class="workflow-body">
        <div class="dense-list companion-inventory-grid">
          ${renderSpoolRows({
            state,
            spools,
            selectedSpool,
            escapeHtml,
            formatGrams,
            formatPlacementLabel,
            ownershipLabel,
          })}
        </div>
      </div>
    </section>
  `;
}
