import { Clock3, CircleHelp } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useI18n } from "../lib/i18n";
import { paletteStorageKey } from "../lib/inventory_palette_library";
import { isProjectPhase } from "../lib/inventory_project_match";
import { formatDisplayInteger } from "../lib/number_display";
import type { PrinterLiveTelemetry } from "../lib/printer_live_telemetry";
import { projectSnapshot, subscribeProjects } from "../lib/project_monitor";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { LiveProjectPlate } from "./printer_job_details";

export default function DashboardProject({ target, printer, job }: {
  target: WishlistPurchaseTarget; printer: string; job: PrinterLiveTelemetry;
}) {
  const { t, locale } = useI18n();
  const snapshot = useSyncExternalStore(subscribeProjects, projectSnapshot);
  if (!snapshot || target.target_generation !== snapshot.generation ||
    paletteStorageKey(target.library_id, target.mode === "CLIENT", target.host_base_url, target.target_generation) !== snapshot.scope) return null;
  const match = snapshot.rows.find(row => row.printer_id === printer && row.plate === job.jobDetails?.plate_index &&
    row.name === job.jobName && row.file === (job.jobDetails?.gcode_file ?? null));
  if (!match || !isProjectPhase(job.state)) return null;
  const { required, covered, next, rolls, change_at, hold } = match.status;
  const title = t("nav.projects", "Projects");
  const completed = t("inventory.projectCompleted", "Completed");
  return <div data-testid="dashboard-project" className="mt-2 space-y-1.5 rounded-xl border border-sky-500/30 bg-sky-500/5 p-2 text-xs">
    <strong className="block">{title} · <LiveProjectPlate phase={job.state} index={match.plate} /></strong>
    <div className="flex items-center gap-2">
      <progress aria-label={title + " · " + completed} className="h-1.5 min-w-0 flex-1 accent-emerald-500" max={required} value={covered} />
      <span>{completed} <strong>{formatDisplayInteger(covered, locale)}/{formatDisplayInteger(required, locale)}</strong></span>
    </div>
    {next != null && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <strong>{t("inventory.plateNext", "Next plate")} · {formatDisplayInteger(next, locale)}</strong>
      {job.state === "printing" && change_at != null && change_at > Date.now() && <span>
        {t("inventory.plateChange", "Build plate change")} · {new Intl.DateTimeFormat(locale, { weekday: "short", hour:"2-digit", minute:"2-digit" }).format(change_at)}
      </span>}
      {rolls.map(roll => <span key={roll.reference + roll.color} className="inline-flex items-center gap-1">
        {roll.load ? t("inventory.queueLoads", "Roll loads") : t("settings.bambuLiveTrayLoaded", "Loaded")}
        <InventorySwatchChip swatchColor={roll.color} className="size-4 shrink-0 rounded-full border" />{roll.reference}
      </span>)}
    </div>}
    {hold === "current_print" && <div className="flex items-center gap-1 text-sky-800 dark:text-sky-300">
      <Clock3 className="shrink-0" size={14} aria-hidden="true" />
      <span>{t("inventory.plateNext", "Next plate")} · {t("inventory.waitingForPrint", "Waiting for current print")}</span>
    </div>}
    {hold === "review" && <div className="flex items-center gap-1 font-semibold text-amber-900 dark:text-amber-300">
      <CircleHelp className="shrink-0" size={14} aria-hidden="true" />{t("inventory.checkUpcomingPlates", "Check upcoming plates")}
    </div>}
  </div>;
}
