import type { RunReview } from "../lib/project_completion";
import { PrintColors } from "./print_review";
import { BellRing, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useI18n } from "../lib/i18n";
import { projectSnapshot, subscribeProjects } from "../lib/project_monitor";
import { InventorySwatchChip } from "./inventory_swatch_chip";

export default function PlateReminderBanner({ onReview }: { onReview?: (review: RunReview) => void }) {
  const { t, locale } = useI18n();
  const snapshot = useSyncExternalStore(subscribeProjects, projectSnapshot);
  const [hidden, setHidden] = useState<Set<number>>(() => new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  if (!snapshot) return null;
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  return <>
  {onReview && snapshot.reviews.map(review => {
    const id = JSON.stringify([review.scope, review.generation, review.run.id]);
    if (dismissed.has(id)) return null;
    return <aside key={id} data-testid="finished-print" className="surface-card mx-auto mt-3 flex w-[calc(100%-2rem)] max-w-[1500px] flex-wrap items-center gap-3 p-3 text-sm">
      <strong role="status">{review.printer} · {t("printers.jobPlate", "Build plate")} {review.plate} · {clock.format(Date.parse(review.run.finished))}</strong>
      <PrintColors colors={review.run.colors} />
      <button type="button" className="app-control-focus app-primary-action ml-auto min-h-9 rounded-lg px-3" onClick={() => onReview(review)}>
        {t("inventory.reviewPrint", "Review print")}</button>
      <button type="button" className="app-control-focus p-2" aria-label={t("common.close", "Close")} onClick={() => setDismissed(old => new Set(old).add(id))}><X size={18} /></button>
    </aside>;
  })}
  {snapshot.reminders.map(({ token, printer, status }) => {
    if (hidden.has(token) || !status.change_at || status.change_at <= Date.now()) return null;
    return <aside key={token} data-testid="plate-reminder"
      className="mx-auto mt-3 flex w-[calc(100%-2rem)] max-w-[1500px] items-center gap-3 rounded-xl border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm">
      <BellRing className="shrink-0 text-amber-700 dark:text-amber-400" size={19} aria-hidden="true" />
      <div role="status" aria-atomic="true" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 [overflow-wrap:anywhere]">
        <strong>{printer} · {t("inventory.plateChange", "Build plate change")} · {clock.format(status.change_at)}</strong>
        <span>{t("inventory.plateNext", "Next plate")} · <b>{status.next}</b></span>
        {status.rolls.map((roll, index) => <span key={index} className="inline-flex items-center gap-1.5">
          {roll.load ? t("inventory.queueLoads", "Roll loads") : t("settings.bambuLiveTrayLoaded", "Loaded")}
          <InventorySwatchChip swatchColor={roll.color} className="size-4 shrink-0 rounded-full border" />
          {roll.reference}
        </span>)}
      </div>
      <button type="button" className="app-control-focus rounded-lg p-2" aria-label={t("common.close", "Close") + " · " + printer}
        onClick={() => setHidden(previous => new Set(previous).add(token))}><X size={18} aria-hidden="true" /></button>
    </aside>;
  })}
  </>;
}
