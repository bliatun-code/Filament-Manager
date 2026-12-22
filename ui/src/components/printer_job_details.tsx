import { useI18n } from "../lib/i18n";
import { formatDisplayInteger, formatDisplayNumber } from "../lib/number_display";
import type { PrinterLiveTelemetry } from "../lib/printer_live_telemetry";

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

export function PrinterJobDetails({ details }: { details: PrinterLiveTelemetry["jobDetails"] }) {
  const { t, locale } = useI18n();
  if (!details) return null;
  const { gcode_file: file, plate_index: plate, current_layer: current, total_layers: total } = details;
  if (!file && plate == null && current == null && total == null && details.planned_weight_g == null) return null;
  return (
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
  );
}
