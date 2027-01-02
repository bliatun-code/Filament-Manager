import { withoutEstimates } from "../lib/project_printer_choice";
import { ProjectMemory } from "./project_memory";
import type { Album } from "../lib/project_photos";
import { PrintColors, PrintReview } from "./print_review";
import { ProjectEstimateReview } from "./project_estimate_review";
import { closedRounds, journalKey, previousRunIds } from "../lib/project_rounds";
import { ProductionReport } from "./production_report";
import { ProjectSchedule } from "./project_schedule";
import { ProjectOrder } from "./project_order";
import { plateOrder, readOrder, saveOrder } from "../lib/project_order";
import { projectMaterials } from "../lib/project_materials";
import { materialLabel, projectMaterialType } from "../lib/project_filament";
import { MaterialSummary, PlateReadiness } from "./project_materials";
import { ZoomIn, ZoomOut } from "lucide-react";
import { projectPrinters, subscribeJournal } from "../lib/project_preferences";
import { autoMatchPlate } from "../lib/project_auto_match";
import { projectHistory } from "../lib/project_history";
import { AutoLinkedPrint, ProjectTimeline } from "./project_history";
import { ProjectUsageStats } from "./project_usage_stats";
import type { UsageContext } from "../lib/project_usage";
import { productionTargets, readTargets, saveTargets } from "../lib/inventory_plate_targets";
import { PlateGoals } from "./inventory_plate_targets";
import { previousPlates, rememberPlate } from "../lib/inventory_plate_revision";
import { useLayoutEffect, useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import { formatPrintDuration } from "../lib/print_duration";
import { formatDisplayGrams } from "../lib/number_display";
import { linkedRun, printCount, recordPrint, reviewPrint, undoAutomaticPrint, type Defect, planKey, compareProjectRuns, type EstimateDifference,
  readJournal, saveChanges, stages, type Change, type Stage } from "../lib/inventory_plate_plan";
import type { StockShade } from "../lib/inventory_color_map";
import type { ProjectRun } from "../lib/tauri_printer_client";
import type { SelectedProject } from "../lib/tauri_project_client";
import type { StudioAssignments } from "./inventory_ams_studio";
import { InventorySwatchChip } from "./inventory_swatch_chip";

export function ProjectPlates({ project, onRemove, detail, scope, active, liveGrams, runs, printer, printerId, stock, assigned }: {
  detail?: {
    album?: Album;
    usage: UsageContext;
    changed: () => void;
    mismatch: boolean;
    photos: React.ReactNode;
    displayName: string;
    reviewId?: string;
    estimateReviews: (differences: EstimateDifference[]) => EstimateDifference[];
    planRun?: () => void;
    busyUntil?: number | null;
    livePlates?: SelectedProject["plates"];
    cost: (grams: number | null) => React.ReactNode;
    materials?: { reservations: ReadonlyMap<string, number>; slotLabels: StudioAssignments["slotLabels"]; printerId?: string; printerModel?: string } | null;
    refresh: () => void;
  };
  project: SelectedProject; onRemove?: () => void; scope: string | null;
  active: number | null; liveGrams?: number; runs?: ProjectRun[]; printer?: string; printerId?: string;
  stock: ReadonlyMap<string, StockShade>; assigned: StudioAssignments["assigned"];
}) {
  const { t, locale } = useI18n();
  const grams = (value: number) => formatDisplayGrams(value, locale, { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  const key = planKey(scope, project.digest);
  const indices = useMemo(() => project.plates.map(p => p.index).sort((a, b) => a - b), [project.plates]);
  const [round] = useState(() => closedRounds(key).length);
  const [past] = useState(() => previousRunIds(key, indices, round));
  const [journal, setJournal] = useState(() => readJournal(journalKey(key, round), indices));
  useLayoutEffect(() => subscribeJournal(scope, () => setJournal(readJournal(journalKey(key, round), indices))),
    [scope, key, round, indices]);
  const [previous] = useState(() => round ? new Map<number, Change[]>() : previousPlates(scope, project));
  const [failed, setFailed] = useState(false);
  const [goal, setGoal] = useState(() => readTargets(key));
  // Only planning uses the current printer estimate. Earlier attempts and
  // editable project data still refer to the saved revision.
  const plates = detail?.mismatch ? withoutEstimates(project.plates) : detail?.livePlates ?? project.plates;
  const printers = projectPrinters(scope);
  const displayJournal = printers ? Object.fromEntries(Object.entries(journal).map(([index, entries]) =>
    [index, entries.map(entry => entry.run ? { ...entry, run: printers.run(entry.run, Number(index)) } : entry)])) : journal;
  const plan = productionTargets(plates, displayJournal, active, goal);
  const [expanded, setExpanded] = useState<number | null>(null);
  const supply = detail?.materials && projectMaterials(plates, plan, { colors: stock, assigned, ...detail.materials });
  const [preference, setPreference] = useState(() => detail ? readOrder(key) : []);
  const order = supply && plateOrder(plan, supply, preference);
  const { stage, remaining, next } = plan;
  const { attempts, differences } = useMemo(() => compareProjectRuns(project, runs), [project, runs]);
  const warnings = detail?.estimateReviews(differences) ?? [];
  const timeline = detail && projectHistory(plan, attempts);
  const label = t("printers.jobPlate", "Build plate");
  const history = t("inventory.plateHistory", "Plate history");
  const labels = {
    planned: t("inventory.projectPlanned", "Planned"), completed: t("inventory.projectCompleted", "Completed"),
    waiting: t("inventory.plateWaiting", "Waiting for filament"), partial: t("inventory.platePartial", "Partially printed"),
  };
  const extraLabel = t("inventory.extraPrint", "Add a print");
  function persist(index: number, entries: Change[]) {
    const current = journalKey(key, round);
    const saved = round === closedRounds(key).length &&
      JSON.stringify(journal[index]) === JSON.stringify(readJournal(current, [index])[index]) &&
      saveChanges(current, index, entries);
    setFailed(!saved);
    if (saved) {
      window.dispatchEvent(new Event("fm-project-changed"));
      setJournal({ ...journal, [index]: entries });
      detail?.changed();
      const plate = project.plates.find(p => p.index === index);
      if (plate) rememberPlate(scope, project, plate);
    }
  }
  function update(index: number, status: Stage, run?: ProjectRun, extra = false, defect?: Defect) {
    const change: Change = { stage: status, at: Date.now(), defect };
    if (run && !printer) return;
    if (run && printer) change.run = linkedRun(run, printer, printerId);
    const completingCopy = !run && status === "completed" && !!plan.rows.get(index)?.missing;
    persist(index, recordPrint(journal[index] ?? [], change, extra || completingCopy));
  }
  const actions = {
    onReview: (index: number, position: number, reason: Defect | null) =>
      persist(index, reviewPrint(journal[index], position, reason)),
    onUndo: (index: number, position: number) => persist(index, undoAutomaticPrint(journal[index], position)),
  };
  const unlinked = (index: number) => {
    const row = plan.rows.get(index)!;
    return (attempts.get(index) ?? []).filter(run => !past.has(run.id) && !row.linked.has(run.id) && !row.failures.has(run.id));
  };
  // Keep the reviewed job pinned when another run arrives. Never replace
  // it with an older suggestion after the user has made a decision.
  const candidates = indices.flatMap(index => (attempts.get(index) ?? [])
    .filter(run => run.success).map(run => ({ index, run, at: Date.parse(run.finished) })))
    .filter(({ at }) => at <= Date.now() + 60000 && at >= Date.now() - 86400000)
    .sort((a, b) => b.at - a.at);
  const focus = candidates.find(c => c.run.id === detail?.reviewId);
  const newerWarning = warnings.length && candidates.length && Date.parse(warnings[0].run.finished) > candidates[0].at;
  const newest = detail?.reviewId ? focus : newerWarning ? undefined : candidates[0];
  const latest = detail && key && printer && newest && unlinked(newest.index).includes(newest.run) ? newest : null;
  const planned = latest ? project.plates.find(p => p.index === latest.index)?.materials : undefined;
  const color = planned?.length === 1 ? planned[0].color?.slice(0, 7).toUpperCase() : null;
  const compare = latest?.run.colors?.length === 1 && color && /^#[0-9A-F]{6}$/.test(color) &&
    color !== latest.run.colors[0].toUpperCase();
  function verdict(index: number, run: ProjectRun) {
    return <div className="flex flex-wrap items-center gap-1.5" key={run.id}>
      <button className="app-control-focus app-soft-control min-h-9 rounded-lg border px-2" type="button"
        disabled={!key} onClick={() => update(index, "completed", run)}>
        {t("inventory.plateLink", "Link as completed")}
      </button>
      {!!plan.rows.get(index)?.manual && <button type="button" className="app-control-focus app-soft-control min-h-9 rounded-lg border px-2"
        disabled={!key} onClick={() => update(index, "completed", run, true)}>+ {extraLabel}</button>}
      {key && <PrintReview context={printer + " · " + date.format(Date.parse(run.finished))}
        onReview={reason => { if (reason) update(index, "completed", run, true, reason); }} />}
    </div>;
  }
  return <section data-testid="project-plates" className="space-y-3 rounded-2xl border border-[var(--app-theme-subtle-border)] p-3">
    {!detail && <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">{project.filename}</h3>
        {project.printer && <p>{project.printer}</p>}
      </div>
      {onRemove && <button type="button" className="app-control-focus app-soft-control min-h-10 rounded-xl border px-3 font-semibold" onClick={onRemove}>
        {t("common.remove", "Remove")}
      </button>}
    </div>}
    {timeline && detail && <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--app-theme-subtle-background)] px-3 py-2 text-sm">
      <strong className="mr-auto">{t("inventory.productionRun", "Production run")} {round + 1}</strong>
      {key && <ProjectMemory displayName={detail.displayName} planId={key} project={project} album={detail.album} history={timeline} round={round} sets={plan.readySets} />}
      {!!timeline.prints.length && detail.planRun && <button type="button" data-testid="new-round"
        className="app-control-focus app-soft-control min-h-9 rounded-lg border px-3 font-semibold"
        onClick={detail.planRun}>{t("inventory.newRun", "New run")}</button>}
    </div>}
    {!latest && !warnings.length && timeline?.prints[0] && <AutoLinkedPrint print={timeline.prints[0]} {...actions} />}
    {latest && <aside data-testid="review-print" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/40 bg-sky-500/10 p-3">
      <div role="status" className="space-y-1">
        <strong className="text-sm">{t("inventory.reviewPrint", "Review print")} · {label} {latest.index}</strong>
        <p>{autoMatchPlate(project, latest.run) === latest.index ? t("inventory.matchedEstimate", "Name, plate and G-code estimate match")
          : t("inventory.threeMatch", "Possible match")} · {printer} · {date.format(latest.at)}
          {latest.run.grams != null && " · " + (latest.run.estimated === false ? "" : "≈ ") + grams(latest.run.grams)}</p>
        {!!latest.run.colors?.length && <div className="flex flex-wrap gap-x-3 gap-y-1">
          {compare && <span>{t("inventory.projectPlanned", "Planned")} · <PrintColors colors={[color]} /></span>}
          <span>{t("printers.used", "Used")} · <PrintColors colors={latest.run.colors} /></span>
        </div>}
      </div>
      {verdict(latest.index, latest.run)}
    </aside>}
    {key && printer && warnings.length > 0 && <ProjectEstimateReview key={printerId} planId={key}
      printer={printer} items={warnings} verdict={verdict} />}
    {detail?.photos}
    <PlateGoals goal={goal} plan={plan} active={active} disabled={!key}
      stats={timeline && detail && <ProjectUsageStats {...detail.usage} project={project.digest!} plan={plan} next={order?.next} history={timeline} />}
      onSave={value => {
      const saved = saveTargets(key, value);
      setFailed(!saved);
      if (saved) { setGoal(value); detail?.changed(); window.dispatchEvent(new Event("fm-project-changed")); }
      return saved;
    }} />
    {!detail && <div className="flex flex-wrap items-center gap-3 font-semibold" role="status">
      <span>{label} · {labels.completed} · {indices.length - remaining.length}/{indices.length}</span>
      <span>{t("printers.jobs", "Jobs")} · {plan.jobs}</span>
      <span>{t("inventory.printsLeft", "Prints remaining")} · {plan.outstanding}</span>
      {next != null && <span className="rounded-lg bg-sky-500/10 px-2 py-1">{t("inventory.plateNext", "Next plate")} · {next}</span>}
    </div>}
    {detail && plan.future > 0 && <MaterialSummary supply={supply} refresh={detail.refresh} />}
    {(!key || failed) && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
    <div className={detail && timeline?.prints.length ? "grid gap-3 lg:grid-cols-[minmax(0,1fr)_19rem]" : undefined}>
    <div className={detail ? "grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] content-start gap-3" : "grid gap-2 sm:grid-cols-2 lg:grid-cols-4"}>
      {plates.map(plate => {
        const i = plate.index;
        const readiness = supply?.byPlate.get(i);
        const zoom = expanded === i;
        const printing = active === i && stage(i) === "planned";
        const events: Change[] = displayJournal[i] ?? [];
        const prior = !events.length && previous.get(i);
        const { attempts: copies, prints, count, used, missing, pending, target } = plan.rows.get(i)!;
        const estimated = prints.some(p => p.run?.estimated !== false);
        const recent = unlinked(i);
        const rejected = copies.filter(copy => copy.defect).length;
        const tone = active === i ? "border-sky-500" : stage(i) === "completed" ? "border-emerald-500" :
          stage(i) === "planned" ? "border-transparent" : "border-amber-500";
        return <article key={i} data-single={!!detail && project.plates.length === 1 && !!plate.image && !zoom} className={"min-w-0 space-y-2 rounded-xl border bg-[var(--app-theme-subtle-background)] p-3 " + tone + (zoom ? " col-span-full" : "")}>
          <div className="flex flex-wrap justify-between gap-1 font-semibold">
            <span>{label} {i}{plate.name && " · " + plate.name}</span>
            {count > 0 && target === 1 && <span data-testid="print-count" className="rounded-full bg-emerald-500/15 px-2 text-emerald-800 dark:text-emerald-300">{count}×</span>}
            {active === i && <span className="text-sky-800 dark:text-sky-300">{t("settings.bambuLiveTitle", "Bambu Live")}</span>}
          </div>
          {rejected > 0 && <p className="font-semibold text-amber-800 dark:text-amber-300">{t("inventory.misprint", "Misprint")} · {rejected}</p>}
          {target > 1 && <div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong data-testid="print-count">{count}/{target}</strong>
              <span>{t("inventory.remaining", "Remaining")} · {missing}</span>
            </div>
            <progress className="mt-1 block h-1.5 w-full accent-emerald-500" aria-label={label + " " + i}
              value={Math.min(count, target)} max={target} />
          </div>}
          {plate.image && (detail ? <button type="button" aria-expanded={zoom} aria-label={label + " " + i}
            className="app-control-focus relative block w-full overflow-hidden rounded-xl bg-slate-200"
            onClick={() => setExpanded(zoom ? null : i)}>
            <img loading="lazy" className={"w-full object-contain " + (zoom ? "h-[min(58vh,32rem)] cursor-zoom-out" : project.plates.length === 1 ? "h-72 cursor-zoom-in" : "h-48 cursor-zoom-in")}
              alt="" src={"data:image/png;base64," + plate.image} />
            <span className="pointer-events-none absolute right-2 bottom-2 rounded-lg bg-slate-900/75 p-2 text-white">
              {zoom ? <ZoomOut size={16} aria-hidden="true" /> : <ZoomIn size={16} aria-hidden="true" />}
            </span>
          </button> : <img className="h-28 w-full rounded-lg bg-slate-200 object-contain" alt="" src={"data:image/png;base64," + plate.image} />)}
          <div className="min-w-0 space-y-2">
          {readiness && detail?.materials && <PlateReadiness result={readiness} slots={detail.materials.slotLabels} />}
          {plate.materials.map(m => {
            const material = projectMaterialType(m);
            const rolls = stock.get(m.color?.slice(0, 7).toUpperCase() ?? "")?.rolls.filter(roll =>
              m.color && material && projectMaterialType(roll) === material && (roll.remainingGrams ?? 0) > 0);
            const slot = rolls?.map(roll => assigned.get(roll.id)).find(Boolean);
            return <div className="flex flex-wrap items-center gap-2" key={m.id}>
              <InventorySwatchChip className="size-4 shrink-0 rounded-full border" swatchColor={m.color} title={m.color ?? undefined} />
              <span>#{m.id} · {materialLabel(material, locale, m.material) || t("common.unknown", "Unknown")}</span>
              {m.grams != null && plate.materials.length > 1 && <span>{grams(m.grams)}</span>}
              {!detail && !!rolls?.length && <span className="ml-auto">{slot ? t("inventory.statusAssigned", "Assigned") + " · " + slot.printerName : t("inventory.statusInStock", "In stock")}</span>}
            </div>;
          })}
          <p>{active === i && liveGrams != null ? t("printers.plannedFilament", "Planned filament") + " · " + grams(liveGrams)
            : detail?.mismatch ? t("inventory.updateProfile", "Update the print profile") : plate.grams == null ? t("inventory.threeUnsliced", "No sliced estimates") : grams(plate.grams)}
            {plate.seconds != null && <> · {formatPrintDuration(plate.seconds, t)}</>}
          </p>
          {target > 1 && plate.grams != null && <p>
            {active === i ? t("inventory.afterCurrent", "After the current print") : t("inventory.remaining", "Remaining")} · {grams(pending * plate.grams)}
          </p>}
          {used != null && <p className="font-semibold">{estimated ? t("loans.estimatedUsedGrams", "Estimated used") : t("printers.used", "Used")} · {grams(used)}</p>}
          {prior === "changed" && <p className="font-semibold text-amber-800 dark:text-amber-300">{t("inventory.revisionChanged", "Plate changed or unverified")}</p>}
          {prior && prior !== "changed" && <button type="button" data-testid="restore-plate"
            className="app-control-focus app-soft-control min-h-10 w-full rounded-lg border px-2 font-semibold"
            onClick={() => persist(i, prior)}>
            {t("inventory.revisionRestore", "Same plate · Copy history")} · {labels[prior[prior.length - 1].stage]} ({printCount(prior).count}×)
          </button>}
          <select disabled={!key} className="app-control-focus app-soft-control min-h-10 w-full rounded-lg border px-1 font-semibold"
            aria-label={label + " " + i} value={printing ? "active" : stage(i)} onChange={event => update(i, event.target.value as Stage)}>
            {printing && <option disabled value="active">{t("inventory.projectActive", "In progress")}</option>}
            {stages.map(value => <option key={value} value={value}>{labels[value]}</option>)}
          </select>
          {count > 0 && <button type="button" data-testid="add-print" disabled={!key}
            className="app-control-focus app-soft-control min-h-9 w-full rounded-lg border px-2 font-semibold"
            onClick={() => update(i, "completed", undefined, true)}>+ {extraLabel}</button>}
          {recent.length > 0 && <details open={stage(i) !== "completed" && recent.some(r => r.success)}>
            <summary className="cursor-pointer font-semibold">{t("inventory.threeMatch", "Possible match")} · {recent.length}</summary>
            {recent.map(run => <div key={run.id} className="mt-2 space-y-1">
              <p>{printer} · {date.format(Date.parse(run.finished))} {run.grams != null && (run.estimated === false ? " · " : " · ≈ ") + grams(run.grams)} <PrintColors colors={run.colors} /></p>
              {run.success ? verdict(i, run) : <button type="button"
                className="app-control-focus app-soft-control min-h-9 rounded-lg border px-2" disabled={!key}
                onClick={() => update(i, stage(i), run)}>{t("inventory.linkFailed", "Link failed print")}</button>}
            </div>)}
          </details>}
          {events.length > 0 && <details>
            <summary className="cursor-pointer font-semibold">{history} · {events.length}</summary>
            <button type="button" disabled={!key} className="app-control-focus min-h-9 underline"
              onClick={() => persist(i, journal[i].slice(0, -1))}>{t("dashboard.lowStockUndo", "Undo")}</button>
            {events.slice().reverse().map((event, n) => <p key={n} className="mt-1">
              {event.defect ? t("inventory.misprint", "Misprint") + " · " + (event.defect === "color" ? t("inventory.wrongColor", "Wrong color") : t("inventory.otherDefect", "Other defect"))
                : event.reviewOf != null ? t("inventory.countCompleted", "Count as completed")
                : event.run?.failed ? t("printers.failed", "Failed") : labels[event.stage]} · {date.format(event.run ? Date.parse(event.run.finished) : event.at)}
              {event.run && " · " + (printers?.run(event.run).printer ?? event.run.printer)}{event.run?.grams != null && (event.run.estimated === false ? " · " : " · ≈ ") + grams(event.run.grams)}
            </p>)}
          </details>}
          </div>
        </article>;
      })}
    </div>
    {!!timeline?.prints.length && <ProjectTimeline history={timeline} {...actions} />}
    </div>
    {order && plan.future > 0 && (order.jobs.length > 1 || preference.length > 0 || project.plates.length > 1) && <ProjectOrder order={order} custom={preference.length > 0} onChange={ids => {
      const saved = saveOrder(key, ids);
      setFailed(!saved);
      if (saved) { setPreference(ids); window.dispatchEvent(new Event("fm-project-changed")); }
    }} />}
    {detail && <ProjectSchedule planId={key} order={order} plates={plates} busyUntil={detail.busyUntil} />}
    {timeline && <ProductionReport history={timeline} plates={project.plates} sets={plan.readySets} />}
    {plan.future > 0 && detail?.cost(plan.grams)}
    <p>{t("inventory.threeHint", "File colors do not indicate AMS slots.")}</p>
  </section>;
}
