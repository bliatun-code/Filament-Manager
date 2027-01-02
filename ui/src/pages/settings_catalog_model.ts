import { filterBySearchTerms } from "../../../src-tauri/companion_browser/search_terms.js";
import {
  isValidSwatchColor,
  normalizeSwatchValue,
  suggestHexFromColor,
} from "../lib/color_utils";
import {
  formatDisplayInteger,
  type NumberDisplayLocale,
} from "../lib/number_display";
import type {
  CatalogRefreshResult,
  CatalogSwatchFill,
  MasterCatalogRow,
} from "../lib/tauri_client";

export type SettingsCatalogVendor = "Bambu" | "eSUN";

export function buildSettingsCatalogState({
  bambuDiscoveredMaterials,
  bambuRefreshMaterial,
  catalogMasters,
  catalogVendor,
  esunDiscoveredMaterials,
  esunRefreshMaterial,
  swatchVendorFilter,
  swatchSearch = "",
}: {
  bambuDiscoveredMaterials: string[];
  bambuRefreshMaterial: string | null;
  catalogMasters: MasterCatalogRow[];
  catalogVendor: SettingsCatalogVendor;
  esunDiscoveredMaterials: string[];
  esunRefreshMaterial: string | null;
  swatchVendorFilter: string;
  swatchSearch?: string;
}) {
  const missingSwatchMasters = catalogMasters.filter(
    (master) => !isValidSwatchColor(master.hex_color),
  );
  const visibleMissingSwatchMasters = filterBySearchTerms(
    missingSwatchMasters.filter((master) =>
      swatchVendorFilter === "ALL" || master.vendor.toLowerCase() === swatchVendorFilter.toLowerCase()),
    swatchSearch,
    (master) => [master.vendor, master.material, master.filament_name, master.color_name, master.id],
  );
  const swatchVendorOptions = [
    "ALL",
    ...uniqueSortedStrings(missingSwatchMasters.map((master) => master.vendor).filter(Boolean)),
  ];
  const bambuCatalogMasters = catalogMasters.filter((master) =>
    master.vendor.toLowerCase().includes("bambu"),
  );
  const esunCatalogMasters = catalogMasters.filter((master) =>
    master.vendor.toLowerCase().includes("esun"),
  );
  const bambuCatalogMaterialOptions = uniqueSortedStrings(bambuDiscoveredMaterials);
  const esunCatalogMaterialOptions = uniqueSortedStrings(esunDiscoveredMaterials);
  const activeCatalogMaterialOptions =
    catalogVendor === "Bambu" ? bambuCatalogMaterialOptions : esunCatalogMaterialOptions;
  const requestedCatalogRefreshMaterial =
    catalogVendor === "Bambu" ? bambuRefreshMaterial : esunRefreshMaterial;

  return {
    activeCatalogMasterCount:
      catalogVendor === "Bambu" ? bambuCatalogMasters.length : esunCatalogMasters.length,
    activeCatalogMaterialOptions,
    activeCatalogRefreshMaterial:
      requestedCatalogRefreshMaterial &&
      activeCatalogMaterialOptions.includes(requestedCatalogRefreshMaterial)
        ? requestedCatalogRefreshMaterial
        : null,
    bambuCatalogMasters,
    bambuCatalogMaterialOptions,
    esunCatalogMasters,
    esunCatalogMaterialOptions,
    missingSwatchMasters,
    swatchVendorOptions,
    visibleMissingSwatchMasters,
    visibleMissingSwatchVendorCount: uniqueSortedStrings(
      visibleMissingSwatchMasters.map((master) => master.vendor).filter(Boolean),
    ).length,
  };
}

export function buildSettingsSwatchDrafts(catalogMasters: MasterCatalogRow[]): Record<string, string> {
  const drafts: Record<string, string> = {};

  for (const master of catalogMasters) {
    drafts[master.id] =
      normalizeSwatchValue(master.hex_color, { uppercase: true }) ?? suggestHexFromColor(master);
  }

  return drafts;
}

export function resolveSettingsSwatchHex({
  master,
  swatchDraftById,
}: {
  master: MasterCatalogRow;
  swatchDraftById: Record<string, string>;
}): string {
  if (Object.hasOwn(swatchDraftById, master.id)) {
    return normalizeSwatchValue(swatchDraftById[master.id], { uppercase: true }) ?? "";
  }
  return normalizeSwatchValue(master.hex_color, { uppercase: true }) ?? suggestHexFromColor(master);
}

/**
 * Every row has a draft, and it holds the suggestion until the user changes it.
 * Only a changed draft is the user's own color, which is what the list shows
 * as edited.
 */
export function splitSettingsSwatchTargets({
  masters,
  swatchDraftById,
}: {
  masters: MasterCatalogRow[];
  swatchDraftById: Record<string, string>;
}) {
  const chosen: Array<{ master: MasterCatalogRow; hexColor: string }> = [];
  const guessed: CatalogSwatchFill[] = [];
  let unusable = 0;
  for (const master of masters) {
    const hexColor = resolveSettingsSwatchHex({ master, swatchDraftById });
    if (!hexColor) {
      unusable += 1;
    } else if (hexColor === suggestHexFromColor(master)) {
      guessed.push({ master_id: master.id, hex_color: hexColor });
    } else {
      chosen.push({ master, hexColor });
    }
  }
  return { chosen, guessed, unusable };
}

export function selectSettingsCatalogRefreshMaterial(material: string): string | null {
  const normalized = material.trim();
  return normalized || null;
}

export function settingsCatalogRefreshSummaryHasFetchDetails(
  summary: CatalogRefreshResult,
): boolean {
  return summary.reused_cached_products != null || summary.detail_fetches != null;
}

