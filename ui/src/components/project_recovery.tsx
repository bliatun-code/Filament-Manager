import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { readProductionLive } from "../lib/inventory_production_live";
import { loadLibrarySyncPageState, type LibrarySyncPageState } from "../lib/library_sync_state";
import { loadPrinterOverviewData } from "../lib/printer_data_source";
import { resolvePrinterBrandTone } from "../lib/printer_branding";
import type { RunReview } from "../lib/project_completion";
import type { SavedModel } from "../lib/project_library";
import { restoredReviews } from "../lib/project_recovery";
import { PrintColors } from "./print_review";

async function recover(source: LibrarySyncPageState, model: SavedModel, models: SavedModel[]) {
  const generation = source.clientTargetGeneration;
  const sameTarget = async () => {
    const current = await loadLibrarySyncPageState();
    return current.clientLibraryId === source.clientLibraryId && current.clientTargetGeneration === generation &&
      current.clientHostBaseUrl === source.clientHostBaseUrl && current.clientReadOnly === source.clientReadOnly;
  };
  if (generation == null || !await sameTarget()) return null;
  const overview = await loadPrinterOverviewData(source);
  if (overview.source !== "LIVE") throw new Error("Offline");
  let failed = false;
  const histories = [];
  for (const { printer } of overview.printers) {
    if (resolvePrinterBrandTone(printer.model) !== "bambu") continue;
    try {
      const config = await readProductionLive({ ...source, client: source.clientReadOnly, printerSourceLive: true },
        printer.id, undefined, true);
      if (config?.tls_trust_state === "TRUSTED" && config.runs) {
        histories.push({ printerId: printer.id, printer: printer.name, runs: config.runs });
      }
    } catch { failed = true; }
  }
  if (!await sameTarget()) return null;
  return { failed, reviews: restoredReviews(model, models, generation, histories, Date.now()) };
}

export default function ProjectRecovery({ source, model, models, title, open, close }: {
  source: LibrarySyncPageState; model: SavedModel; models: SavedModel[]; title: string;
  open: (review: RunReview) => void; close: () => void;
}) {
  const { t, locale } = useI18n();
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof recover>>>();
  useEffect(() => {
    let active = true;
    void recover(source, model, models).then(value => { if (active) setResult(value); },
      () => { if (active) setResult({ failed: true, reviews: [] }); });
    return () => { active = false; };
  }, [source, model, models, retry]);
  if (result === null || (result && !result.failed && !result.reviews.length)) return null;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return <aside data-testid="restored-prints" className="space-y-2 rounded-xl border border-sky-500/40 bg-sky-500/10 p-3">
    <div className="flex items-center justify-between gap-2">
      <strong role="status">{title} · {!result ? t("common.loading", "Loading...") :
        result.reviews.length ? t("inventory.threeMatch", "Possible match") : t("dashboard.printerLiveUnavailable", "Live status unavailable")}</strong>
      <button className="app-control-focus rounded-lg p-2" onClick={close} aria-label={t("common.close", "Close")}><X size={18} /></button>
    </div>
    {result?.failed && <button className="app-control-focus app-soft-control rounded-lg border p-2"
      onClick={() => { setResult(undefined); setRetry(retry + 1); }}>{t("common.refresh", "Refresh")}</button>}
    <div className="max-h-64 space-y-2 overflow-y-auto p-1">
      {result?.reviews.map(review => <div key={review.run.id} className="flex flex-wrap items-center gap-2">
        <span>{review.printer} · {t("printers.jobPlate", "Build plate")} {review.plate} · {date.format(Date.parse(review.run.finished))}</span>
        <PrintColors colors={review.run.colors} />
        <button className="app-control-focus app-primary-action ml-auto min-h-10 rounded-xl px-3" onClick={() => open(review)}>
          {t("inventory.reviewPrint", "Review print")}
        </button>
      </div>)}
    </div>
  </aside>;
}
