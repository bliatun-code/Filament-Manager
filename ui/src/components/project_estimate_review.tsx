import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import type { EstimateDifference } from "../lib/inventory_plate_plan";
import { formatDisplayGrams } from "../lib/number_display";
import { ignoredEstimates, ignoreEstimate } from "../lib/project_recovery";
import type { ProjectRun } from "../lib/tauri_printer_client";
import { PrintColors } from "./print_review";
import { control } from "./project_controls";

export function ProjectEstimateReview({ planId, items, printer, verdict }: {
  planId: string; items: EstimateDifference[]; printer: string;
  verdict: (index: number, run: ProjectRun) => React.ReactNode;
}) {
  const { t, locale } = useI18n();
  const [review, setReview] = useState<string>();
  const [undo, setUndo] = useState<string>();
  const [failed, setFailed] = useState(false);
  const ignored = new Set(ignoredEstimates(planId));
  const visible = items.filter(item => !ignored.has(item.run.id));
  const hidden = items.find(item => item.run.id === undo && ignored.has(item.run.id));
  if (!visible.length && !hidden) return null;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  const grams = (value: number) => formatDisplayGrams(value, locale, { maximumFractionDigits: 2 });
  const title = t("inventory.estimateConflict", "Filament estimates differ");
  const plate = t("printers.jobPlate", "Build plate");
  function dismiss(id: string, hide: boolean) {
    const saved = ignoreEstimate(planId, id, hide);
    setFailed(!saved);
    if (saved) {
      setUndo(hide ? id : undefined);
      if (id === review) setReview(undefined);
    }
  }
  // The same one-day window as the normal review card. Older warnings
  // remain available without taking over the top of an unrelated reprint.
  const recent = visible[0] && Date.parse(visible[0].run.finished) >= Date.now() - 86400000;
  const current = visible.find(item => item.run.id === review) ?? (recent ? visible[0] : undefined);
  const others = visible.filter(item => item !== current);
  function card({ index, name, planned, reported, run }: EstimateDifference) {
    const open = review === run.id;
    return <div key={run.id} data-testid="estimate-conflict" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
      <div className="min-w-0 space-y-1.5">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <TriangleAlert size={17} className="shrink-0 text-amber-800 dark:text-amber-300" aria-hidden="true" />
          {title} · {plate} {index}{name && " · " + name}
        </h3>
        <p>{printer} · {date.format(Date.parse(run.finished))} <PrintColors colors={run.colors} /></p>
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <div className="flex gap-1.5"><dt>{t("inventory.projectPlanned", "Planned")}</dt><dd className="font-semibold">{grams(planned)}</dd></div>
          <div className="flex gap-1.5"><dt>{t("printers.jobFile", "G-code file")}</dt><dd className="font-semibold">{grams(reported)}</dd></div>
        </dl>
        <p>{t("inventory.estimateConflictHint", "The name and plate match. Check the number of parts before linking this print.")}</p>
        {open && <p className="font-semibold [overflow-wrap:anywhere]">{run.file || run.name}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {open ? verdict(index, run) : <button type="button" className={control} onClick={() => setReview(run.id)}>
          {t("inventory.reviewPrint", "Review print")}
        </button>}
        <button type="button" className="app-control-focus min-h-10 rounded-lg px-2 underline"
          onClick={() => open ? setReview(undefined) : dismiss(run.id, true)}>
          {open ? t("common.cancel", "Cancel") : t("inventory.ignorePrint", "Ignore")}
        </button>
      </div>
    </div>;
  }
  return <aside className="space-y-2" aria-label={title}>
    {current && card(current)}
    {others.length > 0 && <details>
      <summary className="cursor-pointer font-semibold">{current ? t("inventory.showMoreHistory", "Show more") : title} · {others.length}</summary>
      <div className="mt-2 max-h-80 space-y-2 overflow-y-auto">{others.map(card)}</div>
    </details>}
    {hidden && <div role="status" className="flex flex-wrap items-center gap-2">
      {printer} · {plate} {hidden.index} · {date.format(Date.parse(hidden.run.finished))}
      <button type="button" className={control} onClick={() => dismiss(hidden.run.id, false)}>
        {t("dashboard.lowStockUndo", "Undo")}
      </button>
    </div>}
    {failed && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
  </aside>;
}
