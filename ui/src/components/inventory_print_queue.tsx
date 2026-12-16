import { AlertTriangle, ArrowRight, Check, Clock3, Replace } from "lucide-react";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import type { Project } from "../lib/inventory_ams_projects";
import type { printQueue, queueUnits } from "../lib/inventory_print_queue";
import { formatDisplayGrams } from "../lib/number_display";
import { IntegratedAmsRack } from "./integrated_ams_rack";
import { PaletteArtwork } from "./inventory_palette_preview";
import { InventorySwatchChip } from "./inventory_swatch_chip";

export function InventoryPrintQueue({ plan, units, unit, onSelect, onLoad }: {
  plan: ReturnType<typeof printQueue>;
  units: ReturnType<typeof queueUnits>;
  unit?: ReturnType<typeof queueUnits>[number];
  onSelect: (key: string) => void;
  onLoad: (project: Project) => void;
}) {
  const { t, locale } = useI18n();
  const { queue, review } = plan;
  const loads = t("inventory.queueLoads", "Roll loads");
  const reasons = {
    select: t("printers.selectRoll", "Select roll"),
    missing: t("inventory.shadeMissing", "Not in stock"),
    amount: t("inventory.amsNeeded", "Needed (g)") + " · —",
    weight: t("inventory.remaining", "Remaining") + " · " + t("common.unknown", "Unknown"),
  };
  const time = (minutes: number) => `${Math.floor(minutes / 60)} ${t("common.hoursShort", "h")} ${minutes % 60} ${t("common.minutes", "min")}`;
  const minutes = queue.every(job => job.project.minutes > 0) ? queue.reduce((sum, job) => sum + job.project.minutes, 0) : 0;
  return (
    <section data-testid="print-queue" className="space-y-3 text-xs tabular-nums [overflow-wrap:anywhere]">
      <div className="rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <select aria-label={t("inventory.amsStudio", "AMS Studio")} value={unit?.key ?? ""}
            className="app-soft-control app-control-focus min-h-10 min-w-0 max-w-full rounded-xl border px-2 text-sm font-semibold"
            onChange={event => onSelect(event.target.value)}>
            {units.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
            <option value="">{t("settings.bambuLiveAmsLabel", "AMS")} · {t("printers.emptySlot", "Empty slot")} × 4</option>
          </select>
          <div aria-live="polite" className="flex flex-wrap items-center gap-3 font-semibold">
            {minutes > 0 && <span className="inline-flex items-center gap-1"><Clock3 size={15} aria-hidden="true" />{time(minutes)}</span>}
            <span className="inline-flex items-center gap-1"><Replace size={15} aria-hidden="true" />{loads} · {queue.reduce((sum, job) => sum + job.loads.length, 0)}</span>
          </div>
        </div>
        {unit?.rack && (
          <div className="mt-3">
            <IntegratedAmsRack rack={unit.rack} slots={unit.group.map(slot => {
              const material = slot.spoolMaterial || t("printers.emptySlot", "Empty slot");
              return {
                id: slot.slotId, index: slot.slotIndex, color: slot.spoolHexColor, empty: !slot.spoolId,
                material, detail: slot.spoolColorName ?? undefined,
                title: [unit.label, `A${slot.slotIndex}`, material, slot.spoolColorName].filter(Boolean).join(" · "),
              };
            })} />
          </div>
        )}
        <p className="mt-2 leading-5">{t("inventory.queueHint", "Ready projects come first. The suggested order favors rolls already in place. Nothing is sent to the printer.")}</p>
      </div>
      <div className="max-h-[58dvh] space-y-3 overflow-y-auto p-1">
        <ol className="space-y-3">
          {queue.map(({ project, loads: changes, rackSlots }, i) => (
            <li key={project.name}>
              <button type="button" onClick={() => onLoad(project)}
                className="app-control-focus group flex w-full items-center gap-3 rounded-2xl border border-[var(--app-theme-subtle-border)] p-3 text-left hover:bg-[var(--app-theme-subtle-background)]">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--app-theme-primary-action-background)] font-bold text-[var(--app-theme-primary-action-text)]">{i + 1}</span>
                <span className="hidden w-28 shrink-0 sm:block"><PaletteArtwork colors={project.colors} motif={project.motif} /></span>
                <span className="min-w-0 flex-1">
                  <strong className="block text-base">{project.name}</strong>
                  <span className="mt-0.5 block">{project.stage === "ready" ? t("inventory.projectReady", "Ready to print") : t("inventory.projectPlanned", "Planned")}
                    {project.minutes > 0 && " · " + time(project.minutes)}</span>
                  <span className="mt-2 flex flex-wrap gap-1">
                    {(rackSlots ?? project.plan.slots).map((key, index) => key && (
                      <span key={key} title={formatSpoolReference(project.plan.rolls[key])}
                        className={`inline-flex items-center gap-1 rounded-lg border px-1.5 py-1 ${changes.includes(index) ? "border-amber-500/70" : "border-emerald-500/60"}`}>
                        <InventorySwatchChip swatchColor={key} className="size-4 rounded-full" />
                        {`A${index + 1}`}
                        {changes.includes(index) ? <Replace size={13} aria-label={loads} /> : <Check size={13} aria-hidden="true" />}
                      </span>
                    ))}
                  </span>
                </span>
                <ArrowRight size={16} className="shrink-0" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
        {review.length > 0 && <>
          <h3 className="flex items-center gap-2 font-semibold text-rose-700 dark:text-rose-300">
            <AlertTriangle size={16} aria-hidden="true" />{t("inventory.queueReview", "Needs review")} · {review.length}
          </h3>
          {review.map(({ project, issues }) => (
            <button key={project.name} type="button" onClick={() => onLoad(project)}
              className="app-control-focus flex w-full items-center justify-between gap-2 rounded-xl border border-rose-500/40 p-3 text-left hover:bg-rose-500/5">
              <span className="min-w-0">
                <strong className="block text-sm">{project.name}</strong>
                {issues.map(issue => <span className="mt-1 flex items-center gap-1.5" key={issue.key}>
                  <InventorySwatchChip swatchColor={issue.key} className="size-4 shrink-0 rounded-full" />
                  {`A${project.plan.slots.indexOf(issue.key) + 1}`} · {issue.reason === "short" ?
                    t("inventory.amsShort", "Short by {weight}", { weight: formatDisplayGrams(issue.shortage ?? 0, locale, { maximumFractionDigits: 2 }) }) :
                    reasons[issue.reason]}
                </span>)}
              </span>
              <ArrowRight size={16} className="shrink-0" aria-hidden="true" />
            </button>
          ))}
        </>}
      </div>
    </section>
  );
}
