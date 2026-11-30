import type { LibrarySyncSettings } from "../lib/tauri_client";

export function isLibrarySyncDeviceNameDirty(
  current: LibrarySyncSettings | null,
  draft: string,
): boolean {
  return current !== null && draft !== current.device_name;
}
