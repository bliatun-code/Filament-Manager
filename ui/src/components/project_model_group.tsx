import { ChevronDown, Layers } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import { formatDisplayGrams, formatDisplayInteger } from "../lib/number_display";
import type { ModelGroup } from "../lib/project_model_totals";
import { albumCover, type Albums } from "../lib/project_photos";
import { formatStatisticsMoney } from "../lib/statistics_value_cost_model";
import { InventorySwatchChip } from "./inventory_swatch_chip";

export default function ProjectModelGroup({ group, albums, review, children }: {
  group: ModelGroup; albums?: Albums; review: boolean; children: ReactNode;
}) {
  const { locale, t } = useI18n();
  const { title, rows, usage, colors, covered, required, rejected, failed, combined, standard, estimated } = group;
  const image = rows.map(({ project }) => albumCover(albums?.get(project.digest!)) ?? project.cover).find(Boolean)
    ?? rows.map(({ project }) => project.plates.find(plate => plate.image)?.image).find(Boolean);
  const number = (n: number) => formatDisplayInteger(n, locale);
  const share = (n: number) => n < usage.count ? " (" + number(n) + "/" + number(usage.count) + ")" : "";
  const money = (amounts: Map<string, number>) => [...amounts]
    .map(([code, amount]) => formatStatisticsMoney(amount, code, locale)).join(" · ");
  const costs = combined ?? usage.costs;
  const active = rows.some(item => item.status === "active");
  return <details data-testid="model-group"
    className="group/model surface-card min-w-0 rounded-2xl open:col-span-full">
    <summary className="app-control-focus grid min-h-20 cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl p-3">
      <span className={"grid size-14 place-items-center overflow-hidden rounded-xl sm:size-24 " + (image ? "bg-slate-200" : "project-art-empty")}>
        {image ? <img alt="" loading="lazy" decoding="async" className="size-full object-contain" src={"data:image/png;base64," + image} />
          : <Layers size={24} aria-hidden="true" />}
      </span>
      <span className="min-w-0 space-y-1 text-xs tabular-nums [overflow-wrap:anywhere]">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <strong className="text-base">{title}</strong>
          <strong data-testid="model-total" className="rounded-lg bg-sky-500/10 px-2 py-1 text-sm">
            {t("inventory.projectCompleted", "Completed")} {number(covered)}/{number(required)}
          </strong>
          {active && <strong data-status="active" className="project-status">{t("inventory.projectActive", "In progress")}</strong>}
          {review && <strong>{t("inventory.reviewPrint", "Review print")}</strong>}
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {colors.length > 0 && <span className="flex flex-wrap gap-1">{colors.slice(0, 8).map(color =>
            <InventorySwatchChip key={color} title={color} className="size-4 rounded-full border" swatchColor={color} />)}
            {colors.length > 8 && <span>+{number(colors.length - 8)}</span>}
          </span>}
          {usage.weighed > 0 && <span>{usage.estimated && "≈ "}{formatDisplayGrams(usage.grams, locale, { maximumFractionDigits: 2 })}{share(usage.weighed)}</span>}
          {usage.count !== covered && <span>{t("printers.jobs", "Jobs")} · {number(usage.count)}</span>}
          {failed > 0 && <span>{t("printers.failed", "Failed")} · {number(failed)}</span>}
          {rejected > 0 && <span>{t("inventory.misprint", "Misprint")} · {number(rejected)}</span>}
        </span>
        {usage.count > 0 && <strong data-testid="model-cost" className="block">
          {t("statistics.materialCost", "Material cost")} · {costs.size
            ? (combined || usage.estimated ? "≈ " : "") + money(costs) + (combined ? "" : share(usage.priced))
            : t("statistics.valueCostNotValued", "Not valued")}
        </strong>}
        {estimated > 0 && <span className="flex flex-wrap gap-x-3 gap-y-1">
          {combined && usage.priced > 0 && <span data-testid="model-priced-cost">
            {t("statistics.valueCostPurchasePrice", "Purchase price")} · {usage.estimated && "≈ "}{money(usage.costs)}{share(usage.priced)}
          </span>}
          <span data-testid="model-standard-cost">
            {t("settings.filamentDefaultsGroupPrices", "Filament group prices")} · ≈ {money(standard)}{share(estimated)}
          </span>
        </span>}
      </span>
      <ChevronDown size={18} aria-hidden="true" className="group-open/model:rotate-180" />
    </summary>
    {children}
  </details>;
}
