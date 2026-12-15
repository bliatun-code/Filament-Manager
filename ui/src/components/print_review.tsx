import { InventorySwatchChip } from "./inventory_swatch_chip";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import type { Defect } from "../lib/inventory_plate_plan";

const action = "app-control-focus app-soft-control min-h-9 rounded-lg border px-2 font-semibold";

export function PrintReview({ defect, onReview }: {
  defect?: Defect | null; onReview: (reason: Defect | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (defect) return <button type="button" className={action} onClick={() => onReview(null)}>
    {t("inventory.countCompleted", "Count as completed")}
  </button>;
  if (!open) return <button type="button" className={action + " text-amber-800 dark:text-amber-300"}
    onClick={() => setOpen(true)}>{t("inventory.misprint", "Misprint")}</button>;
  return <span className="inline-flex flex-wrap gap-1.5">
    <button type="button" className={action} onClick={() => { setOpen(false); onReview("color"); }}>
      {t("inventory.wrongColor", "Wrong color")}
    </button>
    <button type="button" className={action} onClick={() => { setOpen(false); onReview("other"); }}>
      {t("inventory.otherDefect", "Other defect")}
    </button>
    <button type="button" className="app-control-focus min-h-9 px-2 underline" onClick={() => setOpen(false)}>
      {t("common.cancel", "Cancel")}
    </button>
  </span>;
}

export function PrintColors({ colors }: { colors?: string[] }) {
  if (!colors?.length) return null;
  return <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
    {colors.map(color => <span key={color} className="inline-flex items-center gap-1 font-mono">
      <InventorySwatchChip swatchColor={color} className="size-4 rounded-full border" />{color}
    </span>)}
  </span>;
}
