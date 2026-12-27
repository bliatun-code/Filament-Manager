import { Check, LayoutGrid, List, Search, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { ContentState } from "./feedback_content";
import { SegmentedChoiceRow } from "./segmented_choice_row";
import { inventoryFormControlClassName } from "./form_control_class";
import {
  inlineStatusSignalClass,
  neutralChipClass,
  semanticChipClass,
} from "../lib/chip_styles";
import { toSwatchColor } from "../lib/color_utils";
import { useI18n } from "../lib/i18n";
import { formatGrams } from "../lib/weight_display";
import { formatMasterDisplayTitle } from "../lib/inventory_list_model";
import type { InventoryCreateMode } from "../lib/inventory_create_model";
import type { InventoryCatalogLoadState } from "../lib/use_inventory_catalog_reload";
import type { MasterCatalogRow } from "../lib/tauri_client";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import {
  ModalFormField,
  ModalHeaderActionButton,
  ModalNotice,
} from "./modal_chrome";

type InventoryStockSourcePanelProps = {
  activeCatalogMasters: MasterCatalogRow[];
  autoFocusCatalogSearch?: boolean;
  catalogLoadState: InventoryCatalogLoadState;
  catalogQuery: string;
  createMode: InventoryCreateMode;
  isCatalogCreateMode: boolean;
  manualColorName: string;
  manualFilamentName: string;
  manualHexColor: string;
  manualMaterial: string;
  manualVendor: string;
  onCatalogQueryChange: (value: string) => void;
  onCreateModeChange: (value: InventoryCreateMode) => void;
  onManualColorNameChange: (value: string) => void;
  onManualFilamentNameChange: (value: string) => void;
  onManualHexColorChange: (value: string) => void;
  onManualMaterialChange: (value: string) => void;
  onManualVendorChange: (value: string) => void;
  onRetryCatalog: () => void;
  onSelectCatalogMaster: (master: MasterCatalogRow) => void;
  onUseManualFromCatalog: () => void;
  selectedCatalogMasterId: string | null;
  tauriAvailable: boolean;
};

const inventoryStockCatalogRowClassName =
  "catalog-product app-control-focus min-w-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300/70";

const inventoryStockManualFallbackButtonClassName =
  "w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2.5 text-sm font-semibold text-slate-700 outline-none transition hover:bg-slate-50 focus-visible:border-sky-300 focus-visible:ring-2 focus-visible:ring-sky-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100 dark:hover:bg-slate-900/80 dark:focus-visible:border-sky-400/60 dark:focus-visible:ring-sky-500/20";

export function InventoryStockSourcePanel({
  activeCatalogMasters,
  autoFocusCatalogSearch = true,
  catalogLoadState,
  catalogQuery,
  createMode,
  isCatalogCreateMode,
  manualColorName,
  manualFilamentName,
  manualHexColor,
  manualMaterial,
  manualVendor,
  onCatalogQueryChange,
  onCreateModeChange,
  onManualColorNameChange,
  onManualFilamentNameChange,
  onManualHexColorChange,
  onManualMaterialChange,
  onManualVendorChange,
  onRetryCatalog,
  onSelectCatalogMaster,
  onUseManualFromCatalog,
  selectedCatalogMasterId,
  tauriAvailable,
}: InventoryStockSourcePanelProps) {
  const { locale, t } = useI18n();
  const [cards, setCards] = useState(true);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = results.current;
    if (!list) return;
    const selected = list.querySelector<HTMLElement>(".catalog-product[aria-pressed=true]");
    if (!selected) {
      list.scrollTop = 0;
      return;
    }
    // Keep the selection in view without scrolling the surrounding dialog.
    const bounds = list.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.top < bounds.top || item.bottom > bounds.bottom) {
      list.scrollTop += item.top - bounds.top - (list.clientHeight - item.height) / 2;
    }
  }, [cards, createMode, selectedCatalogMasterId, activeCatalogMasters]);
  const catalogMatchCountLabel = t(
    "inventory.catalogMatchCount",
    "{count, plural, one {# match} other {# matches}}",
    { count: activeCatalogMasters.length },
  );
  const catalogLoading =
    catalogLoadState === "IDLE" || catalogLoadState === "LOADING";
  const catalogReady = catalogLoadState === "READY";
  const searchLabel =
    createMode === "bambu"
      ? t("wishlist.searchBambu", "Search Bambu material/color or filament code")
      : createMode === "esun"
        ? t("wishlist.searchEsun", "Search eSUN material/color")
        : t("wishlist.searchOther", "Search brand, material or color");

  return (
    <div className="catalog-source space-y-3">
      <div className="catalog-source-tools">
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <SegmentedChoiceRow
              className="min-w-0 flex-1"
              label={t("inventory.vendorSource", "Vendor source")}
              labelWidthClassName="min-[920px]:w-32"
              value={createMode}
              onChange={onCreateModeChange}
              options={[
                {
                  value: "bambu",
                  label: t("vendor.bambu", "Bambu"),
                },
                {
                  value: "esun",
                  label: t("vendor.esun", "eSUN"),
                },
                {
                  value: "other",
                  label: t("vendor.other", "Other brands"),
                },
                {
                  value: "manual",
                  label: t("vendor.generic", "Generic"),
                },
              ]}
            />
            {isCatalogCreateMode && catalogReady ? (
              <span
                className={semanticChipClass(
                  "neutral",
                  "shrink-0 px-2.5 py-1 text-[11px] tabular-nums",
                )}
              >
                {catalogMatchCountLabel}
              </span>
            ) : null}
          </div>

          {isCatalogCreateMode ? (
            <div className="catalog-search-row">
              <div className="catalog-search-field">
                <Search size={17} aria-hidden="true" />
                <input
                  ref={search}
                  type="search"
                  autoFocus={autoFocusCatalogSearch}
                  aria-label={searchLabel}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Escape" && catalogQuery) {
                      event.preventDefault();
                      event.stopPropagation();
                      onCatalogQueryChange("");
                    }
                    if (event.key === "ArrowDown") {
                      const list = results.current;
                      const match = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ??
                        list?.querySelector<HTMLButtonElement>(".catalog-product");
                      if (match) {
                        event.preventDefault();
                        match.focus();
                      }
                    }
                  }}
                  value={catalogQuery}
                  onChange={(event) => onCatalogQueryChange(event.target.value)}
                  placeholder={searchLabel}
                  className="page-header-search !w-full"
                  disabled={!tauriAvailable || !catalogReady}
                />
                {catalogQuery && (
                  <button type="button" className="catalog-search-clear app-control-focus"
                    disabled={!tauriAvailable || !catalogReady}
                    aria-label={`${t("common.remove", "Remove")} «${catalogQuery}»`}
                    onClick={() => { onCatalogQueryChange(""); search.current?.focus(); }}>
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="catalog-view-switch">
                <button type="button" aria-pressed={cards} title={t("inventory.viewCards", "Card view")}
                  aria-label={t("inventory.viewCards", "Card view")} onClick={() => setCards(true)}>
                  <LayoutGrid size={16} aria-hidden="true" />
                </button>
                <button type="button" aria-pressed={!cards} title={t("inventory.viewList", "List view")}
                  aria-label={t("inventory.viewList", "List view")} onClick={() => setCards(false)}>
                  <List size={17} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {isCatalogCreateMode ? (
        <div className="space-y-3">
          <div ref={results} data-cards={cards}
            className="catalog-products max-h-[22rem] overflow-y-auto overscroll-contain lg:max-h-[26rem]">
            {catalogLoading && <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}

            {catalogLoadState === "ERROR" ? (
              <ModalNotice className="m-1" role="alert" tone="danger">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <span>
                    {t("errors.requestFailed", "The request could not be completed.")}
                  </span>
                  <ModalHeaderActionButton
                    className="shrink-0"
                    onClick={onRetryCatalog}
                  >
                    {t("common.refresh", "Refresh")}
                  </ModalHeaderActionButton>
                </div>
              </ModalNotice>
            ) : null}

            {catalogReady ? activeCatalogMasters.map((master, index) => {
              const selected = selectedCatalogMasterId === master.id;
              return (
                <button
                  key={master.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectCatalogMaster(master)}
                  onKeyDown={event => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    const columns = cards ? 2 : 1;
                    const next = event.key === "ArrowDown" ? index + columns
                      : event.key === "ArrowUp" ? index - columns
                      : event.key === "ArrowLeft" ? index - 1
                      : event.key === "ArrowRight" ? index + 1
                      : event.key === "Home" ? 0
                      : event.key === "End" ? activeCatalogMasters.length - 1 : null;
                    if (next === null) return;
                    event.preventDefault();
                    if (next < 0) search.current?.focus();
                    else (results.current?.children[next] as HTMLButtonElement | undefined)?.focus();
                  }}
                  className={inventoryStockCatalogRowClassName}
                >
                  <span className="catalog-product-body">
                    <InventorySwatchChip
                      className="catalog-product-swatch"
                      swatchColor={master.hex_color}
                      tone="tiny"
                    />
                    <span className="min-w-0">
                      <span
                        className="catalog-product-title"
                        title={formatMasterDisplayTitle(master)}
                      >
                        {formatMasterDisplayTitle(master)}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {createMode === "other" ? <span className="font-semibold">{master.vendor}</span> : null}
                        {master.hex_color && <span className="catalog-color-code">{master.hex_color}</span>}
                        <span>{formatGrams(master.default_weight, "zero", locale)}</span>
                        {master.is_discontinued ? (
                          <span className={inlineStatusSignalClass("warning", "text-[11px]")}>
                            {t("common.discontinued", "Discontinued")}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </span>

                  {selected ? (
                    <span className="catalog-product-selected">
                      <Check size={14} aria-hidden="true" /><span className="sr-only">{t("common.selected", "Selected")}</span>
                    </span>
                  ) : null}
                </button>
              );
            }) : null}

            {catalogReady && activeCatalogMasters.length === 0 ? (
              <ContentState kind="filtered">
                {t(
                  "inventory.noCatalogMatches",
                  "No catalog entries match the current vendor filters.",
                )}
              </ContentState>
            ) : null}
          </div>
          <button
            type="button"
            className={inventoryStockManualFallbackButtonClassName}
            onClick={onUseManualFromCatalog}
          >
            {t("wishlist.addMissingFilamentManual", "Missing filament? Add it manually")}
          </button>
        </div>
      ) : null}

      {createMode === "manual" ? (
        <div className="surface-subtle p-4">
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("inventory.manualDetails", "Manual details")}
          </div>
          <div className="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-300">
            {t(
              "inventory.manualDetailsHelp",
              "Use this when a filament is missing from the vendor catalog or you want a fully manual entry.",
            )}
          </div>

          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap gap-2">
              {["Bambu", "eSUN", "Generic"].map((vendorPreset) => (
                <button
                  key={vendorPreset}
                  type="button"
                  onClick={() => onManualVendorChange(vendorPreset)}
                  className={neutralChipClass(
                    manualVendor.trim().toLowerCase() === vendorPreset.toLowerCase(),
                    "px-3 py-1 text-[11px]",
                  )}
                >
                  {vendorPreset}
                </button>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <ModalFormField label={t("wishlist.vendorPlaceholder", "Vendor")}>
                <input
                  type="text"
                  value={manualVendor}
                  onChange={(event) => onManualVendorChange(event.target.value)}
                  className={`mt-1.5 ${inventoryFormControlClassName}`}
                  disabled={!tauriAvailable}
                />
              </ModalFormField>
              <ModalFormField label={t("wishlist.materialPlaceholder", "Material")}>
                <input
                  type="text"
                  value={manualMaterial}
                  onChange={(event) => onManualMaterialChange(event.target.value)}
                  className={`mt-1.5 ${inventoryFormControlClassName}`}
                  disabled={!tauriAvailable}
                />
              </ModalFormField>
              <ModalFormField label={t("wishlist.filamentName", "Filament name")}>
                <input
                  type="text"
                  value={manualFilamentName}
                  onChange={(event) => onManualFilamentNameChange(event.target.value)}
                  className={`mt-1.5 ${inventoryFormControlClassName}`}
                  disabled={!tauriAvailable}
                />
              </ModalFormField>
              <ModalFormField label={t("wishlist.colorName", "Color name")}>
                <input
                  type="text"
                  value={manualColorName}
                  onChange={(event) => onManualColorNameChange(event.target.value)}
                  className={`mt-1.5 ${inventoryFormControlClassName}`}
                  disabled={!tauriAvailable}
                />
              </ModalFormField>
            </div>

            <div className="flex items-end gap-2">
              <ModalFormField
                className="min-w-0 flex-1"
                label={t("wishlist.hexOptional", "Hex color")}
              >
                <input
                  type="text"
                  value={manualHexColor}
                  onChange={(event) => onManualHexColorChange(event.target.value)}
                  className={`mt-1.5 ${inventoryFormControlClassName}`}
                  disabled={!tauriAvailable}
                />
              </ModalFormField>
              <input
                type="color"
                aria-label={t("wishlist.hexOptional", "Hex color")}
                value={toSwatchColor(manualHexColor)}
                onChange={(event) => onManualHexColorChange(event.target.value)}
                className="h-10 w-12 rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-950/80"
                disabled={!tauriAvailable}
              />
              <InventorySwatchChip
                className="h-10 w-10 rounded-lg"
                swatchColor={manualHexColor}
                tone="soft"
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
