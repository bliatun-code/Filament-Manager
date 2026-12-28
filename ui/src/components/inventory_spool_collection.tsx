import { FeedbackIcon } from "./feedback_content";
import { MapPin, Printer, ArrowRightLeft, TriangleAlert, Ellipsis, ListFilter, Check, ChartLine } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PageHeaderButton } from "./page_header_button";
import { inlineStatusSignalClass } from "../lib/chip_styles";
import { formatPlacementLabel } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { isBorrowedInOwnership } from "../lib/inventory_domain";
import {
  formatInventoryDisplayTitle,
  formatInventoryOwnershipLabel,
  formatRollReference,
  inventoryOwnershipTone,
  isInventorySpoolLowStockCandidate,
  normalizeStatus,
  resolveInventoryCollectionEmptyState,
  spoolRemainingRatio,
  type InventorySpool,
  type SpoolGroup,
} from "../lib/inventory_list_model";
import { FilamentSpoolVisual } from "./filament_spool_visual";
import { formatDisplayInteger, formatDisplayPercent } from "../lib/number_display";
import type { ResolvedTheme } from "../lib/theme_mode";
import { formatGrams } from "../lib/weight_display";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import type { InventoryViewMode } from "./inventory_controls_panel";
import {
  buildInventoryCollectionWindow,
  initialInventoryCollectionLimit,
  nextInventoryCollectionLimit,
} from "../lib/inventory_collection_window";

type InventorySpoolCollectionProps = {
  cardFilters?: {
    vendorFilter: string;
    materialFilter: string;
    onVendorFilterChange: (value: string) => void;
    onMaterialFilterChange: (value: string) => void;
  };
  cardPage?: {
    totals: ReadonlyMap<string, { count: number; remaining: number }>;
    visible: number;
    hasMore: boolean;
    next: () => void;
    moreRolls: (id: string) => void;
  };
  addSpoolDisabled: boolean;
  bulkSelectionActive: boolean;
  bulkSelectionDisabled: boolean;
  filteredSpools: InventorySpool[];
  groupedSpools: SpoolGroup[];
  inventoryView: InventoryViewMode;
  loading: boolean;
  onAddSpool: () => void;
  onBulkSelectionChange: (spoolId: string, selected: boolean) => void;
  onResetFilters: () => void;
  onSelectRoll: (spoolId: string) => void;
  onShowActivity?: (spoolId: string) => void;
  recentlyAddedSpoolId: string | null;
  resolvedTheme: ResolvedTheme;
  selectedSpoolId: string | null;
  selectedBulkSpoolIds: ReadonlySet<string>;
  totalSpoolCount: number | null;
  slotLabelById?: ReadonlyMap<string, string>;
  /** Borrower name by roll id, for rolls on an active outbound loan. */
  loanedTo?: ReadonlyMap<string, string>;
};

function formatInventoryPlacement(
  t: ReturnType<typeof useI18n>["t"],
  value: string | null | undefined,
  slotLabelById?: ReadonlyMap<string, string>,
) {
  return formatPlacementLabel(t, value, slotLabelById);
}

function OwnershipChip({
  ownershipType,
  t,
}: {
  ownershipType: InventorySpool["ownershipType"];
  t: ReturnType<typeof useI18n>["t"];
}) {
  if (!isBorrowedInOwnership(ownershipType)) {
    return null;
  }
  return (
    <span className={inlineStatusSignalClass(inventoryOwnershipTone(ownershipType), "text-[10px]")}>
      {formatInventoryOwnershipLabel(t, ownershipType)}
    </span>
  );
}

function CardFilter({ value, label, active, onChange }: {
  value: string;
  label: string;
  active: string;
  onChange: (value: string) => void;
}) {
  if (!value.trim() || value === "ALL") return <span>{value}</span>;
  const pressed = active === value;
  const Icon = pressed ? Check : ListFilter;
  return (
    <button type="button" className="inventory-card-filter app-control-focus"
      aria-label={`${label} · ${value}`} aria-pressed={pressed}
      onClick={() => onChange(pressed ? "ALL" : value)}>
      <Icon size={13} aria-hidden="true" />{value}
    </button>
  );
}

