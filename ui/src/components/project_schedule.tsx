import { Bell, CalendarDays, ChevronDown, Moon, Replace } from "lucide-react";
import { Fragment, useState } from "react";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { calendarStart, localMinute } from "../lib/inventory_print_calendar";
import { defaultLead, reminderOptions, projectSchedule, readTiming, saveTiming, type ProjectQueue } from "../lib/project_schedule";
import type { ProjectPreview } from "../lib/tauri_project_client";
import { InventorySwatchChip } from "./inventory_swatch_chip";

const field = "app-control-focus app-soft-control block min-h-9 min-w-0 max-w-full rounded-lg border px-2 text-sm";
const bars = ["bg-sky-400", "bg-teal-400", "bg-violet-400", "bg-amber-400", "bg-rose-400"];

export function ProjectSchedule({ planId, order, plates, busyUntil }: {
  planId: string | null;
  order?: ProjectQueue | null; plates: ProjectPreview["plates"]; busyUntil?: number | null;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState<string>();
  const [timing, setTiming] = useState(() => readTiming(planId));
  const [failed, setFailed] = useState(false);
  function update(patch: Partial<typeof timing>) {
    const next = { ...timing, ...patch };
    setTiming(next);
    const saved = saveTiming(planId, next);
    setFailed(saved === false);
    if (saved) window.dispatchEvent(new Event("fm-project-changed"));
  }
  const { gap, avoid, from, to } = timing;
  const [limit, setLimit] = useState(12);
  if (order?.next == null) return null;
  const auto = busyUntil === undefined ? Math.ceil(Date.now() / 60000) * 60000 : busyUntil;
  const first = manual == null ? auto : calendarStart(manual, 0)?.getTime();
  const busy = busyUntil !== undefined;
  const invalid = first == null || (busyUntil != null && first < busyUntil);
  const schedule = invalid ? null : projectSchedule(order, plates, first, gap ? Number(gap) : NaN,
    busy, avoid ? { from, to } : null, limit);
  const date = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const stamp = (at: number) => date.format(at) + " · " + clock.format(at);
  const change = t("inventory.plateChange", "Build plate change");
  const plate = t("printers.jobPlate", "Build plate");
  const start = t("inventory.calendarStart", "Start time");
  const between = t("inventory.calendarGap", "Between prints (min)");
  const quiet = t("inventory.avoidChanges", "Avoid changes daily");
  const night = t("inventory.calendarNight", "Night");
  const live = t("settings.bambuLiveTitle", "Bambu Live");
  const entries = schedule?.entries ?? [];
  const origin = first ?? 0;
  const span = (entries.at(-1)?.end ?? origin) - origin;
  const percent = (value: number) => 100 * value / span + "%";
  return <section data-testid="project-schedule" className="min-w-0 rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3">
    <button type="button" className="app-control-focus flex min-h-9 w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-lg text-left"
      aria-expanded={open} onClick={() => setOpen(!open)}>
      <strong className="flex items-center gap-2 text-sm"><CalendarDays size={17} aria-hidden="true" />
        {t("inventory.printCalendar", "Print calendar")}</strong>
      {entries[0]?.swap && <span>{change} · <strong>{stamp(entries[0].change)}</strong></span>}
      <span className="ml-auto">{t("inventory.productionFinish", "Queue finish")} · <strong data-testid="queue-finish">
        {schedule?.finish != null ? stamp(schedule.finish) : "—"}</strong></span>
      <ChevronDown className={open ? "rotate-180" : ""} size={16} aria-hidden="true" />
    </button>
    {entries.length > 0 && <div aria-hidden="true" className="relative mt-2 h-6 overflow-hidden rounded-lg bg-slate-400/20">
      {entries.map((entry, i) => {
        const prior = entries[i - 1]?.end ?? origin;
        const idle = entry.change - prior;
        return <Fragment key={i}>
          {entry.deferred && <span className="absolute inset-y-0 flex items-center justify-center gap-1 overflow-hidden whitespace-nowrap bg-indigo-400/15 font-semibold"
            style={{ left: percent(prior - origin), width: percent(idle),
              backgroundImage: "repeating-linear-gradient(120deg, transparent 0 6px, rgb(129 140 248 / 12%) 6px 9px)" }}>
            {idle / span > 0.35 && <><Moon size={13} />{clock.format(prior)} – {clock.format(entry.change)}</>}
          </span>}
          <span className={"absolute inset-y-0 flex min-w-px items-center justify-center overflow-hidden border-r border-slate-950/30 font-bold text-slate-950 " + bars[i % bars.length]}
            title={plate + " " + entry.index + " · " + stamp(entry.start) + " – " + stamp(entry.end)}
            style={{ left: percent(entry.start - origin), width: percent(entry.end - entry.start) }}>
            {(entry.end - entry.start) / span > 0.1 && entry.index}
          </span>
        </Fragment>;
      })}
    </div>}
    {open && <div className="mt-3 space-y-3">
      <div className="flex min-w-0 flex-wrap items-end gap-3">
        <label className="min-w-0 max-w-full space-y-1"><span>{busy ? change : start}</span>
          <input type="datetime-local" required className={field + " w-full"} min={busyUntil == null ? undefined : localMinute(new Date(busyUntil))}
            value={manual ?? (auto == null ? "" : localMinute(new Date(auto)))} onChange={e => setManual(e.target.value)} />
        </label>
        {busyUntil != null && <button type="button" className={field} aria-pressed={manual == null}
          onClick={() => setManual(undefined)}>{live} · {clock.format(busyUntil)}</button>}
        <label className="space-y-1"><span>{between}</span>
          <input type="number" min={0} max={1440} required value={gap} className={field + " w-24"} onChange={e => update({ gap: e.target.value })} />
        </label>
        <label className="min-w-0 space-y-1">
          <span className="flex items-center gap-1"><Bell size={14} aria-hidden="true" />
            {t("inventory.plateReminder", "Reminder before plate change")}</span>
          <select className={field} value={timing.lead ?? defaultLead} onChange={e => update({ lead: Number(e.target.value) })}>
            {reminderOptions.map(n => <option key={n} value={n}>{n ? n + " " + t("common.minutes", "min") : t("common.off", "Off")}</option>)}
          </select>
        </label>
        <fieldset className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="flex min-h-9 items-center gap-2 font-semibold">
            <input type="checkbox" checked={avoid} onChange={e => update({ avoid: e.target.checked })} />
            <Moon size={15} aria-hidden="true" />{quiet}
          </label>
          <input type="time" className={field} disabled={!avoid} value={from} aria-label={quiet + " · " + start} onChange={e => update({ from: e.target.value })} />
          <span>–</span>
          <input type="time" className={field} disabled={!avoid} value={to} aria-label={quiet + " · " + t("inventory.to", "To")} onChange={e => update({ to: e.target.value })} />
        </fieldset>
      </div>
      {failed && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
      {avoid && <p>{t("inventory.avoidChangesHint", "Prints can run through this period. Plate and roll changes wait until it ends.")}</p>}
      {!schedule && <p role="alert">{invalid ? busyUntil != null ? live + " · " + stamp(busyUntil)
        : t("statistics.periodDateInvalid", "Enter valid calendar dates.") : between + " · 0–1440" + (avoid ? " · " + quiet : "")}</p>}
      <ol className="max-h-[45vh] divide-y divide-[var(--app-theme-subtle-border)] overflow-y-auto">
        {entries.map((entry, i) => <li key={i} className="flex flex-wrap items-center gap-x-5 gap-y-1.5 py-2">
          <strong className="flex min-w-0 flex-[1_1_9rem] items-center gap-2 text-sm">
            <span className={"size-3 shrink-0 rounded-sm " + bars[i % bars.length]} />
            {plate} {entry.index}{entry.count > 1 && " · " + entry.copy + "/" + entry.count}
          </strong>
          <div className="flex min-w-0 flex-[2_1_16rem] flex-wrap items-center gap-1.5">
            {(entry.swap || entry.loads.length > 0) && <><Replace size={14} aria-hidden="true" />
              <strong>{stamp(entry.change)}</strong> {entry.swap && <span>· {change}</span>}</>}
            {entry.loads.length > 0 && <><span>· {t("inventory.queueLoads", "Roll loads")}</span>
              {entry.loads.map(roll => <span className="inline-flex items-center gap-1" key={roll.id}>
                <InventorySwatchChip className="size-3.5 shrink-0 rounded-full border" swatchColor={roll.color} />
                {formatSpoolReference(roll.id)}</span>)}</>}
            {(entry.night || entry.deferred) && <span className="inline-flex items-center gap-1 rounded-md bg-indigo-400/15 px-2 py-1">
              <Moon size={13} aria-hidden="true" />{entry.deferred ? from + "–" + to : night}</span>}
          </div>
          <span className="flex-[2_1_14rem] sm:text-right">{stamp(entry.start)} – {date.format(entry.start) !== date.format(entry.end)
            ? stamp(entry.end) : clock.format(entry.end)}</span>
        </li>)}
      </ol>
      {schedule?.missing != null && <p>{plate} {schedule.missing} · {t("inventory.calendarMissing", "Add a print time to continue the timeline.")}</p>}
      {schedule && schedule.total > 12 && <div className="flex flex-wrap items-center gap-2">
        <span>{t("printers.jobs", "Jobs")} · {entries.length}/{schedule.total}</span>
        {!schedule.missing && entries.length < Math.min(schedule.total, 10000) && <button type="button" className={field}
          onClick={() => setLimit(limit + 24)}>{t("inventory.showMoreHistory", "Show more")}</button>}
        {limit > 12 && <button type="button" className={field} onClick={() => setLimit(12)}>{t("inventory.showLessHistory", "Show fewer")}</button>}
      </div>}
    </div>}
  </section>;
}
