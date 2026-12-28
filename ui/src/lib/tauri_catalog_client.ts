import type { LocalLibraryReview } from "./tauri_maintenance_client";
import { hasTauriRuntime, invoke } from "./tauri_invoke";
import { createAppError } from "./error_text";

export type MasterCatalogRow = {
  id: string;
  material: string;
  filament_name: string;
  color_name: string;
  hex_color?: string | null;
  product_url?: string | null;
  default_weight: number;
  vendor: string;
  is_discontinued: boolean;
  discontinued_at?: string | null;
};

export type UpdateMasterCatalogEntryInput = {
  master_id: string;
  material: string;
  filament_name: string;
  color_name: string;
  hex_color?: string | null;
  product_url?: string | null;
  vendor?: string | null;
  default_weight?: number | null;
};

/** Null means the local library, a target means the paired Host. */
export type CatalogHostTarget = {
  base_url: string;
  expected_library_id: string;
  expected_target_generation: number;
} | null;

/** A color the app guessed for a row without one. */
export type CatalogSwatchFill = { master_id: string; hex_color: string };

/** Skipped rows have a color by now, or no longer exist. */
export type CatalogSwatchFillResult = { filled_count: number; skipped_count: number };

export type CatalogRowValues = {
  vendor: string;
  hex_color: string | null;
  product_url: string | null;
  default_weight: number;
  is_discontinued: boolean;
};

/** A catalog row with a color that is saved as the user's own edit. */
export type EditedCatalogColor = {
  master_id: string;
  material: string;
  filament_name: string;
  color_name: string;
  /** Sent back with the release, so a row that changed since is left alone. */
  saved_at: string;
  current: CatalogRowValues;
  /** The values right after a release. Null means the catalog removes the row. */
  released: CatalogRowValues | null;
};

export type EditedCatalogColors = {
  rows: EditedCatalogColor[];
  /** When rows that are released by now were saved. */
  released_times: string[];
};

/** Skipped rows changed after they were shown, or no longer exist. */
export type CatalogColorReleaseResult = { released_count: number; skipped_count: number };

export type EsunSearchResult = {
  handle: string;
  title: string;
  filament_name: string;
  material: string;
  product_url: string;
  image_url?: string | null;
  default_weight_g?: number | null;
  vendor: string;
};

export type EsunColorOption = {
  color_name: string;
  hex_color?: string | null;
};

export type EsunProductDetail = {
  handle: string;
  title: string;
  filament_name: string;
  material: string;
  product_url: string;
  image_url?: string | null;
  default_weight_g?: number | null;
  vendor: string;
  colors: EsunColorOption[];
};

export type CatalogRefreshResult = {
  imported: number;
  preserved_existing_count?: number;
  detected_store?: string | null;
  detected_collection?: string | null;
  discovered_materials?: string[] | null;
  reactivated_count: number;
  discontinued_count: number;
  reused_cached_products?: number | null;
  detail_fetches?: number | null;
  output: string;
};

export type CatalogRefreshJobSnapshot = {
  job_id: string;
  vendor: "Bambu" | "eSUN";
  material: string;
  status: "RUNNING" | "SUCCEEDED" | "FAILED" | "INTERRUPTED";
  started_at: string;
  finished_at: string | null;
  result: CatalogRefreshResult | null;
  error: string | null;
};

export type StartCatalogRefreshJobInput = {
  job_id: string;
  vendor: "Bambu" | "eSUN";
  material: string;
};

export async function startCatalogRefreshJob(input: StartCatalogRefreshJobInput) {
  return invoke<CatalogRefreshJobSnapshot>("start_catalog_refresh_job", { input });
}

export async function getCatalogRefreshJob(jobId: string | null) {
  return invoke<CatalogRefreshJobSnapshot | null>("get_catalog_refresh_job", { jobId });
}

export async function startLibrarySyncHostCatalogRefreshJob(
  baseUrl: string,
  expectedLibraryId: string,
  input: StartCatalogRefreshJobInput,
  expectedTargetGeneration: number,
) {
  if (!Number.isSafeInteger(expectedTargetGeneration) || expectedTargetGeneration < 0) {
    throw createAppError("common.forbidden");
  }
  return invoke<CatalogRefreshJobSnapshot>("start_library_sync_host_catalog_refresh_job", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId,
      expected_target_generation: expectedTargetGeneration,
      ...input,
    },
  });
}

export async function getLibrarySyncHostCatalogRefreshJob(
  baseUrl: string,
  expectedLibraryId: string,
  jobId: string | null,
) {
  return invoke<CatalogRefreshJobSnapshot | null>("get_library_sync_host_catalog_refresh_job", {
    input: { base_url: baseUrl, expected_library_id: expectedLibraryId, job_id: jobId },
  });
}

export type CatalogSourceAuditResult = {
  vendor: string;
  detected_store: string;
  detected_collection?: string | null;
  discovered_materials: string[];
  products_discovered: number;
  detail_fetches: number;
  output: string;
};

