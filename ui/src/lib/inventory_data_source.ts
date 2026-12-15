import {
  fetchCachedLibrarySyncSpools,
  fetchLibrarySyncSpoolDetail,
  listSpoolHistory,
  listSpoolUsage,
  validateLibrarySyncHost,
  type fetchLibrarySyncSpoolSnapshot,
  type LibrarySyncCachedSpoolList,
  type SpoolHistoryEventRow,
  type SpoolUsagePointRow,
  type SpoolWithMasterRow,
} from "./tauri_client";
import { type InventorySpool } from "./inventory_list_model";
import { isSpoolLowStock } from "./inventory_domain";
import {
  DEFAULT_SPOOL_PAGE_SIZE,
  loadSpoolSnapshot,
  type loadSpoolRowsPage,
} from "./spool_data_source";
import { resolveClientHostCacheTarget } from "./host_write_target";
import {
  normalizeSpoolWithMasterRow,
  normalizeSpoolWithMasterRows,
  type NormalizedSpoolWithMasterRow,
} from "./spool_row_normalization";
import { resolveSpoolLowStockThreshold } from "./low_stock_policy";

export type InventorySnapshotSource = "LIVE" | "CACHED" | "OFFLINE";

export type InventoryDataSourceOptions = {
  clientReadOnly: boolean;
  clientHostBaseUrl?: string | null;
  clientLibraryId?: string | null;
  clientTargetGeneration?: number | null;
};

// Cache fallback alone cannot distinguish a stopped Host from revoked access.
// Only a pairing rejection from the expected library warrants re-pairing.
export async function inventoryFallbackPairingRejected(
  baseUrl: string,
  libraryId: string,
  validate = validateLibrarySyncHost,
): Promise<boolean> {
  try {
    const validation = await validate(baseUrl, libraryId);
    return validation.reachable && validation.matches_library_id &&
      validation.pairing_checked && !validation.pairing_valid;
  } catch {
    return false;
  }
}

export type InventoryDataLoadResult = {
  rows: InventorySpool[];
  source: InventorySnapshotSource;
  updatedAt: string | null;
  usedFallback: boolean;
};

export type InventorySpoolDetailOptions = InventoryDataSourceOptions & {
  spoolId: string;
  historyLimit?: number;
  usageLimit?: number;
};

export type InventorySpoolDetailLoadResult = {
  historyRows: SpoolHistoryEventRow[];
  usagePoints: SpoolUsagePointRow[];
};

type InventoryDataSourceDependencies = {
  loadRowsPage?: typeof loadSpoolRowsPage;
  fetchHostSnapshot?: typeof fetchLibrarySyncSpoolSnapshot;
  fetchCachedSpools?: typeof fetchCachedLibrarySyncSpools;
};

type InventorySpoolDetailDependencies = {
  fetchHostSpoolDetail?: typeof fetchLibrarySyncSpoolDetail;
  listLocalHistory?: typeof listSpoolHistory;
  listLocalUsage?: typeof listSpoolUsage;
};

function isNormalizedSpoolWithMasterRow(
  row: SpoolWithMasterRow,
): row is NormalizedSpoolWithMasterRow {
  return "normalized_status" in row.spool;
}

function normalizeInventorySpoolRow(row: SpoolWithMasterRow): NormalizedSpoolWithMasterRow {
  return isNormalizedSpoolWithMasterRow(row) ? row : normalizeSpoolWithMasterRow(row);
}

function mapSpoolRowsToInventorySpools(rows: SpoolWithMasterRow[]): InventorySpool[] {
  return normalizeSpoolWithMasterRows(rows).map(mapSpoolRowToInventorySpool);
}

