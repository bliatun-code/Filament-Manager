import { AlertTriangle, CheckCircle2, CircleHelp, Clock3, RefreshCw, Repeat2 } from "lucide-react";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams, formatDisplayInteger } from "../lib/number_display";
import { materialLabel, wideDiameterLabel } from "../lib/project_filament";
import type { projectMaterials, PlateSupply, Readiness } from "../lib/project_materials";
import { InventorySwatchChip } from "./inventory_swatch_chip";

type Supply = ReturnType<typeof projectMaterials>;
type FeedCheck = NonNullable<PlateSupply["lines"][number]["choice"]>["feedCheck"];

function useMaterialLabels() {
  const { locale, t } = useI18n();
  const grams = (units: number | null) => units == null ? "—" : formatDisplayGrams(units / 100, locale, { maximumFractionDigits: 2 });
  const short = (units: number) => t("inventory.amsShort", "Short by {weight}", { weight: grams(units) });
  const states = {
    ready: [t("inventory.projectReady", "Ready to print"), CheckCircle2, "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"],
    load: [t("inventory.queueLoads", "Roll loads"), Repeat2, "bg-sky-500/10 text-sky-800 dark:text-sky-300"],
    inUse: [t("inventory.waitingForPrint", "Waiting for current print"), Clock3, "bg-sky-500/10 text-sky-800 dark:text-sky-300"],
    review: [t("inventory.queueReview", "Needs review"), CircleHelp, "bg-amber-500/10 text-amber-900 dark:text-amber-300"],
    missing: [t("inventory.plateWaiting", "Waiting for filament"), AlertTriangle, "bg-rose-500/10 text-rose-800 dark:text-rose-300"],
  } as const;
  function feedHint(check: FeedCheck) {
    if (check === "diameter") return t("inventory.tpuWideFeed", "Check that the printer supports {diameter} TPU.",
      { diameter: wideDiameterLabel(locale) });
    if (check === "external") return t("inventory.tpuExternalFeed", "Use the EXT slot for soft TPU on this printer.");
    return null;
  }
  return { states, short, grams, t, locale, feedHint };
}

export function MaterialSummary({ supply, refresh }: { supply?: Supply | null; refresh: () => void }) {
  const { t, states, short, grams, locale, feedHint } = useMaterialLabels();
  const shortage = supply?.totals.every(line => line.shortage != null)
    ? supply.totals.reduce((sum, line) => sum + (line.shortage ?? 0), 0) : null;
  return <div data-testid="material-summary" className="flex items-start gap-2 rounded-xl border border-[var(--app-theme-subtle-border)] p-2">
    {supply ? <details className="min-w-0 flex-1">
      <summary className="cursor-pointer p-2 text-sm font-semibold">
        {t("inventory.projectDemand", "Upcoming needs")}
        {(Object.keys(states) as Readiness[]).map(key => {
          const plates = [...supply.byPlate].filter(([, row]) => row.state === key).map(([index]) => formatDisplayInteger(index, locale));
          const [label, Icon, tone] = states[key];
          return plates.length > 0 && <span key={key} className={"ml-2 inline-flex max-w-full items-center gap-1 rounded-lg px-2 py-1 align-middle text-xs " + tone}>
            <Icon className="shrink-0" size={14} aria-hidden="true" /><span>{label} · {t("printers.jobPlate", "Build plate")} {plates.join(", ")}</span>
          </span>;
        })}
        {!!shortage && <strong className="ml-2 inline-block text-xs text-rose-800 dark:text-rose-300">
          {t("inventory.total", "Total")} · {short(shortage)}
        </strong>}
      </summary>
      <div className="grid gap-2 p-2 sm:grid-cols-2 xl:grid-cols-4">
        {supply.totals.map(line => <div key={line.key} className="rounded-lg bg-[var(--app-theme-subtle-background)] p-3">
          <div className="flex flex-wrap items-center gap-2 font-semibold">
            <InventorySwatchChip className="size-4 rounded-full border" swatchColor={line.color} />
            {materialLabel(line.material, locale) || t("common.unknown", "Unknown")} {line.color}
          </div>
          {line.choice?.state === "ready" && <div className="mt-2 font-medium text-emerald-800 dark:text-emerald-300">
            <p>{t("inventory.rfidSlotLoaded", "Loaded")}{line.choice.slot?.liveExactMatch && <> · {t("inventory.rfidButton", "RFID")}</>} · {formatSpoolReference(line.choice.id)}</p>
            <p>{line.choice.slot?.spoolFilamentName} {line.choice.slot?.spoolColorName} · {grams(line.choice.free)}</p>
          </div>}
          <p className="mt-2">{line.amount == null ? t("inventory.threeUnsliced", "No sliced estimates")
            : <>{t("inventory.remaining", "Remaining")} · {grams(line.amount)}</>}</p>
          <p>{t("inventory.statusInStock", "In stock")} · {grams(line.available)}</p>
          {line.choice?.feedCheck && <p className="mt-2 text-amber-900 dark:text-amber-300">{feedHint(line.choice.feedCheck)}</p>}
          {!!line.shortage && <strong className="text-rose-800 dark:text-rose-300">{short(line.shortage)}</strong>}
        </div>)}
      </div>
    </details> : <span className="flex-1 p-2" role="status">{supply === null
      ? t("inventory.error.loadSpools", "Could not load inventory spools.") : t("common.loading", "Loading...")}</span>}
    <button className="app-control-focus app-soft-control grid size-9 shrink-0 place-items-center rounded-lg border" type="button"
      disabled={supply === undefined} title={t("common.refresh", "Refresh")} aria-label={t("common.refresh", "Refresh")} onClick={refresh}>
      <RefreshCw size={15} aria-hidden="true" />
    </button>
  </div>;
}

export function PlateReadiness({ result, slots }: { result: PlateSupply; slots: ReadonlyMap<string, string> }) {
  const { states, short, t, feedHint } = useMaterialLabels();
  const [label, Icon, tone] = states[result.state];
  const needsEstimate = result.state === "review" && result.lines.some(line => line.amount == null);
  return <div data-testid="plate-readiness" data-state={result.state} className={"space-y-1 rounded-lg p-2 " + tone}>
    <strong className="flex items-center gap-1.5"><Icon size={15} className="shrink-0" aria-hidden="true" />
      {needsEstimate ? t("inventory.threeUnsliced", "No sliced estimates") : label}
    </strong>
    {result.lines.map(({ choice, key, color, shortage, state }) => !choice && !shortage && result.lines.length === 1 ? null : <div key={key} className="flex flex-wrap items-center gap-1">
      {result.lines.length > 1 && <InventorySwatchChip className="size-3.5 rounded-full border" swatchColor={color} />}
      {choice ? <>
        {choice.state === "ready" && <span className="font-semibold text-emerald-800 dark:text-emerald-300">
          {t("inventory.rfidSlotLoaded", "Loaded")}{choice.slot?.liveExactMatch && <> · {t("inventory.rfidButton", "RFID")}</>}
        </span>}
        <span>{formatSpoolReference(choice.id)} {choice.slot?.spoolFilamentName} {choice.slot?.spoolColorName}</span>
        <span>{choice.slot ? slots.get(choice.slot.slotId) ?? t("inventory.statusAssigned", "Assigned")
          : t("inventory.statusInStock", "In stock")}</span>
      </> : shortage ? short(shortage) : states[state][0]}
      {choice?.feedCheck && <span className="basis-full">{feedHint(choice.feedCheck)}</span>}
    </div>)}
  </div>;
}