export type CatalogResetStats = {
  removed_count: number;
  remaining_count: number;
  reactivated_count: number;
};

export type CatalogRefreshProgressPayload = {
  vendor: string;
  phase: string;
  message: string;
};

export async function listMasterCatalog(limit = 250, search?: string) {
  return invoke<MasterCatalogRow[]>("list_master_catalog", { limit, search });
}

export async function refreshBambuCatalog(materialTypes?: string[]) {
  return invoke<CatalogRefreshResult>("refresh_bambu_catalog", {
    materialTypes: materialTypes && materialTypes.length > 0 ? materialTypes : null,
  });
}

export async function refreshEsunCatalog(materialTypes?: string[]) {
  return invoke<CatalogRefreshResult>("refresh_esun_catalog", {
    materialTypes: materialTypes && materialTypes.length > 0 ? materialTypes : null,
  });
}

export async function auditBambuCatalogSource() {
  return invoke<CatalogSourceAuditResult>("audit_bambu_catalog_source");
}

export async function auditEsunCatalogSource() {
  return invoke<CatalogSourceAuditResult>("audit_esun_catalog_source");
}

export async function refreshLibrarySyncHostVendorCatalog(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  vendor: string,
  materialTypes?: string[],
) {
  return invoke<CatalogRefreshResult>("refresh_library_sync_host_vendor_catalog", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      vendor,
      material_types: materialTypes && materialTypes.length > 0 ? materialTypes : [],
    },
  });
}

export async function auditLibrarySyncHostVendorCatalog(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  vendor: string,
) {
  return invoke<CatalogSourceAuditResult>("audit_library_sync_host_vendor_catalog", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      vendor,
    },
  });
}

export async function subscribeCatalogRefreshProgress(
  handler: (payload: CatalogRefreshProgressPayload) => void,
): Promise<() => void> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  const events = await import("@tauri-apps/api/event");
  const unlisten = await events.listen<CatalogRefreshProgressPayload>(
    "catalog_refresh_progress",
    (event) => {
      if (event.payload) {
        handler(event.payload);
      }
    },
  );
  return unlisten;
}

export async function searchEsunFilaments(query: string, limit = 12) {
  return invoke<EsunSearchResult[]>("esun_search_filaments", { query, limit });
}

export async function fetchEsunProductDetail(handle: string) {
  return invoke<EsunProductDetail>("esun_fetch_product_detail", { handle });
}

export async function updateMasterCatalogEntry(input: UpdateMasterCatalogEntryInput) {
  return invoke<string>("update_master_catalog_entry", { input });
}

export async function invokeFillMissingCatalogSwatches(
  target: CatalogHostTarget,
  fills: CatalogSwatchFill[],
) {
  return target
    ? invoke<CatalogSwatchFillResult>("fill_missing_library_sync_host_catalog_swatches", { target, fills })
    : invoke<CatalogSwatchFillResult>("fill_missing_catalog_swatches", { fills });
}

export async function invokeListEditedCatalogColors(target: CatalogHostTarget) {
  return target
    ? invoke<EditedCatalogColors>("list_library_sync_host_edited_catalog_colors", { target })
    : invoke<EditedCatalogColors>("list_edited_catalog_colors");
}

/** Lets catalog updates change the rows again. */
export async function invokeReleaseEditedCatalogColors(
  target: CatalogHostTarget,
  rows: Array<Pick<EditedCatalogColor, "master_id" | "saved_at">>,
) {
  return target
    ? invoke<CatalogColorReleaseResult>("release_library_sync_host_edited_catalog_colors", { target, rows })
    : invoke<CatalogColorReleaseResult>("release_edited_catalog_colors", { rows });
}

export async function updateLibrarySyncHostMasterCatalogEntry(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  input: UpdateMasterCatalogEntryInput,
  expectedTargetGeneration?: number | null,
) {
  return invoke<void>("update_library_sync_host_master_catalog_entry", {
    input: {
      base_url: baseUrl,
      ...(expectedTargetGeneration != null ? { expected_target_generation: expectedTargetGeneration } : {}),
      expected_library_id: expectedLibraryId ?? null,
      master_id: input.master_id,
      material: input.material,
      filament_name: input.filament_name,
      color_name: input.color_name,
      hex_color: input.hex_color ?? null,
      product_url: input.product_url ?? null,
      vendor: input.vendor ?? null,
      default_weight: input.default_weight ?? null,
    },
  });
}

export async function fetchLibrarySyncCatalogMasters(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  limit = 5000,
  search?: string | null,
  expectedGeneration?: number | null,
) {
  return invoke<MasterCatalogRow[]>("fetch_library_sync_catalog_masters", {
    expectedGeneration,
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      limit,
      search: search ?? null,
    },
  });
}

export async function resetCatalogData(review: LocalLibraryReview) {
  return invoke<CatalogResetStats>("reset_catalog_data", { review });
}
