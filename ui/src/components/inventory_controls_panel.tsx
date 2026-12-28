import { focusGroupButton } from "../lib/button_group_navigation";
import { ArrowUpDown, Plus, Tags, Palette, Download, TriangleAlert, LayoutGrid, List, Search, SlidersHorizontal, ListChecks, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { neutralChipClass } from "../lib/chip_styles";
import { useI18n } from "../lib/i18n";
import type {
  InventoryLocationFilter,
  OwnershipFilter,
  StatusFilter,
} from "../lib/inventory_list_model";
import type { InventoryViewMode } from "../lib/inventory_page_preferences";
import { materialTone } from "../lib/material_theme";
import { inventorySorts, isInventorySort, type InventorySort } from "../lib/inventory_sort";
import { ActionMenu } from "./action_menu";
import { PageHeaderButton } from "./page_header_button";

export type { InventoryViewMode };

const statuses: ReadonlyArray<StatusFilter> = [
  "ALL",
  "IN_STOCK",
  "ASSIGNED",
  "BORROWED",
  "EMPTY",
  "LOST",
];

const ownershipFilters: ReadonlyArray<OwnershipFilter> = [
  "ALL",
  "OWNED",
  "BORROWED_IN",
];

const advancedFilterLabelClassName =
  "text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400 min-[920px]:w-24";

function InventoryAdvancedFilterRow({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <div className="flex flex-col gap-2 min-[920px]:flex-row min-[920px]:items-center">
      <div className={advancedFilterLabelClassName}>{label}</div>
      <div role="group" aria-label={label} onKeyDown={focusGroupButton} className="app-filter-row flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

type InventoryHeaderActionsProps = {
  lowStockOnly: boolean;
  onAddSpool: () => void;
  onCreateLabelSheet: () => void;
  onExportPalettes: () => void;
  onColorMap?: () => void;
  onLowStockOnlyChange: (value: boolean) => void;
  onSearchChange: (value: string) => void;
  onStatusFilterChange: (value: StatusFilter) => void;
  primaryActionsDisabled: boolean;
  labelSheetDisabled: boolean;
  paletteExportDisabled: boolean;
  search: string;
  showStockFilters: boolean;
  statusFilter: StatusFilter;
};

type InventoryControlsPanelProps = {
  filters?: ReactNode;
  activeFilterCount: number;
  advancedFiltersOpen: boolean;
  bulkSelectionActive: boolean;
  bulkSelectionDisabled: boolean;
  inventorySort: InventorySort;
  inventoryView: InventoryViewMode;
  locationFilter: InventoryLocationFilter | null;
  materialFilter: string;
  materialOptions: string[];
  onAdvancedFiltersOpenChange: (value: boolean) => void;
  onBulkSelectionActiveChange: (value: boolean) => void;
  onInventorySortChange: (value: InventorySort) => void;
  onInventoryViewChange: (value: InventoryViewMode) => void;
  onLocationFilterClear: () => void;
  onMaterialFilterChange: (value: string) => void;
  onOwnershipFilterChange: (value: OwnershipFilter) => void;
  onResetFilters: () => void;
  onVendorFilterChange: (value: string) => void;
  ownershipFilter: OwnershipFilter;
  vendorFilter: string;
  vendorOptions: string[];
  visibleInventoryCount: number | null;
};

function statusLabel(status: StatusFilter, t: ReturnType<typeof useI18n>["t"]) {
  if (status === "ALL") {
    return t("common.all", "All");
  }
  if (status === "IN_STOCK") {
    return t("inventory.statusInStock", "In stock");
  }
  if (status === "ASSIGNED") {
    return t("inventory.statusAssigned", "Assigned");
  }
  if (status === "BORROWED") {
    return t("inventory.statusBorrowed", "Loaned out");
  }
  if (status === "EMPTY") {
    return t("inventory.statusEmpty", "Empty");
  }
  return t("inventory.statusLost", "Lost");
}

function sortLabel(sort: InventorySort, t: ReturnType<typeof useI18n>["t"]) {
  if (sort === "NAME") return t("inventory.sortName", "Name");
  if (sort === "RECENT") return t("inventory.sortRecent", "Last changed");
  if (sort === "LEAST") return t("inventory.sortLeast", "Least remaining");
  if (sort === "MOST") return t("inventory.sortMost", "Most remaining");
  return t("inventory.location", "Location");
}

function ownershipLabel(ownership: OwnershipFilter, t: ReturnType<typeof useI18n>["t"]) {
  if (ownership === "ALL") {
    return t("inventory.ownershipAll", "All");
  }
  if (ownership === "OWNED") {
    return t("inventory.ownedByUs", "Owned");
  }
  return t("inventory.borrowedIn", "Borrowed in");
}

export function InventoryHeaderActions({
  onAddSpool,
  onCreateLabelSheet,
  onExportPalettes,
  onColorMap,
  primaryActionsDisabled,
  labelSheetDisabled,
  paletteExportDisabled,
  showStockFilters,
}: InventoryHeaderActionsProps) {
  const { t } = useI18n();

  if (!showStockFilters) {
    return null;
  }

  return (
    <div className="page-header-actions">
      <div className="inventory-header-buttons flex flex-wrap gap-2">
        <PageHeaderButton
          onClick={onAddSpool}
          responsive={false}
          variant="primary"
          disabled={primaryActionsDisabled}
        >
          <Plus size={16} aria-hidden="true" /> {t("inventory.addSpoolAction", "Add spool")}
        </PageHeaderButton>
        <ActionMenu items={[
          { key: "labels", label: t("inventory.labelsAction", "Labels"), Icon: Tags,
            disabled: labelSheetDisabled, onSelect: onCreateLabelSheet },
          ...(onColorMap ? [{ key: "map", label: t("inventory.colorMap", "Color map"), Icon: Palette,
            disabled: labelSheetDisabled, onSelect: onColorMap }] : []),
          { key: "palettes", label: t("inventory.exportBambuPalette", "Export color palette to Bambu Studio"), Icon: Download,
            disabled: paletteExportDisabled, onSelect: onExportPalettes },
        ]}>
          {t("inventory.moreActions", "More")}
        </ActionMenu>
      </div>
    </div>
  );
}

export function InventoryStockFilters({
  lowStockOnly, onLowStockOnlyChange, onSearchChange, onStatusFilterChange,
  search, showStockFilters, statusFilter,
}: InventoryHeaderActionsProps) {
  const { t } = useI18n();
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!showStockFilters) return;
    function focusSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      const field = searchRef.current;
      if (!field?.getClientRects().length || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      if (event.target !== field && event.target instanceof Element &&
          event.target.closest("input, textarea, select, [contenteditable=true]")) return;
      event.preventDefault();
      field.focus();
      field.select();
    }
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, [showStockFilters]);

  const clearSearch = () => {
    onSearchChange("");
    searchRef.current?.focus();
  };
  if (!showStockFilters) return null;
  return (
      <div className="inventory-stock-filters">
        <div className="inventory-search-box">
          <Search size={17} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            aria-keyshortcuts="Control+K Meta+K"
            onKeyDown={event => {
              if (event.key !== "Escape" || !search || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              clearSearch();
            }}
            aria-label={t(
              "inventory.searchPlaceholder",
              "Search by material, color, location or QR",
            )}
            placeholder={t(
              "inventory.searchPlaceholder",
              "Search by material, color, location or QR",
            )}
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            className="inventory-stock-search app-form-control app-control-focus min-h-10 rounded-lg border px-3 py-2 text-sm"
          />
          {search ? (
            <button
              type="button"
              className="inventory-clear-search app-control-focus"
              aria-label={`${t("common.remove", "Remove")} «${search}»`}
              onClick={clearSearch}
            >
              <X size={16} aria-hidden="true" />
            </button>
          ) : (
            <kbd aria-hidden="true">{typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
          )}
        </div>
        <div className="inventory-status-group min-w-0">
          <div className="flex flex-col gap-2 min-[920px]:flex-row min-[920px]:items-center">
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400 sr-only">
              {t("inventory.status", "Status")}
            </div>
            <div className="inventory-status-filters app-filter-row" onKeyDown={focusGroupButton} role="group" aria-label={t("inventory.status", "Status")}>
              <button
                type="button"
                aria-pressed={lowStockOnly}
                onClick={() => onLowStockOnlyChange(!lowStockOnly)}
                className={neutralChipClass(lowStockOnly, "px-3.5 py-2 text-xs")}
              >
                <TriangleAlert size={16} aria-hidden="true" /> {t("inventory.lowStockFilter", "Low stock")}
              </button>
              {statuses.map((status) => (
                <button
                  key={status}
                  type="button"
                  aria-pressed={statusFilter === status}
                  onClick={() => onStatusFilterChange(status)}
                  className={neutralChipClass(
                    statusFilter === status,
                    "px-3.5 py-2 text-xs",
                  )}
                >
                  {statusLabel(status, t)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
  );
}

function ActiveFilter({ id, label, value, onClick }: {
  id?: string;
  label: string;
  value: string;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      id={id}
      type="button"
      className="inventory-active-filter app-control-focus"
      aria-label={`${t("common.remove", "Remove")} ${label}: ${value}`}
      onClick={event => {
        const button = event.currentTarget;
        const neighbour = button.nextElementSibling ?? button.previousElementSibling;
        const fallback = button.closest(".inventory-result-summary")?.parentElement
          ?.querySelector<HTMLButtonElement>('[aria-controls="inventory-advanced-filters"]');
        if (neighbour instanceof HTMLButtonElement) neighbour.focus();
        else fallback?.focus({ preventScroll: true });
        onClick();
      }}
    >
      <span>{label}</span>
      <strong>{value}</strong>
      <X size={14} aria-hidden="true" />
    </button>
  );
}

export function InventoryControlsPanel({
  filters,
  activeFilterCount,
  advancedFiltersOpen,
  bulkSelectionActive,
  bulkSelectionDisabled,
  inventorySort,
  inventoryView,
  locationFilter,
  materialFilter,
  materialOptions,
  onAdvancedFiltersOpenChange,
  onBulkSelectionActiveChange,
  onInventorySortChange,
  onInventoryViewChange,
  onLocationFilterClear,
  onMaterialFilterChange,
  onOwnershipFilterChange,
  onResetFilters,
  onVendorFilterChange,
  ownershipFilter,
  vendorFilter,
  vendorOptions,
  visibleInventoryCount,
}: InventoryControlsPanelProps) {
  const { t } = useI18n();
  const resultLabel =
    visibleInventoryCount === 1
      ? t("inventory.spoolResult", "spool")
      : t("inventory.spoolResults", "spools");

  return (
      <div>
        <div className="inventory-toolbar">
          {filters}
          <div className="inventory-toolbar-actions">
            <button
              id="inventory-bulk-selection-mode-trigger"
              type="button"
              aria-controls="inventory-bulk-actions"
              aria-expanded={bulkSelectionActive}
              disabled={bulkSelectionDisabled}
              onClick={() => onBulkSelectionActiveChange(!bulkSelectionActive)}
              className={neutralChipClass(bulkSelectionActive, "px-3 py-1.5 text-xs")}
            >
              <ListChecks size={16} aria-hidden="true" />
              {bulkSelectionActive
                ? t("inventory.bulkSelectionModeDone", "Done selecting")
                : t("inventory.bulkSelectionModeStart", "Select multiple")}
            </button>
            {activeFilterCount > 0 ? (
              <button
                type="button"
                onClick={onResetFilters}
                className={neutralChipClass(false, "px-3 py-1.5 text-xs")}
              >
                {t("inventory.resetFilters", "Reset filters")}
              </button>
            ) : null}
            <button
              type="button"
              aria-controls="inventory-advanced-filters"
              aria-expanded={advancedFiltersOpen}
              onClick={() => onAdvancedFiltersOpenChange(!advancedFiltersOpen)}
              className={neutralChipClass(advancedFiltersOpen, "px-3 py-1.5 text-xs")}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
              {advancedFiltersOpen
                ? t("inventory.hideAdvancedFilters", "Hide filters")
                : t("inventory.showAdvancedFilters", "More filters")}
            </button>
          </div>
        </div>
        <div className="inventory-result-summary">
            <div
              className="text-sm font-semibold text-slate-800 dark:text-slate-100"
              aria-live="polite"
            >
              <span className="tabular-nums">{visibleInventoryCount ?? "–"}</span> {resultLabel}
            </div>
            {activeFilterCount > 0 ? (
              <span className="rounded-full border border-sky-300/65 bg-sky-50/70 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:border-sky-400/35 dark:bg-sky-500/10 dark:text-sky-200">
                {t("inventory.activeFilterCount", "{count, plural, one {# active filter} other {# active filters}}", { count: activeFilterCount })}
              </span>
            ) : null}
            <div className="inventory-active-filters" onKeyDown={focusGroupButton}>
              {locationFilter && (
                <ActiveFilter id="inventory-location-filter-chip" label={t("inventory.location", "Location")}
                  value={locationFilter.name} onClick={onLocationFilterClear} />
              )}
              {!advancedFiltersOpen && ownershipFilter !== "ALL" && (
                <ActiveFilter label={t("inventory.ownershipGroup", "Ownership")}
                  value={ownershipLabel(ownershipFilter, t)} onClick={() => onOwnershipFilterChange("ALL")} />
              )}
              {!advancedFiltersOpen && vendorFilter !== "ALL" && (
                <ActiveFilter label={t("inventory.vendorGroup", "Vendor")}
                  value={vendorFilter} onClick={() => onVendorFilterChange("ALL")} />
              )}
              {!advancedFiltersOpen && materialFilter !== "ALL" && (
                <ActiveFilter label={t("inventory.materialGroup", "Material")}
                  value={materialFilter} onClick={() => onMaterialFilterChange("ALL")} />
              )}
            </div>
            <label className="inventory-sort">
              <ArrowUpDown size={16} aria-hidden="true" />
              <span>{t("inventory.sortLabel", "Sort by")}</span>
              <select
                className="app-form-control app-control-focus rounded-lg border"
                value={inventorySort}
                onChange={(event) => {
                  if (isInventorySort(event.target.value)) onInventorySortChange(event.target.value);
                }}
              >
                {inventorySorts.map((sort) => (
                  <option key={sort} value={sort}>{sortLabel(sort, t)}</option>
                ))}
              </select>
            </label>
            <div className="inventory-view-switch" onKeyDown={focusGroupButton}>
              <button
                type="button"
                aria-pressed={inventoryView === "CARDS"}
                onClick={() => onInventoryViewChange("CARDS")}
                className={neutralChipClass(inventoryView === "CARDS", "px-3 py-1.5 text-xs")}
              >
                <LayoutGrid size={16} aria-hidden="true" />
                <span className="max-[600px]:sr-only">{t("inventory.viewCards", "Card view")}</span>
              </button>
              <button
                type="button"
                aria-pressed={inventoryView === "LIST"}
                onClick={() => onInventoryViewChange("LIST")}
                className={neutralChipClass(inventoryView === "LIST", "px-3 py-1.5 text-xs")}
              >
                <List size={16} aria-hidden="true" />
                <span className="max-[600px]:sr-only">{t("inventory.viewList", "List view")}</span>
              </button>
            </div>
        </div>
        {advancedFiltersOpen ? (
          <div
            id="inventory-advanced-filters"
            className="mt-3 space-y-2 border-t border-slate-200/70 pt-3 dark:border-slate-700/70"
          >
            <InventoryAdvancedFilterRow label={t("inventory.ownershipGroup", "Ownership")}>
              {ownershipFilters.map((ownership) => (
                <button
                  key={ownership}
                  type="button"
                  aria-pressed={ownershipFilter === ownership}
                  onClick={() => onOwnershipFilterChange(ownership)}
                  className={neutralChipClass(
                    ownershipFilter === ownership,
                    "px-3 py-1.5 text-xs",
                  )}
                >
                  {ownershipLabel(ownership, t)}
                </button>
              ))}
            </InventoryAdvancedFilterRow>
            <InventoryAdvancedFilterRow label={t("inventory.vendorGroup", "Vendor")}>
              {vendorOptions.map((vendor) => (
                <button
                  key={vendor}
                  type="button"
                  aria-pressed={vendorFilter === vendor}
                  onClick={() => onVendorFilterChange(vendor)}
                  className={neutralChipClass(vendorFilter === vendor, "px-3 py-1.5 text-xs")}
                >
                  {vendor === "ALL" ? t("inventory.vendorAll", "All") : vendor}
                </button>
              ))}
            </InventoryAdvancedFilterRow>
            <InventoryAdvancedFilterRow label={t("inventory.materialGroup", "Material")}>
              {materialOptions.map((material) => (
                <button
                  key={material}
                  type="button"
                  aria-pressed={materialFilter === material}
                  onClick={() => onMaterialFilterChange(material)}
                  className={
                    material === "ALL"
                      ? neutralChipClass(materialFilter === material, "px-3 py-1.5 text-xs")
                      : `rounded-full border px-3 py-1.5 text-xs font-semibold ${
                          materialFilter === material
                            ? materialTone(material).filterActive
                            : materialTone(material).filterInactive
                        }`
                  }
                >
                  {material === "ALL" ? t("inventory.typeAll", "All") : material}
                </button>
              ))}
            </InventoryAdvancedFilterRow>
          </div>
        ) : null}
      </div>
  );
}
