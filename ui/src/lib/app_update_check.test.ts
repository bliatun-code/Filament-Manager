import assert from "node:assert/strict";
import test from "node:test";
import type { MessageParams } from "../../../src-tauri/companion_browser/message_format.js";

import { latestReleaseUrl } from "./app_metadata";
import {
  appUpdateCheckMessage,
  retainAutomaticUpdateResult,
  shouldShowReleaseAction,
  trustedReleaseUrl,
  trustedUpdateInstaller,
  type AppUpdateCheckState,
} from "./app_update_check";
import type { AppUpdateCheckResult } from "./tauri_maintenance_client";

function result(
  status: AppUpdateCheckResult["status"],
  releaseUrl = latestReleaseUrl(),
): AppUpdateCheckResult {
  return {
    current_version: "0.21.2",
    latest_tag: "v0.22.0",
    latest_version: "0.22.0",
    release_url: releaseUrl,
    installer: null,
    status,
    update_channel: status === "UPDATE_CHANNEL_DISABLED" ? "DISABLED" : "PUBLIC_METADATA",
  };
}

test("without build metadata the release action is shown only for a newer version", () => {
  assert.equal(
    shouldShowReleaseAction({ status: "SUCCESS", result: result("UPDATE_AVAILABLE") }),
    true,
  );
  assert.equal(
    shouldShowReleaseAction({ status: "SUCCESS", result: result("UP_TO_DATE") }),
    false,
  );
  assert.equal(
    shouldShowReleaseAction({
      status: "SUCCESS",
      result: {
        ...result("RELEASE_INFO_UNAVAILABLE"),
        latest_tag: null,
        latest_version: null,
      },
    }),
    false,
  );
  assert.equal(
    shouldShowReleaseAction({
      status: "SUCCESS",
      result: {
        ...result("UPDATE_CHANNEL_DISABLED"),
        latest_tag: null,
        latest_version: null,
      },
    }),
    false,
  );
  assert.equal(shouldShowReleaseAction({ status: "IDLE" }), false);
});

test("release action is pinned to the repository release page", () => {
  const untrusted = result("UPDATE_AVAILABLE", "https://example.invalid/release");
  assert.equal(trustedReleaseUrl(untrusted), latestReleaseUrl());
});

test("same-version links require a canonical official release and exact version equality", () => {
  const installer = {
    platform: "windows_x64" as const,
    url: "https://github.com/bliatun-code/Filament-Manager/releases/download/v0.22.0/Filament-Manager_0.22.0_x64-setup.exe",
  };
  const offer = { ...result("OFFICIAL_BUILD_AVAILABLE"), installer, current_version: "0.22.0",
    official_release: { build_number: "1234567890123456" } };
  const t = (_key: string, fallback: string) => fallback;
  const state = { status: "SUCCESS" as const, result: offer };
  assert.equal(shouldShowReleaseAction(state), true);
  assert.deepEqual(trustedUpdateInstaller(offer), installer);
  assert.equal(appUpdateCheckMessage(state, t), "Official build available · v0.22.0 · Build 1234567890123456");
  const legacy = { ...offer, official_release: { build_number: null }, installer: null };
  assert.equal(shouldShowReleaseAction({ ...state, result: legacy }), true);
  assert.equal(appUpdateCheckMessage({ ...state, result: legacy }, t), "Official build available · v0.22.0");
  assert.equal(trustedUpdateInstaller({ ...offer, installer: { ...installer, url: installer.url + "?extra" } }), null);
  for (const override of [
    { current_version: "0.22.1" }, { latest_tag: "v0.21.0" }, { official_release: null },
    { current_version: "v0.22.0", latest_version: "v0.22.0" },
    { current_version: "0.22.0 ", latest_version: "0.22.0 " },
    { official_release: { build_number: "12345678901234567" } }, { official_release: { build_number: "bad" } },
    { release_url: "https://example.invalid/releases/latest" }, { update_channel: "DISABLED" as const },
  ]) {
    const invalid = { ...offer, ...override };
    assert.equal(shouldShowReleaseAction({ ...state, result: invalid }), false);
    assert.equal(trustedUpdateInstaller(invalid), null);
    assert.match(appUpdateCheckMessage({ ...state, result: invalid }, t)!, /not available/);
  }
  for (const kind of ["test", "local", "unknown", undefined] as const) {
    assert.equal(appUpdateCheckMessage({ ...state, result: result("UP_TO_DATE") }, t, kind),
      "Version matches, build unverified");
  }
});

