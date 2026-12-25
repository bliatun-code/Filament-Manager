import { validRunDetails } from "./inventory_plate_plan";
import { readProductionLive } from "./inventory_production_live";
import type { LibrarySyncPageState } from "./library_sync_state";
import { historyMedia } from "./project_capture";
import type { PrinterMetadata } from "./project_printers";
import { encodeSource, type ProjectRepository } from "./project_repository";
import type { ProjectRun } from "./tauri_printer_client";
import type { PrinterMedia } from "./tauri_printer_media_client";
import { exchangeProjects, inspectProject, type ProjectPreview } from "./tauri_project_client";

export type UsageContext = { db: ProjectRepository; source: LibrarySyncPageState };
export type UsageJob = { printerId: string; printer: string; run: ProjectRun; project?: string };
type Plate = ProjectPreview["plates"][number];
type Slice = NonNullable<PrinterMedia["plate"]>;
type Stored = { file: { plate: Slice; layers: number }; compare_printer: boolean };
export type UsagePreview = {
  origin: "printer" | "project" | "file"; name: string; digest: string;
  grams: number; materials: Plate["materials"]; file?: File; automatic?: boolean;
};

const hash = /^[a-f0-9]{64}$/;
const base = (name: string) => name.replace(/(?:\.gcode)?\.3mf$/i, "");

export function eligibleUsage(run?: ProjectRun): run is ProjectRun {
  return !!run && run.success === true && typeof run.id === "string" && !!run.id.trim() &&
    typeof run.name === "string" && !!run.name.trim() && validRunDetails(run) && !run.grams &&
    run.planned_grams == null && Number.isFinite(Date.parse(run.finished)) && Number.isSafeInteger(run.plate) &&
    Number(run.plate) > 0 && Number.isSafeInteger(run.recovery_layers) && Number(run.recovery_layers) > 0;
}

export function canRecover({ source, db }: UsageContext) {
  return db.saveState === "saved" && !!source.clientLibraryId && source.clientLibraryId === db.target.expected_library_id &&
    Number.isSafeInteger(source.clientTargetGeneration) && source.clientTargetGeneration === db.target.target_generation &&
    (source.clientReadOnly ? !!source.clientHostWritePaired && !!source.clientHostBaseUrl &&
      source.clientHostBaseUrl === db.target.base_url : db.target.base_url === null);
}

export async function usageRuns(source: LibrarySyncPageState, id: string) {
  const config = await readProductionLive({ ...source, client: source.clientReadOnly, printerSourceLive: true }, id, undefined, true);
  if (config?.tls_trust_state !== "TRUSTED" || !Array.isArray(config?.runs)) throw new Error("Missing trusted history");
  return config.runs;
}

// The printer overview is intentionally limited to recent jobs. A linked
// project can still look up its exact session on the same authority.
export async function usageRun(context: UsageContext, printer: string, session: string, project?: string, recent?: ProjectRun[]) {
  const { db, source } = context;
  const runs = recent ?? await usageRuns(source, printer);
  if (!canRecover(context)) return;
  const run = runs.find(item => item.id === session);
  if (run || !project || !db.usageSupported) return run;
  const reply = await exchangeProjects<PrinterMetadata>(db.target, { op: "saved_print_usage", printer, session, project });
  const pair = reply?.run_usage?.[session];
  if (canRecover(context) && pair?.[0] === printer && pair[1]?.id === session) return pair[1];
}

export function usageKey({ db }: UsageContext, job: UsageJob) {
  return JSON.stringify([db.target.base_url, db.target.expected_library_id, db.target.target_generation,
    job.printerId, job.run.id, job.run.finished]);
}

function normalize(run: ProjectRun, plate: Slice, origin: "printer" | "project"): UsagePreview | undefined {
  if (!plate?.content_sha256 || !hash.test(plate.content_sha256) || !run.name || plate.plate_index !== run.plate ||
      typeof plate.file_name !== "string" || base(plate.file_name) !== base(run.name) ||
      !Number.isFinite(plate.weight_g) || plate.weight_g <= 0 || !Array.isArray(plate.filaments) ||
      !plate.filaments.length || plate.filaments.length > 256 ||
      plate.filaments.some(f => !Number.isSafeInteger(f?.filament_id) || f.filament_id < 1 ||
        !Number.isFinite(f.used_g) || f.used_g < 0) ||
      new Set(plate.filaments.map(f => f.filament_id)).size !== plate.filaments.length) return;
  const used = plate.filaments.filter(f => f.used_g > 0);
  const sum = used.reduce((mg, f) => mg + Math.round(f.used_g * 1000), 0);
  if (!sum || Math.abs(sum - Math.round(plate.weight_g * 1000)) > 10 * used.length) return;
  const materials = plate.filaments.map(f => ({ id: f.filament_id, grams: f.used_g, color: f.color, material: f.material }));
  return { origin, name: plate.file_name, digest: plate.content_sha256, grams: plate.weight_g, materials };
}

