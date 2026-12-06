import assert from "node:assert/strict";
import test from "node:test";
import { planRetention } from "./release-retention-policy.mjs";

const hash = "a".repeat(64);
const msiName = "Filament-Manager_1.0.0_x64_en-US.msi";
const nsisName = "Filament-Manager_3.0.0_x64-setup.exe";

function inventory() {
  const asset = (name) => ({ name, state: "uploaded", size: 123, digest: `sha256:${hash}` });
  const releases = Array.from({ length: 9 }, (_, index) => ({
    id: index + 1,
    tag_name: `v${index + 1}.0.0`,
    draft: false,
    prerelease: false,
    published_at: `2026-01-0${index + 1}T12:00:00Z`,
    assets: [],
  }));
  releases[0].assets = [asset(msiName)];
  releases[2].assets = [
    asset(nsisName), asset("SHA256SUMS-windows.txt"), asset("Filament-Manager_3.0.0_provenance.sigstore.json"),
  ];
  return {
    releases,
    latestTag: "v9.0.0",
    msiSources: {
      "v1.0.0": { asset: msiName, sha256: hash, productCode: "{01020304-0506-0708-090A-0B0C0D0E0F10}" },
    },
    upgradeSource: { tag: "v3.0.0", sha256: hash, commit: "a".repeat(40) },
  };
}

const ids = (releases) => releases.map(({ id }) => id).sort((a, b) => a - b);

test("keeps the three newest by publication date, the designated Latest, and the Windows manifests", () => {
  const data = inventory();
  data.latestTag = "v4.0.0";
  data.releases[1].published_at = "2026-02-01T12:00:00Z";
  const original = data.releases.slice();
  const { keep, remove } = planRetention(data);
  assert.deepEqual(ids(keep), [1, 2, 3, 4, 8, 9]);
  assert.deepEqual(ids(remove), [5, 6, 7]);
  assert.deepEqual(data.releases, original);
  assert.equal(remove[0], original[4]);
});

test("drafts and prereleases stay published or in draft without using stable release slots", () => {
  const data = inventory();
  data.releases[8].draft = true;
  data.releases[8].published_at = null;
  data.releases[7].prerelease = true;
  data.latestTag = "v7.0.0";
  const { keep, remove } = planRetention(data);
  assert.deepEqual(ids(keep), [1, 3, 5, 6, 7, 8, 9]);
  assert.deepEqual(ids(remove), [2, 4]);
});

test("reads each newly pinned migration version, including when the other Windows baseline moves", () => {
  const data = inventory();
  const name = "Filament-Manager_5.0.0_x64_en-US.msi";
  data.msiSources["v5.0.0"] = { ...data.msiSources["v1.0.0"], asset: name };
  data.releases[4].assets = [{ ...data.releases[0].assets[0], name }];
  data.upgradeSource.tag = "v2.0.0";
  data.releases[1].assets = data.releases[2].assets.map((asset) => ({
    ...asset, name: asset.name.replace("3.0.0", "2.0.0"),
  }));
  assert.deepEqual(ids(planRetention(data).remove), [3, 4, 6]);
});

test("retention with fewer than three stable releases removes nothing", () => {
  const data = inventory();
  data.releases = [data.releases[0], data.releases[2]];
  data.latestTag = "v3.0.0";
  assert.deepEqual(planRetention(data).remove, []);
});

test("incomplete or ambiguous release inventories produce no plan", () => {
  for (const change of [
    (data) => { data.releases.pop(); },
    (data) => { data.releases[8].draft = true; },
    (data) => { data.releases[8].prerelease = true; },
    (data) => { data.releases.push(data.releases[1]); },
    (data) => { data.releases[0].id = data.releases[1].id; },
    (data) => { delete data.releases[3].draft; },
    (data) => { data.releases[3].published_at = "invalid"; },
    (data) => { data.releases[3].assets = null; },
  ]) {
    const data = inventory();
    change(data);
    assert.throws(() => planRetention(data));
  }
});

test("invalid Windows manifests or publications with missing Windows inputs produce no plan", () => {
  for (const change of [
    (data) => { data.msiSources = {}; },
    (data) => { data.msiSources["v1.0.0"].asset = "other.msi"; },
    (data) => { data.msiSources["v1.0.0"].productCode = null; },
    (data) => { data.upgradeSource.commit = "invalid"; },
    (data) => { data.upgradeSource.sha256 = "b".repeat(64); },
    (data) => { data.releases.shift(); },
    (data) => { data.releases[0].prerelease = true; },
    (data) => { data.releases[0].assets[0].digest = "sha256:wrong"; },
    (data) => { data.releases[0].assets[0].state = "starter"; },
    (data) => { data.releases[2].assets[1].size = 0; },
    (data) => { data.releases[2].assets.pop(); },
  ]) {
    const data = inventory();
    change(data);
    assert.throws(() => planRetention(data), /Windows/);
  }
});
