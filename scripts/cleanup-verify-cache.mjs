import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_CLEANUP_POLICY,
  applyLocalArtifactCleanup,
  formatCleanupReport,
  planLocalArtifactCleanup,
} from "./cleanup-local-artifacts.mjs";

const localRoot = fileURLToPath(new URL("../", import.meta.url));
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });

// Darwin's <sys/fcntl.h> defines O_EXLOCK, which Node does not export.
// Combined with O_NONBLOCK it takes a flock at open or fails immediately.
const DARWIN_O_EXLOCK = 0x20;
const lockNames = [".cargo-build-lock", ".cargo-artifact-lock", ".cargo-lock"];

export function cleanupBeforeVerify({
  repoRoot = localRoot,
  env = process.env,
  log = console.log,
} = {}) {
  if (
    process.platform !== "darwin" ||
    env.CI ||
    env.CARGO_TARGET_DIR ||
    env.CARGO_BUILD_TARGET_DIR ||
    env.CARGO_BUILD_BUILD_DIR
  ) {
    return;
  }
  const root = resolve(repoRoot);
  const target = join(root, "target");
  const debug = join(target, "debug");
  const descriptors = [];
  try {
    const optIn = stat(join(root, ".cleanup-on-verify"));
    if (!optIn?.isFile() || optIn.size !== 0) return;
    if (!stat(target)?.isDirectory() || !stat(debug)?.isDirectory()) return;
    if (stat(join(target, ".cleanup-keep")) || stat(join(debug, ".cleanup-keep"))) {
      return;
    }

    // Never create missing locks. Cargo uses two locks on recent toolchains
    // and one on older versions. Take every existing lock until removal ends.
    for (const name of lockNames) {
      const path = join(debug, name);
      const before = stat(path);
      if (!before) continue;
      if (!before.isFile() || before.nlink !== 1) return;
      const fd = openSync(
        path,
        constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | DARWIN_O_EXLOCK,
      );
      descriptors.push(fd);
      const locked = fstatSync(fd);
      if (before.dev !== locked.dev || before.ino !== locked.ino) return;
    }
    if (descriptors.length === 0) return;

    const plan = planLocalArtifactCleanup({
      repoRoot: root,
      policy: { ...DEFAULT_CLEANUP_POLICY, scope: "cache" },
    });
    const results = applyLocalArtifactCleanup(plan, { apply: true });
    log(formatCleanupReport({ apply: true, plan, results }));
    return results;
  } catch (error) {
    // Housekeeping must never turn a busy Cargo directory into a failed build.
    const reason = error.code === "EAGAIN" ? "Cargo is busy" : error.message;
    log("Local debug cache cleanup stopped. " + reason);
  } finally {
    for (const fd of descriptors) closeSync(fd);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  cleanupBeforeVerify();
}
