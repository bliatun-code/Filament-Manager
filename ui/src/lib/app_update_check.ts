import { APP_REPOSITORY_URL, latestReleaseUrl, releasedAppTag } from "./app_metadata";
import { normalizeBuildNumber, type BuildKind } from "./desktop_build";
import type { AppUpdateCheckResult, AppUpdateInstaller } from "./tauri_maintenance_client";
import type { MessageParams } from "../../../src-tauri/companion_browser/message_format.js";

export type AppUpdateCheckState =
  | { status: "IDLE" }
  | { status: "CHECKING" }
  | { result: AppUpdateCheckResult; status: "SUCCESS" }
  | { status: "ERROR" };

type TranslateFn = (key: string, fallback: string, params?: MessageParams) => string;

// A tag-only or custom feed can announce a newer version. Only the native
// canonical release check may offer a replacement for the installed version.
export function officialRelease(result: AppUpdateCheckResult) {
  const tag = releasedAppTag(result.latest_version);
  const official = result.official_release;
  if (!tag || result.latest_tag !== tag || tag !== `v${result.latest_version}` ||
      result.release_url !== latestReleaseUrl() ||
      result.update_channel !== "PUBLIC_METADATA" || !official ||
      (official.build_number !== null && !normalizeBuildNumber(official.build_number))) return null;
  return official;
}

export function hasAvailableUpdate(result: AppUpdateCheckResult): boolean {
  return result.status === "UPDATE_AVAILABLE" || (result.status === "OFFICIAL_BUILD_AVAILABLE" &&
    result.current_version === result.latest_version && !!officialRelease(result));
}

// A current Client can still be paired to a test Host. Keep canonical release
// metadata for the device panel without raising a local notification.
export function retainAutomaticUpdateResult(result: AppUpdateCheckResult): boolean {
  return hasAvailableUpdate(result) ||
    ((result.status === "UP_TO_DATE" || result.status === "DEVELOPMENT_BUILD") && !!officialRelease(result));
}

export function availableUpdateMessage(result: AppUpdateCheckResult, t: TranslateFn): string {
  const version = result.latest_version ?? result.current_version;
  if (result.status === "OFFICIAL_BUILD_AVAILABLE") {
    const build = officialRelease(result)?.build_number;
    return [
      t("settings.officialBuildAvailable", "Official build available"),
      `v${version}`,
      build && `${t("settings.buildNumber", "Build")} ${build}`,
    ].filter(Boolean).join(" · ");
  }
  return t("settings.updateAvailable", "Version {version} is available.", { version });
}

export function appUpdateCheckMessage(
  state: AppUpdateCheckState,
  t: TranslateFn,
  kind: BuildKind = "unknown",
): string | null {
  if (state.status === "ERROR") {
    return t(
      "settings.updateCheckFailed",
      "Could not check for updates. Try again later.",
    );
  }
  if (state.status !== "SUCCESS") {
    return null;
  }
  const { status } = state.result;
  if (status === "UPDATE_CHANNEL_DISABLED") {
    return t(
      "settings.updateChannelDisabled",
      "This build has no public update channel. Check the source where you downloaded the app for newer releases.",
    );
  }
  if (status === "RELEASE_INFO_UNAVAILABLE" ||
      (status === "OFFICIAL_BUILD_AVAILABLE" && !hasAvailableUpdate(state.result))) {
    return t(
      "settings.updateInfoUnavailable",
      "Release information is not available right now. Try again later.",
    );
  }
  const version = state.result.latest_version ?? state.result.current_version;
  if (hasAvailableUpdate(state.result)) return availableUpdateMessage(state.result, t);
  if (status === "DEVELOPMENT_BUILD") {
    return t(
      "settings.updateDevelopmentBuild",
      "This build is newer than the latest published release ({version}).",
      { version },
    );
  }
  if (kind !== "release") return t("settings.sameVersionNumber", "Version matches, build unverified");
  return t(
    "settings.updateUpToDate",
    "Version {version} is the latest published release.",
    { version },
  );
}

export function trustedReleaseUrl(result: AppUpdateCheckResult): string {
  const expected = latestReleaseUrl();
  return result.release_url === expected ? result.release_url : expected;
}

export function trustedUpdateInstaller(result: AppUpdateCheckResult): AppUpdateInstaller | null {
  if (!hasAvailableUpdate(result) || result.update_channel !== "PUBLIC_METADATA") {
    return null;
  }
  const tag = releasedAppTag(result.latest_version);
  if (!tag || tag !== result.latest_tag || result.release_url !== latestReleaseUrl()) {
    return null;
  }
  const installer = result.installer;
  const suffix = installer?.platform === "macos" ? "universal.dmg"
    : installer?.platform === "windows_x64" ? "x64-setup.exe"
    : null;
  if (!installer || !suffix) return null;
  const expected = `${APP_REPOSITORY_URL}/releases/download/${tag}/Filament-Manager_${tag.slice(1)}_${suffix}`;
  return installer.url === expected ? installer : null;
}

export function shouldShowReleaseAction(state: AppUpdateCheckState): boolean {
  return state.status === "SUCCESS" && hasAvailableUpdate(state.result);
}
