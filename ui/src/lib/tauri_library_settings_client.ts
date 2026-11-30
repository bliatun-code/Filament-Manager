import { invoke } from "./tauri_invoke";
import { librarySettingsReview, type LibrarySyncSettings } from "./tauri_library_sync_client";
import type { LowStockPolicy } from "./tauri_inventory_client";

export function saveLibraryDeviceName(settings: LibrarySyncSettings, name: string) {
  return invoke<string>("save_library_device_name", {
    review: librarySettingsReview(settings), expected: settings.device_name, name,
  });
}

export function saveLibraryLowStockPolicy(settings: LibrarySyncSettings, policy: LowStockPolicy) {
  const expected = settings.low_stock_policy_valid === false ? null : settings.low_stock_policy;
  if (expected === undefined) throw new Error("The current low-stock policy is unavailable.");
  return invoke<LowStockPolicy>("save_library_low_stock_policy", {
    review: librarySettingsReview(settings), expected, policy,
  });
}

export async function saveLibrarySyncSettings(input: LibrarySyncSettings, current: LibrarySyncSettings) {
  const { mode, device_name, library_id, host_base_url, host_device_name } = input;
  return invoke<LibrarySyncSettings>("save_library_sync_settings", {
    input: { mode, device_name, library_id, host_base_url, host_device_name },
    review: librarySettingsReview(current),
  });
}

export async function pairLibrarySyncHost(
  baseUrl: string,
  pairingTokenOrUrl: string,
  current: LibrarySyncSettings,
) {
  return invoke<LibrarySyncSettings>("pair_library_sync_host", {
    review: librarySettingsReview(current),
    input: {
      base_url: baseUrl,
      pairing_token_or_url: pairingTokenOrUrl,
    },
  });
}

export async function clearLibrarySyncClientAuth(current: LibrarySyncSettings) {
  return invoke<LibrarySyncSettings>("clear_library_sync_client_auth", { review: librarySettingsReview(current) });
}
