import { BookOpen, Palette, Plus, RefreshCw, SwatchBook } from "lucide-react";
import { useEffect, useRef, useState, useId, type ComponentProps } from "react";
import { SettingsMissingSwatchesPanel } from "../components/settings_missing_swatches_panel";
import { SettingsSurfaceCard } from "../components/settings_ui";
import { resolveDesktopVisualQaScenario } from "../lib/desktop_visual_qa_scenario";
import { useI18n } from "../lib/i18n";
import { formatDisplayInteger } from "../lib/number_display";
import { SettingsCatalogBrandsPanel } from "./settings_catalog_brands_panel";
import { SettingsCatalogRefreshPanel } from "./settings_catalog_refresh_panel";

export type SettingsCatalogTabProps = {
  brandsPanel: ComponentProps<typeof SettingsCatalogBrandsPanel>;
  helpText: string;
  missingSwatchesPanel: ComponentProps<typeof SettingsMissingSwatchesPanel>;
  refreshPanel: ComponentProps<typeof SettingsCatalogRefreshPanel>;
};

export function SettingsCatalogTab({
  brandsPanel,
  helpText,
  missingSwatchesPanel,
  refreshPanel,
}: SettingsCatalogTabProps) {
  const { t, locale } = useI18n();
  const [activeSection, setActiveSection] = useState(() => resolveDesktopVisualQaScenario() === "settings-catalog-swatch-review" ? "SWATCHES" : "REFRESH");
  // The brand list is only fetched once somebody opens that section.
  const [brandsOpened, setBrandsOpened] = useState(false);
  const panelId = useId();
  const missingSwatchesRef = useRef<HTMLDivElement>(null);
  const desktopVisualQaScenarioRef = useRef(resolveDesktopVisualQaScenario());
  const desktopVisualQaScrollAppliedRef = useRef(false);
  const visibleMissingSwatchCount = missingSwatchesPanel.visibleMissingSwatchMasters.length;

  useEffect(() => {
    if (
      desktopVisualQaScenarioRef.current !== "settings-catalog-swatch-review" ||
      desktopVisualQaScrollAppliedRef.current ||
      visibleMissingSwatchCount === 0
    ) {
      return;
    }
    setActiveSection("SWATCHES");
    const frame = window.requestAnimationFrame(() => {
      const target = missingSwatchesRef.current;
      if (!target) {
        return;
      }
      target.scrollIntoView({ behavior: "auto", block: "start" });
      desktopVisualQaScrollAppliedRef.current = true;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [visibleMissingSwatchCount]);

  return (
    <SettingsSurfaceCard className="settings-catalog-balanced">
      <p className="text-sm text-slate-600 dark:text-slate-300">{helpText}</p>
      <div className="settings-catalog-summary">
        <span>
          <BookOpen size={20} aria-hidden="true" />
          {t("settings.totalCatalog", "Catalog")}
          <strong>{refreshPanel.catalogRowsAvailable ? formatDisplayInteger(refreshPanel.catalogCount, locale) : "—"}</strong>
        </span>
        <span>
          <SwatchBook size={20} aria-hidden="true" />
          {t("settings.missingSwatches", "Missing swatches")}
          <strong>{missingSwatchesPanel.catalogRowsAvailable ? formatDisplayInteger(missingSwatchesPanel.missingSwatchCount, locale) : "—"}</strong>
        </span>
      </div>
      <div className="settings-catalog-sections" role="group" aria-label={t("settings.tabCatalog", "Filament catalogue")}>
        <button type="button" aria-pressed={activeSection === "REFRESH"} aria-controls={`${panelId}-refresh`}
          onClick={() => setActiveSection("REFRESH")} className="app-control-focus">
          <RefreshCw size={16} aria-hidden="true" />
          {t("settings.catalogRefreshTitle", "Vendor catalog updates")}
        </button>
        <button type="button" aria-pressed={activeSection === "SWATCHES"} aria-controls={`${panelId}-swatches`}
          onClick={() => setActiveSection("SWATCHES")} className="app-control-focus">
          <Palette size={16} aria-hidden="true" />
          {t("settings.swatchQuality", "Swatch quality")}
        </button>
        <button type="button" aria-pressed={activeSection === "BRANDS"} aria-controls={`${panelId}-brands`}
          onClick={() => { setBrandsOpened(true); setActiveSection("BRANDS"); }} className="app-control-focus">
          <Plus size={16} aria-hidden="true" />
          {t("settings.catalogBrandsTitle", "Add a brand")}
        </button>
      </div>
      <div id={`${panelId}-refresh`} hidden={activeSection !== "REFRESH"}>
        <SettingsCatalogRefreshPanel {...refreshPanel} compact />
      </div>
      <div id={`${panelId}-swatches`} hidden={activeSection !== "SWATCHES"}>
        <div id="settings-catalog-swatch-review-panel" ref={missingSwatchesRef} className="scroll-mt-24">
          <SettingsMissingSwatchesPanel {...missingSwatchesPanel} compact />
        </div>
      </div>
      <div id={`${panelId}-brands`} hidden={activeSection !== "BRANDS"}>
        {brandsOpened ? <SettingsCatalogBrandsPanel key={JSON.stringify(brandsPanel.target)} {...brandsPanel} /> : null}
      </div>
    </SettingsSurfaceCard>
  );
}
