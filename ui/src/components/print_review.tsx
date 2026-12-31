import { Check, Ellipsis, Link2Off, Palette, Wrench } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import type { Defect } from "../lib/inventory_plate_plan";
import { AppModal } from "./app_modal";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { ModalHeader } from "./modal_chrome";

const action = "app-control-focus app-soft-control flex min-h-11 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left font-medium";

export function PrintReview({ context, defect, onReview, onUndo }: {
  context: string;
  defect?: Defect | null;
  onReview: (reason: Defect | null) => void;
  onUndo?: () => void;
}) {
  const { t } = useI18n();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const title = t("inventory.reviewPrint", "Review print");
  const close = () => setTrigger(null);
  function review(reason: Defect | null) {
    close();
    onReview(reason);
  }
  return <>
    <button type="button" className="app-control-focus grid size-9 shrink-0 place-items-center rounded-lg hover:bg-slate-500/15"
      aria-label={title + " · " + context} title={title} aria-haspopup="dialog" aria-expanded={!!trigger}
      onClick={event => setTrigger(event.currentTarget)}>
      <Ellipsis size={19} aria-hidden="true" />
    </button>
    {trigger && createPortal(<AppModal closeOnBackdrop onBackdropClose={close} returnFocusElement={trigger}
      panelClassName="app-modal-panel max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto overscroll-contain rounded-2xl border [overflow-wrap:anywhere]">
      <ModalHeader title={title} subtitle={context} closeLabel={t("common.close", "Close")} onClose={close} />
      <div className="space-y-4 p-4 text-sm">
        {defect ? <button type="button" className={action} onClick={() => review(null)}>
          <Check size={17} aria-hidden="true" />{t("inventory.countCompleted", "Count as completed")}
        </button> : <fieldset className="min-w-0 space-y-2">
          <legend className="mb-2 font-semibold">{t("inventory.misprint", "Misprint")}</legend>
          <button type="button" className={action} onClick={() => review("color")}>
            <Palette size={17} aria-hidden="true" />{t("inventory.wrongColor", "Wrong color")}
          </button>
          <button type="button" className={action} onClick={() => review("other")}>
            <Wrench size={17} aria-hidden="true" />{t("inventory.otherDefect", "Other defect")}
          </button>
        </fieldset>}
        {onUndo && <div className="border-t border-[var(--app-theme-subtle-border)] pt-4">
          <button type="button" className={action} onClick={() => { close(); onUndo(); }}>
            <Link2Off size={17} aria-hidden="true" />{t("inventory.undoPrintLink", "Undo link")}
          </button>
        </div>}
      </div>
    </AppModal>, document.body)}
  </>;
}

export function PrintColors({ colors }: { colors?: string[] }) {
  if (!colors?.length) return null;
  return <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
    {colors.map(color => <span key={color} className="inline-flex items-center gap-1 font-mono">
      <InventorySwatchChip swatchColor={color} className="size-4 rounded-full border" />{color}
    </span>)}
  </span>;
}
