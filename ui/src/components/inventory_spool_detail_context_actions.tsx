import { ArrowLeftRight, ChartLine, Printer, Tag } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { inventoryDetailCompactActionButtonClassName } from "./inventory_detail_panel_class";

type InventorySpoolDetailContextActionsProps = {
  loadDisabled: boolean;
  assigned?: boolean;
  openPrintersDisabled?: boolean;
  onOpenPrinters?: () => void;
  loanDisabled: boolean;
  onLoadInPrinter: () => void;
  onLoanOut: () => void;
  onShowActivity: () => void;
  onPrintLabel: () => void;
  printDisabled: boolean;
};

export function InventorySpoolDetailContextActions({
  loadDisabled,
  assigned = false,
  openPrintersDisabled = false,
  onOpenPrinters,
  loanDisabled,
  onLoadInPrinter,
  onLoanOut,
  onShowActivity,
  onPrintLabel,
  printDisabled,
}: InventorySpoolDetailContextActionsProps) {
  const { t } = useI18n();
  return (
    <div className="app-modal-toolbar border-b px-4 py-3 sm:px-5">
      <div
        className="flex flex-wrap items-center gap-2"
        role="toolbar"
        aria-label={t("inventory.selectedRollActions", "Selected roll actions")}
      >
        <button
          type="button"
          className={inventoryDetailCompactActionButtonClassName}
          disabled={loanDisabled}
          onClick={onLoanOut}
        >
          <ArrowLeftRight size={16} aria-hidden="true" />
          {t("inventory.loanOutAction", "Loan out")}
        </button>
        <button
          type="button"
          className={inventoryDetailCompactActionButtonClassName}
          disabled={assigned && onOpenPrinters ? openPrintersDisabled : loadDisabled}
          onClick={assigned && onOpenPrinters ? onOpenPrinters : onLoadInPrinter}
        >
          <Printer size={16} aria-hidden="true" />
          {assigned && onOpenPrinters ? t("inventory.detailOpenPrinters", "Open printers") : t("inventory.loadInPrinter", "Load in printer")}
        </button>
        <button
          type="button"
          className={inventoryDetailCompactActionButtonClassName}
          disabled={printDisabled}
          onClick={onPrintLabel}
        >
          <Tag size={16} aria-hidden="true" />
          {t("inventory.printLabelAction", "Print label")}
        </button>
        <button type="button" className={inventoryDetailCompactActionButtonClassName}
          onClick={onShowActivity} aria-controls="inventory-detail-activity">
          <ChartLine size={16} aria-hidden="true" />
          {t("inventory.detailUsageHistory", "Usage and history")}
        </button>
      </div>
    </div>
  );
}
