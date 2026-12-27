import { ExternalLink, Plus } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ContentState } from "../components/feedback_content";
import { InventorySwatchChip } from "../components/inventory_swatch_chip";
import { SettingsNotice } from "../components/settings_ui";
import {
  CATALOG_BRANDS_SOURCE_URL,
  addCatalogBrand,
  catalogBrandErrorText,
  listCatalogBrands,
  previewCatalogBrand,
} from "../lib/catalog_brands";
import type { CatalogWriteTarget } from "../lib/catalog_writes";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams, formatDisplayInteger } from "../lib/number_display";
import { settingsActionButtonClass, settingsFormControlClass } from "../lib/settings_ui_classes";
import type { CatalogBrandPreview, CatalogBrandSummary } from "../lib/tauri_catalog_brands_client";
import { openExternalUrl } from "../lib/tauri_maintenance_client";

export type SettingsCatalogBrandsPanelProps = {
  busy: boolean;
  onCatalogChanged: () => Promise<void> | void;
  target: CatalogWriteTarget;
  tauri: boolean;
};

type Notice = { tone: "danger" | "success"; text: string };

/** Mount with a key for the library, so an answer cannot reach another one. */
export function SettingsCatalogBrandsPanel({
  busy,
  onCatalogChanged,
  target,
  tauri,
}: SettingsCatalogBrandsPanelProps) {
  const { locale, t } = useI18n();
  const [brands, setBrands] = useState<CatalogBrandSummary[] | null>(null);
  const [slug, setSlug] = useState("");
  const [preview, setPreview] = useState<CatalogBrandPreview | null>(null);
  const [work, setWork] = useState<"LIST" | "PREVIEW" | "ADD" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const select = useRef<HTMLSelectElement>(null);
  const request = useRef(0);
  const adding = useRef(false);
  const selectId = useId();

  /** Resolves to null when a later choice or a closed panel made it obsolete. */
  const run = useCallback(
    async <T,>(kind: "LIST" | "PREVIEW" | "ADD", task: () => Promise<T>) => {
      const id = ++request.current;
      setWork(kind);
      setNotice(null);
      try {
        const value = await task();
        return id === request.current ? { value } : null;
      } catch (error) {
        if (id === request.current) {
          setNotice({ tone: "danger", text: catalogBrandErrorText(error, t) });
          // The same brand must count as a new choice after an error.
          setSlug("");
        }
        return null;
      } finally {
        if (id === request.current) setWork(null);
      }
    },
    [t],
  );

  const loadBrands = async () => {
    const result = await run("LIST", () => listCatalogBrands(target));
    if (result) setBrands(result.value);
  };
  const loadBrandsOnce = useRef(loadBrands);
  useEffect(() => {
    if (tauri) void loadBrandsOnce.current();
    return () => {
      request.current += 1;
    };
  }, [tauri]);

  const chooseBrand = async (next: string) => {
    setSlug(next);
    setPreview(null);
    if (!next) {
      request.current += 1;
      setWork(null);
      setNotice(null);
      return;
    }
    const result = await run("PREVIEW", () => previewCatalogBrand(target, next));
    if (result) setPreview(result.value);
  };

  const addBrand = async (shown: CatalogBrandPreview) => {
    if (adding.current) return;
    adding.current = true;
    const result = await run("ADD", () => addCatalogBrand(target, shown.slug, shown.version));
    adding.current = false;
    // What was shown no longer matches the catalog, also when the answer is
    // uncertain. A new choice shows what is still missing.
    setPreview(null);
    setSlug("");
    select.current?.focus();
    if (result) {
      setNotice({
        tone: "success",
        text: t(
          "settings.catalogBrandsAdded",
          "{count, plural, one {# color from {brand} was added to the catalog.} other {# colors from {brand} were added to the catalog.}}",
          { count: result.value.added_count, brand: result.value.name },
        ),
      });
    }
    void onCatalogChanged();
  };

  return (
    <div className="settings-catalog-brands">
      <p className="text-sm text-slate-600 dark:text-slate-400">
        {t(
          "settings.catalogBrandsHelp",
          "Choose a brand to see which colors your catalog is missing, then add them. Existing filaments are not changed. Bambu and eSUN are updated under {section}.",
          { section: t("settings.catalogRefreshTitle", "Vendor catalog updates") },
        )}
      </p>
      <div className="settings-catalog-brands-choice">
        <label className="text-sm font-semibold" htmlFor={selectId}>
          {t("settings.catalogBrandsLabel", "Brand")}
        </label>
        <select
          ref={select}
          id={selectId}
          className={settingsFormControlClass}
          disabled={!tauri || !brands}
          value={slug}
          onChange={event => {
            if (!adding.current) void chooseBrand(event.currentTarget.value);
          }}
        >
          <option value="">{t("settings.catalogBrandsChoose", "Choose a brand")}</option>
          {brands?.map(brand => <option key={brand.slug} value={brand.slug}>{brand.name}</option>)}
        </select>
        <button
          type="button"
          className="app-control-focus settings-catalog-brands-source"
          disabled={!tauri}
          onClick={() => void openExternalUrl(CATALOG_BRANDS_SOURCE_URL)}
        >
          {t("settings.catalogBrandsCredit", "Filament data from Open Filament Database")}
          <ExternalLink size={14} aria-hidden="true" />
        </button>
      </div>
      {work ? <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState> : null}
      {notice ? (
        <div role={notice.tone === "danger" ? "alert" : "status"}>
          <SettingsNotice tone={notice.tone}>{notice.text}</SettingsNotice>
        </div>
      ) : null}
      {tauri && !brands && !work ? (
        <button type="button" className={settingsActionButtonClass()} onClick={() => void loadBrands()}>
          {t("common.refresh", "Refresh")}
        </button>
      ) : null}
      {preview ? (
        <section aria-label={preview.name} className="settings-catalog-brands-preview">
          <div className="settings-catalog-brands-summary">
            <h3>{preview.name}</h3>
            <span>{t(
              "settings.catalogBrandsNew",
              "{count, plural, one {# new color} other {# new colors}}",
              { count: preview.new_count },
            )}</span>
            <span>{t(
              "settings.catalogBrandsExisting",
              "{count} already in the catalog",
              { count: formatDisplayInteger(preview.existing_count, locale) },
            )}</span>
            {preview.new_count > 0 ? (
              <button
                type="button"
                className={`${settingsActionButtonClass("primary")} gap-2`}
                disabled={busy || work !== null || preview.exceeds_catalog_limit}
                onClick={() => void addBrand(preview)}
              >
                <Plus size={16} aria-hidden="true" />
                {t(
                  "settings.catalogBrandsAdd",
                  "{count, plural, one {Add # color} other {Add # colors}}",
                  { count: preview.new_count },
                )}
              </button>
            ) : null}
          </div>
          {preview.exceeds_catalog_limit ? (
            <SettingsNotice tone="warning">{t(
              "settings.catalogBrandsLimit",
              "The catalog can hold {limit} filaments, and there is not room for all the new colors.",
              { limit: formatDisplayInteger(preview.catalog_limit, locale) },
            )}</SettingsNotice>
          ) : null}
          {preview.new_count === 0 && preview.existing_count > 0 ? (
            <ContentState kind="empty">
              {t("settings.catalogBrandsComplete", "Your catalog already has all the colors from this brand.")}
            </ContentState>
          ) : null}
          {preview.new_count + preview.existing_count + preview.left_out_count === 0 ? (
            <ContentState kind="empty">
              {t("settings.catalogBrandsEmpty", "The filament database has no colors for this brand yet.")}
            </ContentState>
          ) : null}
          {preview.left_out_count > 0 ? (
            <p className="text-sm text-slate-600 dark:text-slate-400">{t(
              "settings.catalogBrandsLeftOut",
              "{count, plural, one {# color is not included because it is discontinued or not sold in 1.75 mm.} other {# colors are not included because they are discontinued or not sold in 1.75 mm.}}",
              { count: preview.left_out_count },
            )}</p>
          ) : null}
          {preview.series.map(series => (
            <div key={`${series.material}\n${series.filament_name}`} className="settings-catalog-brands-series">
              <h4>
                {series.filament_name}
                <span>{series.material}</span>
              </h4>
              <ul>
                {series.colors.map(color => (
                  <li key={color.color_name}>
                    <InventorySwatchChip className="h-5 w-5 rounded" swatchColor={color.hex_color} />
                    {color.color_name}
                    {/* Most rolls are 1 kg, so only another weight is worth naming. */}
                    {color.default_weight !== 1000
                      ? <span>{formatDisplayGrams(color.default_weight, locale)}</span>
                      : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
