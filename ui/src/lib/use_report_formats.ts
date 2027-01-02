import { useI18n } from "./i18n";
import { formatDisplayGrams } from "./number_display";
import { formatPrintDuration } from "./print_duration";
import { formatStatisticsMoney } from "./statistics_value_cost_model";

export function useReportFormats() {
  return reportFormats(useI18n());
}

export function reportFormats({ t, locale }: Pick<ReturnType<typeof useI18n>, "t" | "locale">) {
  const money = (costs: Map<string, number>) => [...costs].map(([code, amount]) =>
    formatStatisticsMoney(amount, code, locale)).join(" · ");
  const grams = (g: number | null) => g == null ? "—" : formatDisplayGrams(g, locale, { maximumFractionDigits: 2 });
  const duration = (seconds: number | null) => seconds == null ? "—" : formatPrintDuration(seconds, t);
  return { money, grams, duration };
}
