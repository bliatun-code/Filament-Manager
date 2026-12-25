import { PrintColors, PrintReview } from "./print_review";
import type { Defect } from "../lib/inventory_plate_plan";
import { CheckCheck, History, Layers, PenLine, Printer, Weight } from "lucide-react";
import { formatStatisticsMoney } from "../lib/statistics_value_cost_model";
import { useState, type ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams, formatDisplayInteger } from "../lib/number_display";
import type { projectHistory } from "../lib/project_history";
import type { productionTargets } from "../lib/inventory_plate_targets";

type HistoryData = ReturnType<typeof projectHistory>;
const tile = "flex min-w-0 items-center gap-3 rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3";

export function ProjectStats({ plan, next, history, usage }: { usage?: ReactNode; next?: number; plan: ReturnType<typeof productionTargets>; history: HistoryData }) {
  const { t, locale } = useI18n();
  const { covered, required, measured, grams } = history;
  const displayGrams = history.prints.length ? grams : plan.targetGrams || null;
  const estimated = history.prints.some(p => p.run?.grams != null && p.run.estimated !== false);
  const percent = required ? Math.floor(covered / required * 100) : 0;
  const jobs = t("printers.jobs", "Jobs");
  return <dl data-testid="project-stats" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
    <div className={tile + " !grid grid-cols-[minmax(0,1fr)_auto] content-center !gap-x-1 !gap-y-1"}>
      <dt className="max-sm:col-span-full">{t("inventory.projectCompleted", "Completed")}</dt>
      <dd className="contents">
        <strong className="text-base">{formatDisplayInteger(covered, locale)}/{formatDisplayInteger(required, locale)}</strong>
        <span className="relative grid size-9 shrink-0 place-items-center font-semibold sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:size-12">
          <svg viewBox="0 0 40 40" aria-hidden="true" className="absolute inset-0 size-full -rotate-90 fill-none stroke-[4]">
            <circle cx="20" cy="20" r="17" className="stroke-slate-400/25" />
            <circle cx="20" cy="20" r="17" className="stroke-emerald-500" pathLength="100" strokeDasharray={percent + " 100"} />
          </svg>{percent}%
        </span>
      </dd>
    </div>
    <div className={tile}>
      <dt className="flex-1"><CheckCheck className="mb-1 text-emerald-600 dark:text-emerald-300" size={18} aria-hidden="true" />{jobs}</dt>
      <dd className="text-xl font-semibold">{history.prints.length}</dd>
    </div>
    <div className={tile + " flex-wrap" + (usage ? " relative !gap-2 !border-sky-500/50 !bg-sky-500/5" : "")}>
      <dt className={usage ? "min-w-0 flex-1 basis-14" : "flex-1 basis-24"}><Weight className="mb-1 text-sky-600 dark:text-sky-300" size={18} aria-hidden="true" />
        {usage ? t("inventory.usage", "Usage") : !history.prints.length ? t("printers.plannedFilament", "Planned filament")
          : estimated ? t("inventory.estimatedUsage", "Estimated used") : t("statistics.recordedMaterialConsumption", "Recorded material use")}</dt>
      <dd className="min-w-0 max-w-full font-semibold">
        {(!usage || !!grams) && <span className="block text-base">{displayGrams == null ? "—"
          : formatDisplayGrams(displayGrams, locale, { maximumFractionDigits: 2 })}</span>}
        {usage}
        {(!usage || history.prints.length > 1) && measured < history.prints.length && <span className="block font-normal">{jobs} · {measured}/{history.prints.length}</span>}
      </dd>
    </div>
    <div className={tile + " flex-wrap"}>
      <dt className="flex-1 basis-20"><Layers className="mb-1 text-violet-600 dark:text-violet-300" size={18} aria-hidden="true" />
        {t("inventory.printsLeft", "Prints remaining")}</dt>
      <dd className="font-semibold"><span className="text-xl">{plan.outstanding}</span>
        {next != null && <span className="block">{t("inventory.plateNext", "Next plate")} · {next}</span>}
      </dd>
    </div>
  </dl>;
}

type Actions = {
  onReview: (index: number, position: number, reason: Defect | null) => void;
  onUndo: (index: number, position: number) => void;
};

