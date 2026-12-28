import { projectTitle } from "../lib/project_name";
import { BookOpen, Clock, Coins, Layers, NotebookPen, Weight } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { productionReport, type projectHistory } from "../lib/project_history";
import { PROJECT_NOTE_LIMIT, readRoundNote, saveRoundNote } from "../lib/project_rounds";
import type { Album } from "../lib/project_photos";
import type { SelectedProject } from "../lib/tauri_project_client";
import { useReportFormats } from "../lib/use_report_formats";
import { AppModal } from "./app_modal";
import { ModalHeader } from "./modal_chrome";
import { ProjectTimeline } from "./project_history";

type Props = {
  planId: string;
  displayName?: string;
  project: SelectedProject;
  album?: Album;
  history: ReturnType<typeof projectHistory>;
  round: number;
  sets: number;
};

export function ProjectMemory(props: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const title = t("inventory.projectMemories", "Project memories");
  const close = () => {
    if (!unsaved) setOpen(false);
    else document.getElementById("project-note-error")?.focus();
  };
  return <>
    <button type="button" aria-haspopup="dialog" data-testid="open-memory" onClick={() => setOpen(true)}
      className="app-control-focus app-soft-control inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 text-sm font-semibold">
      <BookOpen size={16} aria-hidden="true" />{title}
    </button>
    {open && createPortal(<AppModal closeOnBackdrop onBackdropClose={close}
      panelClassName="app-modal-panel flex max-h-[calc(100dvh-3rem)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border [overflow-wrap:anywhere]">
      <ModalHeader eyebrow={title + " · " + t("inventory.productionRun", "Production run") + " " + (props.round + 1)}
        title={projectTitle(props.project.filename, props.displayName)}
        closeLabel={t("common.close", "Close")} onClose={close} />
      <div data-testid="project-memory" className="space-y-4 overflow-y-auto overscroll-contain p-4 text-xs tabular-nums sm:p-6">
        {props.history.prints.length ? <MemoryContent {...props} onError={setUnsaved} /> : <>
          <RoundNote planId={props.planId} round={props.round} onError={setUnsaved} />
          <p>{t("inventory.noHistory", "No history events yet.")}</p>
        </>}
      </div>
    </AppModal>, document.body)}
  </>;
}

