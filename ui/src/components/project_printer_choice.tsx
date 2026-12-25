import { AlertTriangle } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { printerChoice } from "../lib/project_printer_choice";
import type { PrinterRow } from "../lib/tauri_printer_client";

type Choice = ReturnType<typeof printerChoice>;

export function ProjectPrinterChoice({ choice, printers, choose }: {
  choice: Choice; printers: PrinterRow[]; choose: (id: string) => void;
}) {
  const { t } = useI18n();
  const { mode, machines, selected } = choice;
  const names = selected ? selected.name + " · " + selected.model : machines.map(row => row.printer).join(" · ");
  const label = mode === "printed" ? t("inventory.printedOn", "Printed on")
    : mode === "printing" ? t("inventory.printingOn", "Printing on")
    : mode === "review" ? t("settings.printerName", "Printer name")
    : t("inventory.nextPrinter", "Printer for next print");
  return mode === "plan" && printers.length > 1 ? <label className="grid min-w-0 flex-[1_1_14rem] gap-1 max-sm:order-last max-sm:basis-full [overflow-wrap:anywhere]">
    <span className="font-medium">{label}</span>
    <select value={selected?.id ?? ""} data-testid="project-printer"
      className="app-control-focus app-soft-control h-10 w-full min-w-0 max-w-sm truncate rounded-xl border px-3 text-sm"
      onChange={event => choose(event.target.value)}>
      {!selected && <option value="" disabled>{t("inventory.choosePrinter", "Choose a printer")}</option>}
      {printers.map(row => <option key={row.id} value={row.id}>{row.name} · {row.model}</option>)}
    </select>
  </label> : <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
    <span className="block">{label}</span>
    <strong className="text-sm">{names}</strong>
  </div>;
}

export function ProjectPrinterHint({ choice, failed }: { choice: Choice; failed: boolean }) {
  const { t } = useI18n();
  if (failed) return <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>;
  const { mismatch, suggested, profile, model, selected } = choice;
  if (!selected || !profile) return null;
  if (mismatch && model) return <p role="status" className="flex items-start gap-2 font-medium text-amber-800 dark:text-amber-300">
    <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
    {t("inventory.printerMismatch", "This file is for {profile}. Select {model} in Bambu Studio and slice again before printing on {printer}.",
      { profile, model, printer: selected.name })}
  </p>;
  return suggested && <p>{t("inventory.suggestPrinter", "Suggested {printer} based on the {profile} profile.", { printer: selected.name, profile })}</p>;
}
