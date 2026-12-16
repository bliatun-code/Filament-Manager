import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_LICENSE_ID,
  APP_REPOSITORY_URL,
  appHelpLinks,
  licenseUrlForAppVersion,
  noticeUrlForAppVersion,
  sourceUrlForAppVersion,
  latestReleaseUrl,
} from "./app_metadata";

const tourUrl = `${APP_REPOSITORY_URL}/blob/main/README.md`;
const latestEnglish = `${APP_REPOSITORY_URL}/blob/main/docs/USER_GUIDE.md`;
const latestNorwegian = `${APP_REPOSITORY_URL}/blob/main/docs/BRUKERVEILEDNING.md`;

test("official and legacy builds keep the installed manual alongside the latest guide and tour", () => {
  assert.equal(APP_LICENSE_ID, "AGPL-3.0-or-later");
  for (const version of ["0.31.0", "0.35.0", "0.50.0", "1.0.0"]) {
    assert.equal(sourceUrlForAppVersion(version), `${APP_REPOSITORY_URL}/tree/v${version}`);
    for (const kind of ["release", "unknown"] as const) {
      assert.deepEqual(appHelpLinks("en", version, kind), {
        tourUrl,
        versionedGuideUrl: `${APP_REPOSITORY_URL}/blob/v${version}/docs/USER_GUIDE.md`,
        latestGuideUrl: latestEnglish,
        showVersionNotice: false,
      });
      assert.deepEqual(appHelpLinks("nb", ` v${version} `, kind), {
        tourUrl,
        versionedGuideUrl: `${APP_REPOSITORY_URL}/blob/v${version}/docs/BRUKERVEILEDNING.md`,
        latestGuideUrl: latestNorwegian,
        showVersionNotice: false,
      });
    }
  }
  assert.equal(sourceUrlForAppVersion(" v0.32.1 "), `${APP_REPOSITORY_URL}/tree/v0.32.1`);
});

test("pending, test and development builds use current help even with a stable version number", () => {
  for (const kind of [undefined, "test", "local"] as const) {
    for (const version of ["0.50.0", "v0.50.0", "0.50.0-rc.1", "0.0.0", null]) {
      assert.deepEqual(appHelpLinks("nb", version, kind), {
        tourUrl, versionedGuideUrl: null, latestGuideUrl: latestNorwegian, showVersionNotice: false,
      });
      assert.equal(appHelpLinks("en", version, kind).latestGuideUrl, latestEnglish);
    }
  }
});

test("unidentified and malformed versions cannot form a tag or alter the public help URLs", () => {
  for (const version of [
    null,
    undefined,
    "",
    " ",
    "0.0.0",
    "v0.0.0",
    "0.32.1-dev",
    "0.32.1-rc.1",
    "0.32.1+local",
    "v0.32.1-beta.1",
    "main",
    "0.32",
    "00.32.1",
    "0.032.1",
    "0.32.01",
    "0.32.1/../../main",
    "0.32.1?ref=main",
    "https://example.invalid/0.32.1",
    "0.32.9007199254740992",
  ]) {
    assert.equal(sourceUrlForAppVersion(version), null, String(version));
    assert.deepEqual(appHelpLinks("nb", version, "release"), {
      tourUrl, versionedGuideUrl: null, latestGuideUrl: latestNorwegian, showVersionNotice: true,
    }, String(version));
  }
});

test("legal documents intentionally retain main compatibility for historic releases", () => {
  assert.equal(
    licenseUrlForAppVersion("v0.16.0"),
    `${APP_REPOSITORY_URL}/blob/main/LICENSE`,
  );
  assert.equal(
    noticeUrlForAppVersion("0.16.0"),
    `${APP_REPOSITORY_URL}/blob/main/NOTICE.md`,
  );
});

test("locales without a translated guide use English for both manuals", () => {
  for (const locale of ["de", "fr", "es", "fi-FI"]) {
    const links = appHelpLinks(locale, "0.32.1", "release");
    assert.equal(links.versionedGuideUrl, `${APP_REPOSITORY_URL}/blob/v0.32.1/docs/USER_GUIDE.md`);
    assert.equal(links.latestGuideUrl, latestEnglish);
  }
});

test("latest release link stays on the repository", () => {
  assert.equal(latestReleaseUrl(), `${APP_REPOSITORY_URL}/releases/latest`);
});
