import type { I18nContextValue } from "./i18n_types";

/** Hours and minutes for a print. A started minute counts, and hours are left out below one hour. */
export function formatPrintDuration(seconds: number, t: I18nContextValue["t"]) {
  const minutes = Math.ceil(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return (hours ? hours + " " + t("common.hoursShort", "h") + " " : "") + minutes % 60 + " " + t("common.minutes", "min");
}
