import { lazy, Suspense, useState, type ReactNode } from "react";
import { Thermometer, Heater, Droplet } from "lucide-react";
import { dashboardOverviewStyles } from "../lib/dashboard_overview_styles";
import { usePrinterLiveFreshness } from "../lib/use_printer_live_freshness";
import { printerOrderKey, usePrinterDisplayOrder } from "../lib/printer_order";
import { derivePrinterSlotDisplayState, observedPrinterSlots } from "../lib/printer_slot_display";
import { useI18n } from "../lib/i18n";
import { printerBrandSurfaceStyle, resolvePrinterBrandTone } from "../lib/printer_branding";
import { buildDashboardPrinterPresentation } from "../lib/dashboard_printer_overview";
import { dashboardSyncTimeLocale } from "../lib/dashboard_sync_time";
import { parseDateTime } from "../lib/date_time";
import type { DashboardSyncSource } from "../lib/dashboard_data_source";
import { bambuMediaOptions, hasConfiguredMultiMaterial, integratedAmsForModel } from "../lib/printer_profiles";
import type { BambuLiveIntegrationEntry, PrinterOverviewRow } from "../lib/tauri_client";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";
import { formatGrams } from "../lib/weight_display";
import type { ResolvedTheme } from "../lib/theme_mode";
import { PrinterModelPreview } from "./printer_model_preview";
import { PrinterJobDetails } from "./printer_job_details";
import { PrinterSlotSummaryStrip } from "./printer_slot_summary_strip";

const DashboardProject = lazy(() => import("./dashboard_project"));
const DashboardPrinterMedia = lazy(() => import("./dashboard_printer_media").then(module => ({ default: module.DashboardPrinterMedia })));

export type DashboardPrinterOverviewProps = {
  printers: PrinterOverviewRow[];
  bambuLiveIntegrations: Record<string, BambuLiveIntegrationEntry["config"]>;
  resolvedTheme: ResolvedTheme;
  syncSource?: DashboardSyncSource;
  libraryTarget?: WishlistPurchaseTarget;
  libraryPauseMs?: () => number;
  preferenceTarget?: WishlistPurchaseTarget;
  inventorySummary?: ReactNode;
  onOpenBambuLiveSettings?: (printerId: string) => void;
};

const brandAccents = { bambu: "#00B140", prusa: "#F97316", generic: "#94A3B8" };
const stateToneClasses = {
  neutral: "border-slate-300/70 bg-white/60 text-slate-600 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-300",
  success: "border-emerald-500/30 bg-emerald-50 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-950/50 dark:text-emerald-200",
  warning: "border-amber-500/40 bg-amber-50 text-amber-900 dark:border-amber-400/30 dark:bg-amber-950/50 dark:text-amber-200",
};

export function DashboardPrinterOverview(props: DashboardPrinterOverviewProps) {
  const target = props.libraryTarget ?? props.preferenceTarget;
  const printers = usePrinterDisplayOrder(props.printers, printerOrderKey({
    clientReadOnly: target?.mode === "CLIENT",
    clientHostBaseUrl: target?.host_base_url,
    clientLibraryId: target?.library_id,
    clientTargetGeneration: target?.target_generation,
  }));
  const key = target ? "fm:dashboard:printer:" + JSON.stringify([target.mode, target.host_base_url, target.library_id, target.target_generation]) : "";
  return <ControlRoom key={key} {...props} printers={printers} storageKey={key} />;
}

