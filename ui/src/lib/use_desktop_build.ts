import { useEffect, useState } from "react";
import { normalizeBuildKind, normalizeBuildNumber, type DesktopBuildInfo } from "./desktop_build";
import { getAppBuildInfo } from "./tauri_maintenance_client";

// Immutable for the lifetime of this executable, independent of library switches.
let localBuild: Promise<DesktopBuildInfo | null> | null = null;

export function useDesktopBuild(tauri: boolean) {
  const [value, setValue] = useState<DesktopBuildInfo | null>(null);
  useEffect(() => {
    if (!tauri) return;
    let active = true;
    localBuild ??= getAppBuildInfo().then(info => {
      const number = normalizeBuildNumber(info?.build_number);
      return number ? { build_number: number, build_kind: normalizeBuildKind(info.build_kind) } : null;
    }).catch(() => {
      localBuild = null;
      return null;
    });
    void localBuild.then(build => { if (active) setValue(build); });
    return () => { active = false; };
  }, [tauri]);
  return tauri ? value : null;
}
