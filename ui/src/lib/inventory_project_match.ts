import type { SelectedProject } from "./tauri_project_client";
import type { PrinterLiveTelemetry } from "./printer_live_telemetry";
import type { ProjectRun } from "./tauri_printer_client";

export function stem(name: string) {
  return name.trim().normalize("NFC").toLowerCase().replace(/(?:\.gcode)?\.3mf$|\.gcode$/, "");
}

// Studio appends the actual plate label when the plate has a name. Keep
// numeric suffixes reserved so a custom label cannot contradict a plate ID.
export function namedPlateStem(base: string, label?: string | null) {
  const name = typeof label === "string" && label.trim().normalize("NFC").toLowerCase();
  return base && name && !/^plate_\d+$/.test(name) ? base + "_" + name : null;
}

type Evidence = Pick<ProjectRun, "name" | "file" | "plate" | "planned_grams">;

// Use the same identity checks while printing and when reviewing the log.
// Every reported name must agree. Weight can veto a match, never select one.
export function comparePlate(project: SelectedProject) {
  const base = stem(project.filename);
  return (job: Evidence, preparing = false) => {
    const names = [job.name, job.file].filter((v): v is string => typeof v === "string" && !!v).map(stem);
    if (!base || !names.length) return null;
    const specific = names.filter(name => name !== base);
    if (!specific.length && (preparing || job.plate == null)) return null;
    if (specific.some(name => !name.startsWith(base + "_"))) return null;

    // During preheat the previous plate number may still be visible. The
    // names must independently identify the same plate before we trust it.
    let match: SelectedProject["plates"][number] | undefined;
    for (const plate of project.plates) {
      if (!preparing && job.plate != null && plate.index !== job.plate) continue;
      const numbered = base + "_plate_" + plate.index;
      const named = namedPlateStem(base, plate.name);
      if (!specific.every(name => name === numbered || name === named)) continue;
      if (match || (job.plate != null && plate.index !== job.plate)) return null;
      match = plate;
    }
    if (!match) return null;
    const { index, grams: planned } = match;
    const reported = job.planned_grams;
    if (reported != null && planned != null) {
      if (!Number.isFinite(reported) || !Number.isFinite(planned) || reported <= 0 || planned <= 0) return null;
      if (Math.round(reported * 100) !== Math.round(planned * 100)) {
        return { kind: "different" as const, index, name: match.name, planned, reported };
      }
    }
    return { kind: "match" as const, index };
  };
}

export function plateMatcher(project: SelectedProject) {
  const compare = comparePlate(project);
  return (job: Evidence, preparing = false) => {
    const result = compare(job, preparing);
    return result?.kind === "match" ? result.index : null;
  };
}

export function isProjectPhase(state: PrinterLiveTelemetry["state"]) {
  return state === "printing" || state === "paused" || state === "preparing";
}

export function possiblePlate(project: SelectedProject | null, live: Pick<PrinterLiveTelemetry, "state" | "jobDetails" | "jobName"> | null) {
  if (!project || !live || !isProjectPhase(live.state)) return null;
  const details = live.jobDetails;
  if (!details?.plate_index) return null;
  return plateMatcher(project)({
    name: live.jobName, file: details.gcode_file, plate: details.plate_index, planned_grams: details.planned_weight_g,
  }, live.state === "preparing");
}