export function settingsCatalogRefreshSummaryGridClass(summary: CatalogRefreshResult): string {
  return settingsCatalogRefreshSummaryHasFetchDetails(summary)
    ? "sm:grid-cols-2 xl:grid-cols-5"
    : "sm:grid-cols-3";
}

export type SettingsCatalogRefreshSummaryLabels = {
  discontinued: string;
  imported: string;
  reactivated: string;
};

export function buildSettingsCatalogRefreshSuccessMessage(
  summary: CatalogRefreshResult,
  labels: SettingsCatalogRefreshSummaryLabels,
  locale: NumberDisplayLocale = "en",
): string {
  return `${labels.imported} ${formatDisplayInteger(
    summary.imported,
    locale,
  )} · ${labels.reactivated} ${formatDisplayInteger(
    summary.reactivated_count,
    locale,
  )} · ${labels.discontinued} ${formatDisplayInteger(
    summary.discontinued_count,
    locale,
  )}`;
}

export type SettingsCatalogRefreshMessageLabels = {
  auditBambuFailed: string;
  auditEsunFailed: string;
  catalogDiscoverySuccess: string;
  discoveringCatalogMaterials: string;
  refreshBambuFailed: string;
  refreshEsunFailed: string;
  refreshPreparingBambu: string;
  refreshPreparingEsun: string;
  zeroBambu: string;
  zeroEsun: string;
};

export function buildSettingsCatalogAuditFallbackErrorMessage(
  vendor: SettingsCatalogVendor,
  labels: Pick<SettingsCatalogRefreshMessageLabels, "auditBambuFailed" | "auditEsunFailed">,
): string {
  return vendor === "Bambu" ? labels.auditBambuFailed : labels.auditEsunFailed;
}

export function buildSettingsCatalogRefreshPreparingMessage(
  vendor: SettingsCatalogVendor,
  labels: Pick<SettingsCatalogRefreshMessageLabels, "refreshPreparingBambu" | "refreshPreparingEsun">,
): string {
  return vendor === "Bambu" ? labels.refreshPreparingBambu : labels.refreshPreparingEsun;
}

export function buildSettingsCatalogRefreshZeroImportMessage(
  vendor: SettingsCatalogVendor,
  labels: Pick<SettingsCatalogRefreshMessageLabels, "zeroBambu" | "zeroEsun">,
): string {
  return vendor === "Bambu" ? labels.zeroBambu : labels.zeroEsun;
}

export function buildSettingsCatalogRefreshFallbackErrorMessage(
  vendor: SettingsCatalogVendor,
  labels: Pick<SettingsCatalogRefreshMessageLabels, "refreshBambuFailed" | "refreshEsunFailed">,
): string {
  return vendor === "Bambu" ? labels.refreshBambuFailed : labels.refreshEsunFailed;
}

export type SettingsSwatchBulkResult = {
  failed: number;
  skipped: number;
  updated: number;
};

export type SettingsSwatchBulkMessageLabels = {
  confirmBulkSwatchTapAgain: string;
  failed: string;
  noMissingSwatches: string;
  noVisibleMissingSwatchesCouldBeAutoFilled: string;
  skipped: string;
  swatchBulkUpdateCompleted: string;
  updated: string;
};

export type SettingsSwatchSavedMessageLabels = {
  swatchSaved: string;
};

export type SettingsSwatchErrorMessageKey =
  | "fillHostUnsupported"
  | "invalidSwatchHex"
  | "saveSwatchFailed"
  | "saveUnconfirmed";

export type SettingsSwatchErrorMessageLabels = Record<SettingsSwatchErrorMessageKey, string>;

export function buildSettingsSwatchErrorMessage(
  key: SettingsSwatchErrorMessageKey,
  labels: SettingsSwatchErrorMessageLabels,
): string {
  return labels[key];
}

export function buildSettingsSwatchSavedMessage(
  filamentTitle: string,
  labels: SettingsSwatchSavedMessageLabels,
): string {
  return `${labels.swatchSaved}: ${filamentTitle}`;
}

export function buildSettingsNoMissingSwatchesMessage(
  labels: Pick<SettingsSwatchBulkMessageLabels, "noMissingSwatches">,
): string {
  return labels.noMissingSwatches;
}

export function buildSettingsSwatchBulkConfirmMessage(
  labels: Pick<SettingsSwatchBulkMessageLabels, "confirmBulkSwatchTapAgain">,
): string {
  return labels.confirmBulkSwatchTapAgain;
}

export function buildSettingsSwatchBulkResultMessage(
  result: SettingsSwatchBulkResult,
  labels: SettingsSwatchBulkMessageLabels,
): { kind: "error" | "info"; message: string } {
  const failedPart = `${labels.failed} ${result.failed}`;
  const skippedPart = result.skipped > 0 ? `, ${labels.skipped} ${result.skipped}` : "";

  if (result.updated === 0) {
    return {
      kind: "error",
      message: `${labels.noVisibleMissingSwatchesCouldBeAutoFilled} ${failedPart}${skippedPart}.`,
    };
  }

  const failureSuffix = result.failed > 0 ? `, ${failedPart}` : "";
  return {
    kind: "info",
    message: `${labels.swatchBulkUpdateCompleted}: ${labels.updated} ${result.updated}${failureSuffix}${skippedPart}.`,
  };
}

function uniqueSortedStrings(values: string[]): string[] {
  return Array.from(
    new Set(values.map((value) => value.trim()).filter((value) => value.length > 0)),
  ).sort((left, right) => left.localeCompare(right));
}
