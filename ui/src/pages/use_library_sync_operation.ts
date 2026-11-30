import { useCallback, useLayoutEffect, useRef } from "react";
import type { LibrarySyncSettings } from "../lib/tauri_client";

function targetKey(settings: LibrarySyncSettings | null) {
  return JSON.stringify([settings?.mode, settings?.library_id, settings?.target_generation, settings?.host_base_url ?? null]);
}

type Operation = { key: string; next: string | null; finish: () => void };

/** A role change can publish its own successor before enabling the Host or exchanging a pairing token. */
export function useLibrarySyncOperation(settings: LibrarySyncSettings | null, setBusy: (busy: boolean) => void) {
  const key = targetKey(settings);
  const currentKey = useRef<string | null>(null);
  const pending = useRef<Operation | null>(null);
  const latest = useRef<Operation | null>(null);
  useLayoutEffect(() => {
    currentKey.current = key;
    const active = pending.current;
    if (latest.current && latest.current.key !== key && latest.current.next !== key) latest.current = null;
    if (active && active.key !== key) {
      if (active.next === key) {
        active.key = key;
        active.next = null;
      } else {
        active.finish();
      }
    }
  }, [key]);
  useLayoutEffect(() => () => {
    currentKey.current = null;
    latest.current = null;
    pending.current?.finish();
  }, []);
  return useCallback((setActionBusy?: (busy: boolean) => void) => {
    if (currentKey.current !== key || pending.current) return null;
    const operation: Operation = { key, next: null, finish() {
      if (pending.current !== operation) return;
      pending.current = null;
      setBusy(false);
      setActionBusy?.(false);
    } };
    latest.current = operation;
    pending.current = operation;
    setBusy(true);
    setActionBusy?.(true);
    return {
      current: () => pending.current === operation,
      ownsView: (view: LibrarySyncSettings) =>
        latest.current === operation && targetKey(view) === (operation.next ?? currentKey.current),
      adopt: (saved: LibrarySyncSettings) => { operation.next = targetKey(saved); },
      finish: operation.finish,
    };
  }, [key, setBusy]);
}
