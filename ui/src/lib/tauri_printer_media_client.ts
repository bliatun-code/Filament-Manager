import { invoke } from "./tauri_invoke";
import type { DashboardSyncSource } from "./dashboard_data_source";
import type { WishlistPurchaseTarget } from "./tauri_wishlist_client";

// Decoding is local. A paired desktop never receives the printer URL or credentials.
export type CameraVideo = {
  width: number;
  height: number;
  cursor: string;
  frames: { key: boolean; pts: number; data: string }[];
};

export type PrinterMedia = {
  cover?: string;
  video?: CameraVideo;
  plate?: {
    file_name: string;
    content_sha256?: string;
    plate_index: number;
    prediction_seconds: number | null;
    weight_g: number;
    objects: { name: string | null }[];
    filaments: { filament_id: number; material: string | null; profile_id?: string | null; color: string | null; used_g: number }[];
  };
  data_url: string | null;
  captured_at: string | null;
  label: string | null;
  status: "ready" | "unavailable" | "unsupported" | "offline" | "disabled"
    | "camera_tls" | "camera_auth" | "camera_format" | "camera_decode" | "camera_codec"
    | "camera_describe" | "camera_sdp" | "camera_setup" | "camera_play" | "camera_rtp" | "camera_h264";
};

export async function getPrinterMedia(
  printerId: string,
  kind: "plate" | "camera" | "history" | "usage",
  syncSource: DashboardSyncSource,
  target: WishlistPurchaseTarget,
  runId?: string,
  cameraCursor?: string,
): Promise<PrinterMedia> {
  if (syncSource === "client-cached" || syncSource === "client-offline") {
    return { status: "offline", data_url: null, captured_at: null, label: null };
  }
  return invoke<PrinterMedia>("get_printer_media", {
    printerId, kind, target, ...(runId && { runId }), ...(cameraCursor && { cameraCursor }),
  });
}
