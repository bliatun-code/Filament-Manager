import { useSyncExternalStore } from "react";
import { useI18n } from "../lib/i18n";
import { paletteStorageKey } from "../lib/inventory_palette_library";
import type { PrinterLiveTelemetry } from "../lib/printer_live_telemetry";
import { projectSnapshot, subscribeProjects } from "../lib/project_monitor";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";
import { InventorySwatchChip } from "./inventory_swatch_chip";

export default function DashboardProject({ target, printer, job }: {
  target: WishlistPurchaseTarget; printer: string; job: PrinterLiveTelemetry;
}) {
  const { t, locale } = useI18n();
  const snapshot = useSyncExternalStore(subscribeProjects, projectSnapshot);
  if (!snapshot || target.target_generation !== snapshot.generation ||
    paletteStorageKey(target.library_id, target.mode === "CLIENT", target.host_base_url, target.target_generation) !== snapshot.scope) return null;
  const match = snapshot.rows.find(row => row.printer_id === printer && row.plate === job.jobDetails?.plate_index &&
    row.name === job.jobName && row.file === (job.jobDetails?.gcode_file ?? null));
  if (!match || (job.state !== "printing" && job.state !== "paused" && job.state !== "preparing")) return null;
  const { required, covered, next, rolls, change_at } = match.status;
  const title = t("nav.projects", "Projects");
  return <div data-testid="dashboard-project" className="mt-2 space-y-1.5 rounded-xl border border-sky-500/30 bg-sky-500/5 p-2 text-xs">
    <div className="flex flex-wrap justify-between gap-1">
      <strong>{title} · {t("inventory.threeMatch", "Possible match")}</strong>
      <strong>{covered}/{required}</strong>
    </div>
    <progress aria-label={title} className="block h-1.5 w-full accent-emerald-500" max={required} value={covered} />
    {next != null ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <strong>{t("inventory.plateNext", "Next plate")} · {next}</strong>
      {job.state === "printing" && change_at != null && change_at > Date.now() && <span>
        {t("inventory.plateChange", "Build plate change")} · {new Intl.DateTimeFormat(locale, { weekday: "short", hour:"2-digit", minute:"2-digit" }).format(change_at)}
      </span>}
      {rolls.map(roll => <span key={roll.reference + roll.color} className="inline-flex items-center gap-1">
        {roll.load ? t("inventory.queueLoads", "Roll loads") : t("settings.bambuLiveTrayLoaded", "Loaded")}
        <InventorySwatchChip swatchColor={roll.color} className="size-4 shrink-0 rounded-full border" />{roll.reference}
      </span>)}
    </div> : required - covered > 1 && <span>{t("inventory.queueReview", "Needs review")}</span>}
  </div>;
}
