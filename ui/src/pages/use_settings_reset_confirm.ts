import { useCallback, useMemo, useState } from "react";
import { useSettingsAutoClearValue } from "./use_settings_auto_clear";

export type SettingsResetConfirmAction = "APP" | "CATALOG";

export function useSettingsResetConfirm(scopeKey: string) {
  const view = useMemo(() => ({ scopeKey }), [scopeKey]);
  const [pending, setPending] = useState<{ view: typeof view; action: SettingsResetConfirmAction } | null>(null);
  const confirmResetAction = pending?.view === view ? pending.action : null;
  const setConfirmResetAction = (action: SettingsResetConfirmAction) => setPending({ view, action });

  const clearConfirmResetAction = useCallback(() => {
    setPending(null);
  }, []);

  useSettingsAutoClearValue(confirmResetAction, clearConfirmResetAction, 7000);

  return {
    clearConfirmResetAction,
    confirmResetAction,
    setConfirmResetAction,
  };
}
