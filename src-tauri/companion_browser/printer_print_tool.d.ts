import type { IntegratedAms } from "./printer_ams_catalog.js";

export type PrintTool = {
  ams_index: number;
  tray_index: number;
  status: "docked" | "mounted" | "missing";
  diameter_mm?: number | null;
  wear?: number | null;
};

export function describePrintTool(
  slot: {
    ams_id: string;
    slot_index: number;
    live_print_tool?: PrintTool | null;
    live_mqtt_connected?: boolean | null;
    live_printer_last_seen_at?: string | null;
  },
  rack: IntegratedAms | null,
  locale: string,
  translate: (key: string, fallback: string) => string,
): { status: PrintTool["status"]; compact: string; label: string } | null;
