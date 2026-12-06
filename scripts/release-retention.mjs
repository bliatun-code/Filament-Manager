import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { archiveRelease, verifyArchivedRelease } from "./release-retention-archive.mjs";
import { planRetention } from "./release-retention-policy.mjs";

const repository = "bliatun-code/Filament-Manager";
const exec = promisify(execFile);
const apiArgs = (path) => ["api", "--hostname", "github.com", `repos/${repository}/${path}`];

async function ghJson(args) {
  const { stdout } = await exec("gh", args, { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function pages(path) {
  const result = await ghJson([...apiArgs(`${path}?per_page=100`), "--paginate", "--slurp"]);
  if (!Array.isArray(result) || !result.length || !result.every(Array.isArray)) {
    throw new Error(`Incomplete paginated GitHub response for ${path}.`);
  }
  return result.flat();
}

function githubClient() {
  const manifestsByCommit = new Map();
  async function readManifests() {
    const ref = await ghJson(apiArgs("git/ref/heads/main"));
    const sha = ref.object?.sha;
    if (ref.object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(sha)) {
      throw new Error("Could not resolve main for the Windows migration manifests.");
    }
    if (!manifestsByCommit.has(sha)) {
      const manifests = await Promise.all(["windows-nsis-msi-sources", "windows-nsis-upgrade-source"].map(
        (name) => ghJson([...apiArgs(`contents/scripts/${name}.json?ref=${sha}`),
          "-H", "Accept: application/vnd.github.raw+json"]),
      ));
      manifestsByCommit.set(sha, manifests);
    }
    return manifestsByCommit.get(sha);
  }
  return {
    async readPlan() {
      const [releases, latest, [msiSources, upgradeSource]] = await Promise.all([
        pages("releases"), ghJson(apiArgs("releases/latest")), readManifests(),
      ]);
      const latestTag = latest.tag_name;
      return { latestTag, ...planRetention({ releases, latestTag, msiSources, upgradeSource }) };
    },
    async readRelease(id) {
      const [release, assets] = await Promise.all([
        ghJson(apiArgs(`releases/${id}`)), pages(`releases/${id}/assets`),
      ]);
      // The embedded list may be shorter than the paginated list, but every
      // embedded asset must still be present with the same contents.
      const byId = new Map(assets.map((asset) => [asset.id, asset]));
      if (!Array.isArray(release.assets) || byId.size !== assets.length ||
          !release.assets.every((a) => byId.get(a.id)?.digest === a.digest && byId.get(a.id)?.name === a.name)) {
        throw new Error(`Inconsistent GitHub asset inventory: ${release.tag_name}.`);
      }
      return { ...release, assets };
    },
    async readAttestation(release) {
      if (!release.immutable) return undefined;
      const report = await ghJson(["release", "verify", release.tag_name,
        "--repo", `github.com/${repository}`, "--format", "json"]);
      checkAttestation(release, report);
      return report;
    },
    async downloadAsset(asset, path) {
      const file = await open(path, "wx", 0o600);
      try {
        const child = spawn("gh", [...apiArgs(`releases/assets/${asset.id}`),
          "-H", "Accept: application/octet-stream"], { stdio: ["ignore", file.fd, "inherit"] });
        const [code] = await once(child, "close");
        if (code !== 0) throw new Error(`GitHub download failed for ${asset.name}.`);
      } finally {
        await file.close();
      }
    },
    async deleteRelease(id) {
      await exec("gh", [...apiArgs(`releases/${id}`), "--method", "DELETE"]);
    },
  };
}

export function checkAttestation(release, report) {
  const statement = report?.verificationResult?.statement;
  const predicate = statement?.predicate;
  const subjects = statement?.subject?.filter((subject) => subject.name);
  if (!report.attestation?.bundle || predicate?.repository !== repository ||
      predicate.tag !== release.tag_name || String(predicate.databaseId) !== String(release.id) ||
      subjects?.length !== release.assets.length) {
    throw new Error(`Release attestation does not identify ${release.tag_name} and its assets.`);
  }
  const hashes = new Map(subjects.map((s) => [s.name, `sha256:${s.digest?.sha256}`]));
  for (const asset of release.assets) {
    if (hashes.get(asset.name) !== asset.digest) throw new Error(`Attestation mismatch: ${asset.name}`);
  }
}

function checkTarget(plan, tag) {
  if (tag && plan.latestTag !== tag) {
    throw new Error(`Expected Latest to be ${tag}, but GitHub reports ${plan.latestTag}. Review the new release plan.`);
  }
}

function checkEligible(plan, release) {
  const match = plan.remove.find((item) => item.id === release.id && item.tag_name === release.tag_name);
  if (!match || match.updated_at !== release.updated_at) {
    throw new Error(`${release.tag_name} is no longer eligible for removal. Review the new release plan.`);
  }
}

export async function runRetention({ tag, apply = false, archiveDir, client = githubClient(), log = console.log }) {
  if (apply && !tag) throw new Error("Applying retention requires --tag vX.Y.Z (the published Latest release).");
  if (tag !== undefined && !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Invalid release tag.");
  const initial = await client.readPlan();
  checkTarget(initial, tag);
  log(`Keep: ${initial.keep.map((r) => r.tag_name).join(", ")}`);
  log(`Archive and remove: ${initial.remove.map((r) => r.tag_name).join(", ") || "none"}`);
  if (!apply || !initial.remove.length) return;

  async function readCandidate(candidate) {
    const release = await client.readRelease(candidate.id);
    if (release.id !== candidate.id || release.tag_name !== candidate.tag_name ||
        release.draft !== false || release.prerelease !== false ||
        typeof release.immutable !== "boolean" || !release.published_at) {
      throw new Error(`Release changed: ${candidate.tag_name}.`);
    }
    return release;
  }
  const archived = [];
  for (const candidate of initial.remove) {
    const release = await readCandidate(candidate);
    const attestation = await client.readAttestation(release);
    const path = await archiveRelease({ archiveDir, release, attestation, downloadAsset: client.downloadAsset });
    archived.push({ release, attestation });
    log(`Verified archive: ${path}`);
  }

  // Do not begin a batch if any candidate is newly protected or its archive has changed.
  const beforeDeletion = await client.readPlan();
  checkTarget(beforeDeletion, tag);
  async function recheck({ release, attestation }) {
    await verifyArchivedRelease({ archiveDir, release: await readCandidate(release), attestation });
  }
  for (const item of archived) {
    checkEligible(beforeDeletion, item.release);
    await recheck(item);
  }

  for (const item of archived) {
    await recheck(item);
    // Hashing large installers can take time. Refresh main's pins and Latest
    // after that work, immediately before removing this exact release ID.
    const current = await client.readPlan();
    checkTarget(current, tag);
    checkEligible(current, item.release);
    await client.deleteRelease(item.release.id);
    log(`Removed GitHub release: ${item.release.tag_name} (ID ${item.release.id})`);
  }
  const after = await client.readPlan();
  checkTarget(after, tag);
  const survivors = new Set([...after.keep, ...after.remove].map((r) => r.id));
  for (const { release } of archived) {
    if (survivors.has(release.id)) throw new Error(`Removal not confirmed: ${release.tag_name}.`);
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      apply: { type: "boolean" }, tag: { type: "string" }, "archive-dir": { type: "string" },
      help: { type: "boolean", short: "h" },
    } });
    if (values.help) {
      console.log("Usage: npm run release:retention -- [--apply --tag vX.Y.Z] [--archive-dir PATH]\nWithout --apply, print the current plan.");
    } else {
      if (process.env.GITHUB_ACTIONS === "true" && values.apply) {
        throw new Error("Run retention on the workstation that holds the persistent local release archive.");
      }
      const archiveDir = resolve(values["archive-dir"] || process.env.FILAMENT_RELEASE_ARCHIVE_DIR ||
        join(homedir(), "Documents", "Filament Manager Studies", "GitHub release archive"));
      await runRetention({ tag: values.tag, apply: values.apply, archiveDir });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
