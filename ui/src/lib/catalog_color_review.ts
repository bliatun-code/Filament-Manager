import { catalogHostTarget, type CatalogWriteTarget } from "./catalog_writes";
import { suggestHexFromColor } from "./color_utils";
import { parseDateTimeMs } from "./date_time";
import { formatFilamentDisplayTitle } from "./display_format";
import { appErrorCode, toErrorMessage } from "./error_text";
import type { I18nContextValue } from "./i18n";
import {
  invokeListEditedCatalogColors,
  invokeReleaseEditedCatalogColors,
  type CatalogColorReleaseResult,
  type EditedCatalogColor,
} from "./tauri_catalog_client";

// Keeps each request well below the 64 KB the Host accepts.
const RELEASE_BATCH_SIZE = 250;
// The earlier auto-fill saved one row at a time, on a Client over the network.
const SAME_RUN_MS = 2_000;

/** Rows that an earlier auto-fill may have marked as the user's own edits. */
export async function listAutoFilledColors(target: CatalogWriteTarget) {
  const { rows, released_times } = await invokeListEditedCatalogColors(catalogHostTarget(target));
  return findAutoFilledColors(rows, released_times);
}

export async function releaseAutoFilledColors(
  target: CatalogWriteTarget,
  rows: EditedCatalogColor[],
): Promise<CatalogColorReleaseResult> {
  const host = catalogHostTarget(target);
  const total = { released_count: 0, skipped_count: 0 };
  for (let start = 0; start < rows.length; start += RELEASE_BATCH_SIZE) {
    const result = await invokeReleaseEditedCatalogColors(
      host,
      rows
        .slice(start, start + RELEASE_BATCH_SIZE)
        .map(({ master_id, saved_at }) => ({ master_id, saved_at })),
    );
    total.released_count += result.released_count;
    total.skipped_count += result.skipped_count;
  }
  return total;
}

/**
 * The auto-fill saved the app's own suggestion for several rows in a row. A row
 * the user edited before that looks the same, so the user has the last word.
 * Rows released earlier still count, or the rest of their run would disappear.
 * Rows where more than the color and the product page changes come first.
 */
export function findAutoFilledColors(
  rows: EditedCatalogColor[],
  releasedTimes: string[] = [],
): EditedCatalogColor[] {
  const released = releasedTimes.map(time => parseDateTimeMs(time) ?? Number.NaN);
  const guessed = rows
    .filter(row => row.current.hex_color?.toUpperCase() ===
      suggestHexFromColor({ ...row, vendor: row.current.vendor }))
    .map(row => ({ row, savedAt: parseDateTimeMs(row.saved_at) ?? Number.NaN }))
    .sort((left, right) => left.savedAt - right.savedAt);
  const sameRun = (left: number, right: number) =>
    guessed[right]?.savedAt - guessed[left]?.savedAt <= SAME_RUN_MS;
  return guessed
    .filter(({ savedAt }, index) => sameRun(index - 1, index) || sameRun(index, index + 1) ||
      released.some(time => Math.abs(time - savedAt) <= SAME_RUN_MS))
    .map(({ row }) => ({ row, title: autoFilledColorTitle(row), minor: !changesMoreThanColor(row) }))
    .sort((left, right) =>
      Number(left.minor) - Number(right.minor) || left.title.localeCompare(right.title))
    .map(({ row }) => row);
}

export function autoFilledColorTitle(row: EditedCatalogColor) {
  return formatFilamentDisplayTitle(row.material, row.filament_name, row.color_name);
}

function changesMoreThanColor({ current, released }: EditedCatalogColor) {
  return !released ||
    released.default_weight !== current.default_weight ||
    released.vendor !== current.vendor ||
    released.is_discontinued !== current.is_discontinued;
}

export function catalogColorReviewErrorText(error: unknown, t: I18nContextValue["t"]): string {
  switch (appErrorCode(error)) {
    case "catalog.swatches.host_unsupported":
      return t(
        "settings.colorReviewHostUnsupported",
        "Update Filament Manager on the Host to review colors that were filled in earlier.",
      );
    case "catalog.update.unconfirmed":
      return t(
        "settings.colorReviewUnconfirmed",
        "The Host did not confirm the change. Refresh the list to see which filaments are left.",
      );
    default:
      return toErrorMessage(
        error, t("errors.requestFailed", "The request could not be completed."), t,
      );
  }
}
