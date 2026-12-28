import type { ComponentProps } from "react";
import type { SettingsCatalogTabProps } from "./settings_catalog_tab";
import type { SettingsCatalogRefreshPanel } from "./settings_catalog_refresh_panel";
import type { SettingsMissingSwatchesPanel } from "../components/settings_missing_swatches_panel";

type SettingsCatalogRouteProps = SettingsCatalogTabProps;
type CatalogRefreshPanelProps = ComponentProps<typeof SettingsCatalogRefreshPanel>;
type MissingSwatchesPanelProps = ComponentProps<typeof SettingsMissingSwatchesPanel>;

type BuildCatalogRefreshPanelPropsInput = Omit<
  CatalogRefreshPanelProps,
  "onAuditVendorCatalog" | "onRefreshVendorCatalog"
> & {
  onAuditVendorCatalog: (
    ...args: Parameters<CatalogRefreshPanelProps["onAuditVendorCatalog"]>
  ) => Promise<void> | void;
  onRefreshVendorCatalog: (
    ...args: Parameters<CatalogRefreshPanelProps["onRefreshVendorCatalog"]>
  ) => Promise<void> | void;
};

type BuildMissingSwatchesPanelPropsInput = Omit<
  MissingSwatchesPanelProps,
  "onBulkAutoFill" | "onRefresh" | "onSaveMissingSwatch"
> & {
  onBulkAutoFill: () => Promise<void> | void;
  onRefresh: () => Promise<void> | void;
  onSaveMissingSwatch: (
    ...args: Parameters<MissingSwatchesPanelProps["onSaveMissingSwatch"]>
  ) => Promise<void> | void;
};

type BuildSettingsCatalogRoutePropsInput = {
  brandsPanel: SettingsCatalogRouteProps["brandsPanel"];
  colorReviewPanel: SettingsCatalogRouteProps["colorReviewPanel"];
  helpText: string;
  missingSwatchesPanel: BuildMissingSwatchesPanelPropsInput;
  refreshPanel: BuildCatalogRefreshPanelPropsInput;
};

export function buildSettingsCatalogRouteProps({
  brandsPanel,
  colorReviewPanel,
  helpText,
  missingSwatchesPanel,
  refreshPanel,
}: BuildSettingsCatalogRoutePropsInput): SettingsCatalogRouteProps {
  return {
    brandsPanel,
    colorReviewPanel,
    helpText,
    missingSwatchesPanel: {
      ...missingSwatchesPanel,
      onBulkAutoFill: () => void missingSwatchesPanel.onBulkAutoFill(),
      onRefresh: () => void missingSwatchesPanel.onRefresh(),
      onSaveMissingSwatch: (...args) =>
        void missingSwatchesPanel.onSaveMissingSwatch(...args),
    },
    refreshPanel: {
      ...refreshPanel,
      onAuditVendorCatalog: (...args) =>
        void refreshPanel.onAuditVendorCatalog(...args),
      onRefreshVendorCatalog: (...args) =>
        void refreshPanel.onRefreshVendorCatalog(...args),
    },
  };
}
