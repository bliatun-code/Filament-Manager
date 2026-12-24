import { useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import { formatFilamentDisplayTitle, formatSpoolReference } from "../lib/display_format";
import { filterSlotOptionsBySearch } from "../lib/printer_slot_model";
import { formatGrams } from "../lib/weight_display";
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
  const { t, locale } = useI18n();
  const [catalog, setCatalog] = useState(false);
  const [inventoryQuery, setInventoryQuery] = useState("");
  const [query, setQuery] = useState("");
  const [browse, setBrowse] = useState(false);
  const [limit, setLimit] = useState(5);
  const rolls = filterSlotOptionsBySearch(review?.candidates ?? [], inventoryQuery);
  const allProducts = useMemo(() => catalog
    ? filterCreateCatalogMasters(review?.catalogMasters ?? [], "bambu", query) : [],
    [catalog, review?.catalogMasters, query]);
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
      <div className="grid grid-cols-2 gap-1">
        <button type="button" className={actionClass + " justify-center"} aria-pressed={!catalog}
          onClick={() => setCatalog(false)}>{t("nav.inventory", "Inventory")} · {review.candidates.length}</button>
        <button type="button" className={actionClass + " justify-center"} aria-pressed={catalog}
          onClick={() => setCatalog(true)}>{t("settings.bambuLiveCatalogCandidate", "Bambu catalog")}</button>
      </div>
      {notice && <div role="status">{notice}</div>}
      {!catalog ? <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>{t("printers.suggestedRolls", "Suggested rolls")}</strong>
          {review.openInventory && <button type="button" className={actionClass} onClick={review.openInventory}>{t("dashboard.openInventory", "Open inventory")}</button>}
        </div>
        {!!review.candidates.length && <input type="search" className="page-header-search !w-full" value={inventoryQuery}
          aria-label={t("printers.searchAvailableRolls", "Search available rolls")}
          placeholder={t("printers.searchAvailableRolls", "Search available rolls")}
          onChange={event => setInventoryQuery(event.target.value)}/>}
        {!notice && !rolls.length && <div role="status">{review.candidates.length
          ? t("settings.printerModelsNoResults", "No results")
          : t("settings.bambuLiveNoInventoryMatch", "No clear inventory match")}</div>}
        {!notice && rolls.map(row => <div key={row.spool.id} className="flex items-center gap-2">
          <InventorySwatchChip swatchColor={row.master.hex_color} className="h-3 w-3" />
          <span className="min-w-0 flex-1 break-words">{formatFilamentDisplayTitle(row.master.material,row.master.filament_name,row.master.color_name)}
            <span className="block font-semibold">{formatSpoolReference(row.spool.id)} · {formatGrams(row.spool.remaining_g, "dash", locale)}</span>
          </span>
          <button type="button" className={actionClass} disabled={busy || blocked}
            onClick={() => review.register(row, reviewedTray)}>{t("printers.registerLiveRfid", "Save RFID")}</button>
        </div>)}
      </> : <>
        <div className="flex items-center justify-between gap-2">
          <strong>{t("inventory.addSpool", "Add spool to inventory")}</strong>
          {!showAll && allProducts.length > products.length &&
            <button type="button" className={actionClass} onClick={() => setBrowse(true)}>{t("inventory.showAllRolls", "Show all")}</button>}
        </div>
        <input type="search" className="page-header-search !w-full" value={query}
          aria-label={t("wishlist.searchBambu", "Search Bambu material/color or filament code")}
          placeholder={t("wishlist.searchBambu", "Search Bambu material/color or filament code")}
          onChange={event => { setQuery(event.target.value); setLimit(5); }}/>
        {products.slice(0, limit).map(master => <div key={master.id} className="flex items-center gap-2">
          <InventorySwatchChip swatchColor={master.hex_color} className="h-3 w-3" />
          <span className="min-w-0 flex-1 break-words">{formatFilamentDisplayTitle(master.material,master.filament_name,master.color_name)}
            {master.is_discontinued && ` · ${t("common.discontinued", "Discontinued")}`}
            {master.hex_color && <span className="block">{master.hex_color}</span>}
          </span>
          <button type="button" className={actionClass} disabled={busy || blocked || !!notice}
            onClick={() => review.create(master, reviewedTray)}>{t("printers.addCatalogRollAndSaveRfid", "Add + save RFID")}</button>
        </div>)}
        {products.length > limit && <button type="button" className={actionClass}
          onClick={() => setLimit(limit + 10)}>{t("inventory.showMoreHistory", "Show more")} · {limit}/{products.length}</button>}
        {!products.length && <div>{t("settings.printerModelsNoResults", "No results")}
          {review.openInventory && <button type="button" className={actionClass} onClick={review.openInventory}>{t("dashboard.openInventory", "Open inventory")}</button>}
        </div>}
      </>}
    </>}
  </div>;
}
