import assert from "node:assert/strict";
import test from "node:test";
import { publishRelease } from "./publish-release.mjs";

const tag = "v1.2.3";
const ref = `refs/tags/${tag}`;
const tagObject = "a".repeat(40);
const commit = "b".repeat(40);
const success = { headBranch: tag, headSha: commit, status: "completed", conclusion: "success", url: "workflow/42" };
const canonical = "git@github.com:bliatun-code/Filament-Manager.git";

function setup({ remoteRef = "", origin = canonical, runs = [success], trusted = true } = {}) {
  const events = [];
  let time = 0;
  const options = {
    tag, log() {}, now: () => time, sleep: async (ms) => { time += ms; },
    git(args) {
      switch (args[0]) {
        case "remote": return args.includes("--push") ? origin : canonical;
        case "rev-parse": return args[2] === `${ref}^{tag}` ? tagObject : commit;
        case "show": return '{"version":"1.2.3"}';
        case "ls-remote": return remoteRef;
        case "fetch":
          assert.deepEqual(args, ["fetch", "--no-tags", "origin", "refs/heads/main"]);
          return "";
        case "merge-base":
          assert.deepEqual(args, ["merge-base", "--is-ancestor", commit, "FETCH_HEAD"]);
          events.push("main");
          return "";
        case "push":
          assert.deepEqual(args, ["push", "--no-follow-tags", "origin", `${tagObject}:${ref}`]);
          events.push("push");
          return "";
        default: assert.fail(`Unexpected Git arguments: ${args}`);
      }
    },
    verify(object) {
      assert.equal(object, tagObject);
      if (!trusted) throw new Error("Invalid signature");
      events.push("verify");
    },
    gh(args) {
      assert.equal(args[args.indexOf("--workflow") + 1], "release-build.yml");
      assert.equal(args[args.indexOf("--event") + 1], "push");
      assert.equal(args[args.indexOf("--branch") + 1], tag);
      assert.equal(args[args.indexOf("--commit") + 1], commit);
      events.push("poll");
      const run = runs.shift();
      return run ? [run] : [];
    },
    retain(verifiedTag) {
      assert.equal(verifiedTag, tag);
      events.push("retain");
    },
  };
  return { options, events };
}

test("publishing pushes the verified tag and waits for its successful workflow before retention", async () => {
  const { options, events } = setup({ runs: [null, { ...success, status: "in_progress" }, success] });
  await publishRelease(options);
  assert.deepEqual(events, ["verify", "main", "push", "poll", "poll", "poll", "retain"]);
});

test("a resumed publication with the same remote tag goes straight to the workflow", async () => {
  const { options, events } = setup({ remoteRef: `${tagObject}\t${ref}` });
  await publishRelease(options);
  assert.deepEqual(events, ["verify", "poll", "retain"]);
});

test("a failed, missing or unrelated workflow cannot trigger retention", async () => {
  for (const [runs, expected] of [
    [[{ ...success, conclusion: "failure" }], /workflow concluded failure/],
    [[{ ...success, headSha: "c".repeat(40) }], /different release/],
    [[], /Timed out/],
  ]) {
    const { options, events } = setup({ runs, remoteRef: `${tagObject}\t${ref}` });
    await assert.rejects(publishRelease(options), expected);
    assert.ok(!events.includes("retain"));
  }
});

test("invalid tag signatures, a different remote tag or a fork prevent push and retention", async () => {
  for (const [config, expected] of [
    [{ trusted: false }, /Invalid signature/],
    [{ remoteRef: `${commit}\t${ref}` }, /differs from the verified local tag/],
    [{ origin: "https://github.com/other/Filament-Manager" }, /canonical GitHub/],
  ]) {
    const { options, events } = setup(config);
    await assert.rejects(publishRelease(options), expected);
    assert.ok(!events.includes("push"));
    assert.ok(!events.includes("retain"));
  }
});