function MemoryContent({ project, album, history, sets, planId, round, onError }: Props & { onError: (failed: boolean) => void }) {
  const { t, locale } = useI18n();
  const { money, grams, duration } = useReportFormats();
  const { total, rows } = productionReport(history, project.plates, sets);
  const [selected, setSelected] = useState(0);
  const [issues, setIssues] = useState(false);
  const photos = (album?.images ?? []).map((image, i) => ({
    image, label: t("inventory.projectPhotos", "Project photos") + " " + (i + 1),
  }));
  if (album?.cover != null && photos[album.cover]) photos.unshift(...photos.splice(album.cover, 1));
  if (project.cover) photos.push({ image: project.cover, label: t("inventory.modelCover", "Cover") + " · 3MF" });
  for (const plate of project.plates) {
    if (plate.image && rows.some(row => row.index === plate.index)) {
      photos.push({ image: plate.image, label: t("printers.jobPlate", "Build plate") + " " + plate.index });
    }
  }
  const current = photos[selected] ?? photos[0];
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const period = date.formatRange(history.prints[history.prints.length - 1].at, history.prints[0].at);
  const jobs = t("printers.jobs", "Jobs");
  const approx = total.estimated ? "≈ " : "";
  const metrics = [
    { icon: Clock, label: t("inventory.printDuration", "Print time"), count: total.timed, value: duration(total.seconds) },
    { icon: Weight, label: total.estimated ? t("loans.estimatedUsedGrams", "Estimated used") : t("statistics.recordedMaterialConsumption", "Recorded material use"),
      count: total.weighed, value: approx + grams(total.grams) },
    { icon: Coins, label: t("statistics.materialCost", "Material cost"), count: total.priced, value: approx + money(total.costs) },
  ];
  const problems = history.prints.filter(p => p.defect || p.run?.failed);
  const outcomes = [
    { label: t("inventory.projectCompleted", "Completed"), count: total.completed, color: "bg-emerald-500" },
    { label: t("inventory.misprint", "Misprint"), count: total.rejected, color: "bg-amber-500" },
    { label: t("statistics.failedJobs", "Failed Jobs"), count: total.failed, color: "bg-rose-500" },
  ];
  return <>
    <div className="grid items-start gap-5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <div className={"grid h-[min(42dvh,64vw,380px)] place-items-center overflow-hidden rounded-2xl " +
          (current ? "bg-gradient-to-br from-slate-100 to-slate-300" : "project-art-empty")}>
          {current ? <img alt={current.label} className="h-[min(42dvh,64vw,380px)] w-full object-contain"
            src={"data:image/png;base64," + current.image} /> : <Layers size={48} className="text-slate-600" />}
        </div>
        {photos.length > 1 && <div className="mt-2 flex gap-2 overflow-x-auto p-1">
          {photos.map(({ image, label }, i) => <button key={label} type="button" aria-pressed={current === photos[i]}
            onClick={() => setSelected(i)} className="app-control-focus shrink-0 rounded-lg bg-slate-200 aria-pressed:ring-2 aria-pressed:ring-sky-500 aria-pressed:ring-offset-2">
            <img alt={label} loading="lazy" className="size-14 rounded-lg object-contain" src={"data:image/png;base64," + image} />
          </button>)}
        </div>}
      </div>
      <div className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <strong className="text-lg">{period}</strong>
          <span>{t("inventory.completeSets", "Complete sets")} · {sets}</span>
        </div>
        <dl className="divide-y divide-[var(--app-theme-subtle-border)] rounded-2xl bg-[var(--app-theme-subtle-background)] px-4">
          {metrics.map(({ icon: Icon, label, count, value }) => <div key={label} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <dt className="flex items-center gap-2 text-sm"><Icon size={17} aria-hidden="true" />{label}</dt>
            <dd className="ml-auto text-right text-lg font-semibold">{count ? value : "—"}
              {count > 0 && count < total.count && <span className="block text-xs font-normal">{jobs} · {count}/{total.count}</span>}
            </dd>
          </div>)}
        </dl>
        <div>
          <strong className="text-sm">{jobs} · {total.count}</strong>
          <div className="my-2 flex h-2 gap-px overflow-hidden rounded-full" aria-hidden="true">
            {outcomes.filter(o => o.count).map(o => <span key={o.label} className={o.color} style={{ flex: o.count }} />)}
          </div>
          {outcomes.map(o => <div key={o.label} className="flex items-center gap-2 py-1 text-sm">
            <span className={"size-2 rounded-full " + o.color} />{o.label}<strong className="ml-auto">{o.count}</strong>
          </div>)}
        </div>
      </div>
    </div>
    <RoundNote planId={planId} round={round} onError={onError} />
    {problems.length > 0 && <div className="flex flex-wrap gap-2">
      {[false, true].map(onlyIssues => <button type="button" key={String(onlyIssues)} aria-pressed={issues === onlyIssues}
        className="app-control-focus app-soft-control min-h-10 rounded-xl border px-3 font-semibold aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]"
        onClick={() => setIssues(onlyIssues)}>
        {onlyIssues ? t("inventory.printWaste", "Print waste") + " · " + problems.length : t("common.all", "All") + " · " + total.count}
      </button>)}
    </div>}
    <ProjectTimeline key={String(issues)} history={issues ? { ...history, prints: problems } : history} />
  </>;
}

function RoundNote({ planId, round, onError }: {
  planId: string; round: number; onError: (failed: boolean) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(() => readRoundNote(planId, round));
  const [previous] = useState(() => round ? readRoundNote(planId, round - 1) : "");
  const [failed, setFailed] = useState(false);
  const label = t("inventory.projectNote", "Project note");
  function update(value: string) {
    setText(value);
    const error = !saveRoundNote(planId, round, value);
    setFailed(error);
    onError(error);
  }
  return <section className="space-y-2 rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor="project-note" className="flex items-center gap-2 text-sm font-semibold">
        <NotebookPen size={17} aria-hidden="true" />{label}
      </label>
      <span>{text.length} / {PROJECT_NOTE_LIMIT}</span>
    </div>
    <textarea id="project-note" dir="auto" className="app-control-focus app-soft-control block min-h-24 w-full resize-y rounded-xl border p-3 text-sm leading-relaxed"
      rows={3} value={text} maxLength={PROJECT_NOTE_LIMIT} onChange={event => update(event.target.value)}
      placeholder={t("inventory.projectNoteHint", "What worked well? What would you change next time?")} />
    {failed ? <div id="project-note-error" role="alert" tabIndex={-1} className="flex flex-wrap items-center gap-3">
      {t("inventory.paletteSaveError", "Could not save changes.")}
      <button type="button" className="app-control-focus min-h-9 underline" onClick={() => update(text)}>{t("common.save", "Save")}</button>
      <button type="button" className="app-control-focus min-h-9 underline" onClick={() => {
        setText(readRoundNote(planId, round));
        setFailed(false);
        onError(false);
      }}>{t("common.restore", "Restore")}</button>
    </div> : <p>{t("inventory.localModels", "Saved in the current library")}</p>}
    {previous.trim() && <details className="border-t border-[var(--app-theme-subtle-border)] pt-2">
      <summary className="app-control-focus cursor-pointer py-2 font-semibold">{label} · {t("inventory.productionRun", "Production run")} {round}</summary>
      <p dir="auto" className="max-h-48 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed">{previous}</p>
    </details>}
  </section>;
}
