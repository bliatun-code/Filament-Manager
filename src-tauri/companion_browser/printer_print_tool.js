import { formatLocaleNumber } from "./locale_format.js";
import { isIntegratedAmsUnit } from "./printer_ams_catalog.js";

// The tool can be mounted on the carriage while a different tray is highlighted.
// Never infer its position from the selected feeder or a cached assignment.
export function describePrintTool(slot, rack, locale, translate) {
  const tool = slot.live_print_tool;
  if (!tool || !rack || !isIntegratedAmsUnit(rack, slot.ams_id) ||
      tool.ams_index !== rack.unit_id || !Number.isInteger(tool.tray_index) ||
      tool.tray_index < 0 || tool.tray_index >= rack.slots || tool.tray_index + 1 !== slot.slot_index ||
      slot.live_mqtt_connected !== true) return null;
  const age = Date.now() - Date.parse(slot.live_printer_last_seen_at ?? "");
  if (!Number.isFinite(age) || age < -5000 || age > 300_000) return null;
  if (tool.status === "missing") {
    const label = translate("printers.printToolMissing", "No PrintTool");
    return { status: tool.status, compact: label, label };
  }
  if (tool.status !== "docked" && tool.status !== "mounted") return null;
  const status = tool.status === "mounted"
    ? translate("printers.printToolMounted", "Mounted")
    : translate("printers.printToolDocked", "Docked");
  const diameter = Number.isFinite(tool.diameter_mm) && tool.diameter_mm >= 0.1 && tool.diameter_mm <= 2
    ? formatLocaleNumber(tool.diameter_mm, locale, { style: "unit", unit: "millimeter", maximumFractionDigits: 2 })
    : null;
  const wear = Number.isFinite(tool.wear) && tool.wear >= 0
    ? `${translate("printers.printToolWear", "Wear")} ${formatLocaleNumber(tool.wear, locale)}` : null;
  return {
    status: tool.status,
    compact: [status, diameter].filter(Boolean).join(" · "),
    label: ["PrintTool", status, diameter, wear].filter(Boolean).join(" · "),
  };
}
