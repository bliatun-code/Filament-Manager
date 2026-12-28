import { useI18n } from "../lib/i18n";
import { isSpoolTareWeightMissing } from "../lib/spool_weight";
import { FeedbackBanner } from "./feedback_banner";

/** Without an empty spool weight, the carrier would count as filament. */
export function MissingTareNotice({ tareWeightGrams, vendor }: {
  tareWeightGrams?: number | null;
  vendor?: string | null;
}) {
  const { t } = useI18n();
  if (!isSpoolTareWeightMissing(tareWeightGrams, vendor)) return null;
  return (
    <FeedbackBanner tone="warning" compact>
      {t(
        "inventory.emptySpoolWeightMissing",
        "Empty spool weight is missing for this roll, so the spool itself counts as filament. Set the weight in the roll's details, or subtract it from the measured total.",
      )}
    </FeedbackBanner>
  );
}