export function AutoLinkedPrint({ print, onUndo, onReview }: Actions & { print: HistoryData["prints"][number] }) {
  const { t, locale } = useI18n();
  const { index, position, run, at } = print;
  if (!run?.automatic || print.defect || at < Date.now() - 86400000) return null;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return <aside data-testid="auto-linked-print" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3">
    <div role="status" className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
      <strong className="flex items-center gap-2 text-sm">
        <CheckCheck size={17} aria-hidden="true" className="shrink-0 text-emerald-700 dark:text-emerald-300" />
        {t("inventory.autoLinked", "Linked automatically")} · {t("printers.jobPlate", "Build plate")} {index}
      </strong>
      <p>{run.printer} · {date.format(at)}
        {run.grams != null && " · " + (run.estimated === false ? "" : "≈ ") + formatDisplayGrams(run.grams, locale, { maximumFractionDigits: 2 })}</p>
      <PrintColors colors={run.colors} />
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="app-control-focus app-soft-control min-h-9 rounded-lg border px-2" onClick={() => onUndo(index, position)}>
        {t("dashboard.lowStockUndo", "Undo")}
      </button>
      <PrintReview key={run.id} onReview={reason => onReview(index, position, reason)} />
    </div>
  </aside>;
}

export function ProjectTimeline({ history, onReview, onUndo }: {
  history: HistoryData; onReview?: (index: number, position: number, reason: Defect | null) => void;
  onUndo?: Actions["onUndo"];
}) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState(0);
  const [limit, setLimit] = useState(6);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const plate = t("printers.jobPlate", "Build plate");
  const indices = [...new Set(history.prints.map(p => p.index))].sort((a,b) => a-b);
  const selected = indices.includes(filter) ? filter : 0;
  const visible = history.prints.filter(p => !selected || p.index === selected);
  return <aside data-testid="project-timeline" className="min-w-0 self-start rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 text-sm font-semibold"><History size={17} aria-hidden="true" />
        {t("inventory.plateHistory", "Plate history")} · {visible.length}</h4>
      {indices.length > 1 && <select aria-label={plate} className="app-control-focus app-soft-control min-h-9 max-w-full rounded-lg border px-2"
        value={selected} onChange={e => { setFilter(Number(e.target.value)); setLimit(6); }}>
        <option value={0}>{t("common.all", "All")}</option>
        {indices.map(i => <option key={i} value={i}>{plate} {i}</option>)}
      </select>}
    </div>
    {!visible.length && <p>{t("inventory.noHistory", "No history events yet.")}</p>}
    <ol className="ml-2 border-l border-[var(--app-theme-subtle-border)]">
      {visible.slice(0, limit).map(({ index, run, at, position, defect }) => <li key={index + ":" + (run?.id ?? position)} className="relative pb-4 pl-5 last:pb-0">
        <span aria-hidden="true" className={"absolute -left-1.5 top-1 size-3 rounded-full " + (run?.failed ? "bg-rose-500" : defect ? "bg-orange-500" : run ? "bg-emerald-500" : "bg-amber-500")} />
        <div className="flex flex-wrap justify-between gap-1 text-sm font-semibold">
          <span>{plate} {index}{run?.failed && " · " + t("printers.failed", "Failed")}</span>
          {run?.grams != null && <span>{run.estimated !== false && "≈ "}{formatDisplayGrams(run.grams, locale, { maximumFractionDigits: 2 })}</span>}
        </div>
        <div className="my-1 flex items-center gap-1.5">{run ? <><Printer size={14} aria-hidden="true" />{run.printer}</>
          : <><PenLine size={14} aria-hidden="true" />{t("statistics.valueCostSourceManual", "Manual job")}</>}</div>
        <PrintColors colors={run?.colors} />
        {run?.seconds != null && <div>{t("wishlist.elapsed", "Elapsed")} · {Math.ceil(run.seconds / 60)} {t("common.minutes", "min")}</div>}
        {run?.cost && <div>{run.estimated !== false && "≈ "}{Object.entries(run.cost).map(([currency, value]) =>
          formatStatisticsMoney(value, currency, locale)).join(" · ")}</div>}
        {defect && <div className="my-1 font-semibold text-amber-800 dark:text-amber-300">
          {t("inventory.misprint", "Misprint")} · {defect === "color" ? t("inventory.wrongColor", "Wrong color") : t("inventory.otherDefect", "Other defect")}
        </div>}
        <time dateTime={new Date(at).toISOString()}>{date.format(at)}</time>
        {run?.automatic && <div className="flex flex-wrap items-center gap-x-2 font-semibold">
          <span>{t("inventory.autoLinked", "Linked automatically")}</span>
          {onUndo && <button type="button" className="app-control-focus min-h-9 underline" onClick={() => onUndo(index, position)}>
            {t("dashboard.lowStockUndo", "Undo")}
          </button>}
        </div>}
        {onReview && !run?.failed && <div className="mt-1"><PrintReview defect={defect}
          onReview={reason => onReview(index, position, reason)} /></div>}
      </li>)}
    </ol>
    {visible.length > 6 && <button type="button" className="app-control-focus mt-2 min-h-9 underline"
      onClick={() => setLimit(limit < visible.length ? limit + 6 : 6)}>
      {limit < visible.length ? t("inventory.showMoreHistory", "Show more") : t("inventory.showLessHistory", "Show fewer")}
    </button>}
  </aside>;
}
