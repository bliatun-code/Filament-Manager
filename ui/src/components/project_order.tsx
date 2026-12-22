import { ArrowRight, Clock3, ListOrdered, RotateCcw } from "lucide-react";
import { useState } from "react";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { formatDisplayInteger } from "../lib/number_display";
import type { plateOrder } from "../lib/project_order";
import { InventorySwatchChip } from "./inventory_swatch_chip";

type Order = ReturnType<typeof plateOrder>;

export function ProjectOrder({ order, custom, onChange }: {
  order: Order; custom: boolean; onChange: (indices: number[]) => void;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const plate = t("printers.jobPlate", "Build plate");
  const queue = t("inventory.printQueue", "Print queue");
  const title = custom ? queue : t("inventory.suggestedOrder", "Suggested order");
  const labels = {
    inUse: t("inventory.waitingForPrint", "Waiting for current print"),
    waiting: t("inventory.plateWaiting", "Waiting for filament"),
    missing: t("inventory.statusMissing", "Missing"),
    partial: t("inventory.platePartial", "Partially printed"),
    review: t("inventory.queueReview", "Needs review"),
  };
  const holdTone = (reason: keyof typeof labels) => reason === "inUse"
    ? "bg-sky-500/10 text-sky-800 dark:text-sky-300" : "bg-amber-500/10 text-amber-900 dark:text-amber-300";
  const active = order.jobs.filter(job => job.count);
  const control = "app-control-focus app-soft-control min-h-9 rounded-lg border px-2 font-semibold";
  return <section data-testid="plate-order" className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-2">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className="app-control-focus flex min-h-10 w-full flex-wrap items-center gap-2 rounded-lg p-1.5 text-left">
      <strong className="mr-1 inline-flex items-center gap-2 text-sm"><ListOrdered size={17} aria-hidden="true" />{title}</strong>
      {active.slice(0,6).map(({ index, count }, i) => <span key={index} className="inline-flex items-center gap-2">
        {i > 0 && <ArrowRight size={14} aria-hidden="true" />}
        <span className={"rounded-lg px-2 py-1 font-semibold " + (i === 0 ? "bg-sky-500/15 text-sky-800 dark:text-sky-300" : "bg-slate-400/10")}>
          {plate} {index}{count > 1 && " × " + count}
        </span>
      </span>)}
      {active.length > 6 && <span>+{active.length - 6}</span>}
      {(Object.keys(labels) as (keyof typeof labels)[]).map(reason => {
        const count = order.held.filter(row => row.reason === reason).length;
        return count > 0 && <span key={reason} className={"inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold " + holdTone(reason)}>
          {reason === "inUse" && <Clock3 className="shrink-0" size={14} aria-hidden="true" />}
          {labels[reason]} ({formatDisplayInteger(count, locale)})
        </span>;
      })}
      <span className="ml-auto underline">{open ? t("inventory.showLessHistory", "Show fewer") : t("inventory.showMoreHistory", "Show more")}</span>
    </button>
    {open && <div className="space-y-2 p-1.5">
      {(order.jobs.length > 1 || custom) && <div className="flex flex-wrap items-center justify-between gap-2">
        {order.jobs.length > 1 && <p>{t("inventory.orderHint", "Loaded rolls come first. Change the numbers to set your own order. Nothing is sent to the printer.")}</p>}
        {custom && <button type="button" className={control + " inline-flex items-center gap-1"} onClick={() => onChange([])}>
          <RotateCcw size={14} aria-hidden="true" />{t("inventory.nightApply", "Use suggestion")}
        </button>}
      </div>}
      <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {order.jobs.map(({ index, count, rolls }, i) => <li key={index}
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-[var(--app-theme-subtle-background)] p-2">
          <select className={control} value={i} disabled={order.jobs.length === 1} aria-label={queue + " · " + plate + " " + index}
            onChange={event => {
              const ids = order.jobs.map(job => job.index);
              ids.splice(i, 1);
              ids.splice(Number(event.target.value), 0, index);
              onChange(ids);
            }}>
            {order.jobs.map((_, n) => <option key={n} value={n}>{n + 1}</option>)}
          </select>
          <strong>{plate} {index} × {count}</strong>
          {rolls.map(roll => <span key={roll.id} className="inline-flex items-center gap-1">
            <InventorySwatchChip swatchColor={roll.color} className="size-4 shrink-0 rounded-full border" />
            {formatSpoolReference(roll.id)}{roll.copies < count && " × " + roll.copies}
          </span>)}
        </li>)}
      </ol>
      {order.held.length > 0 && <ul className="flex flex-wrap gap-2">
        {order.held.map(row => <li className={"rounded-lg px-2 py-1 " + holdTone(row.reason)} key={row.index}>
          {plate} {formatDisplayInteger(row.index, locale)} × {formatDisplayInteger(row.count, locale)} · {labels[row.reason]}
        </li>)}
      </ul>}
    </div>}
  </section>;
}
