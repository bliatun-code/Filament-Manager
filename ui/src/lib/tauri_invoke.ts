import type { InvokeOptions } from "@tauri-apps/api/core";

declare global {
  interface Window {
    __TAURI__?: {
      invoke: InvokeFn;
    };
    __TAURI_INTERNALS__?: unknown;
  }
}

type InvokeFn = <T>(command: string, payload?: Record<string, unknown> | Uint8Array, options?: InvokeOptions) => Promise<T>;

let cachedInvoke: InvokeFn | null = null;

export function hasTauriRuntime(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  return Boolean(window.__TAURI__?.invoke || window.__TAURI_INTERNALS__);
}

async function resolveInvoke(): Promise<InvokeFn> {
  if (cachedInvoke) {
    return cachedInvoke;
  }
  if (typeof window !== "undefined" && window.__TAURI__?.invoke) {
    cachedInvoke = window.__TAURI__.invoke.bind(window.__TAURI__);
    return cachedInvoke;
  }
  if (!hasTauriRuntime()) {
    throw new Error("Tauri API not available");
  }
  const mod = await import("@tauri-apps/api/core");
  cachedInvoke = mod.invoke;
  return cachedInvoke;
}

export async function invoke<T>(command: string, payload?: Record<string, unknown> | Uint8Array, options?: InvokeOptions): Promise<T> {
  const invoker = await resolveInvoke();
  return invoker<T>(command, payload, options);
}

export function isTauri(): boolean {
  return hasTauriRuntime();
}
