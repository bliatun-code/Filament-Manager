import { useState, type ReactNode } from "react";
import { ChevronDown, PackageCheck } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { PlateTargets, productionTargets } from "../lib/inventory_plate_targets";
import { formatDisplayGrams } from "../lib/number_display";

const field = "app-control-focus app-soft-control min-h-10 w-20 max-w-full rounded-lg border px-2 text-sm font-semibold";
const control = "app-control-focus app-soft-control min-h-10 rounded-lg border px-3 font-semibold";

export function PlateGoals({ goal, plan, active, disabled, onSave, stats }: {
  /** The project page already counts prints. Sets are only news when more than one is planned. */
  stats?: ReactNode;
  goal: PlateTargets; plan: ReturnType<typeof productionTargets>; active: number | null; disabled: boolean;
  onSave: (next: PlateTargets) => boolean;
}) {
  const { t, locale } = useI18n();
  const [editing, setEditing] = useState(false);
  const title = t("inventory.setTarget", "Production target");
  const perSet = t("inventory.perSet", "Prints per set");
  const sets = t("inventory.completeSets", "Complete sets");
  const unknown = t("common.unknown", "Unknown");
  const jobs = t("printers.jobs", "Jobs");
  const minutes = Math.ceil((plan.seconds ?? 0) / 60);
  const hours = Math.floor(minutes / 60);
  const duration = (hours ? hours + " " + t("common.hoursShort", "h") + " " : "") + minutes % 60 + " " + t("common.minutes", "min");
  const indices = [...plan.rows.keys()].sort((a,b) => a-b);
  const activePending = active != null && !!plan.rows.get(active)?.missing;
  const multiple = goal.sets > 1 || [...plan.rows.values()].some(row => row.target > goal.sets);
  return <div data-testid="plate-goals" className="space-y-3 rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3">
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {stats && <div className={"min-w-0 flex-1 " + (multiple || plan.future > 0 ? "basis-full" : "basis-96")}>{stats}</div>}
      {(!stats || multiple) && <div className="min-w-0 flex-1 basis-40">
        <div className="flex items-center gap-2 font-semibold">
          <PackageCheck size={16} aria-hidden="true" />{sets}
          <strong className="ml-auto text-sm" data-testid="ready-sets">{plan.readySets}/{goal.sets}</strong>
        </div>
        <progress className="mt-1 block h-1.5 w-full accent-emerald-500" aria-label={sets}
          value={Math.min(goal.sets, plan.readySets)} max={goal.sets} />
      </div>}
      {(!stats || plan.future > 0) && <div className="min-w-0 flex-1 basis-48">
        <p>{activePending ? t("inventory.afterCurrent", "After the current print") : t("inventory.remaining", "Remaining")}</p>
        <strong data-testid="target-estimates">{jobs} · {plan.future}
          {plan.future > 0 && <> · {plan.grams == null && plan.seconds == null
            ? t("inventory.threeUnsliced", "No sliced estimates")
            : <>{plan.grams == null ? unknown : formatDisplayGrams(plan.grams, locale, { maximumFractionDigits: 2 })} · {plan.seconds == null ? unknown : duration}</>}</>}
        </strong>
      </div>}
      <button type="button" className={control + " inline-flex items-center gap-2"} disabled={disabled} aria-expanded={editing}
        onClick={() => setEditing(!editing)}>{title}<ChevronDown size={15} aria-hidden="true" /></button>
    </div>
    {editing && <form className="space-y-3 border-t border-[var(--app-theme-subtle-border)] pt-3" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const perSet = Object.fromEntries(indices.map(i => [i, Number(form.get(String(i)))]));
      if (onSave({ sets: Number(form.get("sets")), perSet })) setEditing(false);
    }}>
      <label className="flex flex-wrap items-center gap-3 font-semibold">{title}
        <input className={field} name="sets" type="number" min={1} max={9999} step={1} required defaultValue={goal.sets} />
      </label>
      <fieldset className="min-w-0">
        <legend className="mb-2 font-semibold">{perSet}</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {indices.map(i => <label key={i} className="flex min-w-0 flex-wrap items-center justify-between gap-1">
            {t("printers.jobPlate", "Build plate")} {i}
            <input className={field} name={String(i)} type="number" min={1} max={9999} step={1} required defaultValue={goal.perSet[i] ?? 1} />
          </label>)}
        </div>
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2">
        <button className={control} type="button" onClick={() => setEditing(false)}>{t("common.cancel", "Cancel")}</button>
        <button className={control} type="submit">{t("common.save", "Save")}</button>
      </div>
    </form>}
  </div>;
}
