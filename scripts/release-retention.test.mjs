import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkAttestation, runRetention } from "./release-retention.mjs";

const latestTag = "v9.0.0";

async function setup(t) {
  const parent = await mkdtemp(join(tmpdir(), "release-retention-test-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const archiveDir = join(parent, "local-archive");
  const releases = [1, 2].map((id) => ({
    id, tag_name: `v${id}.0.0`, body: "Release notes", published_at: "2026-01-01T12:00:00Z",
    draft: false, prerelease: false, immutable: false,
    assets: [{ id, name: "installer", state: "uploaded", size: 1,
      digest: `sha256:${createHash("sha256").update(String(id)).digest("hex")}` }],
  }));
  const remaining = new Map(releases.map((r) => [r.id, r]));
  const deletions = [];
  const client = {
    async readPlan() { return { latestTag, keep: [], remove: Array.from(remaining.values()) }; },
    async readRelease(id) { return remaining.get(id); },
    async readAttestation() {},
    async downloadAsset(asset, path) { await writeFile(path, String(asset.id), { flag: "wx" }); },
    async deleteRelease(id) {
      assert.equal(remaining.delete(id), true);
      deletions.push(id);
    },
  };
  const run = (opts) => runRetention({ tag: latestTag, apply: true, archiveDir, client, log() {}, ...opts });
  return { run, client, archiveDir, parent, deletions, releases };
}

test("preview and invalid apply targets do not create an archive or modify GitHub", async (t) => {
  const { run, parent, deletions } = await setup(t);
  await run({ apply: false });
  await assert.rejects(run({ tag: undefined }), /requires --tag/);
  await assert.rejects(run({ tag: "v8.0.0" }), /Expected Latest/);
  assert.deepEqual(await readdir(parent), []);
  assert.deepEqual(deletions, []);
});

test("an interrupted deletion resumes from verified local files without downloading again", async (t) => {
  const { run, client, archiveDir, deletions, releases } = await setup(t);
  const remove = client.deleteRelease;
  client.deleteRelease = async (id) => {
    // Both archives must already exist before even the first remote delete.
    for (const r of releases) {
      const file = join(archiveDir, r.tag_name, "published-assets", "installer");
      assert.equal(await readFile(file, "utf8"), String(r.id));
    }
    if (id === 2) throw new Error("simulated disconnect");
    await remove(id);
  };
  await assert.rejects(run(), /simulated disconnect/);
  assert.deepEqual(deletions, [1]);
  client.deleteRelease = remove;
  client.downloadAsset = () => assert.fail("verified archives should be reused");
  await run();
  await run();
  assert.deepEqual(deletions, [1, 2]);
});

test("one corrupt download prevents removal of every release in the batch", async (t) => {
  const { run, client, deletions } = await setup(t);
  client.downloadAsset = (asset, path) => writeFile(path, asset.id === 2 ? "!" : String(asset.id));
  await assert.rejects(run(), /SHA-256/);
  assert.deepEqual(deletions, []);
});

test("a release newly needed by Windows during archival stops the entire batch", async (t) => {
  const { run, client, deletions } = await setup(t);
  const original = client.readPlan;
  let calls = 0;
  client.readPlan = async () => {
    const plan = await original();
    if (++calls > 1) plan.keep.push(plan.remove.pop());
    return plan;
  };
  await assert.rejects(run(), /no longer eligible/);
  assert.deepEqual(deletions, []);
});

test("immediately before deletion recheck both local bytes and the current release metadata", async (t) => {
  for (const change of ["local file", "release notes"]) {
    await t.test(change, async (subtest) => {
      const { run, client, deletions, archiveDir, releases } = await setup(subtest);
      let calls = 0;
      const readRelease = client.readRelease;
      client.readRelease = async (id) => {
        if (id === releases[0].id && ++calls === 3) {
          if (change === "local file") {
            await writeFile(join(archiveDir, releases[0].tag_name, "published-assets", "installer"), "x");
          } else {
            releases[0].body = "Corrected release notes";
          }
        }
        return readRelease(id);
      };
      await assert.rejects(run(), /SHA-256|metadata differs/);
      assert.deepEqual(deletions, []);
    });
  }
});

test("an immutable release attestation must cover this repository, release and every asset", async (t) => {
  const { releases: [release] } = await setup(t);
  const statement = {
    predicate: { repository: "bliatun-code/Filament-Manager", databaseId: String(release.id), tag: release.tag_name },
    subject: release.assets.map((a) => ({ name: a.name, digest: { sha256: a.digest.slice(7) } })),
  };
  const report = { attestation: { bundle: {} }, verificationResult: { statement } };
  checkAttestation(release, report);
  statement.subject[0].digest.sha256 = "incorrect";
  assert.throws(() => checkAttestation(release, report), /mismatch/);
  statement.subject.pop();
  assert.throws(() => checkAttestation(release, report), /does not identify/);
  statement.predicate.tag = "other";
  assert.throws(() => checkAttestation(release, report), /does not identify/);
});
