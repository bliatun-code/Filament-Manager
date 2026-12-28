import type { ClientHostCacheTarget } from "./host_write_target";
import type { BuildKind } from "./desktop_build";
import { hostRetryAfterMs } from "./host_rate_limit";
import { invoke } from "./tauri_invoke";
import type {
  CompanionSpoolDetail,
  InventoryOverview,
  LowStockPolicy,
  SpoolWithMasterRow,
} from "./tauri_inventory_client";
import type { SpoolLoanDetailsRow } from "./tauri_loan_client";
import type {
  PrinterOverviewRow,
  PrinterSettingsSnapshot,
} from "./tauri_printer_client";
import type { WishlistItemRow } from "./tauri_wishlist_client";
import type { FilamentConsumptionRow } from "./tauri_statistics_client";

export type LibraryReadTarget = {
  base_url: string | null;
  expected_library_id: string;
  target_generation: number;
};

export type StudioProfileRequest =
  | { action: "status" }
  | { action: "publish"; revision: string | null; digest: string }
  | { action: "withdraw"; revision: string };

export type StudioProfileSharing = {
  receipt: { library: string; revision: string | null; digest: string; count: number; conflicts: string[] };
  profiles: Array<{ id: string; profile: { name: string; vendor: string; material: string } | null }> | null;
  digest: string | null;
};

export function studioProfileSharing(target: LibraryReadTarget, request: StudioProfileRequest) {
  return invoke<StudioProfileSharing>("studio_profile_sharing", { target, request });
}

export type TrustedLanCompanionStatus = {
  enabled: boolean;
  selected_interface_name?: string | null;
  selected_interface_address?: string | null;
  bind_address?: string | null;
  advertised_hostname?: string | null;
  direct_base_url?: string | null;
  base_url?: string | null;
  shell_url?: string | null;
  listen_port: number;
  shell_reachable: boolean;
  health_error?: string | null;
  running: boolean;
  last_error?: string | null;
  last_error_kind?: "port-in-use" | null;
  local_name_running: boolean;
  local_name_error?: string | null;
  api_version: string;
  auth_mode: string;
};

export type TrustedLanInterfaceOption = {
  name: string;
  address: string;
  label: string;
};

export type UpdateTrustedLanCompanionConfigInput = {
  enabled: boolean;
  selected_interface_name?: string | null;
  selected_interface_address?: string | null;
  listen_port?: number | null;
};

export type LibrarySyncSettings = {
  mode: string;
  device_name: string;
  library_id: string;
  host_base_url?: string | null;
  target_generation?: number;
  host_device_name?: string | null;
  client_auth_paired: boolean;
  client_auth_paired_at?: string | null;
  client_auth_expires_at?: string | null;
  last_checked_at?: string | null;
  last_reachable_at?: string | null;
  last_validation_message?: string | null;
  /** New desktop builds always provide this; missing values use the 200 g legacy default. */
  low_stock_policy?: LowStockPolicy;
  /** False means the persisted policy is corrupt and Settings must repair it explicitly. */
  low_stock_policy_valid?: boolean;
  cached_snapshot?: LibrarySyncRemoteSnapshot | null;
  cached_spools?: LibrarySyncCachedSpoolList | null;
  cached_printers?: LibrarySyncCachedPrinterOverview | null;
  cached_loans?: LibrarySyncCachedLoanList | null;
  cached_active_loans?: LibrarySyncCachedLoanList | null;
  cached_consumption?: LibrarySyncCachedFilamentConsumptionList | null;
  cached_wishlist?: LibrarySyncCachedWishlistList | null;
};

export type LibrarySyncPageStatus = Pick<
  LibrarySyncSettings,
  "mode" | "library_id" | "host_base_url" | "target_generation" | "host_device_name" | "client_auth_paired"
>;

export type LibraryDomainRevisions = {
  inventory: number;
  catalog: number;
  loans: number;
  printers: number;
  jobs: number;
  wishlist: number;
};

export type LibrarySyncHostValidationResult = {
  base_url: string;
  reachable: boolean;
  ok: boolean;
  matches_library_id: boolean;
  pairing_checked: boolean;
  pairing_valid: boolean;
  /** Local target generation captured for this validation; absent for stale or legacy checks. */
  target_generation?: number | null;
  /** App release version reported by the Host; never inferred from api_version. */
  app_version?: string | null;
  build_number?: string | null;
  build_kind?: BuildKind | null;
  capabilities?: string[];
  api_version?: string | null;
  auth_mode?: string | null;
  access_mode?: string | null;
  library_id?: string | null;
  device_name?: string | null;
  sync_mode?: string | null;
  message: string;
};

