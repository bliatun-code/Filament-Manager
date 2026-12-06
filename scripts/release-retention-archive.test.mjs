import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { archiveRelease, verifyArchivedRelease } from "./release-retention-archive.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");

async function fixture(t, manifest = `${digest("binary")}  app.exe\r\n${digest("sbom")} *sbom.json\r\n`) {
  const archiveDir = await mkdtemp(join(tmpdir(), "release-retention-"));
  t.after(() => rm(archiveDir, { recursive: true, force: true }));
  const files = {
    "app.exe": "binary", "sbom.json": "sbom", "SHA256SUMS-windows.txt": manifest,
    "SHA256SUMS-windows.txt.sig": "signature",
  };
  const release = {
    id: 42, tag_name: "v1.2.3", body: "Historical notes\n", name: "Release title",
    assets: Object.entries(files).map(([name, contents], i) => ({
      name, id: i + 1, size: Buffer.byteLength(contents), state: "uploaded",
      digest: `sha256:${digest(contents)}`, download_count: 0,
    })),
  };
  return {
    archiveDir, release, downloadAsset: (asset, path) => writeFile(path, files[asset.name]),
  };
}

test("archives and rechecks every uploaded asset, the original metadata and the notes on retry", async t => {
  const options = await fixture(t);
  options.archiveDir = join(options.archiveDir, "new-parent", "archive");
  const path = await archiveRelease(options);
  const snapshot = JSON.parse(await readFile(join(path, "published-release.json"), "utf8"));
  assert.deepEqual(snapshot, options.release);
  assert.equal(await readFile(join(path, "release-notes.md"), "utf8"), options.release.body);
  assert.equal(await readFile(join(path, "published-assets", "SHA256SUMS-windows.txt.sig"), "utf8"), "signature");
  options.release.assets.reverse();
  options.release.assets[0].download_count++;
  options.downloadAsset = () => assert.fail("existing verified archive downloaded again");
  assert.equal(await archiveRelease(options), path);
  options.release.name = "Changed title";
  await assert.rejects(verifyArchivedRelease(options), /metadata differs/);
});

test("an interrupted or incomplete download never installs a partial archive and can be retried", async t => {
  const options = await fixture(t);
  await assert.rejects(archiveRelease({ ...options, downloadAsset: async (asset, path) => {
    if (asset.name === "sbom.json") throw new Error("download failed");
    return options.downloadAsset(asset, path);
  } }), /download failed/);
  await assert.rejects(archiveRelease({ ...options, downloadAsset: (asset, path) => writeFile(path, "!") }), /Size mismatch/);
  assert.deepEqual(await readdir(options.archiveDir), []);
  await archiveRelease(options);
});

test("rechecks the stored signed attestation bundle independently of the CLI verification timestamp", async t => {
  const options = await fixture(t);
  options.attestation = {
    attestation: { bundle: { dsseEnvelope: { payload: "signed-release" } } },
    verificationResult: { verifiedTimestamps: ["2025-01-01"] },
  };
  const path = await archiveRelease(options);
  assert.deepEqual(JSON.parse(await readFile(join(path, "release-attestation.json"), "utf8")), options.attestation);
  options.attestation.verificationResult.verifiedTimestamps = ["2026-12-07"];
  await verifyArchivedRelease(options);
  options.attestation.attestation.bundle.dsseEnvelope.payload = "changed-release";
  await assert.rejects(verifyArchivedRelease(options), /attestation differs/);
});

test("a damaged existing archive is rejected without redownloading or overwriting it", async t => {
  const options = await fixture(t);
  const path = await archiveRelease(options);
  const tampered = join(path, "published-assets", "SHA256SUMS-windows.txt.sig");
  await writeFile(tampered, "SIGNATURE");
  await assert.rejects(archiveRelease(options), /SHA-256 mismatch/);
  assert.equal(await readFile(tampered, "utf8"), "SIGNATURE");
  await rm(tampered);
  await assert.rejects(verifyArchivedRelease(options), /asset list differs/);
});

test("published checksum files must agree with the verified bytes and identify archived files", async t => {
  for (const manifest of [`${"0".repeat(64)}  app.exe\n`, `${digest("binary")}  missing.dmg\n`, ""]) {
    const options = await fixture(t, manifest);
    await assert.rejects(archiveRelease(options), /Invalid published checksum/);
    assert.deepEqual(await readdir(options.archiveDir), []);
  }
});

test("requires safe unambiguous file names and verifiable uploaded assets", async t => {
  const options = await fixture(t);
  for (const tag_name of ["../other", "..\\other", ".", "C:escape", "nul"]) {
    await assert.rejects(archiveRelease({ ...options, release: { ...options.release, tag_name } }), /Unsafe/);
  }
  for (const [asset, reason] of [
    [{ name: "../outside" }, /Unsafe/], [{ name: "SBOM.JSON" }, /Duplicate/],
    [{ digest: null }, /Incomplete/], [{ state: "starter" }, /Incomplete/],
  ]) {
    const release = structuredClone(options.release);
    Object.assign(release.assets[0], asset);
    await assert.rejects(archiveRelease({ ...options, release }), reason);
  }
  assert.deepEqual(await readdir(options.archiveDir), []);
});

test("rejects an archived directory that points somewhere else", async t => {
  const options = await fixture(t);
  const path = await archiveRelease(options);
  const moved = join(options.archiveDir, "other");
  await rename(path, moved);
  await symlink(moved, path, "junction");
  await assert.rejects(archiveRelease(options), /Expected archive directory/);
  await rm(path);
  await mkdir(path);
  await assert.rejects(archiveRelease(options), /ENOENT/);
  assert.deepEqual(await readdir(path), []);
});