export function mapSpoolRowToInventorySpool(row: SpoolWithMasterRow): InventorySpool {
  const normalizedRow = normalizeInventorySpoolRow(row);
  const lowStockThreshold = resolveSpoolLowStockThreshold(normalizedRow);
  const fallbackInitial =
    Number.isFinite(normalizedRow.master.default_weight) && normalizedRow.master.default_weight > 0
      ? normalizedRow.master.default_weight
      : 1000;

  return {
    id: normalizedRow.spool.id,
    masterId: normalizedRow.spool.master_id,
    vendor: normalizedRow.master.vendor,
    material: normalizedRow.master.material,
    filamentName: normalizedRow.master.filament_name,
    colorName: normalizedRow.master.color_name,
    hexColor: normalizedRow.master.hex_color,
    initialWeightEstimated: !(Number(normalizedRow.spool.initial_weight_g) > 0),
    initialWeightGrams:
      normalizedRow.spool.initial_weight_g && normalizedRow.spool.initial_weight_g > 0
        ? normalizedRow.spool.initial_weight_g
        : fallbackInitial,
    lowStockThresholdGrams: lowStockThreshold.thresholdGrams,
    lowStock: isSpoolLowStock({
      status: normalizedRow.spool.normalized_status,
      remainingGrams: normalizedRow.spool.remaining_g,
      currentWeightGrams: normalizedRow.spool.current_weight_g,
      initialWeightGrams: normalizedRow.spool.initial_weight_g,
    }, lowStockThreshold.thresholdGrams),
    lowStockThresholdLegacyFallback: lowStockThreshold.legacyFallback,
    status: normalizedRow.spool.normalized_status ?? "IN_STOCK",
    ownershipType: normalizedRow.spool.ownership_type,
    ownerName: normalizedRow.spool.owner_name ?? null,
    ownerContact: normalizedRow.spool.owner_contact ?? null,
    ownershipNote: normalizedRow.spool.ownership_note ?? null,
    remainingGrams: normalizedRow.spool.remaining_g ?? null,
    currentWeightGrams: normalizedRow.spool.current_weight_g ?? null,
    spoolTareWeightGrams: normalizedRow.spool.spool_tare_weight_g ?? null,
    location:
      normalizedRow.location_name?.trim() || normalizedRow.spool.location_id || null,
    locationId: normalizedRow.spool.location_id ?? null,
    locationType: normalizedRow.location_type ?? null,
    homeLocation:
      normalizedRow.home_location_name?.trim() ||
      normalizedRow.spool.home_location_id ||
      null,
    homeLocationId: normalizedRow.spool.home_location_id ?? null,
    homeLocationType: normalizedRow.home_location_type ?? null,
    qrCode: normalizedRow.spool.qr_code ?? null,
    rfidTag: normalizedRow.spool.rfid_tag ?? null,
    rfidObservedAt: normalizedRow.spool.rfid_observed_at ?? null,
    purchasePrice: normalizedRow.spool.purchase_price ?? null,
    purchaseCurrency: normalizedRow.spool.purchase_currency ?? null,
    purchaseDate: normalizedRow.spool.purchase_date ?? null,
    batchCode: normalizedRow.spool.batch_code ?? null,
    supplierReference: normalizedRow.spool.supplier_reference ?? null,
    purchasePriceBatchLocked:
      normalizedRow.spool.purchase_price_batch_locked ?? false,
    purchasePriceSource: normalizedRow.spool.purchase_price_source ?? null,
  };
}

export async function loadCachedInventorySpools(
  options: InventoryDataSourceOptions,
  fetchCachedSpools = fetchCachedLibrarySyncSpools,
): Promise<InventoryDataLoadResult | null> {
  const target = options.clientReadOnly && resolveClientHostCacheTarget(options);
  if (!target) return null;
  const cached = await fetchCachedSpools(target.baseUrl, target.libraryId, target.targetGeneration)
    .catch((): LibrarySyncCachedSpoolList | null => null);
  return cached && {
    rows: mapSpoolRowsToInventorySpools(cached.rows),
    source: "CACHED",
    updatedAt: cached.captured_at ?? null,
    usedFallback: true,
  };
}

export async function loadInventorySpools(
  options: InventoryDataSourceOptions,
  dependencies: InventoryDataSourceDependencies = {},
): Promise<InventoryDataLoadResult> {
  const fetchCachedSpools = dependencies.fetchCachedSpools ?? fetchCachedLibrarySyncSpools;
  try {
    const { rows, capturedAt } = await loadSpoolSnapshot(options, DEFAULT_SPOOL_PAGE_SIZE, {
      loadPage: dependencies.loadRowsPage,
      fetchHostSnapshot: dependencies.fetchHostSnapshot,
    });
    return {
      rows: mapSpoolRowsToInventorySpools(rows),
      source: "LIVE",
      updatedAt: capturedAt,
      usedFallback: false,
    };
  } catch (loadError) {
    if (!options.clientReadOnly) {
      throw loadError;
    }

    const cached = await loadCachedInventorySpools(options, fetchCachedSpools);
    if (cached) return cached;

    return {
      rows: [],
      source: "OFFLINE",
      updatedAt: null,
      usedFallback: true,
    };
  }
}

export async function loadInventorySpoolDetail(
  options: InventorySpoolDetailOptions,
  dependencies: InventorySpoolDetailDependencies = {},
): Promise<InventorySpoolDetailLoadResult> {
  const fetchHostSpoolDetail = dependencies.fetchHostSpoolDetail ?? fetchLibrarySyncSpoolDetail;
  const listLocalHistory = dependencies.listLocalHistory ?? listSpoolHistory;
  const listLocalUsage = dependencies.listLocalUsage ?? listSpoolUsage;
  const { clientReadOnly, spoolId, historyLimit = 80, usageLimit = 500 } = options;

  if (clientReadOnly) {
    const hostTarget = resolveClientHostCacheTarget(options);
    if (!hostTarget) {
      return {
        historyRows: [],
        usagePoints: [],
      };
    }

    const detail = await fetchHostSpoolDetail(
      hostTarget,
      spoolId,
      historyLimit,
      usageLimit,
    );
    return {
      historyRows: detail.history ?? [],
      usagePoints: detail.usage ?? [],
    };
  }

  const [historyRows, usagePoints] = await Promise.all([
    listLocalHistory(spoolId, historyLimit),
    listLocalUsage(spoolId, usageLimit),
  ]);

  return {
    historyRows,
    usagePoints,
  };
}
