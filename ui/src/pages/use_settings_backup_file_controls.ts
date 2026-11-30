import { useSettingsBackupFileInputs } from "./use_settings_backup_file_inputs";
import { useSettingsResetConfirm } from "./use_settings_reset_confirm";

type UseSettingsBackupFileControlsInput = {
  scopeKey: string;
  busy: boolean;
  tauri: boolean;
};

export function useSettingsBackupFileControls({
  busy,
  scopeKey,
  tauri,
}: UseSettingsBackupFileControlsInput) {
  const resetConfirm = useSettingsResetConfirm(scopeKey);
  const fileInputs = useSettingsBackupFileInputs({
    busy,
    clearConfirmResetAction: resetConfirm.clearConfirmResetAction,
    tauri,
  });

  return {
    ...resetConfirm,
    ...fileInputs,
  };
}
