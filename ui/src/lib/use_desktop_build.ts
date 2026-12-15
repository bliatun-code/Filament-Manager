import { useEffect, useState } from "react";
import { normalizeBuildNumber } from "./device_version_status";
import { getAppBuildNumber } from "./tauri_maintenance_client";

// Immutable for the lifetime of this executable, independent of library switches.
let localBuild: Promise<string | null> | null = null;

export function useDesktopBuild(tauri: boolean) {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    if (!tauri) return;
    let active = true;
    localBuild ??= getAppBuildNumber().then(normalizeBuildNumber).catch(() => {
      localBuild = null;
      return null;
    });
    void localBuild.then(build => { if (active) setValue(build); });
    return () => { active = false; };
  }, [tauri]);
  return tauri ? value : null;
}
