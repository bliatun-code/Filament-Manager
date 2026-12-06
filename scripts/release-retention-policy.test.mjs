import assert from "node:assert/strict";
import test from "node:test";
import { planRetention } from "./release-retention-policy.mjs";

const hash = "a".repeat(64);
const nsisName = "Filament-Manager_3.0.0_x64-setup.exe";
const archiveTag = "windows-msi-migration-fixtures-v1";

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
  const sources = {};
  const archive = {
    id: 10, tag_name: archiveTag, draft: false, prerelease: true, immutable: true,
    published_at: "2026-03-01T00:00:00Z", assets: [],
  };
  for (const index of [0, 1, 3, 4]) {
    const release = releases[index];
    const name = `Filament-Manager_${release.tag_name.slice(1)}_x64_en-US.msi`;
    const sha = String(index + 1).repeat(64);
    sources[release.tag_name] = {
      asset: name, sha256: sha, productCode: `{01020304-0506-0708-090A-0B0C0D0E0F1${index}}`,
    };
    release.assets.push({ ...asset(name), digest: `sha256:${sha}` });
    archive.assets.push({ ...release.assets[0] });
  }
  releases.push(archive);
  releases[2].assets = [
    asset(nsisName), asset("SHA256SUMS-windows.txt"), asset("Filament-Manager_3.0.0_provenance.sigstore.json"),
  ];
  return {
    releases,
    latestTag: "v9.0.0",
    msiSources: { archiveTag, sources },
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
  assert.deepEqual(ids(keep), [2, 3, 4, 8, 9, 10]);
  assert.deepEqual(ids(remove), [1, 5, 6, 7]);
  assert.deepEqual(data.releases, original);
  assert.equal(remove[0], original[0]);
});

test("drafts and prereleases stay published or in draft without using stable release slots", () => {
  const data = inventory();
  data.releases[8].draft = true;
  data.releases[8].published_at = null;
  data.releases[7].prerelease = true;
  data.latestTag = "v7.0.0";
  const { keep, remove } = planRetention(data);
  assert.deepEqual(ids(keep), [3, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(ids(remove), [1, 2, 4]);
});

test("the consolidated archive replaces all four original release entries in the keep set", () => {
  const data = inventory();
  const { keep, remove } = planRetention(data);
  for (const tag of Object.keys(data.msiSources.sources)) {
    assert.ok(remove.some((release) => release.tag_name === tag));
  }
  assert.deepEqual(ids(keep), [3, 7, 8, 9, 10]);
  assert.deepEqual(planRetention({ ...data, releases: keep }).remove, []);
});

test("resolves the current archive and separate NSIS upgrade release from main's manifests", () => {
  const data = inventory();
  data.msiSources.archiveTag = "windows-msi-migration-fixtures-v2";
  data.releases.at(-1).tag_name = data.msiSources.archiveTag;
  data.upgradeSource.tag = "v2.0.0";
  data.releases[1].assets = data.releases[2].assets.map((asset) => ({
    ...asset, name: asset.name.replace("3.0.0", "2.0.0"),
  }));
  assert.deepEqual(ids(planRetention(data).remove), [1, 3, 4, 5, 6]);
});

test("retention with fewer than three stable releases removes nothing", () => {
  const data = inventory();
  data.releases = [data.releases[0], data.releases[2], data.releases.at(-1)];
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

test("an incomplete or unverified MSI archive blocks cleanup even while originals remain available", () => {
  for (const change of [
    (archive) => { archive.tag_name += "-other"; },
    (archive) => { archive.draft = true; },
    (archive) => { archive.prerelease = false; },
    (archive) => { archive.immutable = false; },
    (archive) => { delete archive.immutable; },
    (archive) => { archive.assets.pop(); },
    (archive) => { archive.assets.push(archive.assets[0]); },
    (archive) => { archive.assets[0].digest = "sha256:wrong"; },
    (archive) => { archive.assets[0].size = 0; },
    (archive) => { archive.assets[1].state = "starter"; },
  ]) {
    const data = inventory();
    change(data.releases.at(-1));
    assert.throws(() => planRetention(data), /Windows/);
  }
});

test("invalid Windows manifests or missing NSIS upgrade inputs produce no plan", () => {
  for (const change of [
    (data) => { data.msiSources = {}; },
    (data) => { data.msiSources = data.msiSources.sources; },
    (data) => { data.msiSources.sources = {}; },
    (data) => { data.msiSources.archiveTag = "v1.0.0"; },
    (data) => { data.msiSources.sources["v1.0.0"].asset = "other.msi"; },
    (data) => { data.msiSources.sources["v1.0.0"].productCode = null; },
    (data) => { data.msiSources.sources["v1.0.0"].sha256 = null; },
    (data) => { data.upgradeSource.commit = "invalid"; },
    (data) => { data.upgradeSource.sha256 = "b".repeat(64); },
    (data) => { data.releases.splice(2, 1); },
    (data) => { data.releases[2].prerelease = true; },
    (data) => { data.releases[2].assets[1].size = 0; },
    (data) => { data.releases[2].assets.pop(); },
  ]) {
    const data = inventory();
    change(data);
    assert.throws(() => planRetention(data), /Windows/);
  }
});
