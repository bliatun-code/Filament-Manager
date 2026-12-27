import assert from "node:assert/strict";
import {
  closeSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_CLEANUP_POLICY,
  applyLocalArtifactCleanup,
  formatCleanupReport,
  parseCleanupArguments,
  planLocalArtifactCleanup,
} from "./cleanup-local-artifacts.mjs";
import { cleanupBeforeVerify } from "./cleanup-verify-cache.mjs";

const DAY_MS = 86_400_000;
const MIB = 1024 ** 2;
const NOW = Date.UTC(2026, 0, 31);
const CRATE = "build/filament-manager-core/";
const OLD = CRATE + "0123456789abcdef";
const NEW = CRATE + "fedcba9876543210";
const LEGACY = "build/anyhow-0123456789abcdef";
const INCREMENTAL = "incremental/bambu_filament_manager-01ve1relwlf6u";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "fm-build-cache-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "bambu-filament-manager" }));
  const debug = join(root, "target", "debug");
  mkdirSync(debug, { recursive: true });
  const plan = (overrides = {}) => planLocalArtifactCleanup({
    repoRoot: root,
    now: NOW,
    policy: { ...DEFAULT_CLEANUP_POLICY, scope: "cache", ...overrides },
  });
  return { root, debug, plan };
}

function ageTree(path, days) {
  const date = new Date(NOW - DAY_MS * days);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) ageTree(child, days);
    else utimesSync(child, date, date);
  }
  utimesSync(path, date, date);
}

function unit(debug, name, days, bytes = 32) {
  const path = join(debug, name);
  const output = join(path, name === INCREMENTAL ? "s-habc123-0def456-abcdef" : "out");
  mkdirSync(output, { recursive: true });
  if (name === LEGACY) writeFileSync(join(path, "invoked.timestamp"), "");
  if (name.startsWith(CRATE)) mkdirSync(join(path, "fingerprint"));
  const data = join(output, "test.o");
  writeFileSync(data, Buffer.alloc(bytes, 1));
  ageTree(path, days);
  return { path, data };
}

function selected(plan) {
  return plan.decisions.filter((d) => d.action === "remove").map((d) => d.path).sort();
}

test("an active debug profile lets old Cargo caches expire independently", (t) => {
  const { debug, plan } = fixture(t);
  const old = unit(debug, OLD, 14);
  const recent = unit(debug, NEW, 1);
  const legacy = unit(debug, LEGACY, 28);
  const incremental = unit(debug, INCREMENTAL, 30);
  utimesSync(debug, new Date(NOW), new Date(NOW));
  const expected = [old.path, incremental.path, legacy.path].sort();
  for (const scope of ["cache", "build", "all"]) {
    assert.deepEqual(selected(plan({ scope })), expected);
  }
  assert.deepEqual(selected(plan({ scope: "artifacts" })), []);
  const preview = plan();
  const results = applyLocalArtifactCleanup(preview);
  assert.ok(existsSync(old.data));
  const report = formatCleanupReport({ plan: preview, results, apply: false });
  assert.match(report, /Estimated debug cache: .* MiB eligible/);
  applyLocalArtifactCleanup(preview, { apply: true });
  for (const name of expected) assert.equal(existsSync(name), false);
  assert.ok(existsSync(recent.data));
  assert.deepEqual(selected(plan()), []);
});

test("cache scope cannot select whole profiles, releases, loose files or lookalikes", (t) => {
  const { root, debug, plan } = fixture(t);
  const old = unit(debug, OLD, 25);
  const keep = [
    unit(join(root, "target/release"), LEGACY, 90).data,
    unit(join(root, "target/msrv/debug"), NEW, 90).data,
    unit(join(root, "tmp/project/target/debug"), NEW, 90).data,
    unit(join(root, "release-artifacts"), NEW, 90).data,
  ];
  for (const name of ["build/notes", NEW, INCREMENTAL, "deps", "bundle", ".fingerprint"]) {
    const path = join(debug, name);
    mkdirSync(path, { recursive: true });
    const file = join(path, "notes.txt");
    writeFileSync(file, "keep");
    keep.push(file);
  }
  ageTree(debug, 25);
  const whole = selected(plan({ scope: "build" })).filter((path) => path.startsWith(debug));
  assert.deepEqual(whole, [debug]);
  const cachePlan = plan({ buildDays: 0 });
  assert.deepEqual(selected(cachePlan), [old.path]);
  applyLocalArtifactCleanup(cachePlan, { apply: true });
  for (const path of keep) assert.ok(existsSync(path));
});

