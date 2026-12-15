import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { formatMessage } from "../../../src-tauri/companion_browser/message_format.js";
import { I18nContext, type I18nContextValue } from "../lib/i18n";
import { emptyPurchaseReceiptMetadataDraft } from "../lib/purchase_receipt_metadata";
import { WishlistReceiptModal } from "./wishlist_receipt_modal";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const i18nValue: I18nContextValue = {
  locale: "en",
  setLocale: () => {},
  t: (_key, fallback = "", params = {}) => formatMessage(fallback, params, "en"),
};

function renderModal(
  overrides: Partial<React.ComponentProps<typeof WishlistReceiptModal>> = {},
): string {
  return renderToStaticMarkup(
    <I18nContext.Provider value={i18nValue}>
      <WishlistReceiptModal
        busy={false}
        errors={{}}
        homeLocation=""
        itemTitle="PLA · Basic · Black"
        maxQuantity={5}
        remainingQuantity={5}
        validQuantity
        metadataDraft={emptyPurchaseReceiptMetadataDraft()}
        onCancel={() => {}}
        onConfirm={() => {}}
        onHomeLocationChange={() => {}}
        onMetadataDraftChange={() => {}}
        onQuantityChange={() => {}}
        quantity={3}
        quantityValue="3"
        {...overrides}
      />
    </I18nContext.Provider>,
  );
}

test("receipt dialog confirms quantity and optional per-roll purchase metadata", () => {
  const html = renderModal();

  assert.match(html, /role="dialog"/);
  assert.match(html, />Receive purchase</);
  assert.match(html, /PLA · Basic · Black/);
  assert.match(html, /name="purchase_price"/);
  assert.match(html, /name="purchase_currency"/);
  assert.match(html, /name="purchase_date"/);
  assert.match(html, /name="batch_code"/);
  assert.match(html, /name="supplier_reference"/);
  assert.match(html, /saved to each of the 3 received rolls/);
  assert.match(html, />Receive 3 rolls<\/button>/);
  assert.match(html, />Home location \(optional\)</);
  const locationInput = html.match(/<input[^>]*name="home_location"[^>]*>/)?.[0] ?? "";
  assert.match(locationInput, /list="inventory-location-options"/);
  assert.match(locationInput, /value=""/);
  assert.doesNotMatch(locationInput, /required/);
});

test("receipt dialog retains the selected location alongside purchase metadata", () => {
  const html = renderModal({ homeLocation: "QA Dry box" });
  assert.match(html, /name="home_location"[^>]*value="QA Dry box"/);
});

test("receipt dialog disables every write control while submitting", () => {
  const html = renderModal({ busy: true });

  assert.match(html, /<fieldset[^>]*disabled=""/);
  assert.match(html, /<input[^>]*type="number"[^>]*disabled=""/);
  const locationInput = html.match(/<input[^>]*name="home_location"[^>]*>/)?.[0] ?? "";
  assert.match(locationInput, /disabled=""/);
  assert.equal((html.match(/<button[^>]*disabled=""/g) ?? []).length, 3);
});

test("an uncertain legacy receipt offers an acknowledgment while preventing a second write", () => {
  const html = renderModal({
    locked: true,
    retryDisabled: true,
    pendingMessage: "Check the order on the Host before receiving any remaining rolls.",
    onReconcile: () => {},
  });
  assert.match(html, /role="status"[^>]*>Check the order on the Host/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Receive 3 rolls<\/button>/);
  const acknowledgement = html.match(/<button[^>]*>I checked the order on the Host<\/button>/)?.[0] ?? "";
  assert.match(acknowledgement, /type="button"/);
  assert.doesNotMatch(acknowledgement, /disabled=""/);
});

test("a capped receipt previews the real balance and never offers a partial All action", () => {
  const html = renderModal({ remainingQuantity: 130, maxQuantity: 100 });
  assert.match(html, /127 \/ 130/);
  assert.doesNotMatch(html, />All<\/button>/);
  assert.doesNotMatch(renderModal({ locked: true }), /purchase-quantity-track|>All<\/button>/);
});
