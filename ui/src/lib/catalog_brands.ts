import { catalogHostTarget, type CatalogWriteTarget } from "./catalog_writes";
import { appErrorCode, toErrorMessage } from "./error_text";
import type { I18nContextValue } from "./i18n";
import {
  invokeAddCatalogBrand,
  invokeListCatalogBrands,
  invokePreviewCatalogBrand,
} from "./tauri_catalog_brands_client";

export const CATALOG_BRANDS_SOURCE_URL = "https://openfilamentdatabase.org";

export async function listCatalogBrands(target: CatalogWriteTarget) {
  return invokeListCatalogBrands(catalogHostTarget(target));
}

export async function previewCatalogBrand(target: CatalogWriteTarget, slug: string) {
  return invokePreviewCatalogBrand(catalogHostTarget(target), slug);
}

export async function addCatalogBrand(target: CatalogWriteTarget, slug: string, version: string) {
  return invokeAddCatalogBrand(catalogHostTarget(target), slug, version);
}

export function catalogBrandErrorText(error: unknown, t: I18nContextValue["t"]): string {
  switch (appErrorCode(error)) {
    case "catalog.brands.unavailable":
      return t(
        "settings.catalogBrandsUnavailable",
        "The filament database could not be reached. Try again later.",
      );
    case "catalog.brands.changed":
      return t(
        "settings.catalogBrandsChanged",
        "The filament database has changed. Choose the brand again to see the current colors.",
      );
    case "catalog.brands.catalog_full":
      return t(
        "settings.catalogBrandsFull",
        "The catalog does not have room for all the new colors. Nothing was added.",
      );
    case "catalog.brands.host_unsupported":
      return t(
        "settings.catalogBrandsHostUnsupported",
        "Update Filament Manager on the Host to add brands from this computer.",
      );
    case "catalog.brands.unconfirmed":
      return t(
        "settings.catalogBrandsUnconfirmed",
        "The Host did not confirm whether the colors were added. Choose the brand again to see what is missing.",
      );
    default:
      return toErrorMessage(
        error, t("errors.requestFailed", "The request could not be completed."), t,
      );
  }
}
