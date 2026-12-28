import { formatFilamentDisplayTitle } from "../lib/display_format";
import {
  fillMissingCatalogSwatches,
  updateManagedMasterCatalogEntry,
  type CatalogWriteTarget,
} from "../lib/catalog_writes";
import { appErrorCode } from "../lib/error_text";
import type { MasterCatalogRow } from "../lib/tauri_client";
import {
  buildSettingsNoMissingSwatchesMessage,
  buildSettingsSwatchBulkConfirmMessage,
  buildSettingsSwatchBulkResultMessage,
  buildSettingsSwatchErrorMessage,
  buildSettingsSwatchSavedMessage,
  resolveSettingsSwatchHex,
  splitSettingsSwatchTargets,
  type SettingsSwatchBulkMessageLabels,
  type SettingsSwatchErrorMessageLabels,
  type SettingsSwatchSavedMessageLabels,
} from "./settings_catalog_model";

// Keeps each request well below the 64 KB the Host accepts.
const SWATCH_FILL_BATCH_SIZE = 250;

type UseSettingsSwatchActionsOptions = {
  busy: boolean;
  clearConfirmBulkSwatch: () => void;
  confirmBulkSwatch: boolean;
  reloadSettings: () => Promise<void>;
  setConfirmBulkSwatch: (value: boolean) => void;
  setError: (value: string | null) => void;
  setInfo: (value: string | null) => void;
  setSwatchBusy: (value: boolean) => void;
  settingsSwatchBulkMessageLabels: () => SettingsSwatchBulkMessageLabels;
  settingsSwatchErrorMessageLabels: () => SettingsSwatchErrorMessageLabels;
  settingsSwatchSavedMessageLabels: () => SettingsSwatchSavedMessageLabels;
  swatchBusy: boolean;
  swatchDraftById: Record<string, string>;
  target: CatalogWriteTarget;
  tauri: boolean;
  visibleMissingSwatchMasters: MasterCatalogRow[];
};

export function useSettingsSwatchActions({
  busy,
  clearConfirmBulkSwatch,
  confirmBulkSwatch,
  reloadSettings,
  setConfirmBulkSwatch,
  setError,
  setInfo,
  setSwatchBusy,
  settingsSwatchBulkMessageLabels,
  settingsSwatchErrorMessageLabels,
  settingsSwatchSavedMessageLabels,
  swatchBusy,
  swatchDraftById,
  target,
  tauri,
  visibleMissingSwatchMasters,
}: UseSettingsSwatchActionsOptions) {
  // The full row marks the color as the user's own, so catalog updates keep it.
  async function saveChosenSwatch(master: MasterCatalogRow, hexColor: string) {
    await updateManagedMasterCatalogEntry(
      {
        master_id: master.id,
        vendor: master.vendor,
        material: master.material,
        filament_name: master.filament_name,
        color_name: master.color_name,
        hex_color: hexColor,
        product_url: master.product_url ?? null,
        default_weight: master.default_weight,
      },
      target,
    );
  }

  function swatchSaveErrorMessage(error: unknown) {
    return buildSettingsSwatchErrorMessage(
      isUnconfirmed(error) ? "saveUnconfirmed" : "saveSwatchFailed",
      settingsSwatchErrorMessageLabels(),
    );
  }

  async function handleSaveMissingSwatch(master: MasterCatalogRow) {
    if (!tauri || busy || swatchBusy) {
      return;
    }
    const normalizedHex = resolveSettingsSwatchHex({ master, swatchDraftById });
    if (!normalizedHex) {
      setError(
        buildSettingsSwatchErrorMessage("invalidSwatchHex", settingsSwatchErrorMessageLabels()),
      );
      return;
    }
    setSwatchBusy(true);
    setError(null);
    setInfo(null);
    try {
      await saveChosenSwatch(master, normalizedHex);
      setInfo(
        buildSettingsSwatchSavedMessage(
          formatFilamentDisplayTitle(master.material, master.filament_name, master.color_name),
          settingsSwatchSavedMessageLabels(),
        ),
      );
      await reloadSettings();
    } catch (saveError) {
      console.error(saveError);
      setError(swatchSaveErrorMessage(saveError));
    } finally {
      setSwatchBusy(false);
    }
  }

  async function handleBulkAutoFillMissingSwatches() {
    if (!tauri || busy || swatchBusy) {
      return;
    }
    const targets = visibleMissingSwatchMasters;
    if (targets.length === 0) {
      clearConfirmBulkSwatch();
      setInfo(buildSettingsNoMissingSwatchesMessage(settingsSwatchBulkMessageLabels()));
      return;
    }
    if (!confirmBulkSwatch) {
      setError(null);
      setConfirmBulkSwatch(true);
      setInfo(buildSettingsSwatchBulkConfirmMessage(settingsSwatchBulkMessageLabels()));
      return;
    }
    clearConfirmBulkSwatch();
    setSwatchBusy(true);
    setError(null);
    setInfo(null);
    let updated = 0;
    let failed = 0;
    const { chosen, guessed, unusable } = splitSettingsSwatchTargets({
      masters: targets,
      swatchDraftById,
    });
    let skipped = unusable;
    let unconfirmed = false;
    try {
      for (let start = 0; start < guessed.length; start += SWATCH_FILL_BATCH_SIZE) {
        try {
          const result = await fillMissingCatalogSwatches(
            guessed.slice(start, start + SWATCH_FILL_BATCH_SIZE),
            target,
          );
          updated += result.filled_count;
          skipped += result.skipped_count;
        } catch (fillError) {
          console.error(fillError);
          if (appErrorCode(fillError) === "catalog.swatches.host_unsupported") {
            // Nothing has been sent, so the drafts stay as they are.
            setError(
              buildSettingsSwatchErrorMessage(
                "fillHostUnsupported",
                settingsSwatchErrorMessageLabels(),
              ),
            );
            return;
          }
          failed += guessed.length - start;
          unconfirmed ||= isUnconfirmed(fillError);
          break;
        }
      }
      for (const { master, hexColor } of chosen) {
        try {
          await saveChosenSwatch(master, hexColor);
          updated += 1;
        } catch (bulkError) {
          console.error(bulkError);
          failed += 1;
          unconfirmed ||= isUnconfirmed(bulkError);
        }
      }

      await reloadSettings();
      if (unconfirmed) {
        setError(
          buildSettingsSwatchErrorMessage("saveUnconfirmed", settingsSwatchErrorMessageLabels()),
        );
        return;
      }
      const resultMessage = buildSettingsSwatchBulkResultMessage(
        { failed, skipped, updated },
        settingsSwatchBulkMessageLabels(),
      );
      if (resultMessage.kind === "error") {
        setError(resultMessage.message);
        return;
      }
      setInfo(resultMessage.message);
    } finally {
      setSwatchBusy(false);
    }
  }

  return {
    handleBulkAutoFillMissingSwatches,
    handleSaveMissingSwatch,
  };
}

function isUnconfirmed(error: unknown) {
  return appErrorCode(error) === "catalog.update.unconfirmed";
}