test("a silent check keeps canonical metadata for the paired Host without offering a local download", () => {
  const check = { ...result("UP_TO_DATE"), current_version: "0.22.0", official_release: { build_number: "123" } };
  assert.equal(retainAutomaticUpdateResult(check), true);
  assert.equal(shouldShowReleaseAction({ status: "SUCCESS", result: check }), false);
  assert.equal(retainAutomaticUpdateResult({ ...check, official_release: null }), false);
  assert.equal(retainAutomaticUpdateResult({ ...check, status: "RELEASE_INFO_UNAVAILABLE" }), false);
  assert.equal(retainAutomaticUpdateResult({ ...check, status: "OFFICIAL_BUILD_AVAILABLE" }), true);
  assert.equal(retainAutomaticUpdateResult(result("UPDATE_AVAILABLE")), true);
});

test("the download link revalidates the exact official version and asset", () => {
  const installer = {
    platform: "macos" as const,
    url: "https://github.com/bliatun-code/Filament-Manager/releases/download/v0.22.0/Filament-Manager_0.22.0_universal.dmg",
  };
  const validated = { ...result("UPDATE_AVAILABLE"), installer };
  assert.deepEqual(trustedUpdateInstaller(validated), installer);
  assert.equal(trustedUpdateInstaller({ ...validated, status: "UP_TO_DATE" }), null);
  assert.equal(trustedUpdateInstaller({ ...validated, latest_tag: "v0.22.1" }), null);
  assert.equal(trustedUpdateInstaller({ ...validated, latest_version: "0.22.0-rc.1" }), null);
  assert.equal(trustedUpdateInstaller({ ...validated, update_channel: "DISABLED" }), null);
  assert.equal(trustedUpdateInstaller({
    ...validated,
    installer: { ...installer, url: installer.url.replace("github.com", "example.invalid") },
  }), null);
  assert.equal(trustedUpdateInstaller({
    ...validated,
    installer: { ...installer, platform: "windows_x64" },
  }), null);
});

test("all update-check states remain explicit", () => {
  const states: AppUpdateCheckState[] = [
    { status: "IDLE" },
    { status: "CHECKING" },
    { status: "SUCCESS", result: result("DEVELOPMENT_BUILD") },
    { status: "ERROR" },
  ];
  assert.deepEqual(states.map((state) => state.status), [
    "IDLE",
    "CHECKING",
    "SUCCESS",
    "ERROR",
  ]);
});

test("update-check messages cover errors and every successful result", () => {
  const t = (
    _key: string,
    fallback: string,
    params?: MessageParams,
  ) => fallback.replace("{version}", String(params?.version ?? ""));

  assert.equal(appUpdateCheckMessage({ status: "IDLE" }, t), null);
  assert.equal(appUpdateCheckMessage({ status: "CHECKING" }, t), null);
  assert.equal(
    appUpdateCheckMessage({ status: "ERROR" }, t),
    "Could not check for updates. Try again later.",
  );
  assert.equal(
    appUpdateCheckMessage(
      {
        status: "SUCCESS",
        result: {
          ...result("RELEASE_INFO_UNAVAILABLE"),
          latest_tag: null,
          latest_version: null,
        },
      },
      t,
    ),
    "Release information is not available right now. Try again later.",
  );
  assert.equal(
    appUpdateCheckMessage(
      {
        status: "SUCCESS",
        result: {
          ...result("UPDATE_CHANNEL_DISABLED"),
          latest_tag: null,
          latest_version: null,
        },
      },
      t,
    ),
    "This build has no public update channel. Check the source where you downloaded the app for newer releases.",
  );
  assert.equal(
    appUpdateCheckMessage({ status: "SUCCESS", result: result("UPDATE_AVAILABLE") }, t),
    "Version 0.22.0 is available.",
  );
  assert.equal(
    appUpdateCheckMessage({ status: "SUCCESS", result: result("UP_TO_DATE") }, t, "release"),
    "Version 0.22.0 is the latest published release.",
  );
  assert.equal(
    appUpdateCheckMessage({ status: "SUCCESS", result: result("DEVELOPMENT_BUILD") }, t),
    "This build is newer than the latest published release (0.22.0).",
  );
});
