import { guidePathForLocale } from "../../../src-tauri/companion_browser/supported_locales.js";
import type { BuildKind } from "./desktop_build";
import type { Locale } from "./i18n_types";

export const APP_LICENSE_ID = "AGPL-3.0-or-later";
export const APP_LICENSE_NAME = "GNU Affero General Public License v3.0 or later";
export const APP_REPOSITORY_URL = "https://github.com/bliatun-code/Filament-Manager";

type AppVersionUrlBuilder = (appVersion: string | null | undefined) => string;

export function releasedAppTag(appVersion: string | null | undefined): string | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(
    appVersion?.trim() ?? "",
  );
  if (!match || !match.slice(1).every((part) => Number.isSafeInteger(Number(part)))) {
    return null;
  }
  // 0.0.0 is a development placeholder, never a release tag.
  if (match.slice(1).every((part) => part === "0")) return null;
  return `v${match.slice(1).join(".")}`;
}

export function sourceUrlForAppVersion(appVersion: string | null | undefined): string | null {
  const tag = releasedAppTag(appVersion);
  return tag ? `${APP_REPOSITORY_URL}/tree/${tag}` : null;
}

export const licenseUrlForAppVersion: AppVersionUrlBuilder = () => {
  // Legal documents were added after earlier release tags, so keep these links stable.
  return `${APP_REPOSITORY_URL}/blob/main/LICENSE`;
};

export const noticeUrlForAppVersion: AppVersionUrlBuilder = () => {
  // Legal documents were added after earlier release tags, so keep these links stable.
  return `${APP_REPOSITORY_URL}/blob/main/NOTICE.md`;
};

export function latestReleaseUrl(): string {
  return `${APP_REPOSITORY_URL}/releases/latest`;
}

export function appHelpLinks(
  locale: Locale,
  appVersion: string | null | undefined,
  buildKind: BuildKind | undefined,
) {
  const path = guidePathForLocale(locale);
  const tag = releasedAppTag(appVersion);
  // The version can arrive before the build information. Wait for the latter
  // before showing a tagged manual, even if the number looks like a release.
  // A reported "unknown" channel preserves the legacy build's manual.
  const useReleaseGuide = buildKind === "release" || buildKind === "unknown";
  return {
    tourUrl: `${APP_REPOSITORY_URL}/blob/main/README.md`,
    versionedGuideUrl: useReleaseGuide && tag ? `${APP_REPOSITORY_URL}/blob/${tag}/${path}` : null,
    latestGuideUrl: `${APP_REPOSITORY_URL}/blob/main/${path}`,
    showVersionNotice: useReleaseGuide && !tag,
  };
}