// Only exact files from two independent sources can be applied silently.
// A late import or a printer-only result always needs the user's review.
export function selectPreview(run: ProjectRun, stored?: Stored, printer?: Slice) {
  if (!eligibleUsage(run)) return;
  const project = stored?.file?.layers === run.recovery_layers && stored ? normalize(run, stored.file.plate, "project") : undefined;
  const fresh = printer && normalize(run, printer, "printer");
  if (!fresh) return project;
  if (!project) return fresh;
  if (project.digest !== fresh.digest || project.grams !== fresh.grams ||
      JSON.stringify(project.materials) !== JSON.stringify(fresh.materials)) {
    throw new Error("Conflicting G-code versions");
  }
  return stored?.compare_printer ? { ...fresh, automatic: true } : project;
}

export async function findUsage(context: UsageContext, job: UsageJob, background: boolean, current: () => boolean) {
  const { db, source } = context;
  if (!db.usageSupported || !canRecover(context) || !eligibleUsage(job.run)) return;
  const { printerId: printer, project, run } = job;
  const stored = project ? (await exchangeProjects<{ saved_usage?: Stored }>(db.target,
    { op: "saved_print_usage", printer, session: run.id, project })).saved_usage : undefined;
  if (!current() || !canRecover(context)) return;
  if (!stored?.compare_printer && (background || stored)) return selectPreview(run, stored);
  const media = await historyMedia(source, printer, run.id, "usage").catch(() => undefined);
  return selectPreview(run, stored, media?.label === run.id && media.status === "ready" ? media.plate : undefined);
}

export async function filePreview(run: ProjectRun, file: File): Promise<UsagePreview> {
  if (!eligibleUsage(run) || !run.name || !/\.gcode\.3mf$/i.test(file.name) || base(file.name) !== base(run.name))
    throw new Error("Expected matching sliced export");
  const source = await inspectProject(file);
  const plate = source.plates.find(item => item.index === run.plate);
  if (!source.digest || !hash.test(source.digest) || !plate?.grams || !Number.isFinite(plate.grams) || plate.grams <= 0 ||
      (plate.layers != null && plate.layers !== run.recovery_layers))
    throw new Error("Mismatched file");
  return { origin: "file", name: file.name, file, grams: plate.grams, materials: plate.materials, digest: source.digest };
}

// Retain uncertain writes across navigation. Only a fresh manual inspection
// may clear them. A late success on another target cannot unblock this one.
const attempts = new Map<string, "pending" | "unconfirmed" | "done" | "review">();
const waiters = new Map<string, Set<() => void>>();

// Navigating away and back while a write is in flight must observe its receipt
// instead of issuing a second write or leaving the new view stuck on Saving.
export function waitForUsage(key: string) {
  return new Promise<void>(resolve => {
    if (usageAttempt(key) !== "pending") return resolve();
    const pending = waiters.get(key) ?? new Set();
    pending.add(resolve);
    waiters.set(key, pending);
  });
}

const pendingKey = (key: string) => "fm:verify-usage:" + key;
function setAttempt(key: string, state: NonNullable<ReturnType<typeof attempts.get>>) {
  attempts.set(key, state);
  if (state !== "pending") {
    waiters.get(key)?.forEach(wake => wake());
    waiters.delete(key);
  }
  // A reload during an in-flight request is also an uncertain result. Avoid
  // storing printer credentials, file contents or the usage preview.
  try {
    if (state === "pending" || state === "unconfirmed") sessionStorage.setItem(pendingKey(key), "1");
    else sessionStorage.removeItem(pendingKey(key));
  } catch { /* The in-memory guard still protects navigation. */ }
}
export function usageAttempt(key: string) {
  if (attempts.has(key)) return attempts.get(key);
  try { if (sessionStorage.getItem(pendingKey(key))) return "unconfirmed" as const; } catch { /* No session storage. */ }
}
export function checkedAgain(key: string) {
  if (usageAttempt(key) !== "pending") setAttempt(key, "review");
}

export async function recordUsage(context: UsageContext, job: UsageJob, preview: UsagePreview,
  automatic: boolean, current: () => boolean) {
  const { db } = context;
  const { printerId: printer, run, project } = job;
  const key = usageKey(context, job);
  const state = usageAttempt(key);
  if ((state && (automatic || state !== "review")) || !current() || !canRecover(context) || !eligibleUsage(run) ||
      (automatic && (!project || !preview.automatic || preview.origin !== "printer"))) return;
  setAttempt(key, "pending");
  try {
    const base = { printer, session: run.id, digest: preview.digest };
    const request = preview.file ? { op: "record_print_usage", ...base, ...(db.usageSupported && project && { project }), plate: run.plate, layers: run.recovery_layers,
      source: encodeSource(preview.file.name, await preview.file.arrayBuffer()) }
      : { op: "confirm_print_usage", ...base, project, from_printer: preview.origin === "printer", automatic };
    if (!current() || !canRecover(context)) { setAttempt(key, "review"); return; }
    const reply = await exchangeProjects<PrinterMetadata & { recorded_usage?: string }>(db.target, request);
    if (reply?.recorded_usage !== run.id) throw new Error("PROJECT_WRITE_UNCONFIRMED");
    setAttempt(key, "done");
    db.printers.update(reply);
    return "done" as const;
  } catch (reason) {
    const uncertain = String(reason).includes("PROJECT_WRITE_UNCONFIRMED");
    setAttempt(key, uncertain ? "unconfirmed" : "review");
    return uncertain ? "unconfirmed" as const : "mismatch" as const;
  }
}
