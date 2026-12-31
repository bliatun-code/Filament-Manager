import { rememberProject } from "../lib/project_recents";
import { ProjectImport } from "./project_import";
import { saveModel } from "../lib/project_library";
import type { SelectedProject } from "../lib/tauri_project_client";
import type { ProjectRun } from "../lib/tauri_printer_client";
import type { StudioAssignments } from "./inventory_ams_studio";
import { ProjectPlates } from "./inventory_project_plates";
import { AlertTriangle, ArrowRight, CalendarDays, Clock3, Flag, Layers, ListOrdered, Moon, Replace } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import type { Project } from "../lib/inventory_ams_projects";
import type { StockShade } from "../lib/inventory_color_map";
import { printCalendar } from "../lib/inventory_print_calendar";
import type { printQueue } from "../lib/inventory_print_queue";
import { dayStart, productionDay } from "../lib/inventory_production";
import { formatDisplayGrams } from "../lib/number_display";
import { PaletteArtwork } from "./inventory_palette_preview";
import { PrintDayBar, PrintNumber } from "./inventory_print_calendar";
import { InventorySwatchChip } from "./inventory_swatch_chip";

const card = "min-w-0 rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3 sm:p-4";
const control = "app-control-focus app-soft-control inline-flex min-h-10 min-w-0 max-w-full items-center gap-2 rounded-xl border px-3 text-sm font-semibold";
const heading = "flex items-center gap-2 text-sm font-semibold";

export type RenderPlan = (active: number | null, runs?: ProjectRun[], printer?: string, liveGrams?: number,
  printerId?: string, busyUntil?: number | null, livePlates?: SelectedProject["plates"]) => ReactNode;

