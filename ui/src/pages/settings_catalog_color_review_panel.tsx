import { useEffect, useId, useRef, useState } from "react";
import { ContentState } from "../components/feedback_content";
import { InventorySwatchChip } from "../components/inventory_swatch_chip";
import { SettingsNotice } from "../components/settings_ui";
import {
  autoFilledColorTitle,
  catalogColorReviewErrorText,
  listAutoFilledColors,
  releaseAutoFilledColors,
} from "../lib/catalog_color_review";
import type { CatalogWriteTarget } from "../lib/catalog_writes";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams } from "../lib/number_display";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import type { CatalogColorReleaseResult, EditedCatalogColor } from "../lib/tauri_catalog_client";

export type SettingsCatalogColorReviewPanelProps = {
  busy: boolean;
  onCatalogChanged: () => Promise<void> | void;
  target: CatalogWriteTarget;
  tauri: boolean;
};

/**
 * Shows nothing until there is something to review. Mount with a key for the
 * library, so an answer cannot reach another one.
 */
export function SettingsCatalogColorReviewPanel({
  busy,
  onCatalogChanged,
  target,
  tauri,
}: SettingsCatalogColorReviewPanelProps) {
  const { t } = useI18n();
  const [rows, setRows] = useState<EditedCatalogColor[] | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [work, setWork] = useState<"LIST" | "RELEASE" | null>(null);
  const [result, setResult] = useState<CatalogColorReleaseResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const container = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const working = useRef(false);
  const listId = useId();

  const load = async () => {
    setWork("LIST");
    try {
      const found = await listAutoFilledColors(target);
      if (mounted.current) setRows(found);
    } catch (loadError) {
      if (!mounted.current) return;
      setRows(null);
      setError(catalogColorReviewErrorText(loadError, t));
    } finally {
      if (mounted.current) setWork(null);
    }
  };
  const loadOnce = useRef(load);
  useEffect(() => {
    mounted.current = true;
    if (tauri) void loadOnce.current();
    return () => {
      mounted.current = false;
    };
  }, [tauri]);

  const refresh = () => {
    setError(null);
    setResult(null);
    void load();
  };

  const release = async (chosen: EditedCatalogColor[]) => {
    if (working.current || chosen.length === 0) return;
    working.current = true;
    setWork("RELEASE");
    setError(null);
    setResult(null);
    try {
      const released = await releaseAutoFilledColors(target, chosen);
      if (!mounted.current) return;
      setResult(released);
      await load();
    } catch (releaseError) {
      if (!mounted.current) return;
      // Some of the rows may be released, so what was shown no longer holds.
      setRows(null);
      setWork(null);
      setError(catalogColorReviewErrorText(releaseError, t));
    } finally {
      working.current = false;
    }
    setSelected(new Set());
    // The button that was used is gone.
    container.current?.focus();
    void onCatalogChanged();
  };

  if (!rows?.length && !error && !result) return null;
  const chosen = rows?.filter(row => selected.has(row.master_id)) ?? [];
  const disabled = busy || work !== null;

  return (
    <section
      ref={container}
      tabIndex={-1}
      aria-label={t("settings.colorReviewTitle", "Colors filled in earlier")}
      className="settings-catalog-color-review"
    >
      {error ? <div role="alert"><SettingsNotice tone="danger">{error}</SettingsNotice></div> : null}
      {result ? (
        <div role="status">
          {result.released_count > 0 ? (
            <SettingsNotice tone="success">{t(
              "settings.colorReviewReleased",
              "{count, plural, one {The catalog can update # filament again.} other {The catalog can update # filaments again.}}",
              { count: result.released_count },
            )}</SettingsNotice>
          ) : null}
          {result.skipped_count > 0 ? (
            <SettingsNotice tone="warning">{t(
              "settings.colorReviewSkipped",
              "{count, plural, one {# filament had changed since the list was loaded and was left as it is.} other {# filaments had changed since the list was loaded and were left as they are.}}",
              { count: result.skipped_count },
            )}</SettingsNotice>
          ) : null}
        </div>
      ) : null}
      {error && !rows ? (
        <button type="button" className={settingsActionButtonClass()} disabled={disabled} onClick={refresh}>
          {t("common.refresh", "Refresh")}
        </button>
      ) : null}
      {rows?.length ? (
        <div className="settings-catalog-color-review-intro">
          <p>{t(
            "settings.colorReviewFound",
            "{count, plural, one {An earlier version saved the suggested color for # filament as your own edit, so catalog updates skip it.} other {An earlier version saved the suggested colors for # filaments as your own edits, so catalog updates skip them.}}",
            { count: rows.length },
          )}</p>
          <button
            type="button"
            className={settingsActionButtonClass()}
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(value => !value)}
          >
            {open ? t("common.hide", "Hide") : t("settings.colorReviewOpen", "Review colors")}
          </button>
        </div>
      ) : null}
      {rows?.length ? (
        <div id={listId} hidden={!open}>
          <p className="text-sm text-slate-600 dark:text-slate-400">{t(
            "settings.colorReviewHelp",
            "Choose the filaments that catalog updates may change again. Leave out any filament where you changed the name, weight or product page yourself.",
          )}</p>
          <div className="settings-catalog-color-review-actions">
            <label>
              <input
                type="checkbox"
                checked={chosen.length === rows.length}
                disabled={disabled}
                ref={node => {
                  if (node) node.indeterminate = chosen.length > 0 && chosen.length < rows.length;
                }}
                onChange={event => setSelected(
                  new Set(event.currentTarget.checked ? rows.map(row => row.master_id) : []),
                )}
              />
              {t("settings.colorReviewSelectAll", "Select all")}
            </label>
            <button
              type="button"
              className={settingsActionButtonClass("primary")}
              disabled={disabled || chosen.length === 0}
              onClick={() => void release(chosen)}
            >
              {t(
                "settings.colorReviewRelease",
                "{count, plural, one {Allow updates for # filament} other {Allow updates for # filaments}}",
                { count: chosen.length },
              )}
            </button>
          </div>
          {work ? <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState> : null}
          <ul>
            {rows.map(row => (
              <li key={row.master_id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(row.master_id)}
                    disabled={disabled}
                    onChange={event => {
                      const next = new Set(selected);
                      if (event.currentTarget.checked) next.add(row.master_id);
                      else next.delete(row.master_id);
                      setSelected(next);
                    }}
                  />
                  <ColorReviewRow row={row} />
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function ColorReviewRow({ row }: { row: EditedCatalogColor }) {
  const { locale, t } = useI18n();
  const { current, released } = row;
  const newColor = released && released.hex_color !== current.hex_color ? released.hex_color : null;
  const changes: string[] = [];
  if (!released) {
    changes.push(t("settings.colorReviewRemoved", "Will be removed from the catalog"));
  } else {
    if (released.default_weight !== current.default_weight) {
      changes.push(`${t("inventory.detailWeight", "Weight")}: ${
        formatDisplayGrams(current.default_weight, locale)} → ${
        formatDisplayGrams(released.default_weight, locale)}`);
    }
    if (released.vendor !== current.vendor) {
      changes.push(`${t("inventory.vendorGroup", "Vendor")}: ${current.vendor} → ${released.vendor}`);
    }
    if (released.is_discontinued && !current.is_discontinued) {
      changes.push(t("common.discontinued", "Discontinued"));
    }
    if (released.product_url !== current.product_url) {
      changes.push(t("settings.colorReviewProductPage", "New product page"));
    }
    if (!newColor && changes.length === 0) {
      changes.push(t(
        "settings.colorReviewLater",
        "No change until the next {vendor} catalog update",
        { vendor: current.vendor },
      ));
    }
  }
  return (
    <span className="settings-catalog-color-review-row">
      <span className="settings-catalog-color-review-swatches">
        <InventorySwatchChip className="h-6 w-6 rounded" swatchColor={current.hex_color} />
        {newColor ? (
          <>
            <span aria-hidden="true">→</span>
            <InventorySwatchChip className="h-6 w-6 rounded" swatchColor={newColor} />
          </>
        ) : null}
      </span>
      <span>
        <strong>{autoFilledColorTitle(row)}</strong>
        <span>{`${current.vendor} · ${formatDisplayGrams(current.default_weight, locale)}`}</span>
        {current.product_url ? <span>{current.product_url}</span> : null}
        <span className="settings-catalog-color-review-changes">
          {newColor ? <span>{t("settings.colorReviewNewColor", "New color")}</span> : null}
          {changes.map(change => <span key={change}>{change}</span>)}
        </span>
      </span>
    </span>
  );
}
