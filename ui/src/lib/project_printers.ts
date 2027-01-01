import { validRunDetails, type Change } from "./inventory_plate_plan";
import type { ProjectRun } from "./tauri_printer_client";
import type { SelectedProject } from "./tauri_project_client";

export type PrinterMetadata = {
  printer_names?: Record<string, string>;
  run_printers?: Record<string, string>;
  run_usage?: Record<string, [string, ProjectRun]>;
  run_cost_missing?: string[];
};

type Run = NonNullable<Change["run"]>;
export type HistoryPrinter = { id?: string; name: string | null };

function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function measuredUsage(job: ProjectRun) {
  return job.estimated === false && Number.isSafeInteger(job.grams) &&
    (job.plate === null ? !job.archived_plate && !job.plate_digest && job.planned_grams == null
      : Number.isSafeInteger(job.plate) && job.plate > 0);
}

// One directory per repository. The Host sends all current names and only
// journal-linked usage. Never infer an ID from a name.
export class ProjectPrinters {
  private names = new Map<string, string>();
  private readonly runs = new Map<string, string>();
  private readonly usage = new Map<string, [string, ProjectRun]>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  update({ printer_names, run_printers, run_usage, run_cost_missing }: PrinterMetadata) {
    let changed = false;
    if (printer_names) {
      const names = new Map(Object.entries(printer_names).filter(([id, name]) => valid(id) && valid(name)));
      changed = names.size !== this.names.size || [...names].some(([id, name]) => this.names.get(id) !== name);
      this.names = names;
    }
    for (const [run, id] of Object.entries(run_printers ?? {})) {
      if (valid(run) && valid(id) && this.runs.get(run) !== id) {
        this.runs.set(run, id);
        changed = true;
      }
    }
    // Partial pages and older Hosts can omit jobs. Only an explicit receipt
    // withdraws a cached price, leaving the job and saved journal intact.
    const missing = new Set(Array.isArray(run_cost_missing) ? run_cost_missing : []);
    for (const id of missing) {
      const cached = this.usage.get(id);
      if (cached?.[1].cost == null) continue;
      this.usage.set(id, [cached[0], { ...cached[1], cost: null }]);
      changed = true;
    }
    for (const [id, pair] of Object.entries(run_usage ?? {})) {
      if (!Array.isArray(pair)) continue;
      const [printer, job] = pair;
      if (missing.has(id) && job?.cost != null) continue;
      const pricedFailure = job?.success === false && job.cost != null && (job.estimated === true || measuredUsage(job));
      if (valid(printer) && valid(id) && job?.id === id && (job.success === true || pricedFailure) && job.grams != null && job.grams > 0 &&
          validRunDetails(job) && JSON.stringify(pair) !== JSON.stringify(this.usage.get(id))) {
        this.usage.set(id, pair);
        changed = true;
      }
    }
    if (changed) this.listeners.forEach(listener => listener());
    return changed;
  }

  private id(run: string, stored?: string) {
    return valid(stored) ? stored : this.runs.get(run);
  }

  run(run: Run, plate?: number): Run {
    const printerId = this.id(run.id, run.printerId);
    if (!printerId) return run;
    const pair = this.usage.get(run.id);
    const job = pair && pair[0] === printerId && pair[1].success === !run.failed && pair[1].finished === run.finished ? pair[1] : undefined;
    // Only a legacy measurement without a plate can use a Host-resolved owner.
    // All plate jobs require the printer ID saved in this journal.
    const measured = job && run.estimated === false && measuredUsage(job);
    const legacy = measured && job.plate === null &&
      (run.printerId === printerId || (run.printerId == null && this.runs.get(run.id) === printerId));
    const samePlate = job && run.printerId === printerId && (measured || (run.estimated === true && job.estimated === true)) &&
      plate != null && plate > 0 && Number.isSafeInteger(plate) && plate === job.plate;
    const matched = job && (legacy || samePlate) && run.grams === job.grams && run.cost == null;
    return { ...run, printerId, printer: this.names.get(printerId) ?? run.printer,
      ...(job?.success && job.estimated !== false && !run.grams && { grams: job.grams, estimated: job.estimated, seconds: job.seconds ?? run.seconds,
        colors: job.colors ?? run.colors, filaments: job.filaments ?? run.filaments, cost: run.cost ?? job.cost }),
      ...(matched && { ...(job.cost && Object.keys(job.cost).length > 0 && { cost: job.cost }),
        colors: run.colors?.length ? run.colors : job.colors,
        filaments: run.filaments?.length ? run.filaments : job.filaments }),
    };
  }

  // The printer in an attached 3MF is a slicer profile. Keep it separate
  // from the machine that produced the original history entry.
  history(project: SelectedProject, original?: Run): HistoryPrinter | undefined {
    if (!project.historyRun) return;
    const run = original?.id === project.historyRun ? original : undefined;
    const id = this.id(project.historyRun, valid(project.historyPrinterId) ? project.historyPrinterId : run?.printerId);
    return { id, name: (id && this.names.get(id)) ?? run?.printer ?? project.printer };
  }
}

// Keep legacy name groups separate from confirmed identities even when a
// display name happens to equal an ID.
export function printerKey(id?: string, name?: string | null) {
  return valid(id) ? "id:" + id : "name:" + (name ?? "");
}

export function historyPrinterKey({ project, historyPrinter }: { project: SelectedProject; historyPrinter?: HistoryPrinter }) {
  return printerKey(historyPrinter?.id ?? project.historyPrinterId, historyPrinter?.name ?? project.printer);
}
