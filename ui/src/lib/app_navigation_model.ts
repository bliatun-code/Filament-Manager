import type { LibraryReadTarget } from "./tauri_library_sync_client";
import type { WishlistPurchaseTarget } from "./tauri_wishlist_client";
import { desktopVisualQaInitialPage } from "./desktop_visual_qa_scenario";

export const APP_PAGE_ORDER = [
  "dashboard",
  "inventory",
  "loans",
  "printers",
  "projects",
  "statistics",
  "settings",
] as const;

export type PageKey = (typeof APP_PAGE_ORDER)[number];

export const APP_PAGE_LABEL_FALLBACKS = {
  dashboard: "Dashboard",
  inventory: "Inventory",
  loans: "Loans",
  printers: "Printers",
  projects: "Projects",
  statistics: "Statistics",
  settings: "Settings",
} satisfies Record<PageKey, string>;

export type InventoryNavigationIntent =
  | { kind: "LOANS"; seq: number }
  | { kind: "STOCK" | "LOCATIONS"; seq: number }
  | { kind: "SEARCH"; query: string; seq: number }
  | {
      kind: "LOW_STOCK";
      seq: number;
    }
  | {
      kind: "ADD_SPOOL";
      seq: number;
    }
  | {
      kind: "PURCHASES";
      notice?: "CREATED" | "REUSED";
      purchaseTarget?: WishlistPurchaseTarget;
      reviewedItemId?: string;
      seq: number;
      status: "WISHLIST" | "ON_ORDER";
    }
  | {
      kind: "SPOOL_DETAIL";
      target?: LibraryReadTarget;
      seq: number;
      spoolId: string;
    }
  | null;

export function dashboardPurchaseNotice(notice: "CREATED" | "REUSED", t: (key: string, fallback: string) => string): string {
  return notice === "CREATED"
    ? t("dashboard.actionPurchaseAdded", "Added to the wishlist. Opening Purchases.")
    : t("dashboard.actionPurchaseReused", "An open purchase already exists. Reusing it and opening Purchases.");
}

export function resolveAppNavigationDestination(
  page: PageKey,
  inventoryIntent: InventoryNavigationIntent = null,
  sequence = Date.now(),
): { page: PageKey; inventoryIntent: InventoryNavigationIntent } {
  return page === "loans"
    ? { page: "inventory", inventoryIntent: { kind: "LOANS", seq: sequence } }
    : { page, inventoryIntent };
}

export function resolveInitialPageFromSearch(
  search: string | URLSearchParams | null | undefined,
): PageKey {
  const params =
    typeof search === "string" ? new URLSearchParams(search) : search ?? new URLSearchParams();
  const visualQaPage = desktopVisualQaInitialPage(params);
  if (visualQaPage) {
    return visualQaPage;
  }
  return params.get("bfm_inventory_fixture") === "detail" ? "inventory" : "dashboard";
}
