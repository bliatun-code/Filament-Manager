import { useState } from "react";
import { useI18n } from "../lib/i18n";
import { writeVersionedLocalPreference } from "../lib/local_preference_storage";
import { rate, readRate, type Rate } from "../lib/project_library";
import { formatStatisticsMoney } from "../lib/statistics_value_cost_model";

const field = "app-control-focus app-soft-control mt-1 block min-h-10 w-32 max-w-full rounded-lg border px-2";
export function ProjectPrice({ id, grams, currency, afterCurrent }: { afterCurrent: boolean; id: string; grams: number | null; currency: string }) {
  const { t, locale } = useI18n();
  const [saved, setSaved] = useState<Rate | null>(() => readRate(id));
  const [failed, setFailed] = useState(false);
  return <details className="rounded-xl border border-[var(--app-theme-subtle-border)] p-3 text-sm">
    <summary className="cursor-pointer font-semibold">{t("statistics.materialCost", "Material cost")} · {afterCurrent ? t("inventory.afterCurrent", "After the current print") : t("inventory.remaining", "Remaining")} · {
      saved && grams != null ? formatStatisticsMoney(grams * saved.price / 1000, saved.currency, locale) : t("statistics.valueCostNotValued", "Not valued")
    }</summary>
    <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const next = { price: Number(data.get("price")), currency: String(data.get("currency")).trim().toUpperCase() };
      const ok = writeVersionedLocalPreference({ key: id + ":rate", version: 1, normalize: rate, value: next });
      setFailed(!ok);
      if (ok) setSaved(next);
    }}>
      <label>{t("inventory.modelRate", "Estimated price per kg")}
        <input className={field} name="price" type="number" min="0" max="1000000000" step="any" required defaultValue={saved?.price} />
      </label>
      <label>{t("inventory.purchaseCurrency", "Currency")}
        <input key={saved?.currency ?? currency} className={field} name="currency" maxLength={3} pattern="[a-zA-Z]{3}" required defaultValue={saved?.currency ?? currency} />
      </label>
      <button className="app-primary-action app-control-focus min-h-10 rounded-lg px-4" type="submit">{t("common.save", "Save")}</button>
      {failed && <span role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</span>}
    </form>
  </details>;
}
