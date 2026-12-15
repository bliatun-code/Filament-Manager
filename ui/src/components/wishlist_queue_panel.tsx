import { ContentState, FeedbackContent } from "./feedback_content";
import { useReducer, useRef, useState } from "react";
import { CircleCheck, Heart, Package, Search, Truck } from "lucide-react";
import { FilamentSpoolVisual } from "./filament_spool_visual";
import { VendorBadge } from "./vendor_badge";
import { SegmentedChoiceRow } from "./segmented_choice_row";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { PageHeaderButton } from "./page_header_button";
import { useI18n } from "../lib/i18n";
import { formatInventoryDisplayTitle } from "../lib/inventory_list_model";
import { inventorySwatchInsetStyle } from "../lib/inventory_swatch_style";
import type { ResolvedTheme } from "../lib/theme_mode";
import type { MasterCatalogRow, ReceiveWishlistItemInput, WishlistItemRow } from "../lib/tauri_client";
import { formInputChromeClassName } from "./form_control_class";
import {
  buildPurchaseReceiptMetadataDraft,
  parsePurchaseReceiptMetadataDraft,
  purchaseReceiptMetadataHasValues,
  type PurchaseReceiptMetadata,
} from "../lib/purchase_receipt_metadata";
import {
  emptyWishlistReceiptDraft,
  wishlistReceiptDraftReducer,
} from "../lib/wishlist_receipt_draft";
import { WishlistReceiptModal } from "./wishlist_receipt_modal";
import {
  canStockWishlistItem,
  normalizeWishlistReceiptQuantity,
  maxWishlistReceiptQuantity,
  normalizeWishlistStatus,
  type WishlistQueueSummary,
  type WishlistStatus,
  type WishlistStatusFilter,
} from "../lib/wishlist_data_source";

export type WishlistQueuePanelProps = {
  addPurchaseDisabled: boolean;
  authorityKey: string;
  busy: boolean;
  catalogMasterById: Map<string, MasterCatalogRow>;
  confirmWishlistRemoveId: string | null;
  defaultPurchaseCurrency?: string;
  getPendingWishlistReceipt?: (itemId: string) => {
    input: ReceiveWishlistItemInput;
    requestId: string;
    needsHostCheck: boolean;
  } | null;
  items: WishlistItemRow[];
  loading: boolean;
  resultsAvailable?: boolean;
  onCancelDeleteItem: () => void;
  onAddPurchase: () => void;
  showAddAction?: boolean;
  onDeleteItem: (itemId: string) => void;
  onFilterChange: (filter: WishlistStatusFilter) => void;
  onQueryChange: (query: string) => void;
  onReconcileReceipt?: (itemId: string, requestId: string) => Promise<boolean>;
  onRequestDeleteItem: (itemId: string) => void;
  onStatusChange: (itemId: string, status: WishlistStatus) => void;
  onStockItem: (
    item: WishlistItemRow,
    quantity: number,
    purchaseMetadata?: PurchaseReceiptMetadata,
    homeLocation?: string,
  ) => Promise<boolean>;
  resolvedTheme: ResolvedTheme;
  query: string;
  page?: { offset: number; matched: number; size: number; select: (offset: number) => void };
  summary: WishlistQueueSummary;
  tauriAvailable: boolean;
  visibleItems: WishlistItemRow[];
  value: WishlistStatusFilter;
};

function wishlistItemHex(
  item: WishlistItemRow,
  catalogMasterById: Map<string, MasterCatalogRow>,
): string | null {
  return item.master_id ? catalogMasterById.get(item.master_id)?.hex_color ?? null : null;
}

type WishlistQueueActionTone = "stock" | "remove" | "danger";

function wishlistQueueActionButtonClassName(tone: WishlistQueueActionTone): string {
  const base =
    "inline-flex items-center justify-center rounded-xl border px-3 py-2 text-[11px] font-semibold outline-none transition focus-visible:border-sky-300 focus-visible:ring-2 focus-visible:ring-sky-100 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:border-sky-400/60 dark:focus-visible:ring-sky-500/20";

  if (tone === "stock") {
    return `${base} border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-400/40 dark:bg-emerald-500/15 dark:text-emerald-200 dark:hover:bg-emerald-500/20`;
  }
  if (tone === "danger") {
    return `${base} border-rose-500 bg-rose-600 text-white shadow-sm shadow-rose-300/25 hover:bg-rose-700 dark:border-rose-400/70 dark:bg-rose-500/25 dark:text-rose-100 dark:shadow-none dark:hover:bg-rose-500/35`;
  }

  return `${base} border-slate-300 bg-white/80 text-slate-700 hover:bg-white dark:border-slate-600 dark:bg-slate-950/70 dark:text-slate-200 dark:hover:bg-slate-900/80`;
}

