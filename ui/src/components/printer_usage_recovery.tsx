import { ContentState } from "./feedback_content";
import { FileBox, Link2 } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { formatDateTime } from "../lib/date_time";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams } from "../lib/number_display";
import { canRecover, checkedAgain, eligibleUsage, filePreview, findUsage, recordUsage, usageAttempt, usageKey, usageRun, waitForUsage,
  type UsageContext, type UsageJob, type UsagePreview } from "../lib/project_usage";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { control, primary } from "./project_controls";

type Props = UsageContext & {
  jobs: UsageJob[];
  changed: () => void;
  children?: (trigger?: ReactNode) => ReactNode;
};

type Status = "ready" | "reading" | "saving" | "mismatch" | "failed" | "unconfirmed" | "done";
type Review = { key: string; preview?: UsagePreview; status: Status };

// Always render the same stats row. Opening a review expands underneath it,
// without replacing the project editor or navigating away from the calendar.
export function UsageRecovery({ jobs, changed, children, db, source }: Props) {
  const { t, locale } = useI18n();
  const context = { db, source };
  const panel = useId();
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<string>();
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<Review>();
  const [refresh, setRefresh] = useState(0);
  const previews = useRef(new Map<string, UsagePreview>());
  const job = jobs.find(j => j.run.id === selected) ?? jobs[0];
  const key = job ? usageKey(context, job) : "";
  const active = useRef<{ key: string } | null>(null);
  const status = review?.key === key ? review.status : "ready";
  const preview = review?.key === key ? review.preview : undefined;
  const busy = status === "reading" || status === "saving";
  // Refresh changes the display to "reading" while the write is still
  // unconfirmed. Only a successful read of this exact job can clear it.
  const uncertain = status === "unconfirmed" || status === "failed" || (!!key && usageAttempt(key) === "unconfirmed");
  const caption = t("inventory.updateUsage", "Update usage");
  const grams = (value: number) => formatDisplayGrams(value, locale, { maximumFractionDigits: 2 });

  const getJobs = useEffectEvent(() => jobs);
  const updated = useEffectEvent(changed);
  const queue = JSON.stringify(jobs.map(item => usageKey(context, item)));
  useEffect(() => {
    const context = { db, source };
    const pending = getJobs();
    const job = pending.find(item => usageKey(context, item) === key);
    if (!key || !job) { setOpen(false); return; }
    let live = true;
    active.current = { key };
    const current = () => live && active.current?.key === key;
    async function load(job: UsageJob) {
      const waiting = usageAttempt(key) === "pending";
      if (waiting) {
        setReview({ key, status: "saving" });
        await waitForUsage(key);
        if (!current()) return;
      }
      const previous = usageAttempt(key);
      if (previous === "unconfirmed") {
        setReview({ key, status: "unconfirmed" });
        setOpen(true);
        return;
      }
      if (previous === "done") {
        setReview({ key, status: "done" });
        if (waiting) updated();
        return;
      }
      if (previous === "pending" || !canRecover(context)) return;
      const cached = previews.current.get(key);
      if (cached || (!open && (!job.project || previous))) {
        setReview({ key, status: "ready", preview: cached });
        return;
      }
      if (open) setReview({ key, status: "reading" });
      try {
        const found = await findUsage(context, job, !open, current);
        if (!current()) return;
        if (found) previews.current.set(key, found);
        if (found?.automatic && !previous) {
          setReview({ key, status: "saving" });
          const result = await recordUsage(context, job, found, true, current);
          if (!current()) return;
          setReview({ key, status: result ?? "ready", preview: found });
          if (result === "done") updated();
          if (result === "unconfirmed") setOpen(true);
        } else setReview({ key, status: "ready", preview: found });
      } catch {
        if (current()) setReview({ key, status: open ? "mismatch" : "ready" });
      }
    }
    // An older job requiring review must not prevent a verified job from
    // another machine from being filled in. Never fetch FTPS for file-only
    // candidates or while the user is reviewing a different print.
    async function process(first: UsageJob) {
      await load(first);
      if (open || !current() || !first.project || usageAttempt(key) === "unconfirmed") return;
      for (const next of pending) {
        const id = usageKey(context, next);
        if (id === key || usageAttempt(id) || previews.current.has(id)) continue;
        const found = await findUsage(context, next, true, current).catch(() => undefined);
        if (!current()) return;
        if (found) previews.current.set(id, found);
        if (!found?.automatic) continue;
        const result = await recordUsage(context, next, found, true, current);
        if (!current()) return;
        if (result === "done") { updated(); return; }
        if (result === "unconfirmed") { setSelected(next.run.id); return; }
      }
    }
    void process(job);
    return () => { live = false; active.current = null; };
  }, [key, queue, open, refresh, db, source]);

  function cancel() {
    if (uncertain || usageAttempt(key) === "unconfirmed") return;
    setOpen(false);
    setReview(undefined);
    previews.current.delete(key);
    if (!usageAttempt(key)) checkedAgain(key);
    trigger.current?.focus();
  }

  async function inspect(file: File) {
    const request = active.current;
    setReview({ key, status: "reading" });
    try {
      const next = await filePreview(job.run, file);
      if (active.current === request) setReview({ key, status: "ready", preview: next });
    } catch { if (active.current === request) setReview({ key, status: "mismatch" }); }
  }

  async function save() {
    const request = active.current;
    if (busy || !preview || request?.key !== key) return;
    setReview({ key, status: "saving", preview });
    const result = await recordUsage(context, job, preview, false, () => active.current === request);
    if (active.current !== request) return;
    setReview({ key, status: result ?? "ready" });
    if (result === "done") {
      setOpen(false);
      changed();
    }
  }

  async function check() {
    const request = active.current;
    setReview({ key, status: "reading" });
    try {
      const run = await usageRun(context, job.printerId, job.run.id, job.project);
      if (request !== active.current) return;
      if (!run || run.finished !== job.run.finished || run.plate !== job.run.plate) throw new Error("No current job");
      if (run.success && run.grams != null && run.grams > 0) {
        checkedAgain(key);
        db.printers.update({ run_usage: { [run.id]: [job.printerId, run] } });
        setReview({ key, status: "done" });
        changed();
      } else if (eligibleUsage(run)) {
        checkedAgain(key);
        previews.current.delete(key);
        setRefresh(n => n + 1);
      } else throw new Error("No current usage");
    } catch { if (request === active.current) setReview({ key, status: "failed" }); }
  }

  const button = job && status !== "done" && <button ref={trigger} type="button"
    aria-expanded={open} aria-controls={open ? panel : undefined} disabled={status === "saving"}
    className={"app-control-focus min-h-9 max-w-full rounded-lg text-left text-sm font-semibold text-sky-800 underline-offset-4 hover:underline dark:text-sky-300" +
      (children ? " after:absolute after:inset-0 after:rounded-xl" : "")}
    onClick={() => open && !uncertain ? cancel() : setOpen(true)}>
    {status === "saving" ? t("settings.librarySyncSaving", "Saving...") : caption}
  </button>;
  const row = children ? children(button) : button;
  if (status === "done" || (!job && review?.status === "done")) return <>{row}
    <p role="status" className="text-emerald-800 dark:text-emerald-300">{t("printers.usageRecovered", "Usage recorded. Spool balances are unchanged.")}</p></>;
  if (!job) return row;
  const heading = preview?.origin === "printer" ? t("inventory.printerCode", "G-code found on {printer}", { printer: job.printer })
    : preview?.origin === "project" ? t("inventory.projectCode", "G-code estimates from the project")
    : t("printers.jobFile", "G-code file");
  const fileLabel = t("printers.jobFile", "G-code file");
  const pickFile = <button type="button" disabled={busy} onClick={() => input.current?.click()}
    className={preview ? "app-control-focus inline-flex max-w-full items-center gap-1 rounded align-middle text-left underline decoration-dotted underline-offset-4" : control}
    title={fileLabel}>
    <FileBox size={16} className="shrink-0" aria-hidden="true" />{preview?.name ?? fileLabel}
  </button>;
  return <>{row}
    {children && <p className="flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
      <Link2 size={15} className="shrink-0" aria-hidden="true" />
      {t("printers.jobPlate", "Build plate")} {job.run.plate} · {job.printer} · {formatDateTime(job.run.finished, locale)}
    </p>}
    {open && <section id={panel} aria-label={caption} data-testid="usage-review"
      className="min-w-0 space-y-3 rounded-xl border border-sky-500/40 bg-sky-500/10 p-3 text-xs [overflow-wrap:anywhere] sm:p-4"
      onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); if (status !== "saving") cancel(); } }}>
      {jobs.length > 1 && <label className="grid gap-1">{t("printers.jobs", "Jobs")}
        <select className="app-control-focus app-soft-control min-h-10 min-w-0 max-w-full rounded-lg border px-2"
          value={job.run.id} disabled={busy} onChange={e => setSelected(e.target.value)}>
          {jobs.map(item => <option key={item.run.id} value={item.run.id}>
            {item.printer} · {formatDateTime(item.run.finished, locale)} · {t("printers.jobPlate", "Build plate")} {item.run.plate}
          </option>)}
        </select>
      </label>}
      <div className="flex flex-wrap justify-between gap-2 text-sm font-semibold">
        <h4>{heading}</h4>{preview && <span>{grams(preview.grams)}</span>}
      </div>
      <p>{preview ? pickFile : job.run.name} · {t("printers.jobPlate", "Build plate")} {job.run.plate} · {t("printers.jobTotalLayers", "Total layers")} {job.run.recovery_layers}</p>
      {preview && <ul className="flex flex-wrap gap-x-4 gap-y-2 tabular-nums">
        {preview.materials.map(m => m.grams != null && m.grams > 0 && <li key={m.id} className="flex items-center gap-1.5">
          <InventorySwatchChip className="size-4 shrink-0 rounded-full border" swatchColor={m.color} title={m.color ?? undefined} />
          <span>#{m.id} {m.material} · {grams(m.grams)}</span>
        </li>)}
      </ul>}
      {uncertain ? <div className="flex flex-wrap items-center justify-between gap-2">
        {busy ? <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>
          : <p role="alert">{status === "failed" ? t("printers.error.load", "Failed to load printer overview.")
            : t("settings.backupUnconfirmed", "The host did not confirm the change. Refresh and check before trying again.")}</p>}
        <button type="button" className={control} disabled={busy} onClick={() => void check()}>{t("common.refresh", "Refresh")}</button>
      </div> : <>
        {status === "mismatch" && <p role="alert">{t("printers.usageMismatch", "Could not verify usage. Check the selected print and the original .gcode.3mf file.")}</p>}
        {status === "reading" && <ContentState kind="loading">{t("common.loading", "Loading...")}</ContentState>}
        <input type="file" accept=".3mf" ref={input} hidden onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && !busy) void inspect(file);
        }} />
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-sky-500/25 pt-3">
          <p className="mr-auto min-w-0 flex-1 basis-44">{preview
            ? t("inventory.keepBalances", "Spool balances stay the same.")
            : t("printers.recordUsageHint", "Choose the original .gcode.3mf file to fill in print history. Spool balances stay the same.")}
            {db.target.base_url && (!preview || preview.file) && <> {t("printers.usageUpload", "Saving sends the file to the paired host for verification.")}</>}</p>
          <button type="button" className={control} disabled={status === "saving"} onClick={cancel}>{t("common.cancel", "Cancel")}</button>
          {!preview && pickFile}
          {preview && <button type="button" className={primary} disabled={busy} onClick={() => void save()}>
            {t("inventory.confirmUsage", "Confirm usage")}
          </button>}
        </div>
      </>}
    </section>}
  </>;
}