export function InventoryProduction({ scope, assigned, schedule, settings, stock, unit, onQueue, onLoad, children }: {
  scope: string | null;
  assigned: StudioAssignments["assigned"];
  children: (project: SelectedProject | null, render: RenderPlan) => ReactNode;
  schedule: ReturnType<typeof printQueue>;
  settings: { start: string; gap: string };
  stock: ReadonlyMap<string, StockShade>;
  unit?: string;
  onQueue: () => void;
  onLoad: (project: Project) => void;
}) {
  const { t, locale } = useI18n();
  const [saved, setSaved] = useState<string>();
  const [project, setProject] = useState<SelectedProject | null>(null);
  const { queue, review } = schedule;
  const calendar = useMemo(() => printCalendar(queue, settings.start, Number(settings.gap)), [queue, settings.start, settings.gap]);
  const [today, setToday] = useState(() => dayStart(new Date()));
  useEffect(() => {
    const timer = window.setInterval(() => setToday(dayStart(new Date())), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const [chosen, setChosen] = useState<number | "today">();
  const first = calendar?.days[0]?.date.getTime() ?? today;
  const selected = chosen === "today" ? today : chosen ?? first;
  const plan = calendar && productionDay(calendar, selected, stock);
  const dates = [...new Set([today, selected, ...(plan?.dates ?? [])])].sort((a, b) => a - b);
  const spansYears = dates.some(day => new Date(day).getFullYear() !== new Date(today).getFullYear());
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "short", day: "numeric", month: "short", year: spansYears ? "numeric" : undefined,
  });
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const grams = (amount: number) => formatDisplayGrams(amount, locale, { maximumFractionDigits: 2 });
  const stamp = (value: Date) => (dayStart(value) === selected ? "" : date.format(value) + " · ") + clock.format(value);
  const loads = t("inventory.queueLoads", "Roll loads");
  const plateChange = t("inventory.plateChange", "Build plate change");
  const jobs = t("printers.jobs", "Jobs");
  const night = t("inventory.calendarNight", "Night");
  const reviewLabel = t("inventory.queueReview", "Needs review");
  return (
    <section data-testid="production" className="mt-4 space-y-4 text-xs tabular-nums [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        <select className={control} value={selected} aria-label={t("inventory.printCalendar", "Print calendar")}
          onChange={event => setChosen(Number(event.target.value))}>
          {dates.map(day => <option key={day} value={day}>{date.format(day)}</option>)}
        </select>
        <button className={control} type="button" onClick={() => setChosen("today")}>
          <CalendarDays size={16} aria-hidden="true" />{t("inventory.productionToday", "Today")}
        </button>
        <ProjectImport scope={scope} project={project} control={control}
          onClear={() => { setProject(null); setSaved(undefined); }} onOpen={setProject} />
        {project && scope && <button type="button" className={control} disabled={saved === project.digest || saved === "saving"}
          onClick={async () => {
            setSaved("saving");
            try {
              await saveModel(scope, project);
              if (project.digest) rememberProject(scope, { kind: "model", id: project.digest, round: null });
              setSaved(project.digest);
            } catch { setSaved("error"); }
          }}>{saved === project.digest ? t("inventory.savedModel", "Saved in Projects") : t("inventory.saveProject", "Save project")}</button>}
        {(queue.length > 0 || review.length > 0) && <button className={control + " ml-auto"} type="button" onClick={onQueue}>
          <ListOrdered size={16} aria-hidden="true" />{t("inventory.printQueue", "Print queue")}
          <ArrowRight size={15} aria-hidden="true" />
        </button>}
      </div>
      {saved === "error" && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
      <p>{t("inventory.plateSaveHint", "Save changes in Bambu Studio first. Reopen the same file to see saved progress.")}</p>
      {children(project, (active, runs, printer, liveGrams, printerId) => project && <ProjectPlates key={project.digest ?? project.filename}
        scope={scope} liveGrams={liveGrams} project={project} active={active} runs={runs} printer={printer} printerId={printerId} stock={stock} assigned={assigned}
        onRemove={() => { setProject(null); setSaved(undefined); }} />)}
      {review.length > 0 && <button type="button" className="app-control-focus flex w-full items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-400/10 px-3 py-2 text-left" onClick={onQueue}>
        <AlertTriangle className="shrink-0" size={16} aria-hidden="true" />
        <strong>{reviewLabel} · {review.length}</strong>
        <span className="min-w-0 flex-1 truncate">{review.map(job => job.project.name).join(" · ")}</span>
        <ArrowRight size={14} aria-hidden="true" />
      </button>}
      {!queue.length ? <p className={card}>{t("inventory.productionEmpty", "No prints scheduled for this day.")}</p> :
        !calendar || !plan ? <button type="button" className={control} onClick={onQueue}>
        {t("inventory.calendarStart", "Start time")} · {reviewLabel}
      </button> : <>
        {calendar.missing && <button type="button" className={control} onClick={() => onLoad(calendar.missing.project)}>
          {calendar.missing.project.name} · {t("inventory.calendarMissing", "Add a print time to continue the timeline.")}
        </button>}
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4" aria-live="polite">
          <div className={card}>
            <span className="flex items-center gap-1.5"><Clock3 size={15} aria-hidden="true" />{jobs} · {plan.jobs.length}</span>
            <strong className="mt-1 block text-base sm:text-lg">{Math.floor(plan.minutes / 60)} {t("common.hoursShort", "h")} {plan.minutes % 60} {t("common.minutes", "min")}</strong>
          </div>
          <div className={card}>
            <span className="flex items-center gap-1.5"><Layers size={15} aria-hidden="true" />{t("printers.plannedFilament", "Planned filament")}</span>
            <strong data-testid="production-grams" className="mt-1 block text-base sm:text-lg">{grams(plan.demand.needed)}</strong>
          </div>
          <div className={card}>
            <span className="flex items-center gap-1.5"><Replace size={15} aria-hidden="true" />{loads}</span>
            <strong className="mt-1 block text-base sm:text-lg">{plan.loads}</strong>
          </div>
          <div className={card}>
            <span className="flex items-center gap-1.5"><Flag size={15} aria-hidden="true" />{t("inventory.productionFinish", "Queue finish")}</span>
            <strong className="mt-1 block text-base sm:text-lg">{calendar.finish ? <>{date.format(calendar.finish)} <span className="block sm:inline">{clock.format(calendar.finish)}</span></> : "—"}</strong>
          </div>
        </div>
        {plan.day && <div className={card}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className={heading}>{unit ?? t("inventory.amsStudio", "AMS Studio")} · {date.format(selected)}</h3>
            <span className="flex items-center gap-1"><Moon size={14} aria-hidden="true" />{night} · 22–06</span>
          </div>
          <PrintDayBar day={plan.day} queue={queue} />
        </div>}
        <div className="grid gap-4 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-3">
            {!plan.jobs.length && <p className={card}>{t("inventory.productionEmpty", "No prints scheduled for this day.")}</p>}
            {plan.jobs.map(({ job, index, start, end, night: overnight }) => (
              <button type="button" key={job.project.name} onClick={() => onLoad(job.project)}
                className="app-control-focus flex w-full items-center gap-3 rounded-2xl border border-[var(--app-theme-subtle-border)] p-3 text-left hover:bg-slate-500/10">
                <span className="hidden w-32 shrink-0 sm:block"><PaletteArtwork colors={job.project.colors} motif={job.project.motif} /></span>
                <span className="min-w-0 flex-1 space-y-2">
                  <span className="flex items-center gap-2"><PrintNumber index={index} /><strong className="text-base">{job.project.name}</strong></span>
                  <span className="flex flex-wrap items-center gap-1 font-semibold">{stamp(start)} – {stamp(end)}
                    {overnight && <Moon size={14} aria-label={night} />}</span>
                  <span className="flex flex-wrap gap-1">{(job.rackSlots ?? job.project.plan.slots).map((key, i) => key &&
                    <span key={key} className="inline-flex items-center gap-1 rounded-lg bg-slate-500/10 px-1.5 py-1">
                      <InventorySwatchChip swatchColor={key} className="size-4 rounded-full" />{`A${i + 1}`}
                    </span>)}</span>
                </span>
                <ArrowRight size={16} className="shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
          <div className="min-w-0 space-y-3">
            {plan.changes.length > 0 && <div className={card}>
              <h3 className={heading}><Replace size={16} aria-hidden="true" />{plateChange} · {loads}</h3>
              {plan.changes.map(({ job, time, plate }) => (
                <div className="mt-3 space-y-2" key={job.project.name}>
                  <strong className="flex flex-wrap items-center gap-2">{clock.format(time)}
                    {(time.getHours() < 6 || time.getHours() >= 22) && <Moon size={14} aria-label={night} />} · {plate ? plateChange : loads} · {job.project.name}
                  </strong>
                  <div className="flex flex-wrap gap-2">{job.loads.map(i => {
                    const key = (job.rackSlots ?? job.project.plan.slots)[i];
                    return key && <span key={i} className="flex items-center gap-1 rounded-lg border border-amber-500/60 px-2 py-1">
                      <InventorySwatchChip swatchColor={key} className="size-4 rounded-full" />
                      {`A${i + 1}`} · {formatSpoolReference(job.project.plan.rolls[key])}
                    </span>;
                  })}</div>
                </div>
              ))}
            </div>}
            {plan.demand.lines.length > 0 && <div className={card}>
              <h3 className={heading}>{t("inventory.productionMaterial", "Material for prints starting this day")}</h3>
              {plan.demand.lines.map(line => <div key={line.id} className="mt-3 flex items-center gap-2">
                <InventorySwatchChip swatchColor={line.key} className="size-7 shrink-0 rounded-lg" />
                <span className="min-w-0 flex-1">{line.roll?.colorName || line.key} · {formatSpoolReference(line.id)}</span>
                <strong>{grams(line.needed)}</strong>
              </div>)}
            </div>}
          </div>
        </div>
      </>}
    </section>
  );
}
