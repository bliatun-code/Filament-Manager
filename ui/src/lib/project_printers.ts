import { validRunDetails, type Change } from "./inventory_plate_plan";
import type { ProjectRun } from "./tauri_printer_client";
import type { SelectedProject } from "./tauri_project_client";

export type PrinterMetadata = {
  printer_names?: Record<string, string>;
  run_printers?: Record<string, string>;
  run_usage?: Record<string, [string, ProjectRun]>;
};

type Run = NonNullable<Change["run"]>;
export type HistoryPrinter = { id?: string; name: string | null };

function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function measuredUsage(job: ProjectRun) {
  return job.estimated === false && job.plate === null && !job.archived_plate && !job.plate_digest &&
    job.planned_grams == null && Number.isSafeInteger(job.grams);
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

  update({ printer_names, run_printers, run_usage }: PrinterMetadata) {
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
    for (const [id, pair] of Object.entries(run_usage ?? {})) {
      if (!Array.isArray(pair)) continue;
      const [printer, job] = pair;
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
    // Only older measured AMS entries can use a Host-resolved session owner
    // instead of a stored ID. Sliced estimates still require the exact plate.
    const measured = job && run.estimated === false && measuredUsage(job) &&
      (run.printerId === printerId || (run.printerId == null && this.runs.get(run.id) === printerId));
    const sliced = job && run.printerId === printerId && run.estimated === true && job.estimated === true &&
      plate != null && plate > 0 && Number.isSafeInteger(plate) && plate === job.plate;
    const price = job && (measured || sliced) && run.grams === job.grams && run.cost == null &&
      job.cost && Object.keys(job.cost).length > 0;
    return { ...run, printerId, printer: this.names.get(printerId) ?? run.printer,
      ...(job?.success && job.estimated !== false && !run.grams && { grams: job.grams, estimated: job.estimated, seconds: job.seconds ?? run.seconds,
        colors: job.colors ?? run.colors, filaments: job.filaments ?? run.filaments, cost: job.cost }),
      ...(price && { cost: job.cost, colors: run.colors?.length ? run.colors : job.colors,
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