export type DashboardStockPreviewRow = {
  spoolId: string;
  vendor: string;
  material: string;
  filamentName: string;
  colorName: string;
  hexColor: string | null;
  remainingG: number;
  locationLabel: string | null;
};

export type DashboardStockMetrics = {
  totalSpools: number;
  activeSpools: number;
  placedActiveSpools: number;
  onHandOwned: number;
  onHandBorrowedIn: number;
  onHandInUse: number;
  ownedLowStock: number;
  borrowedInLowStock: number;
  healthySpools: number;
  thresholds: number[];
};

export type DashboardStockGroup = {
  masterId: string;
  vendor: string;
  material: string;
  filamentName: string;
  colorName: string;
  lowestRemainingG: number;
  thresholdG: number;
  spoolCount: number;
};

export type DashboardStock = {
  metrics: DashboardStockMetrics;
  preview: DashboardStockPreviewRow[];
  groups: DashboardStockGroup[];
};

export type LibrarySyncRemoteSnapshot = {
  client_request?: number;
  dashboard_stock?: DashboardStock | null;
  captured_at: string;
  /** Missing on older Hosts and their cached snapshots. */
  app_version?: string | null;
  build_number?: string | null;
  library_id: string;
  device_name: string;
  sync_mode: string;
  inventory: InventoryOverview;
  total_spools: number;
  in_use: number;
  low_stock: number;
  active_loans: number;
  printers: number;
};

export type LibrarySyncCachedSpoolList = {
  captured_at: string;
  rows: SpoolWithMasterRow[];
};

export type LibrarySyncCachedPrinterOverview = {
  captured_at: string;
  rows: PrinterOverviewRow[];
};

export type LibrarySyncCachedLoanList = {
  captured_at: string;
  rows: SpoolLoanDetailsRow[];
};

export type LibrarySyncCachedFilamentConsumptionList = {
  captured_at: string;
  rows: FilamentConsumptionRow[];
};

export type LibrarySyncCachedWishlistList = {
  total?: number;
  captured_at: string;
  rows: WishlistItemRow[];
};

export type TrustedLanPairingLink = {
  pairing_url: string;
  expires_in_seconds: number;
};

export type TrustedLanPairedBrowser = {
  desktop?: { app_version: string; build_number: string; build_kind?: BuildKind };
  id: string;
  display_name?: string | null;
  paired_at: string;
  last_seen_at?: string | null;
  last_origin?: string | null;
  revoked_at?: string | null;
  read_only?: boolean;
};

export async function getTrustedLanCompanionStatus() {
  return invoke<TrustedLanCompanionStatus>("get_trusted_lan_companion_status");
}

export async function getLibrarySyncPageStatus() {
  return invoke<LibrarySyncPageStatus>("get_library_sync_page_status");
}

export type LibrarySyncCacheDomain = "snapshot" | "dashboard_stock" | "spools" | "printers" | "active_loans" | "loan_history" | "wishlist";

export async function getLibrarySyncSettings(
  cacheDomains?: readonly LibrarySyncCacheDomain[],
  expectedGeneration?: number,
  fetchedSnapshotAt?: string,
  fetchedRequest?: number,
) {
  return invoke<LibrarySyncSettings>("get_library_sync_settings", cacheDomains && { cacheDomains, expectedGeneration, fetchedSnapshotAt, fetchedRequest });
}

export async function getLibraryDomainRevisions() {
  return invoke<LibraryDomainRevisions>("get_library_domain_revisions");
}

export async function fetchLibrarySyncDomainRevisions(
  baseUrl: string,
  expectedLibraryId?: string | null,
) {
  return invoke<LibraryDomainRevisions>("fetch_library_sync_domain_revisions", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
    },
  });
}

export type LibrarySettingsReview = {
  mode: string;
  library_id: string;
  target_generation: number;
  host_base_url: string | null;
};

export function librarySettingsReview(settings: LibrarySyncSettings): LibrarySettingsReview {
  if (!["STANDALONE", "HOST", "CLIENT"].includes(settings.mode) ||
      !settings.library_id || settings.target_generation == null) {
    throw new Error("The current library identity is unavailable.");
  }
  return {
    mode: settings.mode,
    library_id: settings.library_id,
    target_generation: settings.target_generation,
    host_base_url: settings.host_base_url ?? null,
  };
}

