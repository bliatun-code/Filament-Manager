import type { CatalogHostTarget } from "./tauri_catalog_client";
import { invoke } from "./tauri_invoke";

export type CatalogBrandSummary = { slug: string; name: string };

export type CatalogBrandPreview = {
  slug: string;
  name: string;
  /** Sent back with the insert, so only what was shown can be added. */
  version: string;
  new_count: number;
  existing_count: number;
  left_out_count: number;
  catalog_limit: number;
  exceeds_catalog_limit: boolean;
  series: Array<{
    material: string;
    filament_name: string;
    colors: Array<{ color_name: string; hex_color: string | null; default_weight: number }>;
  }>;
};

export type CatalogBrandAddResult = { slug: string; name: string; added_count: number };

export async function invokeListCatalogBrands(target: CatalogHostTarget) {
  return target
    ? invoke<CatalogBrandSummary[]>("list_library_sync_host_catalog_brands", { target })
    : invoke<CatalogBrandSummary[]>("list_catalog_brands");
}

export async function invokePreviewCatalogBrand(target: CatalogHostTarget, slug: string) {
  return target
    ? invoke<CatalogBrandPreview>("preview_library_sync_host_catalog_brand", { target, slug })
    : invoke<CatalogBrandPreview>("preview_catalog_brand", { slug });
}

export async function invokeAddCatalogBrand(target: CatalogHostTarget, slug: string, version: string) {
  return target
    ? invoke<CatalogBrandAddResult>("add_library_sync_host_catalog_brand", { target, slug, version })
    : invoke<CatalogBrandAddResult>("add_catalog_brand", { slug, version });
}
