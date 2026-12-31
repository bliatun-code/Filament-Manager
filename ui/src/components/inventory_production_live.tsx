import { possiblePlate } from "../lib/inventory_project_match";
import { withLivePrinterEstimate, type PrinterEstimate } from "../lib/project_printer_estimates";
import type { SelectedProject } from "../lib/tauri_project_client";
import { Clock3, Heater, Radio, Thermometer } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { buildDashboardPrinterPresentation } from "../lib/dashboard_printer_overview";
import { LiveProjectPlate, PrinterJobDetails } from "./printer_job_details";
import { parseDateTimeMs } from "../lib/date_time";
import { localMinute } from "../lib/inventory_print_calendar";
import { useI18n } from "../lib/i18n";
import { readProductionLive, type ProductionSource } from "../lib/inventory_production_live";
import { hasConfiguredMultiMaterial } from "../lib/printer_profiles";
import { usePrinterLiveFreshness } from "../lib/use_printer_live_freshness";
import type { BambuLiveIntegrationSettings, PrinterOverviewRow } from "../lib/tauri_client";
import { PrinterModelPreview } from "./printer_model_preview";

import type { RenderPlan } from "./inventory_production";
import type { ProjectRun } from "../lib/tauri_printer_client";

type LiveOptions = {
  liveEstimate?: PrinterEstimate;
  identity?: ReactNode;
  hint?: ReactNode;
  renderPlan: RenderPlan; project: SelectedProject | null; source: ProductionSource; gap: number; onStart?: (start: string) => void };

export function InventoryProductionLive({ printers, printerId, initialPrinterId, ...options }: LiveOptions & {
  printers: PrinterOverviewRow[];
  printerId?: string;
  initialPrinterId?: string;
}) {
  const { t } = useI18n();
  const [preferred, setPreferred] = useState<string | undefined>(initialPrinterId);
  const row = printerId || options.identity ? printers.find(item => item.printer.id === printerId)
    : printers.find(item => item.printer.id === preferred) ?? printers[0];
  return <div className="min-w-0 space-y-4">
    {!options.identity && row && !printerId && printers.length > 1 && <select value={row.printer.id}
      className="app-control-focus app-soft-control mb-2 min-h-10 max-w-full rounded-xl border px-3 text-sm"
      aria-label={t("printers.configuredPrinters", "Configured printers")}
      onChange={event => setPreferred(event.target.value)}>
      {printers.map(item => <option key={item.printer.id} value={item.printer.id}>{item.printer.name}</option>)}
    </select>}
    <LiveReadings row={row} {...options} />
  </div>;
}

