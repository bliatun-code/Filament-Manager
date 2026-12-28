import { useEffect, useState, type ComponentProps } from "react";

import { useI18n } from "../lib/i18n";
import { FeedbackBanner } from "./feedback_banner";
import { ContentState } from "./feedback_content";

type LocationPanelComponent = typeof import("./inventory_location_spools_panel").InventoryLocationSpoolsPanel;

// Keep the drilldown out of the Inventory bundle. A regular async import lets
// the first result paint as soon as it arrives, including on small libraries.
export function InventoryLinkedLocationView(props: ComponentProps<LocationPanelComponent>) {
  const { t } = useI18n();
  const [Panel, setPanel] = useState<LocationPanelComponent | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void import("./inventory_location_spools_panel")
      .then(module => { if (current) setPanel(() => module.InventoryLocationSpoolsPanel); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);
  if (Panel) return <Panel {...props} />;
  return <div className="surface-card p-5">
    {failed ? (
      <FeedbackBanner tone="danger">{t("inventory.error.loadInventory", "Failed to load inventory.")}</FeedbackBanner>
    ) : (
      <ContentState kind="loading">{t("inventory.loading", "Loading spools...")}</ContentState>
    )}
    <button type="button" className="mt-2 underline" onClick={props.onBack}>{t("common.back", "Back")}</button>
  </div>;
}