function ControlRoom({
  printers, bambuLiveIntegrations, resolvedTheme, syncSource = "local", libraryTarget, libraryPauseMs, storageKey, inventorySummary, onOpenBambuLiveSettings,
}: DashboardPrinterOverviewProps & { storageKey: string }) {
  const { t, locale } = useI18n();
  const [preferred, setPreferred] = useState<string | null>(() => {
    try { return storageKey ? window.localStorage.getItem(storageKey) : null; } catch { return null; }
  });
  const selected = printers.find(row => row.printer.id === preferred) ?? printers[0];
  const id = selected?.printer.id;
  const liveConfig = bambuLiveIntegrations[id] ?? null;
  const connectedSource = syncSource === "local" || syncSource === "client-live";
  usePrinterLiveFreshness(connectedSource && !!liveConfig?.enabled && !!liveConfig.observed_state?.last_seen_at);
  if (!selected) return null;
  const { printer, slots, usage } = selected;
  const brand = resolvePrinterBrandTone(printer.model);
  const accent = brandAccents[brand];
  const { borderColor, ...brandSurface } = printerBrandSurfaceStyle(printer.model, "card", resolvedTheme);
  const presentation = buildDashboardPrinterPresentation({ printer: selected, liveConfig, syncSource, t, locale });
  const telemetry = presentation.telemetry;
  const trusted = connectedSource && liveConfig?.tls_trust_state === "TRUSTED";
  const observations = observedPrinterSlots(selected, bambuLiveIntegrations, trusted, trusted ? "LIVE" : "CACHED");
  const assignedSlots = slots.filter(slot => slot.spool_id || observations.has(slot.slot_id));
  const activeSlotIds = new Set<string>();
  if (trusted && telemetry?.state === "printing") {
    for (const slot of assignedSlots) {
      if (slot.live_mqtt_connected === false) continue;
      const state = derivePrinterSlotDisplayState({
        slot, liveConfig, liveTray: observations.get(slot.slot_id)?.tray ?? null, selectedTargetSpool: null,
        clientReadOnly: syncSource === "client-live", clientPrinterSource: "LIVE", locale, t, findSpoolById: () => null,
      });
      if (state.liveSlotInUse) activeSlotIds.add(slot.slot_id);
    }
  }
  const media = brand === "bambu" && trusted && liveConfig?.enabled && liveConfig.media_available === true && libraryTarget;
  const { camera, lanLiveview } = bambuMediaOptions(printer.model);
  const mediaIdentity = media && JSON.stringify([media.mode, media.host_base_url, media.library_id,
    media.target_generation, id, printer.model, liveConfig.media_identity?.connection]);
  const mediaLabel = camera ? t("settings.bambuLiveMediaEnabled", "Model and camera")
    : t("settings.bambuLiveModelImage", "Model image");
  const lastPrint = parseDateTime(usage.last_job_at);
  const metrics = ([
    [Thermometer, t("printers.liveTelemetryNozzle", "Nozzle"), telemetry?.nozzleTempLabel],
    [Heater, t("printers.liveTelemetryBed", "Bed"), telemetry?.bedTempLabel],
    [Droplet, t("printers.liveTelemetryAmsHumidityShort", "AMS"), [telemetry?.amsTempLabel, telemetry?.humidityPercentLabel ?? telemetry?.humidity?.toneLabel].filter(Boolean).join(" · ")],
  ] as const).filter(([, , value]) => value);
  const select = (printerId: string) => {
    setPreferred(printerId);
    try { if (storageKey) window.localStorage.setItem(storageKey, printerId); } catch { /* In-memory selection remains available. */ }
  };

  return (
    <div className="fm-control-room">
      <aside className="fm-control-rail">
        <div className="fm-printer-picker" role="group" aria-label={t("printers.configuredPrinters", "Configured printers")}>
          {printers.map(row => (
            <button type="button" key={row.printer.id} aria-pressed={row.printer.id === id}
              onClick={() => select(row.printer.id)} className="fm-printer-choice">
              <div className="shrink-0" aria-hidden="true">
                <PrinterModelPreview model={row.printer.model} hasMultiMaterial={hasConfiguredMultiMaterial(row.slots)} compact />
              </div>
              <span className="min-w-0"><strong>{row.printer.name}</strong>{" "}<small>{row.printer.model}</small></span>
            </button>
          ))}
        </div>
        {inventorySummary}
      </aside>
      <article className="fm-selected-printer" aria-label={printer.name}>
        <header className="fm-printer-heading" style={{ ...brandSurface, borderColor, borderLeftColor: accent }}>
          <PrinterModelPreview model={printer.model} hasMultiMaterial={hasConfiguredMultiMaterial(slots)} compact />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 className="break-words text-xl font-semibold tracking-tight">{printer.name}</h3>
              <span className={`inline-flex rounded-md border px-2 py-1 text-xs font-medium ${stateToneClasses[presentation.tone]}`}>
                {presentation.stateLabel ?? t("dashboard.printerManualSetup", "Manual setup")}
              </span>
            </div>
            <p className={`mt-1 text-xs ${dashboardOverviewStyles.muted}`}>{printer.model}</p>
          </div>
        </header>
        <div className={media ? "fm-job-area fm-job-with-media" : "fm-job-area"}>
          {media && mediaIdentity && <Suspense fallback={<p className="fm-monitor p-3 text-xs" role="status" aria-label={mediaLabel}>{t("dashboard.waitingForModelImage", "Waiting for the model image …")}</p>}>
            <DashboardPrinterMedia key={`${mediaIdentity}:${syncSource}`} viewKey={mediaIdentity}
              libraryPauseMs={libraryPauseMs}
              cameraSupported={camera} rtsps={lanLiveview} mediaLabel={mediaLabel}
              printerId={id} syncSource={syncSource} target={media} config={liveConfig} lastJob={lastPrint?.toISOString() ?? null} />
          </Suspense>}
          <div className="fm-print-readings">
            <div>
              <h4 className="fm-control-label">{presentation.jobName || presentation.progressPercent != null
                ? t("dashboard.currentJob", "Current print") : t("dashboard.printerHistory", "Print history")}</h4>
              {presentation.jobName && <p className="mt-1 text-base font-semibold [overflow-wrap:anywhere]">{presentation.jobName}</p>}
              {presentation.progressPercent != null && <div className="mt-2">
                <div className="fm-progress-label"><strong>{telemetry?.progressLabel}</strong>
                  {telemetry?.remainingLabel && <span>{t("dashboard.printerRemaining", "{time} remaining", { time: telemetry.remainingLabel })}</span>}
                </div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[var(--app-theme-remaining-track)]" role="progressbar"
                  aria-label={`${printer.name} · ${t("dashboard.printerPrintProgress", "Print progress")}`} aria-valuenow={presentation.progressPercent} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-full rounded-full motion-safe:transition-[width]" style={{ width: `${presentation.progressPercent}%`, backgroundColor: accent }} />
                </div>
              </div>}
              {telemetry?.jobDetails && <PrinterJobDetails details={telemetry.jobDetails} conflict={telemetry.colorConflict} />}
              {trusted && telemetry?.jobDetails?.plate_index != null && libraryTarget && <Suspense fallback={null}>
                <DashboardProject target={libraryTarget} printer={id} job={telemetry} />
              </Suspense>}
              {!presentation.jobName && presentation.progressPercent == null && lastPrint &&
                <time dateTime={lastPrint.toISOString()} className="mt-1 block font-semibold">{lastPrint.toLocaleString(dashboardSyncTimeLocale(locale), { dateStyle: "medium", timeStyle: "short" })}</time>}
              <p className={`mt-2 text-xs ${dashboardOverviewStyles.subtle}`}>{t("dashboard.printerUsageSummary", "{count, plural, one {# job} other {# jobs}} · {grams} used", {
                count: usage.total_jobs ?? 0, grams: formatGrams(usage.total_used_g ?? 0, "zero", locale),
              })}</p>
            </div>
            {metrics.length > 0 && <dl className="fm-temperature-grid">
              {metrics.map(([Icon, label, value]) => <div key={label}><dt><Icon size={14} aria-hidden="true" />{label}</dt><dd>{value}</dd></div>)}
            </dl>}
            {brand === "bambu" && syncSource === "local" && !liveConfig?.enabled &&
              <p className={`text-xs ${dashboardOverviewStyles.subtle}`}>{t("dashboard.printerLiveDisabled", "Live connection is not enabled")}</p>}
            {presentation.needsTrustReview && onOpenBambuLiveSettings && <button type="button" className="app-soft-control app-control-focus min-h-9 self-start rounded-lg border px-3 py-1.5 text-[13px] font-medium" onClick={() => onOpenBambuLiveSettings(id)}>
              {t("dashboard.printerTrustRequired", "Review live connection")}
            </button>}
          </div>
        </div>
        <section className="fm-filament-slots">
          <h4 className="fm-control-label">{observations.size ? t("printers.loadedSlots", "Loaded slots") : t("dashboard.printerAssignedFilament", "Assigned filament")}</h4>
          {assignedSlots.length > 0 || (integratedAmsForModel(printer.model) && hasConfiguredMultiMaterial(slots)) ?
            <PrinterSlotSummaryStrip detailed showTools={trusted && !!liveConfig?.enabled} activeSlotIds={activeSlotIds} model={printer.model} slots={slots} observations={observations} findSpoolById={() => null} /> :
            <p className={`text-xs ${dashboardOverviewStyles.subtle}`}>{t("dashboard.printerNoAssignedFilament", "No rolls assigned")}</p>}
        </section>
      </article>
    </div>
  );
}