export async function validateLibrarySyncHost(
  baseUrl: string,
  expectedLibraryId?: string | null,
  current?: LibrarySyncSettings,
) {
  const payload = {
    review: current ? librarySettingsReview(current) : null,
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
    },
  };
  try {
    return await invoke<LibrarySyncHostValidationResult>("validate_library_sync_host", payload);
  } catch (error) {
    // Only a rejected public health GET can supply this hint. Re-check the
    // same reviewed settings once, before any renewal has taken place.
    const delay = hostRetryAfterMs(error);
    if (!payload.review || !delay || delay > 2_000) throw error;
    await new Promise(resolve => setTimeout(resolve, delay));
    return invoke<LibrarySyncHostValidationResult>("validate_library_sync_host", payload);
  }
}

export async function fetchLibrarySyncSnapshot(
  baseUrl: string,
  expectedLibraryId?: string | null,
  options?: { dashboard: boolean; expectedGeneration?: number | null },
) {
  return invoke<LibrarySyncRemoteSnapshot>("fetch_library_sync_snapshot", {
    ...options,
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
    },
  });
}

export async function fetchLibrarySyncSpools(
  baseUrl: string,
  expectedLibraryId?: string | null,
  limit = 1000,
  offset = 0,
) {
  return invoke<SpoolWithMasterRow[]>("fetch_library_sync_spools", {
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
      limit,
      offset,
    },
  });
}

export async function fetchLibrarySyncSpoolDetail(
  target: ClientHostCacheTarget,
  spoolId: string,
  historyLimit = 80,
  usageLimit = 500,
) {
  return invoke<CompanionSpoolDetail>("fetch_library_sync_spool_detail", {
    input: {
      base_url: target.baseUrl,
      expected_library_id: target.libraryId,
      target_generation: target.targetGeneration,
      spool_id: spoolId,
      history_limit: historyLimit,
      usage_limit: usageLimit,
    },
  });
}

export async function fetchLibrarySyncPrinterOverview(
  baseUrl: string,
  expectedLibraryId?: string | null,
  expectedGeneration?: number,
) {
  return invoke<PrinterOverviewRow[]>("fetch_library_sync_printer_overview", {
    expectedGeneration,
    input: {
      base_url: baseUrl,
      expected_library_id: expectedLibraryId ?? null,
    },
  });
}

export async function fetchLibrarySyncPrinterSettings(
  baseUrl: string,
  expectedLibraryId?: string | null,
  expectedGeneration?: number,
  historyPrinter?: string,
) {
  return invoke<PrinterSettingsSnapshot>(
    "fetch_library_sync_printer_settings",
    {
      ...(historyPrinter && { historyPrinter }),
      expectedGeneration,
      input: {
        base_url: baseUrl,
        expected_library_id: expectedLibraryId ?? null,
      },
    },
  );
}

function librarySyncCacheTargetInput(
  baseUrl: string,
  expectedLibraryId: string,
  targetGeneration: number,
) {
  return {
    base_url: baseUrl,
    expected_library_id: expectedLibraryId,
    target_generation: targetGeneration,
  };
}

export async function fetchLibrarySyncSpoolSnapshot(
  baseUrl: string,
  expectedLibraryId: string,
  targetGeneration: number,
) {
  return invoke<{ rows: SpoolWithMasterRow[]; captured_at: string | null }>(
    "fetch_library_sync_spool_snapshot",
    { input: librarySyncCacheTargetInput(baseUrl, expectedLibraryId, targetGeneration) },
  );
}

export async function fetchCachedLibrarySyncSpools(
  baseUrl: string,
  expectedLibraryId: string,
  targetGeneration: number,
) {
  return invoke<LibrarySyncCachedSpoolList | null>(
    "fetch_cached_library_sync_spools",
    {
      input: librarySyncCacheTargetInput(
        baseUrl,
        expectedLibraryId,
        targetGeneration,
      ),
    },
  );
}

export async function fetchCachedLibrarySyncPrinterOverview(
  baseUrl: string,
  expectedLibraryId: string,
  targetGeneration: number,
) {
  return invoke<LibrarySyncCachedPrinterOverview | null>(
    "fetch_cached_library_sync_printer_overview",
    {
      input: librarySyncCacheTargetInput(
        baseUrl,
        expectedLibraryId,
        targetGeneration,
      ),
    },
  );
}

