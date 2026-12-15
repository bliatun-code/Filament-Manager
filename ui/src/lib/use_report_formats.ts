import { useI18n } from "./i18n";
import { formatDisplayGrams } from "./number_display";
import { formatStatisticsMoney } from "./statistics_value_cost_model";

export function useReportFormats() {
  return reportFormats(useI18n());
}

export function reportFormats({ t, locale }: Pick<ReturnType<typeof useI18n>, "t" | "locale">) {
  const money = (costs: Map<string, number>) => [...costs].map(([code, amount]) =>
    formatStatisticsMoney(amount, code, locale)).join(" · ");
  const grams = (g: number | null) => g == null ? "—" : formatDisplayGrams(g, locale, { maximumFractionDigits: 2 });
  const duration = (seconds: number | null) => {
    if (seconds == null) return "—";
    const minutes = Math.ceil(seconds / 60);
    return (minutes >= 60 ? Math.floor(minutes / 60) + " " + t("common.hoursShort", "h") + " " : "") +
      minutes % 60 + " " + t("common.minutes", "min");
  };
  return { money, grams, duration };
}