test("a size limit trims oldest first while protecting entries younger than a day", (t) => {
  const { debug, plan } = fixture(t);
  const old = unit(debug, OLD, 3, MIB);
  const middle = unit(debug, NEW, 2, MIB);
  unit(debug, INCREMENTAL, 0.5, MIB);
  assert.deepEqual(selected(plan({ cacheLimitMiB: 3 })), []);
  assert.deepEqual(selected(plan({ cacheLimitMiB: 2 })), [old.path]);
  assert.deepEqual(selected(plan({ cacheLimitMiB: 0 })), [old.path, middle.path].sort());
  const args = parseCleanupArguments(["--scope", "cache", "--cache-limit-mib", "50"]);
  assert.equal(args.policy.cacheLimitMiB, 50);
  assert.throws(() => parseCleanupArguments(["--cache-limit-mib=-1"]), /non-negative/);
  assert.throws(() => parseCleanupArguments(["--cache-limit-mib="]), /non-negative/);
});

test("hard links count once and external links are excluded from reclaimed bytes", (t) => {
  const { root, debug, plan } = fixture(t);
  const first = unit(debug, OLD, 4, MIB);
  const second = unit(debug, INCREMENTAL, 2, 0);
  linkSync(first.data, join(second.path, "shared.o"));
  ageTree(second.path, 2);
  const both = plan({ cacheLimitMiB: 1 });
  assert.deepEqual(selected(both), []);
  assert.equal(both.decisions.reduce((sum, d) => sum + d.bytes, 0), MIB);
  linkSync(first.data, join(root, "kept.o"));
  assert.equal(plan().decisions.reduce((sum, d) => sum + d.bytes, 0), 0);
});

test("a surviving cache keeps its shared blocks and a retired copy claims no space", (t) => {
  const { debug, plan } = fixture(t);
  const old = unit(debug, OLD, 25, MIB);
  const recent = unit(debug, INCREMENTAL, 2, 0);
  const keptFile = join(recent.path, "shared.o");
  linkSync(old.data, keptFile);
  const preview = plan();
  assert.deepEqual(selected(preview), [old.path]);
  assert.equal(preview.decisions.find((d) => d.path === old.path).bytes, 0);
  assert.equal(preview.decisions.find((d) => d.path === recent.path).bytes, MIB);
  applyLocalArtifactCleanup(preview, { apply: true });
  assert.equal(lstatSync(keptFile).size, MIB);
});

test("both full backup names and late protection markers prevent cache removal", (t) => {
  const { debug, plan } = fixture(t);
  const automatic = unit(debug, OLD, 20);
  const manual = unit(debug, NEW, 20);
  const late = unit(debug, LEGACY, 20);
  writeFileSync(join(automatic.path, "out", "filament-manager-1777777777-random.json"), "{}");
  writeFileSync(join(manual.path, "out", "filament-manager-backup-2026-12-15.json"), "{}");
  ageTree(debug, 20);
  const preview = plan();
  assert.deepEqual(selected(preview), [late.path]);
  assert.deepEqual(selected(plan({ scope: "build" })), [late.path]);
  writeFileSync(join(late.path, "out", ".cleanup-keep"), "");
  ageTree(late.path, 20);
  const results = applyLocalArtifactCleanup(preview, { apply: true });
  assert.ok(results.every((r) => r.outcome === "retained"));
  assert.ok([automatic, manual, late].every((entry) => existsSync(entry.data)));
});

test("cache-only apply rejects forged categories and unrelated directories", (t) => {
  const { debug, plan } = fixture(t);
  unit(debug, OLD, 25);
  const preview = plan();
  const other = join(debug, "bundle");
  mkdirSync(other);
  preview.decisions[0].path = other;
  const [result] = applyLocalArtifactCleanup(preview, { apply: true });
  assert.equal(result.outcome, "retained");
  preview.decisions[0].category = "build";
  assert.throws(() => applyLocalArtifactCleanup(preview, { apply: true }), /non-cache/);
  assert.ok(existsSync(other));
});

test("markers protect descendants and prevent deleting a whole inactive parent", (t) => {
  const { debug, plan } = fixture(t);
  const protectedUnit = unit(debug, OLD, 25);
  const free = unit(debug, NEW, 25);
  writeFileSync(join(protectedUnit.path, "out", ".cleanup-keep"), "");
  ageTree(debug, 25);
  assert.deepEqual(selected(plan({ scope: "build" })), [free.path]);
  writeFileSync(join(debug, CRATE, ".cleanup-keep"), "");
  assert.deepEqual(selected(plan({ cacheLimitMiB: 0 })), []);
  const other = unit(debug, INCREMENTAL, 30);
  const planned = plan();
  assert.deepEqual(selected(planned), [other.path]);
  writeFileSync(join(debug, ".cleanup-keep"), "");
  const applied = applyLocalArtifactCleanup(planned, { apply: true });
  assert.ok(applied.every((r) => r.outcome === "retained"));
  assert.ok(existsSync(other.data));
});

