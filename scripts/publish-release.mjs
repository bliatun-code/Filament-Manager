import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const repository = "github.com/bliatun-code/Filament-Manager";
const workflow = "release-build.yml";
const runCommand = (command, args) =>
  execFileSync(command, args, { encoding: "utf8", timeout: 120_000 }).trim();

export function verifyTag(tagObject, git) {
  const verify = ["verify-tag", tagObject];
  if (git(["config", "--default", "", "--get", "gpg.format"]) !== "ssh" ||
      git(["config", "--default", "", "--get", "gpg.ssh.allowedSignersFile"])) {
    git(verify);
    return;
  }

  // A maintainer signing with their own SSH key may have no separate trust file.
  const keyPath = git(["config", "--path", "--default", "", "--get", "user.signingKey"]);
  if (!keyPath.endsWith(".pub")) {
    throw new Error("Configure Git gpg.ssh.allowedSignersFile or a public .pub user.signingKey to verify the release tag.");
  }
  const key = readFileSync(keyPath, "utf8").trim();
  if (!/^(?:ssh-|ecdsa-|sk-)[\w@.-]+ [A-Za-z0-9+/]+=*(?: [^\r\n]*)?$/.test(key)) {
    throw new Error("The configured Git signing key must contain a single SSH public key.");
  }
  const directory = mkdtempSync(join(tmpdir(), "filament-release-signer-"));
  try {
    const signers = join(directory, "allowed-signers");
    writeFileSync(signers, `maintainer namespaces="git" ${key}\n`, { mode: 0o600 });
    git(["-c", `gpg.ssh.allowedSignersFile=${signers}`, ...verify]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function publishRelease({
  tag,
  git = (args) => runCommand("git", args),
  gh = (args) => JSON.parse(runCommand("gh", args)),
  verify = verifyTag,
  retain = (versionTag) => execFileSync(process.execPath, [
    fileURLToPath(new URL("./release-retention.mjs", import.meta.url)), "--apply", "--tag", versionTag,
  ], { stdio: "inherit" }),
  now = Date.now, sleep = delay, log = console.log,
}) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) {
    throw new Error("Usage: npm run release:publish -- v<major>.<minor>.<patch>");
  }
  const canonical = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)bliatun-code\/Filament-Manager(?:\.git)?$/i;
  for (const mode of [[], ["--push"]]) {
    if (!canonical.test(git(["remote", "get-url", ...mode, "--all", "origin"]))) {
      throw new Error("Release publication requires a single canonical GitHub fetch and push URL for origin.");
    }
  }

  const ref = `refs/tags/${tag}`;
  const tagObject = git(["rev-parse", "--verify", `${ref}^{tag}`]);
  const commit = git(["rev-parse", "--verify", `${tagObject}^{commit}`]);
  if (tag !== `v${JSON.parse(git(["show", `${commit}:package.json`])).version}`) {
    throw new Error("Release tag differs from the package version of its commit.");
  }
  verify(tagObject, git);
  const remoteRef = git(["ls-remote", "--refs", "origin", ref]);
  if (!remoteRef) {
    git(["fetch", "--no-tags", "origin", "refs/heads/main"]);
    git(["merge-base", "--is-ancestor", commit, "FETCH_HEAD"]);
    git(["push", "--no-follow-tags", "origin", `${tagObject}:${ref}`]);
  } else if (remoteRef !== `${tagObject}\t${ref}`) {
    throw new Error(`Existing remote ${ref} differs from the verified local tag.`);
  }

  const deadline = now() + 4 * 60 * 60_000;
  let lastStatus;
  while (now() < deadline) {
    const [run] = gh([
      "run", "list", "--repo", repository, "--workflow", workflow, "--event", "push",
      "--branch", tag, "--commit", commit, "--limit", "1", "--json", "headBranch,headSha,status,conclusion,url",
    ]);
    if (run && (run.headBranch !== tag || run.headSha !== commit)) {
      throw new Error(`GitHub returned a workflow run for a different release: ${run.url}`);
    }
    if (run?.status === "completed") {
      if (run.conclusion !== "success") {
        throw new Error(`Release workflow concluded ${run.conclusion}: ${run.url}`);
      }
      log(`Release workflow succeeded: ${run.url}`);
      // Retention verifies the actual public Latest release again before archiving.
      await retain(tag);
      return;
    }
    const status = run?.status ?? "waiting for the tag workflow";
    if (status !== lastStatus) log(`${tag}: ${status}${run ? ` (${run.url})` : ""}`);
    lastStatus = status;
    await sleep(Math.min(60_000, Math.max(0, deadline - now())));
  }
  throw new Error(`Timed out waiting for ${tag}. Rerun this command to resume.`);
}

if (import.meta.main) {
  try {
    if (process.env.GITHUB_ACTIONS === "true") throw new Error("Publish from the maintainer workstation with the local release archive.");
    await publishRelease({ tag: process.argv.length === 3 ? process.argv[2] : undefined });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
