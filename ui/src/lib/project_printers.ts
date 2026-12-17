import type { Change } from "./inventory_plate_plan";
import type { SelectedProject } from "./tauri_project_client";

export type PrinterMetadata = {
  printer_names?: Record<string, string>;
  run_printers?: Record<string, string>;
};

type Run = NonNullable<Change["run"]>;
export type HistoryPrinter = { id?: string; name: string | null };

function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

// One directory per repository. The Host sends all current names, but only
// session links for legacy records on this page. Never infer an ID from a name.
export class ProjectPrinters {
  private names = new Map<string, string>();
  private readonly runs = new Map<string, string>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  update({ printer_names, run_printers }: PrinterMetadata) {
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
    if (changed) this.listeners.forEach(listener => listener());
    return changed;
  }

  private id(run: string, stored?: string) {
    return valid(stored) ? stored : this.runs.get(run);
  }

  run(run: Run): Run {
    const printerId = this.id(run.id, run.printerId);
    if (!printerId) return run;
    return { ...run, printerId, printer: this.names.get(printerId) ?? run.printer };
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