export function WishlistQueuePanel({
  addPurchaseDisabled,
  busy,
  catalogMasterById,
  confirmWishlistRemoveId,
  defaultPurchaseCurrency = "",
  getPendingWishlistReceipt,
  items,
  loading,
  resultsAvailable = true,
  onCancelDeleteItem: cancelRemoval,
  onAddPurchase,
  showAddAction = true,
  onDeleteItem,
  onFilterChange,
  onQueryChange,
  onReconcileReceipt,
  onRequestDeleteItem,
  onStatusChange,
  onStockItem,
  query,
  page,
  resolvedTheme,
  summary,
  tauriAvailable,
  value,
  visibleItems,
}: WishlistQueuePanelProps) {
  const { t } = useI18n();
  const searchInput = useRef<HTMLInputElement>(null);
  const restoreRemovalFocus = useRef<string | null>(null);
  const onCancelDeleteItem = () => {
    restoreRemovalFocus.current = confirmWishlistRemoveId;
    cancelRemoval();
  };
  const [receiptQuantities, setReceiptQuantities] = useState<Record<string, string>>({});
  const [receiptDraft, updateReceiptDraft] = useReducer(
    wishlistReceiptDraftReducer,
    undefined,
    emptyWishlistReceiptDraft,
  );
  const [receiptSubmitting, setReceiptSubmitting] = useState(false);
  const receiptOperation = useRef({ inFlight: false, completed: false });
  const receiptItem = items.find((item) => item.id === receiptDraft.itemId) ?? null;
  const pendingReceipt = receiptItem ? getPendingWishlistReceipt?.(receiptItem.id) : null;
  const receiptQuantityRaw = receiptItem
    ? pendingReceipt?.input.quantity.toString() ?? receiptQuantities[receiptItem.id] ?? "1"
    : "1";
  const receiptQuantity = receiptItem
    ? pendingReceipt?.input.quantity ?? normalizeWishlistReceiptQuantity(receiptQuantityRaw, receiptItem.quantity)
    : 1;
  const validQuantity = Boolean(pendingReceipt) || (
    /^\d+$/.test(receiptQuantityRaw) &&
    Number(receiptQuantityRaw) === receiptQuantity &&
    receiptQuantity <= (receiptItem?.quantity ?? 0)
  );
  const showResults = resultsAvailable && !loading;
  const resultCount = t(
    "wishlist.resultCount",
    "{count, plural, one {# item} other {# items}}",
    { count: page?.matched ?? visibleItems.length },
  );

  const openReceipt = (item: WishlistItemRow) => {
    if (busy || receiptOperation.current.inFlight) return;
    receiptOperation.current.completed = false;
    updateReceiptDraft({ type: "open", itemId: item.id });
    const pending = getPendingWishlistReceipt?.(item.id)?.input;
    if (pending) {
      updateReceiptDraft({ type: "homeLocation", value: pending.home_location ?? "" });
      updateReceiptDraft({ type: "metadata", value: buildPurchaseReceiptMetadataDraft(pending.purchase_metadata) });
    }
  };

  const closeReceipt = () => {
    if (busy || receiptOperation.current.inFlight) {
      return;
    }
    updateReceiptDraft({ type: "close" });
  };

  const confirmReceipt = async () => {
    if (!receiptItem || !validQuantity || busy || receiptOperation.current.inFlight || receiptOperation.current.completed) {
      return;
    }
    const parsed = parsePurchaseReceiptMetadataDraft(receiptDraft.metadata);
    if (!parsed.ok) {
      updateReceiptDraft({ type: "errors", value: parsed.errors });
      return;
    }
    updateReceiptDraft({ type: "errors", value: {} });
    receiptOperation.current.inFlight = true;
    setReceiptSubmitting(true);
    try {
      const succeeded = await onStockItem(
        receiptItem,
        receiptQuantity,
        pendingReceipt ? pendingReceipt.input.purchase_metadata
          : purchaseReceiptMetadataHasValues(parsed.value) ? parsed.value : undefined,
        pendingReceipt ? pendingReceipt.input.home_location ?? undefined
          : receiptDraft.homeLocation.trim() || undefined,
      );
      if (succeeded) {
        receiptOperation.current.completed = true;
        setReceiptQuantities((current) => ({
          ...current,
          [receiptItem.id]: "1",
        }));
        updateReceiptDraft({ type: "close" });
      }
    } finally {
      receiptOperation.current.inFlight = false;
      setReceiptSubmitting(false);
    }
  };

  const reconcileReceipt = async () => {
    if (!receiptItem || !pendingReceipt?.needsHostCheck || !onReconcileReceipt ||
        busy || receiptOperation.current.inFlight) return;
    receiptOperation.current.inFlight = true;
    setReceiptSubmitting(true);
    try {
      if (await onReconcileReceipt(receiptItem.id, pendingReceipt.requestId)) {
        receiptOperation.current.completed = true;
        setReceiptQuantities((current) => ({ ...current, [receiptItem.id]: "1" }));
        updateReceiptDraft({ type: "close" });
      }
    } finally {
      receiptOperation.current.inFlight = false;
      setReceiptSubmitting(false);
    }
  };

  return (
    <div className="purchase-queue space-y-4">
      <div className="surface-card">
        {showAddAction ? <div className="mb-3 flex flex-col items-start justify-between gap-3 sm:flex-row">
          <PageHeaderButton
            className="w-full shrink-0 sm:w-auto"
            onClick={onAddPurchase}
            responsive={false}
            variant="primary"
            disabled={addPurchaseDisabled}
          >
            {t("inventory.addToWishlist", "Add to wishlist / order")}
          </PageHeaderButton>
        </div> : null}
        <div className="flex flex-wrap items-end justify-between gap-3">
        <SegmentedChoiceRow
          className="min-w-0"
          groupAriaLabel={t("wishlist.statusFilter", "Wishlist status filter")}
          value={value}
          onChange={onFilterChange}
          options={[
            {
              value: "ALL",
              label: t("common.all", "All"),
              count: showResults ? summary.all : undefined,
            },
            {
              value: "WISHLIST",
              label: t("wishlist.statusWishlist", "Wishlist"),
              count: showResults ? summary.wishlist : undefined,
            },
            {
              value: "ON_ORDER",
              label: t("wishlist.statusOnOrder", "On order"),
              count: showResults ? summary.onOrder : undefined,
            },
            {
              value: "RECEIVED",
              label: t("wishlist.statusReceived", "Received"),
              count: showResults ? summary.received : undefined,
            },
          ]}
        />
        <div className="purchase-search">
          <label className="relative block min-w-0">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">
              {t("wishlist.searchQueueLabel", "Search purchase queue")}
            </span>
            <input
              ref={searchInput}
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={t(
                "wishlist.searchQueuePlaceholder",
                "Search by name, color or vendor",
              )}
              className={`w-full ${formInputChromeClassName}`}
            />
          </label>
          {showResults ? (
            <span className="count-pill tabular-nums" aria-live="polite">{resultCount}</span>
          ) : null}
        </div>
        </div>
      </div>

      {loading ? (
        <ContentState kind="loading">{t("wishlist.loading", "Loading wishlist...")}</ContentState>
      ) : null}
      {showResults && summary.all === 0 ? (
        <ContentState kind="empty">{t("wishlist.empty", "No wishlist items yet.")}</ContentState>
      ) : null}
      {showResults && summary.all > 0 && visibleItems.length === 0 ? (
        <ContentState kind="filtered" action={
          <PageHeaderButton
            responsive={false}
            variant="soft"
            onClick={() => {
              if (query) onQueryChange("");
              if (value !== "ALL") onFilterChange("ALL");
              searchInput.current?.focus();
            }}
          >
            {t("inventory.resetFilters", "Reset filters")}
          </PageHeaderButton>
        }>
          {query.trim()
            ? t("wishlist.noSearchResults", "No wishlist items match this search.")
            : t("wishlist.noneFiltered", "No items match the selected status filter.")}
        </ContentState>
      ) : null}

      <div className="space-y-2">
        {visibleItems.map((item) => {
          const itemHex = wishlistItemHex(item, catalogMasterById);
          const itemStatus = normalizeWishlistStatus(item.status);
          const pending = getPendingWishlistReceipt?.(item.id);
          const canStockItem = canStockWishlistItem(item.status) || Boolean(pending);
          const StatusIcon = itemStatus === "RECEIVED" ? CircleCheck : itemStatus === "ON_ORDER" ? Truck : Heart;
          const itemTitle = formatInventoryDisplayTitle(
            item.material,
            item.filament_name,
            item.color_name,
          );
          const confirmingRemove = confirmWishlistRemoveId === item.id;
          const receiptQuantityRaw = pending?.input.quantity.toString() ?? receiptQuantities[item.id] ?? "1";
          return (
            <div
              key={item.id}
              className="purchase-line"
              data-status={itemStatus}
            >
              <div className="purchase-product">
                <div className="purchase-preview" style={itemHex ? inventorySwatchInsetStyle(itemHex, resolvedTheme) : undefined}>
                  {itemHex ? (
                    <>
                      <FilamentSpoolVisual className="h-full w-full" color={itemHex} />
                      <InventorySwatchChip className="purchase-swatch" swatchColor={itemHex} tone="soft" />
                    </>
                  ) : <Package size={26} aria-hidden="true" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="purchase-title">
                    {itemTitle}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <VendorBadge vendor={item.vendor} compact />
                    <span className="purchase-count">
                      <StatusIcon size={14} aria-hidden="true" />
                      {itemStatus === "RECEIVED" ? t("wishlist.statusReceived", "Received")
                        : itemStatus === "ON_ORDER" ? t("wishlist.statusOnOrder", "On order")
                        : t("wishlist.statusWishlist", "Wishlist")}
                      {itemStatus !== "RECEIVED" && <strong>× {item.quantity}</strong>}
                    </span>
                  </div>
                  {item.note ? (
                    <div className="purchase-note">
                      {item.note}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="purchase-controls">
                <div className="min-w-0">
                <div className="purchase-status-label">
                  {t("inventory.status", "Status")}
                </div>
                <SegmentedChoiceRow<WishlistStatus>
                  className="mt-1"
                  groupAriaLabel={t("wishlist.itemStatusGroup", "Status for {name}", {
                    name: itemTitle,
                  })}
                  value={itemStatus}
                  onChange={(nextStatus) => {
                    if (nextStatus !== itemStatus) onStatusChange(item.id, nextStatus);
                  }}
                  optionSizeClassName="px-3 py-1.5 text-[11px]"
                  isOptionDisabled={(option) =>
                    !tauriAvailable ||
                    busy ||
                    (option.value === "RECEIVED" && item.quantity > 0)
                  }
                  options={[
                    {
                      value: "WISHLIST",
                      label: t("wishlist.statusWishlist", "Wishlist"),
                    },
                    {
                      value: "ON_ORDER",
                      label: t("wishlist.statusOnOrder", "On order"),
                    },
                    {
                      value: "RECEIVED",
                      label: t("wishlist.statusReceived", "Received"),
                    },
                  ]}
                />
                </div>
                {confirmingRemove ? (
                  <div
                    className="w-full rounded-xl border border-rose-300 bg-rose-50/95 p-3 text-rose-950 dark:border-rose-400/45 dark:bg-rose-500/15 dark:text-rose-100"
                    role="alert"
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && !busy) {
                        event.preventDefault();
                        event.stopPropagation();
                        onCancelDeleteItem();
                      }
                    }}
                  >
                    <FeedbackContent tone="danger" compact>
                      <div className="font-semibold">
                        {t(
                          "wishlist.confirmRemoveTitle",
                          "Remove {name} from the purchase queue?",
                          { name: itemTitle },
                        )}
                      </div>
                      <div className="mt-1 text-[11px] leading-5 text-rose-800 dark:text-rose-200">
                        {t(
                          "wishlist.confirmRemoveHint",
                          "This removes the queue entry. Existing inventory rolls are not affected.",
                        )}
                      </div>
                    </FeedbackContent>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={wishlistQueueActionButtonClassName("danger")}
                        onClick={() => onDeleteItem(item.id)}
                        disabled={!tauriAvailable || busy}
                      >
                        {t("wishlist.confirmRemoveAction", "Confirm remove")}
                      </button>
                      <button
                        type="button"
                        className={wishlistQueueActionButtonClassName("remove")}
                        autoFocus
                        onClick={onCancelDeleteItem}
                        disabled={busy}
                      >
                        {t("common.cancel", "Cancel")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="purchase-actions">
                    {canStockItem ? (
                      <div className="purchase-receive">
                        <label className="block">
                          <span className="mb-1 block text-xs text-slate-600 dark:text-slate-300">{t("wishlist.qty", "Qty")}</span>
                          <input
                            type="number"
                            min={1}
                            max={pending?.input.quantity ?? maxWishlistReceiptQuantity(item.quantity)}
                            value={receiptQuantityRaw}
                            onChange={(event) =>
                              setReceiptQuantities((current) => ({
                                ...current,
                                [item.id]: event.target.value,
                              }))
                            }
                            className={`w-20 ${formInputChromeClassName}`}
                            aria-label={t("wishlist.qty", "Qty")}
                            disabled={!tauriAvailable || busy || Boolean(pending)}
                          />
                        </label>
                        <button
                          type="button"
                          className={wishlistQueueActionButtonClassName("stock")}
                          onClick={() => openReceipt(item)}
                          disabled={!tauriAvailable || busy}
                        >
                          {t("inventory.stockRollNow", "Stock roll now")}
                        </button>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className={wishlistQueueActionButtonClassName("remove")}
                      ref={(button) => {
                        if (button && restoreRemovalFocus.current === item.id) {
                          restoreRemovalFocus.current = null;
                          button.focus();
                        }
                      }}
                      onClick={() => onRequestDeleteItem(item.id)}
                      disabled={!tauriAvailable || busy}
                    >
                      {t("common.remove", "Remove")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {page && page.matched > page.size ? (
        <div className="flex items-center justify-end gap-3">
          <button type="button" className="btn-secondary" disabled={loading || page.offset === 0}
            onClick={() => page.select(Math.max(0, page.offset - page.size))}>{t("common.back", "Back")}</button>
          <span className="tabular-nums">{page.offset + 1}–{page.offset + visibleItems.length} / {page.matched}</span>
          <button type="button" className="btn-secondary" disabled={loading || page.offset + page.size >= page.matched}
            onClick={() => page.select(page.offset + page.size)}>{t("common.continue", "Continue")}</button>
        </div>
      ) : null}
      {receiptItem ? (
        <WishlistReceiptModal
          busy={busy || receiptSubmitting}
          defaultPurchaseCurrency={defaultPurchaseCurrency}
          errors={receiptDraft.errors}
          homeLocation={receiptDraft.homeLocation}
          itemTitle={formatInventoryDisplayTitle(
            receiptItem.material,
            receiptItem.filament_name,
            receiptItem.color_name,
          )}
          maxQuantity={pendingReceipt?.input.quantity ?? maxWishlistReceiptQuantity(receiptItem.quantity)}
          remainingQuantity={receiptItem.quantity}
          validQuantity={validQuantity}
          locked={Boolean(pendingReceipt)}
          retryDisabled={pendingReceipt?.needsHostCheck}
          pendingMessage={pendingReceipt && !busy && !receiptSubmitting ? (pendingReceipt.needsHostCheck
            ? t("errors.wishlistReceiptCheckHost", "Check the order on the Host before receiving any remaining rolls.")
            : t("errors.wishlistReceiptPending", "The receipt is unconfirmed. Retry with the same quantity and purchase details.")) : undefined}
          metadataDraft={receiptDraft.metadata}
          onCancel={closeReceipt}
          onConfirm={confirmReceipt}
          onHomeLocationChange={(value) => updateReceiptDraft({ type: "homeLocation", value })}
          onMetadataDraftChange={(value) => updateReceiptDraft({ type: "metadata", value })}
          onQuantityChange={(value) =>
            setReceiptQuantities((current) => ({
              ...current,
              [receiptItem.id]: value,
            }))
          }
          onReconcile={pendingReceipt?.needsHostCheck ? reconcileReceipt : undefined}
          quantity={receiptQuantity}
          quantityValue={receiptQuantityRaw}
        />
      ) : null}
    </div>
  );
}
