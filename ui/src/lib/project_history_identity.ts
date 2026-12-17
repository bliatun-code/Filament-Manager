import { stem } from "./inventory_project_match";
import { historyPrinterKey, type HistoryPrinter } from "./project_printers";
import type { Change } from "./inventory_plate_plan";
import type { SelectedProject } from "./tauri_project_client";

// Match firmware task names, not user models like "flow calibration tower".
export function calibrationTask(value?: string | null) {
  return !!value && /^(?:auto_cali_for_user_param|auto_cali|auto_calibration|flow_cali|flowrate_cali|extrusion_cali|vibration_cali|bed_leveling)(?:_plate_\d+)?$/.test(stem(value));
}

function cleanLabel(value: string) {
  return value.trim().replace(/(?:\.gcode)?\.3mf$|\.gcode$/i, "").replace(/_plate_\d+$/i, "")
    .replace(/\+-\+/g, " - ").replace(/\.stl(?=\s*(?:\+|$))/gi, "").replace(/_+/g, " ").replace(/(\w)\+(?=\w)/g, "$1 ")
    .replace(/\s+/g, " ").trim();
}

// Slicer presets describe a process and can be shared by unrelated designs.
function designName(raw: string) {
  const text = cleanLabel(raw);
  const prefix = text.replace(/\b\d+(?:[.,]\d+)?\s*mm\s+layer\s*,\s*\d+\s+walls?\s*,\s*\d+(?:[.,]\d+)?\s*%\s+infill\b.*$/i, "")
    .replace(/[\s,+–-]+$/, "");
  const generic = /^(?:pla|asa|petg|abs|tpu|mouse ears|ams multi[- ]color|tree[- ]support|with supports|without supports|single plane|standard model|untitled|default|plate ?\d+|model ?\d*|print ?\d*)$/i;
  if (prefix.split(",").every(part => generic.test(part.trim()))) return "";
  return prefix;
}

export function historyDesign(project: SelectedProject) {
  return designName(project.filename) || designName(project.historyName ?? "");
}

export function historyTitle(project: SelectedProject, run: Change["run"], saved: number, printer?: string | null) {
  const name = historyDesign(project);
  if (name) return name;
  const at = new Date(run?.finished ?? saved);
  const stamp = Number.isFinite(at.getTime()) ? new Date(at.getTime() - at.getTimezoneOffset() * 60000)
    .toISOString().slice(0, 16).replace("T", " ") : "";
  const rolls = run?.filaments?.map(label => label.replace(/^Bambu(?: Lab)?\s+/i, "")
    .replace(/\b(PLA|ABS|PETG|ASA|TPU)(?:\s+\1)+\b/gi, "$1").replace(/\s*\(\d{5}\)$/, ""));
  const material = rolls?.length ? [...new Set(rolls)].slice(0, 2).join(" + ") : "";
  return [material || printer || run?.printer || project.printer, stamp].filter(Boolean).join(" · ");
}

type Item = { project: SelectedProject; historyPrinter?: HistoryPrinter; status: string; round: number; displayName: string };

// Group for presentation only. Every card retains its own journal and photos.
export function historyGroups<T extends Item>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const { project } = item;
    const design = project.historyRun && item.status === "completed" && item.round === 0 && project.plates.length === 1
      ? historyDesign(project) : "";
    if (!design) continue;
    const key = JSON.stringify([historyPrinterKey(item), project.plates[0].index, project.modelDigest,
      ...[design, item.displayName].map(value => value.normalize("NFC").toLowerCase())]);
    const rows = groups.get(key) ?? [];
    rows.push(item);
    groups.set(key, rows);
  }
  const repeated = [...groups].filter(([, rows]) => rows.length > 1);
  const grouped = new Set(repeated.flatMap(([, rows]) => rows));
  return { repeated, singles: items.filter(item => !grouped.has(item)) };
}
