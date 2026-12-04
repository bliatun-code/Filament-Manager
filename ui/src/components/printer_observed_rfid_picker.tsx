import { useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import { formatFilamentDisplayTitle, formatSpoolReference } from "../lib/display_format";
import { filterCreateCatalogMasters } from "../lib/use_inventory_create_draft";
import type { BambuLiveObservedTray, MasterCatalogRow, SpoolWithMasterRow } from "../lib/tauri_client";
import { InventorySwatchChip } from "./inventory_swatch_chip";

export type ObservedRfidPickerReview = {
  rfid: string;
  candidates: SpoolWithMasterRow[];
  catalog: MasterCatalogRow[];
  catalogMasters: MasterCatalogRow[];
  assigned: boolean;
  claimed: boolean;
  register: (row: SpoolWithMasterRow, reviewed: BambuLiveObservedTray) => void;
  create: (master: MasterCatalogRow, reviewed: BambuLiveObservedTray) => void;
  refresh?: () => void;
  openInventory?: () => void;
};

export function PrinterObservedRfidPicker({ review, reviewedTray, notice, busy, close }: {
  review: ObservedRfidPickerReview | undefined; reviewedTray: BambuLiveObservedTray | null;
  notice: string | null; busy: boolean; close: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [browse, setBrowse] = useState(false);
  const [limit, setLimit] = useState(5);
  const allProducts = useMemo(() => filterCreateCatalogMasters(review?.catalogMasters ?? [], "bambu", query), [review?.catalogMasters, query]);
  const showAll = browse || Boolean(query.trim()) || !review?.catalog.length;
  const products = showAll ? allProducts : review.catalog;
  const blocked = !review || review.assigned || review.claimed;
  const actionClass = "printer-row-action whitespace-normal";
  return <div className="max-h-[19rem] space-y-2 overflow-y-auto text-xs">
    <div className="flex items-center justify-between gap-2">
      <strong>{t("printers.linkObserved", "Link observed roll")}</strong>
      <button type="button" className={actionClass} onClick={close}>{t("common.close", "Close")}</button>
    </div>
    {blocked && <div role="status">
      {review?.claimed ? t("inventory.rfidRegistered", "RFID registered")
        : t("errors.printerSlotChanged", "The roll in this slot changed. Reopen the slot action and confirm the current roll.")}
      {review?.refresh && <button type="button" className={actionClass} disabled={busy} onClick={review.refresh}>{t("common.refresh", "Refresh")}</button>}
    </div>}
    {review && reviewedTray && <>
      <div className="break-all">{t("inventory.rfidObservedTag", "Observed RFID")} · {review.rfid}</div>
      <strong>{t("printers.suggestedRolls", "Suggested rolls")}</strong>
      <div role="status">{notice ?? (!review.candidates.length && t("settings.bambuLiveNoInventoryMatch", "No clear inventory match"))}</div>
      {!notice && review.candidates.map(row => <div key={row.spool.id} className="flex items-center gap-2">
        <InventorySwatchChip swatchColor={row.master.hex_color} className="h-3 w-3" />
        <span className="min-w-0 flex-1">{formatFilamentDisplayTitle(row.master.material,row.master.filament_name,row.master.color_name)} · {formatSpoolReference(row.spool.id)}</span>
        <button type="button" className={actionClass} disabled={busy || blocked}
          onClick={() => review.register(row, reviewedTray)}>{t("printers.registerLiveRfid", "Save RFID")}</button>
      </div>)}
      <div className="flex items-center justify-between gap-2">
        <strong>{t("settings.bambuLiveCatalogCandidate", "Bambu catalog")}</strong>
        {!showAll && allProducts.length > products.length &&
          <button type="button" className={actionClass} onClick={() => setBrowse(true)}>{t("inventory.showAllRolls", "Show all")}</button>}
      </div>
      <input type="search" className="page-header-search !w-full" value={query}
        aria-label={t("wishlist.searchBambu", "Search Bambu material/color or filament code")}
        placeholder={t("wishlist.searchBambu", "Search Bambu material/color or filament code")}
        onChange={event => { setQuery(event.target.value); setLimit(5); }}/>
      {products.slice(0, limit).map(master => <div key={master.id} className="flex items-center gap-2">
        <InventorySwatchChip swatchColor={master.hex_color} className="h-3 w-3" />
        <span className="min-w-0 flex-1">{formatFilamentDisplayTitle(master.material,master.filament_name,master.color_name)}
          {master.is_discontinued && ` · ${t("common.discontinued", "Discontinued")}`}</span>
        <button type="button" className={actionClass} disabled={busy || blocked || !!notice}
          onClick={() => review.create(master, reviewedTray)}>{t("printers.addCatalogRollAndSaveRfid", "Add + save RFID")}</button>
      </div>)}
      {products.length > limit && <button type="button" className={actionClass}
        onClick={() => setLimit(limit + 10)}>{t("inventory.showMoreHistory", "Show more")} · {limit}/{products.length}</button>}
      {!products.length && <div>{t("settings.printerModelsNoResults", "No results")}
        {review.openInventory && <button type="button" className={actionClass} onClick={review.openInventory}>{t("dashboard.openInventory", "Open inventory")}</button>}
      </div>}
    </>}
  </div>;
}
