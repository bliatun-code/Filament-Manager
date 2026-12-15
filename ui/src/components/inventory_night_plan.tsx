import { Check, MoonStar, Undo2 } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { nightPlan } from "../lib/inventory_night_plan";

export function InventoryNightPlan({ plan, active, onToggle }: {
  plan: NonNullable<ReturnType<typeof nightPlan>>;
  active: boolean;
  onToggle: () => void;
}) {
  const { t, locale } = useI18n();
  const { original, best } = plan;
  const changed = original !== best;
  const reordered = best.queue.some((job, i) => original.queue[i].project !== job.project);
  const stamp = new Intl.DateTimeFormat(locale, {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const title = t("inventory.smartNight", "Smart night mode");
  const loads = t("inventory.nightLoads", "Nighttime roll changes");
  const plates = t("inventory.nightPlates", "Nighttime plate changes");
  if (!original.visits) return (
    <div className="flex flex-wrap items-center justify-between gap-1 rounded-xl bg-emerald-500/10 px-3 py-2">
      <strong className="inline-flex items-center gap-1.5"><MoonStar size={15} aria-hidden="true" />{title}</strong>
      <span className="inline-flex items-center gap-1"><Check size={15} aria-hidden="true" />{plates} · 0</span>
      <span>{loads} · 0</span>
    </div>
  );
  return (
    <div data-testid="night-plan" className="space-y-2 rounded-xl border border-indigo-400/40 bg-indigo-400/10 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="flex items-center gap-1.5 text-sm">
          <MoonStar size={17} aria-hidden="true" />{title}
        </strong>
        {changed && <button type="button" onClick={onToggle}
          className="app-control-focus inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[var(--app-theme-primary-action-background)] px-2.5 font-semibold text-[var(--app-theme-primary-action-text)]">
          {active ? <><Undo2 size={14} aria-hidden="true" />{t("inventory.nightOriginal", "Original plan")}</> :
            t("inventory.nightApply", "Use suggestion")}
        </button>}
      </div>
      <div aria-live="polite" className="space-y-1">
        <div className="flex flex-wrap justify-between gap-x-2">
          {plates}<strong>{original.nightPlates}{changed && ` → ${best.nightPlates}`}</strong>
        </div>
        <div className="flex flex-wrap justify-between gap-x-2">
          {loads}<strong>{original.nightLoads}{changed && ` → ${best.nightLoads}`}</strong>
        </div>
        {changed ? <>
          {original.loads !== best.loads && <div className="flex flex-wrap justify-between gap-x-2">
            {t("inventory.queueLoads", "Roll loads")}<strong>{original.loads} → {best.loads}</strong>
          </div>}
          {original.start.getTime() !== best.start.getTime() && <>
            <div className="flex flex-wrap justify-between gap-x-2">
              {t("inventory.calendarStart", "Start time")}<strong>{stamp.format(best.start)}</strong>
            </div>
            <div className="flex flex-wrap justify-between gap-x-2">
              {t("inventory.calendarFinish", "Estimated finish")}<strong>{stamp.format(best.finish)}</strong>
            </div>
          </>}
          {reordered && <p className="border-t border-indigo-400/30 pt-1.5 font-semibold">
            {best.queue.map(job => job.project.name).join(" → ")}
          </p>}
        </> : <p>{t("inventory.nightNoBetter", "No better option found in the next 24 hours.")}</p>}
      </div>
    </div>
  );
}