test("nested activity, a replacement directory, and database files prevent deletion", (t) => {
  const { debug, plan } = fixture(t);
  const changed = unit(debug, OLD, 25);
  const replaced = unit(debug, NEW, 25);
  const protectedUnit = unit(debug, INCREMENTAL, 25);
  writeFileSync(join(protectedUnit.path, "library.db-wal"), "");
  ageTree(protectedUnit.path, 25);
  const before = plan();
  assert.deepEqual(selected(before), [changed.path, replaced.path].sort());
  utimesSync(changed.data, new Date(NOW), new Date(NOW));
  renameSync(replaced.path, replaced.path + "-previous");
  unit(debug, NEW, 25);
  const results = applyLocalArtifactCleanup(before, { apply: true });
  assert.ok(results.every((r) => r.outcome === "retained"));
  assert.ok(existsSync(changed.data));
  assert.ok(existsSync(replaced.data));
  assert.ok(existsSync(protectedUnit.data));
  assert.deepEqual(selected(plan()), [replaced.path]);
});

test("cache pruning refuses a symlink in a unit or a switched cache parent",
  { skip: process.platform === "win32" }, (t) => {
    const { root, debug, plan } = fixture(t);
    const old = unit(debug, OLD, 25);
    const external = unit(join(root, "outside"), OLD, 30);
    const linked = unit(debug, INCREMENTAL, 25);
    symlinkSync(external.path, join(linked.path, "data"), "dir");
    ageTree(linked.path, 25);
    const before = plan();
    assert.deepEqual(selected(before), [old.path]);
    renameSync(join(debug, "build"), join(debug, "saved-build"));
    symlinkSync(join(root, "outside/build"), join(debug, "build"), "dir");
    assert.deepEqual(selected(plan()), []);
    assert.throws(() => applyLocalArtifactCleanup(before, { apply: true }), /symbolic link/);
    assert.ok(existsSync(external.data));
  });

test("the verify hook requires a local opt-in and skips CI, custom targets and a held lock",
  { skip: process.platform !== "darwin" }, (t) => {
    const { root, debug } = fixture(t);
    const stale = unit(debug, OLD, 30);
    const fresh = unit(debug, NEW, 1);
    writeFileSync(fresh.data, "recent");
    const release = unit(join(root, "target/release"), OLD, 30);
    const firstLock = join(debug, ".cargo-build-lock");
    const lock = join(debug, ".cargo-artifact-lock");
    writeFileSync(firstLock, "");
    writeFileSync(lock, "");
    const log = [];
    const run = (env = {}) => cleanupBeforeVerify({ repoRoot: root, env, log: (s) => log.push(s) });
    run();
    assert.ok(existsSync(stale.data));
    writeFileSync(join(root, ".cleanup-on-verify"), "");
    run({ CI: "true" });
    run({ CARGO_TARGET_DIR: "elsewhere" });
    run({ CARGO_BUILD_TARGET_DIR: "custom-target" });
    run({ CARGO_BUILD_BUILD_DIR: "custom-build" });
    assert.ok(existsSync(stale.data));
    const fd = openSync(lock, constants.O_RDWR | constants.O_NONBLOCK | 0x20);
    try {
      run();
      assert.ok(existsSync(stale.data));
      assert.match(log.at(-1), /Cargo is busy/);
    } finally {
      closeSync(fd);
    }
    const results = run();
    assert.equal(results.filter((r) => r.outcome === "removed").length, 1);
    assert.equal(existsSync(stale.data), false);
    assert.ok(existsSync(fresh.data));
    assert.ok(existsSync(release.data));
    assert.ok(lstatSync(lock).isFile());
    assert.ok(run().every((r) => r.outcome === "retained"));
  });

test("verify requires a regular empty opt-in and real Cargo locks",
  { skip: process.platform !== "darwin" }, (t) => {
    const { root, debug } = fixture(t);
    const stale = unit(debug, OLD, 25);
    const marker = join(root, ".cleanup-on-verify");
    const lock = join(debug, ".cargo-lock");
    const run = () => cleanupBeforeVerify({ repoRoot: root, env: {}, log() {} });
    writeFileSync(marker, "");
    run();
    assert.ok(existsSync(stale.data));
    symlinkSync(marker, lock);
    run();
    assert.ok(existsSync(stale.data));
    rmSync(lock);
    writeFileSync(lock, "");
    writeFileSync(marker, "disabled");
    run();
    assert.ok(existsSync(stale.data));
    rmSync(marker);
    symlinkSync(lock, marker);
    run();
    assert.ok(existsSync(stale.data));
  });