export async function fetchLibrarySyncLoans(
  baseUrl: string,
  expectedLibraryId?: string | null,
  limit = 2000,
  expectedGeneration?: number,
) {
  return (await fetchLibrarySyncLoanSnapshot(baseUrl, expectedLibraryId, limit, false, expectedGeneration)).rows;
}

export function fetchLibrarySyncLoanSnapshot(
  baseUrl: string,
  expectedLibraryId: string | null | undefined,
  limit: number,
  activeOnly: boolean,
  expectedGeneration?: number,
) {
  const input = { base_url: baseUrl, expected_library_id: expectedLibraryId ?? null };
  if (activeOnly) {
    return invoke<LibrarySyncCachedLoanList>("fetch_library_sync_active_loans", { input, expectedGeneration });
  }
  return invoke<LibrarySyncCachedLoanList>("fetch_library_sync_loans", {
    input: { ...input, limit, offset: 0 },
    expectedGeneration,
  });
}

export async function fetchCachedLibrarySyncLoans(
  baseUrl: string,
  expectedLibraryId: string,
  targetGeneration: number,
) {
  return invoke<LibrarySyncCachedLoanList | null>(
    "fetch_cached_library_sync_loans",
    {
      input: librarySyncCacheTargetInput(
        baseUrl,
        expectedLibraryId,
        targetGeneration,
      ),
    },
  );
}

export async function fetchLibrarySyncActiveLoans(
  baseUrl: string,
  expectedLibraryId?: string | null,
  expectedGeneration?: number,
) {
  return (await fetchLibrarySyncLoanSnapshot(baseUrl, expectedLibraryId, 2500, true, expectedGeneration)).rows;
}

export async function fetchCachedLibrarySyncActiveLoans(
  baseUrl: string,
  expectedLibraryId: string,
  targetGeneration: number,
) {
  return invoke<LibrarySyncCachedLoanList | null>(
    "fetch_cached_library_sync_active_loans",
    {
      input: librarySyncCacheTargetInput(
        baseUrl,
        expectedLibraryId,
        targetGeneration,
      ),
    },
  );
}

export async function fetchCachedLibrarySyncWishlist(
  baseUrl: string,
  expectedLibraryId: string,
  targetGeneration: number,
) {
  return invoke<LibrarySyncCachedWishlistList | null>(
    "fetch_cached_library_sync_wishlist",
    {
      input: librarySyncCacheTargetInput(
        baseUrl,
        expectedLibraryId,
        targetGeneration,
      ),
    },
  );
}

export async function listTrustedLanInterfaces() {
  return invoke<TrustedLanInterfaceOption[]>("list_trusted_lan_interfaces");
}

export async function updateTrustedLanCompanionConfig(
  input: UpdateTrustedLanCompanionConfigInput,
  current?: LibrarySyncSettings,
) {
  return invoke<TrustedLanCompanionStatus>(
    "update_trusted_lan_companion_config",
    { input, review: current ? librarySettingsReview(current) : null },
  );
}

export async function createTrustedLanPairing(browserLabel?: string | null) {
  return invoke<TrustedLanPairingLink>("create_trusted_lan_pairing", {
    browserLabel: browserLabel ?? null,
    browser_label: browserLabel ?? null,
  });
}

export async function listTrustedLanPairedBrowsers() {
  return invoke<TrustedLanPairedBrowser[]>("list_trusted_lan_paired_browsers");
}

export async function setTrustedLanPairedBrowserReadOnly(browserId: string, readOnly: boolean) {
  return invoke<void>("set_trusted_lan_paired_browser_read_only", { browserId, readOnly });
}

export async function revokeTrustedLanPairedBrowser(browserId: string) {
  return invoke<void>("revoke_trusted_lan_paired_browser", {
    browserId,
    browser_id: browserId,
  });
}

export async function revokeAllTrustedLanPairedBrowsers() {
  return invoke<void>("revoke_all_trusted_lan_paired_browsers");
}

export type LibraryOverview = {
  library_id: string;
  mode: string;
  counts: { projects: number; photos: number; originals: number; plates: number; printers: number };
  backup: { enabled: boolean; failed: boolean; last: number | null } | null;
};

export function getLibraryOverview(target: LibraryReadTarget) {
  return invoke<LibraryOverview>("get_library_overview", { target });
}
