import { invoke } from "./tauri_invoke";
import type { DashboardSyncSource } from "./dashboard_data_source";
import type { WishlistPurchaseTarget } from "./tauri_wishlist_client";

export type PrinterMedia = {
  data_url: string | null;
  captured_at: string | null;
  label: string | null;
  status: "ready" | "unavailable" | "unsupported" | "offline" | "disabled";
};

export async function getPrinterMedia(
  printerId: string,
  kind: "plate" | "camera",
  syncSource: DashboardSyncSource,
  target: WishlistPurchaseTarget,
): Promise<PrinterMedia> {
  if (syncSource === "client-cached" || syncSource === "client-offline") {
    return { status: "offline", data_url: null, captured_at: null, label: null };
  }
  return invoke<PrinterMedia>("get_printer_media", { printerId, kind, target });
}