function StockRollMenu({ group, count, moreRolls, onSelectRoll, onShowActivity, loanedTo, slotLabelById }: {
  loanedTo?: ReadonlyMap<string, string>;
  onShowActivity?: (spoolId: string) => void;
  slotLabelById?: ReadonlyMap<string, string>;
  group: SpoolGroup;
  count: number;
  moreRolls?: (id: string) => void;
  onSelectRoll: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const [limit, setLimit] = useState(0);
  const details = useRef<HTMLDetailsElement>(null);
  const focusIndex = useRef<number | null>(null);
  const visible = Math.min(limit, group.rolls.length);
  const expanded = limit > 0;
  useEffect(() => {
    const menu = details.current;
    if (!expanded || !menu) return;
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [expanded]);

  function closeMenu() {
    const menu = details.current;
    if (!menu) return;
    menu.open = false;
    menu.querySelector("summary")?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const index = focusIndex.current;
    if (index === null || index >= visible) return;
    focusIndex.current = null;
    if (details.current?.open && (details.current.contains(document.activeElement) || document.activeElement === document.body)) {
      details.current.querySelectorAll<HTMLButtonElement>(".inventory-menu-roll > button:first-child")[index]?.focus();
    }
  }, [visible]);

  return <details className="inventory-product-menu" ref={details} onKeyDown={event => {
    if (!event.currentTarget.open || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    if (!items.length) return;
    event.preventDefault();
    const current = items.findIndex(item => item === document.activeElement);
    const last = items.length - 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last
      : event.key === "ArrowDown" ? (current === last ? 0 : current + 1)
      : current <= 0 ? last : current - 1;
    items[next].focus();
  }} onToggle={event => {
    if (!event.currentTarget.open) focusIndex.current = null;
    setLimit(event.currentTarget.open ? 100 : 0);
  }}>
    <summary aria-label={`${t("common.actions", "Actions")} · ${formatInventoryDisplayTitle(group.material, group.filamentName, group.colorName)}`}><Ellipsis size={18} aria-hidden="true" /></summary>
    {limit > 0 && <div>
      {group.rolls.slice(0, visible).map(roll => <span className="inventory-menu-roll" key={roll.id}>
        <button type="button" onClick={() => {
          closeMenu();
          onSelectRoll(roll.id);
        }}>
          <span className="sr-only">{t("inventory.openCreatedRoll", "Open roll")} </span>
          <span className="inventory-menu-weight">
            {formatRollReference(roll)}
            <strong><LowStockIndicator roll={roll} /> {formatGrams(roll.remainingGrams, "dash", locale)}</strong>
          </span>
          <RollPlacement roll={roll} loanedTo={loanedTo} slotLabelById={slotLabelById} />
        </button>
        {onShowActivity && <button type="button" className="inventory-menu-chart"
          aria-label={`${t("inventory.detailUsageHistory", "Usage and history")} · ${formatRollReference(roll)}`}
          title={t("inventory.detailUsageHistory", "Usage and history")}
          onClick={() => { closeMenu(); onShowActivity(roll.id); }}>
          <ChartLine size={18} aria-hidden="true" />
        </button>}
      </span>)}
      {visible < count && <button type="button" onClick={() => {
        focusIndex.current = visible;
        setLimit(visible + 100);
        if (visible === group.rolls.length) moreRolls?.(group.rolls[0].id);
      }}>{t("inventory.showMoreHistory", "Show more")}</button>}
    </div>}
  </details>;
}

/** Where the roll is now. A loaned-out roll names the borrower before its place in stock. */
function RollPlacement({ roll, loanedTo, slotLabelById }: {
  roll: InventorySpool;
  loanedTo?: ReadonlyMap<string, string>;
  slotLabelById?: ReadonlyMap<string, string>;
}) {
  const { t } = useI18n();
  const status = normalizeStatus(roll.status);
  const loaned = status === "BORROWED" || Boolean(loanedTo?.has(roll.id));
  const borrower = loanedTo?.get(roll.id)?.trim();
  const placement = formatInventoryPlacement(t, roll.location, slotLabelById);
  const Icon = status === "ASSIGNED" ? Printer : MapPin;
  return (
    <span className="inventory-roll-placement" title={placement}>
      {loaned ? (
        <strong className="inventory-loaned-to">
          <ArrowRightLeft size={14} aria-hidden="true" />
          {borrower ? `${t("dashboard.loanedTo", "Loaned to")}: ${borrower}` : t("inventory.statusBorrowed", "Loaned out")}
        </strong>
      ) : null}
      {!loaned || roll.location?.trim() ? <span className="block"><Icon size={14} aria-hidden="true" />{placement}</span> : null}
      {isBorrowedInOwnership(roll.ownershipType) && roll.ownerName ? <span className="block">{t("inventory.borrowedFrom", "Borrowed from")}: {roll.ownerName}</span> : null}
      {status === "EMPTY" ? <span className="block">{t("inventory.statusEmpty", "Empty")}</span> : null}
      {status === "LOST" ? <span className="block">{t("inventory.statusLost", "Lost")}</span> : null}
    </span>
  );
}

function LowStockIndicator({ roll }: { roll: InventorySpool }) {
  const { t } = useI18n();
  if (!isInventorySpoolLowStockCandidate(roll)) return null;
  const label = t("inventory.lowStockFilter", "Low stock");
  return (
    <span className="inventory-low-indicator" title={label}>
      <TriangleAlert size={14} aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

function hasWeightRatio(spool: InventorySpool): spool is InventorySpool & { remainingGrams: number } {
  return spool.remainingGrams != null && Number.isFinite(spool.remainingGrams) && spool.remainingGrams >= 0 &&
    Number.isFinite(spool.initialWeightGrams) && spool.initialWeightGrams > 0;
}

function RemainingPercent({ spool }: { spool: InventorySpool }) {
  const { locale } = useI18n();
  if (!hasWeightRatio(spool)) return null;
  const percent = 100 * spool.remainingGrams / spool.initialWeightGrams;
  return <span className="inventory-roll-percent">
    {percent > 0 && percent < 1 ? `<${formatDisplayPercent(1, locale)}` : formatDisplayPercent(percent, locale)}
  </span>;
}

function RemainingMeter({
  className = "mt-2",
  spool,
}: {
  className?: string;
  spool: InventorySpool;
}) {
  const known = hasWeightRatio(spool);
  const rollFillRatio = known ? spoolRemainingRatio(spool) : 0;
  const lowStock = isInventorySpoolLowStockCandidate(spool);
  return (
    <div
      className={`${className} inventory-remaining-track${known ? "" : " is-unknown"}`} aria-hidden="true"
    >
      <div
        className={`inventory-remaining-fill ${lowStock ? "is-low" : ""}`}
        style={{
          width: `${rollFillRatio <= 0 ? 0 : Math.max(4, Math.round(rollFillRatio * 100))}%`,
        }}
      />
    </div>
  );
}

function InventoryBulkSpoolSelectionCheckbox({
  checked,
  disabled,
  label,
  onCheckedChange,
}: Readonly<{
  checked: boolean;
  disabled: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}>) {
  return (
    <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.currentTarget.checked)}
        className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500 dark:border-slate-600 dark:bg-slate-900"
      />
      <span className="sr-only">{label}</span>
    </label>
  );
}

function inventorySpoolRollButtonClassName(mode: "single" | "compact"): string {
  return `inventory-roll-row app-control-focus ${mode}`;
}
function inventorySpoolListButtonClassName(state: "default" | "recent" | "selected"): string {
  return `inventory-list-row app-control-focus is-${state}`;
}

export function InventorySpoolCollection({
  addSpoolDisabled,
  bulkSelectionActive,
  bulkSelectionDisabled,
  filteredSpools,
  groupedSpools,
  inventoryView,
  loading,
  onAddSpool,
  onBulkSelectionChange,
  onResetFilters,
  onSelectRoll,
  onShowActivity,
  recentlyAddedSpoolId,
  selectedSpoolId,
  selectedBulkSpoolIds,
  totalSpoolCount,
  cardPage,
  cardFilters,
  slotLabelById,
  loanedTo,
}: InventorySpoolCollectionProps) {
  const { locale, t } = useI18n();
  const collectionId = useId();
  const [visibleRollLimitsByGroup, setVisibleRollLimitsByGroup] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [renderLimit, setRenderLimit] = useState(() =>
    initialInventoryCollectionLimit(inventoryView),
  );
  useEffect(() => {
    setRenderLimit(initialInventoryCollectionLimit(inventoryView));
  }, [filteredSpools, groupedSpools, inventoryView]);
  const collectionWindow = useMemo(
    () =>
      buildInventoryCollectionWindow({
        filteredSpools,
        groupedSpools,
        inventoryView,
        limit: renderLimit,
      }),
    [filteredSpools, groupedSpools, inventoryView, renderLimit],
  );
  const emptyState = resolveInventoryCollectionEmptyState({
    loading,
    totalSpoolCount,
    visibleSpoolCount: filteredSpools.length,
  });

  const representedCount = cardPage && inventoryView === "LIST" ? filteredSpools.length : cardPage
    ? groupedSpools.reduce((total, group) => total + (cardPage.totals.get(group.rolls[0].id)?.count ?? 0), 0)
    : collectionWindow.representedSpoolCount;

  const updateGroupRollLimit = (groupKey: string, rollCount: number) => {
    setVisibleRollLimitsByGroup((current) => {
      const next = new Map(current);
      const currentLimit = next.get(groupKey) ?? 3;
      if (currentLimit >= rollCount) {
        next.delete(groupKey);
      } else {
        next.set(groupKey, Math.min(rollCount, currentLimit + 100));
      }
      return next;
    });
  };

  return (
    <div
      className={
        inventoryView === "CARDS"
          ? "inventory-product-grid"
          : "inventory-product-list"
      }
    >
      {inventoryView === "CARDS"
        ? (cardPage ? groupedSpools : collectionWindow.groupedSpools).map((group, groupIndex) => {
            const stats = cardPage?.totals.get(group.rolls[0]?.id);
            const rollCount = stats?.count ?? group.rolls.length;
            const hasRecentRoll = group.rolls.some(roll => roll.id === recentlyAddedSpoolId);
            const sortedRolls = [...group.rolls].sort((left, right) =>
              left.id === recentlyAddedSpoolId ? -1 : right.id === recentlyAddedSpoolId ? 1 : 0);
            const groupRollLimit = visibleRollLimitsByGroup.get(group.key) ?? 3;
            const visibleRolls = sortedRolls.slice(0, groupRollLimit);
            const groupExpanded = groupRollLimit > 3;
            const allGroupRollsVisible = visibleRolls.length >= rollCount;
            const hiddenRollCount = Math.max(0, rollCount - visibleRolls.length);
            const rollListId = `${collectionId}-group-${groupIndex}-rolls`;
            return <article key={group.key} className={`inventory-product-card ${hasRecentRoll ? "is-recent" : ""}`}>
              <div className="inventory-product-content">
                <header className="inventory-product-header">
                  <FilamentSpoolVisual color={group.hexColor} className="inventory-product-spool" />
                  <div className="min-w-0 flex-1">
                    <h2 title={formatInventoryDisplayTitle(group.material, group.filamentName, group.colorName)}>
                      <InventorySwatchChip className="inventory-product-swatch" swatchColor={group.hexColor} />
                      {formatInventoryDisplayTitle(group.material, group.filamentName, group.colorName)}
                    </h2>
                    <div className="inventory-product-meta">
                      {cardFilters ? <>
                        <CardFilter value={group.vendor} label={t("inventory.vendorGroup", "Vendor")}
                          active={cardFilters.vendorFilter} onChange={cardFilters.onVendorFilterChange} />
                        <CardFilter value={group.material} label={t("inventory.materialGroup", "Material")}
                          active={cardFilters.materialFilter} onChange={cardFilters.onMaterialFilterChange} />
                      </> : <><span>{group.vendor}</span><span aria-hidden="true">·</span><span>{group.material}</span></>}
                      <OwnershipChip ownershipType={group.ownershipType} t={t} />
                    </div>
                    {rollCount > 1 ? <div className="inventory-product-total">
                      {rollCount} {t("inventory.spoolResults", "spools")} · {formatGrams(stats?.remaining ?? group.totalRemaining, "dash", locale)}
                    </div> : null}
                  </div>
                  <StockRollMenu onShowActivity={onShowActivity} loanedTo={loanedTo} slotLabelById={slotLabelById} group={group} count={rollCount} moreRolls={cardPage?.moreRolls} onSelectRoll={onSelectRoll} />
                </header>
                <div id={rollListId} className="inventory-product-rolls">
                  {visibleRolls.map(roll => <div key={roll.id} className="inventory-roll-line">
                    {bulkSelectionActive ? <InventoryBulkSpoolSelectionCheckbox
                      checked={selectedBulkSpoolIds.has(roll.id)} disabled={bulkSelectionDisabled}
                      label={t("inventory.bulkSelectSpool", "Select {reference}", { reference: formatRollReference(roll) })}
                      onCheckedChange={selected => onBulkSelectionChange(roll.id, selected)} /> : null}
                    <button type="button" onClick={() => onSelectRoll(roll.id)}
                      className={`${rollCount === 1 ? inventorySpoolRollButtonClassName("single") : inventorySpoolRollButtonClassName("compact")} ${selectedSpoolId === roll.id ? "is-selected" : ""}`}>
                      <span className="inventory-roll-reference">{formatRollReference(roll)}</span>
                      <RollPlacement roll={roll} loanedTo={loanedTo} slotLabelById={slotLabelById} />
                      <LowStockIndicator roll={roll} />
                      <span className="inventory-roll-amount">
                        <RemainingPercent spool={roll} />
                        <span className="inventory-roll-weight">{formatGrams(roll.remainingGrams, "dash", locale)}</span>
                      </span>
                      <RemainingMeter className="inventory-roll-meter" spool={roll} />
                    </button>
                  </div>)}
                </div>
                {rollCount > 3 ? <button type="button" aria-expanded={groupExpanded}
                  aria-controls={rollListId} onClick={() => {
                    if (cardPage && group.rolls.length < rollCount && groupRollLimit >= group.rolls.length) {
                      cardPage.moreRolls(group.rolls[0].id);
                    }
                    updateGroupRollLimit(group.key, rollCount);
                  }}
                  className="inventory-more-rolls app-control-focus">
                  {allGroupRollsVisible ? t("inventory.showFewerRolls", "Show fewer rolls") :
                    `${t("inventory.showAllRolls", "Show all rolls")} (+${hiddenRollCount})`}
                </button> : null}
              </div>
            </article>;
          })
        : (cardPage ? filteredSpools : collectionWindow.filteredSpools).map(roll => {
            const listButtonState = selectedSpoolId === roll.id ? "selected" : roll.id === recentlyAddedSpoolId ? "recent" : "default";
            return <div key={roll.id} className="inventory-list-line">
              {bulkSelectionActive ? <InventoryBulkSpoolSelectionCheckbox
                checked={selectedBulkSpoolIds.has(roll.id)} disabled={bulkSelectionDisabled}
                label={t("inventory.bulkSelectSpool", "Select {reference}", {reference: formatRollReference(roll)})}
                onCheckedChange={selected => onBulkSelectionChange(roll.id, selected)} /> : null}
              <button type="button" onClick={() => onSelectRoll(roll.id)} className={inventorySpoolListButtonClassName(listButtonState)}>
                <InventorySwatchChip className="inventory-product-swatch" swatchColor={roll.hexColor} />
                <span className="inventory-list-name">
                  <strong>{formatInventoryDisplayTitle(roll.material, roll.filamentName, roll.colorName)}</strong>
                  <span className="inventory-product-meta">{roll.vendor} · {roll.material} <OwnershipChip ownershipType={roll.ownershipType} t={t} /></span>
                  <span className="inventory-list-reference">{formatRollReference(roll)}</span>
                </span>
                <RollPlacement roll={roll} loanedTo={loanedTo} slotLabelById={slotLabelById} />
                <span className="inventory-roll-reference">{formatRollReference(roll)}</span>
                <span className="inventory-roll-amount">
                  <span className="inventory-roll-weight"><LowStockIndicator roll={roll} />{formatGrams(roll.remainingGrams, "dash", locale)}</span>
                  <RemainingPercent spool={roll} />
                </span>
                <RemainingMeter className="inventory-roll-meter" spool={roll} />
              </button>
            </div>;
          })}

      {(cardPage ? cardPage.hasMore : collectionWindow.hasMore) ? (
        <div className={inventoryView === "CARDS" ? "col-span-full" : undefined}>
          <div className="surface-subtle flex flex-col items-center justify-center gap-2 border-dashed px-4 py-3 sm:flex-row sm:gap-3">
            <div className="text-xs font-medium text-slate-600 dark:text-slate-300" aria-live="polite">
              <span className="tabular-nums">
                {formatDisplayInteger(representedCount, locale)}
              </span>
              {" / "}
              <span className="tabular-nums">
                {formatDisplayInteger(cardPage?.visible ?? collectionWindow.totalSpoolCount, locale)}
              </span>{" "}
              {collectionWindow.totalSpoolCount === 1
                ? t("inventory.spoolResult", "spool")
                : t("inventory.spoolResults", "spools")}
            </div>
            <button
              type="button"
              onClick={() =>
                cardPage ? cardPage.next() : setRenderLimit((current) =>
                  nextInventoryCollectionLimit(inventoryView, current),
                )
              }
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 shadow-sm outline-none transition hover:border-slate-400 hover:bg-slate-50 focus-visible:border-sky-400 focus-visible:ring-2 focus-visible:ring-sky-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-slate-500 dark:hover:bg-slate-800 dark:focus-visible:border-sky-400/60 dark:focus-visible:ring-sky-500/20"
            >
              {t("inventory.showMoreHistory", "Show more")}
            </button>
          </div>
        </div>
      ) : null}

      {emptyState ? (
        <div
          aria-live="polite"
          className="surface-subtle col-span-full border-dashed px-5 py-7"
        >
          <div className="flex max-w-xl items-start gap-3">
            <FeedbackIcon kind={emptyState === "LOADING" ? "loading" : emptyState === "NO_RESULTS" ? "filtered" : "empty"} />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {emptyState === "LOADING"
                  ? t("inventory.loading", "Loading spools...")
                  : emptyState === "EMPTY_INVENTORY"
                    ? t("dashboard.onboardingInventoryTitle", "Add or import inventory")
                    : t("inventory.noMatch", "No spools match current filters.")}
              </div>
              {emptyState === "EMPTY_INVENTORY" ? (
                <div className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
                  {t(
                    "dashboard.onboardingInventoryBody",
                    "Start with one spool, or import an existing inventory or backup.",
                  )}
                </div>
              ) : null}
              {emptyState === "NO_RESULTS" ? (
                <div className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
                  {t(
                    "inventory.noMatchHint",
                    "Try adjusting search, status, material or ownership filters.",
                  )}
                </div>
              ) : null}
              {emptyState === "EMPTY_INVENTORY" ? (
                <PageHeaderButton
                  className="mt-4"
                  disabled={addSpoolDisabled}
                  onClick={onAddSpool}
                  responsive={false}
                  variant="primary"
                >
                  {t("inventory.addSpoolAction", "Add spool")}
                </PageHeaderButton>
              ) : null}
              {emptyState === "NO_RESULTS" ? (
                <PageHeaderButton
                  className="mt-4"
                  onClick={onResetFilters}
                  responsive={false}
                >
                  {t("inventory.resetFilters", "Reset filters")}
                </PageHeaderButton>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
