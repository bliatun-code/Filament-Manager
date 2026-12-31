import { TriangleAlert } from "lucide-react";
import { integratedAmsForUnit } from "../../../src-tauri/companion_browser/printer_ams_catalog.js";
import { useI18n } from "../lib/i18n";
import { formatDisplayInteger, formatDisplayNumber, formatDisplayPercent } from "../lib/number_display";
import type { PrinterLiveTelemetry } from "../lib/printer_live_telemetry";
import type { projectSnapshot } from "../lib/project_monitor";

export type ProjectActivity = NonNullable<ReturnType<typeof projectSnapshot>>["activity"][number];

export function LiveProjectStatus({ job }: { job: ProjectActivity }) {
  const { t, locale } = useI18n();
  return <span data-testid="round-live" className="block w-full rounded-xl bg-sky-500/10 px-3 py-2 text-xs">
    <span className="flex flex-wrap justify-between gap-2 font-semibold">
      <span>{t("settings.bambuLiveTitle", "Bambu Live")} · {job.printer}</span>
      {job.progress != null && <span>{formatDisplayPercent(job.progress, locale)}</span>}
    </span>
    <LiveProjectPlate phase={job.phase} index={job.plate} />
    {job.progress != null && <span aria-hidden="true" className="mt-2 block h-1.5 overflow-hidden rounded-full bg-slate-400/25">
      <span className="block h-full rounded-full bg-sky-500" style={{ width: job.progress + "%" }} />
    </span>}
  </span>;
}

export function LiveProjectPlate({ phase, index }: { phase: PrinterLiveTelemetry["state"]; index: number }) {
  const { t, locale } = useI18n();
  const plate = formatDisplayInteger(index, locale);
  switch (phase) {
    case "printing": return t("inventory.printingPlate", "Printing plate {plate}", { plate });
    case "preparing": return t("inventory.preparingPlate", "Preparing plate {plate}", { plate });
    case "paused": return t("inventory.pausedPlate", "Plate {plate} paused", { plate });
    default: return null;
  }
}

export function PrinterJobDetails({ details, conflict }: {
  details: PrinterLiveTelemetry["jobDetails"];
  conflict?: PrinterLiveTelemetry["colorConflict"];
}) {
  const { t, locale } = useI18n();
  if (!details) return null;
  const { gcode_file: file, plate_index: plate, current_layer: current, total_layers: total } = details;
  if (!file && plate == null && current == null && total == null && details.planned_weight_g == null) return null;
  return <>
    {conflict && <div role="alert" className="my-2 flex min-w-0 items-start gap-2 rounded-lg border border-amber-500/60 bg-amber-400/10 p-2 text-sm text-amber-950 dark:text-amber-100">
      <TriangleAlert size={17} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <strong>{t("printers.amsColorConflict", "Check the AMS in Bambu Studio. Different colors are assigned to the same slot.")}</strong>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
          {conflict.colors.map(hex => <span key={hex} role="img" aria-label={hex} title={hex}
            className="size-4 rounded-full border border-current/50" style={{ backgroundColor: hex }} />)}
          <span aria-hidden="true">→</span>
          <span>{integratedAmsForUnit(conflict.ams - 1)?.name ?? "AMS " + formatDisplayInteger(conflict.ams, locale)} · {t("printers.slot", "Slot")} {formatDisplayInteger(conflict.slot, locale)}</span>
          {conflict.liveColor && <span role="img" aria-label={conflict.liveColor} title={conflict.liveColor}
            className="size-4 rounded-full border border-current/50" style={{ backgroundColor: conflict.liveColor }} />}
        </div>
      </div>
    </div>}
    <dl className="mt-1 flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
      {file && <div className="min-w-0 [overflow-wrap:anywhere]">
        <dt className="mr-1 inline font-medium">{t("printers.jobFile", "G-code file")}</dt>
        <dd className="inline">{file}</dd>
      </div>}
      {plate !== null && <div>
        <dt className="mr-1 inline font-medium">{t("printers.jobPlate", "Build plate")}</dt>
        <dd className="inline tabular-nums">{formatDisplayInteger(plate, locale)}</dd>
      </div>}
      {(current !== null || total !== null) && <div>
        <dt className="mr-1 inline font-medium">{current === null
          ? t("printers.jobTotalLayers", "Total layers") : t("printers.jobLayer", "Layer")}</dt>
        <dd className="inline tabular-nums">{[current, total].filter((n) => n !== null)
          .map((n) => formatDisplayInteger(n, locale)).join(" / ")}</dd>
      </div>}
      {details.planned_weight_g != null && <div>
        <dt className="mr-1 inline font-medium">{t("printers.plannedFilament", "Planned filament")}</dt>
        <dd className="inline tabular-nums">{formatDisplayNumber(details.planned_weight_g, locale, { style: "unit", unit: "gram", maximumFractionDigits: 2 })}</dd>
      </div>}
    </dl>
  </>;
}
