import type { SelectedProject } from "./tauri_project_client";
import type { PrinterLiveTelemetry } from "./printer_live_telemetry";

export function stem(name: string) {
  return name.trim().normalize("NFC").toLowerCase().replace(/(?:\.gcode)?\.3mf$|\.gcode$/, "");
}

// This identifies a candidate plate only. Different runs can reuse all of these names.
export function possiblePlate(project: SelectedProject | null, live: Pick<PrinterLiveTelemetry, "state" | "jobDetails" | "jobName"> | null) {
  if (!project || !live || (live.state !== "printing" && live.state !== "paused" && live.state !== "preparing")) return null;
  const index = live.jobDetails?.plate_index;
  const plate = project.plates.find(p => p.index === index);
  if (!index || !plate) return null;
  const weight = live.jobDetails?.planned_weight_g;
  if (weight != null && plate.grams != null && Math.round(weight * 100) !== Math.round(plate.grams * 100)) return null;
  // During preheat the previous filename can linger. Require a fresh,
  // plate-specific identity rather than a project-wide name alone.
  const base = stem(project.filename);
  const names = [live.jobName, live.jobDetails?.gcode_file].filter((v): v is string => !!v);
  if (live.state === "preparing" && !names.some(name => stem(name) === base + "_plate_" + index)) return null;
  return base && names.length && names.every(name => {
    const value = stem(name);
    return value === base || value === base + "_plate_" + index;
  }) ? index : null;
}