function LiveReadings({ renderPlan, project, liveEstimate, row, source, gap, onStart, identity, hint }: LiveOptions & { row?: PrinterOverviewRow }) {
  const { t, locale } = useI18n();
  const printerId = row?.printer.id;
  const { client, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, printerSourceLive } = source;
  const history = !!project;
  // Keep the plan (including an open crop or unsaved draft) mounted as
  // printers appear and disappear. Only reuse telemetry for this exact target.
  const target = useMemo(() => ({ client, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, printerSourceLive, printerId, history }),
    [client, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, printerSourceLive, printerId, history]);
  type Readings = BambuLiveIntegrationSettings & { runs?: ProjectRun[] };
  const [received, setReceived] = useState<{ target: typeof target; value: Readings | null }>();
  const cached = client && !printerSourceLive;
  const config = !cached && received?.target === target ? received.value : undefined;
  const failed = config === null;
  usePrinterLiveFreshness(!!config?.enabled);
  useEffect(() => {
    if (cached || !printerId) return;
    const id = printerId;
    let closed = false;
    let busy = false;
    async function refresh() {
      if (document.hidden || busy || closed) return;
      busy = true;
      try {
        const next = await readProductionLive({
          client, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, printerSourceLive,
        }, id, undefined, history);
        if (!closed) setReceived({ target, value: next });
      } catch {
        if (!closed) setReceived({ target, value: null });
      } finally {
        busy = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      closed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [history, cached, client, clientHostBaseUrl, clientLibraryId, clientTargetGeneration, printerSourceLive, printerId, target]);
  const liveTitle = <span className="flex items-center gap-1.5 font-medium"><Radio size={15} aria-hidden="true" />{t("settings.bambuLiveTitle", "Bambu Live")}</span>;
  // Keep the selector or historical identity available without implying a
  // live connection to an unselected or no longer configured printer.
  if (!row) return <>{identity && <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--app-theme-subtle-border)] px-3 py-2">
    {identity}{hint}
  </div>}{renderPlan(null)}</>;
  const { printer, slots } = row;

  const { stateLabel, tone, telemetry, progressPercent, jobName } = buildDashboardPrinterPresentation({
    printer: row, liveConfig: config ?? null, t, locale,
    syncSource: cached ? "client-cached" : client ? "client-live" : "local",
  });
  // Recheck the separately refreshed detail card. A stale observation, a
  // different plate or a conflicting mapping must not inherit the last slice.
  const view = project && liveEstimate && !client && config?.enabled && config.tls_trust_state === "TRUSTED" &&
    telemetry?.state === "printing" && !telemetry.colorConflict && liveEstimate.profile === printer.model &&
    liveEstimate.index === telemetry.jobDetails?.plate_index && liveEstimate.grams === telemetry.jobDetails.planned_weight_g
    ? withLivePrinterEstimate(project, liveEstimate) : project;
  const candidate = possiblePlate(view, telemetry);
  const label = failed ? t("dashboard.printerLiveUnavailable", "Live status unavailable")
    : !cached && config === undefined ? t("common.loading", "Loading...")
    : stateLabel ?? t("dashboard.printerLiveDisabled", "Live connection is not enabled");
  const seen = parseDateTimeMs(config?.observed_state?.last_seen_at);
  const remaining = config?.observed_state?.remaining_minutes;
  const finish = telemetry?.state === "printing" && seen != null && remaining != null &&
    Number.isFinite(remaining) && remaining > 0 && remaining < 60000
    ? Math.ceil((seen + remaining * 60000) / 60000) * 60000 : null;
  const clock = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  // undefined means no current print. A paused job or missing ETA
  // needs an explicit planning time instead of assuming an idle machine.
  const busyUntil = telemetry?.state === "printing" || telemetry?.state === "paused" || telemetry?.state === "preparing"
    ? finish && finish > Date.now() ? finish : null
    : undefined;
  const next = finish && Number.isInteger(gap) && gap >= 0 && gap <= 1440 ? new Date(finish + gap * 60000) : null;
  const metrics = [
    [Thermometer, t("printers.liveTelemetryNozzle", "Nozzle"), telemetry?.nozzleTempLabel],
    [Heater, t("printers.liveTelemetryBed", "Bed"), telemetry?.bedTempLabel],
    [Thermometer, t("printers.liveTelemetryAmsHumidityShort", "AMS"), [telemetry?.amsTempLabel, telemetry?.humidityPercentLabel].filter(Boolean).join(" · ") || null],
  ] as const;
  return (
    <>
    <section data-testid="production-live" data-compact={!jobName && progressPercent == null && !telemetry?.remainingLabel && !telemetry?.jobDetails && !onStart} aria-label={t("settings.bambuLiveTitle", "Bambu Live")}
      className="flex flex-wrap items-center gap-4 rounded-2xl border border-sky-500/30 bg-sky-500/5 p-3 sm:px-4">
      <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
        <div className="project-printer-thumbnail w-16 shrink-0 [&>.printer-model-preview]:!w-full"><PrinterModelPreview model={printer.model} hasMultiMaterial={hasConfiguredMultiMaterial(slots)} compact /></div>
        <div className="project-printer-identity min-w-0 flex-1">
          {liveTitle}
          {identity ?? <strong className="my-0.5 block text-sm">{printer.name} · {printer.model}</strong>}
          <span className={failed || tone === "warning" ? "font-semibold text-amber-800 dark:text-amber-300" :
            tone === "success" ? "font-semibold text-emerald-800 dark:text-emerald-300" : ""}>
            {identity && tone === "success" && <span aria-hidden="true" className="mr-1.5 inline-block size-1.5 rounded-full bg-current align-middle" />}
            {label}
          </span>
        </div>
      </div>
      {(jobName || progressPercent != null || telemetry?.remainingLabel || telemetry?.jobDetails) && <div className="min-w-0 flex-[2_1_15rem]">
        <div className="flex items-center justify-between gap-2">
          <strong className="min-w-0 text-sm">{jobName || t("dashboard.currentJob", "Current print")}</strong>
          {progressPercent != null && <strong className="shrink-0 text-base">{telemetry?.progressLabel}</strong>}
        </div>
        {candidate && telemetry && <div data-testid="possible-plate" className="my-1 font-semibold text-sky-800 dark:text-sky-300">
          <LiveProjectPlate phase={telemetry.state} index={candidate} />
        </div>}
        {progressPercent != null && <div role="progressbar" aria-label={t("dashboard.printerPrintProgress", "Print progress")}
          aria-valuenow={progressPercent} aria-valuemin={0} aria-valuemax={100}
          className="mt-1.5 h-2 overflow-hidden rounded-full bg-[var(--app-theme-remaining-track)]">
          <div className="h-full rounded-full bg-sky-500 motion-safe:transition-[width]" style={{ width: `${progressPercent}%` }} />
        </div>}
        {telemetry?.remainingLabel && <p className="mt-1.5 flex items-center gap-1.5">
          <Clock3 size={14} aria-hidden="true" />{t("dashboard.printerRemaining", "{time} remaining", { time: telemetry.remainingLabel })}
        </p>}
        {telemetry?.jobDetails && <PrinterJobDetails conflict={telemetry.colorConflict} details={{
          ...telemetry.jobDetails, gcode_file: null, plate_index: candidate ? null : telemetry.jobDetails.plate_index,
        }} />}
      </div>}
      {metrics.some(([, , value]) => value) && <dl className="flex min-w-0 flex-wrap gap-2">
        {metrics.map(([Icon, name, value]) => value && <div key={name}
          className="rounded-xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-data-card-base)] px-3 py-2">
          <dt className="flex items-center gap-1"><Icon size={14} aria-hidden="true" />{name}</dt>
          <dd className="mt-1 text-sm font-semibold">{value}</dd>
        </div>)}
      </dl>}
      {hint && <div className="basis-full empty:hidden">{hint}</div>}
      {onStart && finish && next && new Date(localMinute(next)).getTime() === next.getTime() &&
        <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-sky-500/25 pt-2">
          <div className="min-w-0 flex-[1_1_16rem]">
            <strong>{t("inventory.plateChange", "Build plate change")} · {clock.format(finish)}</strong>
            <p className="mt-1">{t("inventory.plateQueueHint", "Estimated end of this plate plus the pause between prints. Only the project plan changes.")}</p>
          </div>
          <button type="button" data-testid="plate-queue-start" onClick={() => onStart(localMinute(next))}
            className="app-control-focus app-soft-control min-h-10 max-w-full rounded-xl border px-3 py-1 font-semibold">
            {t("inventory.plateQueueStart", "Use as queue start")} · {clock.format(next)}
          </button>
        </div>}
    </section>
    {renderPlan(candidate, config?.runs, printer.name, telemetry?.jobDetails?.planned_weight_g, printer.id, busyUntil,
      candidate && view !== project ? view?.plates : undefined)}
    </>
  );
}
