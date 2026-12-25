import { useI18n } from "../lib/i18n";
import { readTargets, productionTargets } from "../lib/inventory_plate_targets";
import { projectHistory } from "../lib/project_history";
import { profileModel, withoutEstimates } from "../lib/project_printer_choice";
import type { SelectedProject } from "../lib/tauri_project_client";
import { control, primary } from "./project_controls";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { ProjectStats } from "./project_history";

// A preview has no journal. Only the final confirmation archives the prior
// production and saves an explicit printer choice for the next one.
export function ProjectRunPlan({ planId, project, round, mismatch, pending, start, cancel }: {
  planId: string; project: SelectedProject; round: number; mismatch: boolean; pending: boolean;
  start: () => Promise<void>; cancel: () => void;
}) {
  const { t } = useI18n();
  const plates = mismatch ? withoutEstimates(project.plates) : project.plates;
  const plan = productionTargets(plates, {}, null, readTargets(planId));
  const first = plates.find(plate => plate.index === plan.next) ?? plates[0];
  const profile = profileModel(project.printer);
  const filaments = first?.materials.filter(m => m.grams !== 0) ?? [];
  return <section data-testid="plan-run" className="space-y-3 rounded-2xl border border-[var(--app-theme-subtle-border)] p-3">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <strong>{t("inventory.planRun", "Plan production run {number}", { number: round + 2 })}</strong>
      <button type="button" className={control} disabled={pending} onClick={cancel}>{t("common.cancel", "Cancel")}</button>
    </div>
    <ProjectStats plan={plan} history={projectHistory(plan)} />
    {first && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 [overflow-wrap:anywhere]">
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {plates.length === 1 ? t("printers.jobPlate", "Build plate") : t("inventory.plateNext", "Next plate")} {first.index}
        {filaments.slice(0, 12).map(m => <InventorySwatchChip key={m.id}
          className="size-4 rounded-full border" swatchColor={m.color} title={["#" + m.id, m.material, m.color].filter(Boolean).join(" · ")} />)}
        {filaments.length > 12 && <>+{filaments.length - 12}</>}
      </span>
      {mismatch ? <strong>{t("inventory.updateProfile", "Update the print profile")}</strong>
        : <span>{profile}{!!first.layers && <>{profile && " · "}{t("printers.jobTotalLayers", "Total layers")} {first.layers}</>}</span>}
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p>{t("inventory.confirmRun", "Archive this run and start again with the same target?")}</p>
      <button type="button" data-testid="new-round" className={primary} disabled={pending} onClick={() => void start()}>
        {t("inventory.newRun", "New run")}
      </button>
    </div>
  </section>;
}
