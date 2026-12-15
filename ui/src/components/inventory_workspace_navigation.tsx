import { ArrowLeftRight, Box, MapPin, ShoppingCart } from "lucide-react";
import { focusGroupButton } from "../lib/button_group_navigation";
import { useI18n } from "../lib/i18n";

export type InventoryWorkspaceView = "STOCK" | "LOANS" | "PURCHASES" | "LOCATIONS";

type InventoryWorkspaceNavigationProps = {
  activeView: InventoryWorkspaceView;
  inventoryCount: number | null;
  locationCount: number | null;
  loanCount?: number | null;
  onViewChange: (view: InventoryWorkspaceView) => void;
  purchaseCount: number | null;
};

export function InventoryWorkspaceNavigation({ activeView, inventoryCount, locationCount, loanCount = 0, onViewChange, purchaseCount }: InventoryWorkspaceNavigationProps) {
  const { t } = useI18n();
  const views = [
    { view: "STOCK", id: "stock", icon: Box, label: t("inventory.title", "Spools"), count: inventoryCount },
    { view: "LOANS", id: "loans", icon: ArrowLeftRight, label: t("inventory.loansTab", "Loans & borrowed-in"), count: loanCount },
    { view: "LOCATIONS", id: "locations", icon: MapPin, label: t("inventory.locationsTitle", "Locations"), count: locationCount },
    { view: "PURCHASES", id: "purchases", icon: ShoppingCart, label: t("inventory.wishlistOrders", "Wishlist & orders"), count: purchaseCount },
  ] as const;
  return <div className="inventory-workspace-navigation workspace-views" onKeyDown={focusGroupButton} role="group" aria-label={t("app.navigation", "Navigation")}>
    {views.map(({view, id, icon: Icon, label, count}) => <button key={view} type="button"
      id={`inventory-${id}-tab`} aria-controls={`inventory-${id}-panel`} aria-pressed={activeView === view}
      className={"inventory-workspace-tab app-view-tab app-control-focus" + (activeView === view ? " app-selected-control" : "")} onClick={() => onViewChange(view)}>
      <Icon size={17} className="shrink-0" aria-hidden="true" /><span>{label}</span><span className="inventory-workspace-count">{count ?? "–"}</span>
    </button>)}
  </div>;
}
