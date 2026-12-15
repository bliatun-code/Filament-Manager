import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const scriptPath = resolve("scripts", "check-version-consistency.mjs");
const version = "0.23.0";
const tag = `v${version}`;
const latestReleaseUrl = "https://github.com/bliatun-code/Filament-Manager/releases/latest";
const downloadLink = `[**Download latest release**](${latestReleaseUrl})`;
const guides = `Guides for ${tag}`;

function writeFixture(root, overrides = {}) {
  const files = {
    "package.json": `${JSON.stringify({ version }, null, 2)}\n`,
    "package-lock.json": `${JSON.stringify({ version, packages: { "": { version } } }, null, 2)}\n`,
    "Cargo.toml": `[package]\nname = "filament-manager-core"\nversion = "${version}"\n`,
    "src-tauri/Cargo.toml": `[package]\nversion = "${version}"\n`,
    "Cargo.lock": `[[package]]\nname = "bambu-filament-manager"\nversion = "${version}"\n\n[[package]]\nname = "filament-manager-core"\nversion = "${version}"\n`,
    "src-tauri/tauri.conf.json": `${JSON.stringify({ version }, null, 2)}\n`,
    "README.md": `${downloadLink} · ${guides}\n`,
    "CONTRIBUTING.md": `Release notes:\n\n- [${tag}](docs/releases/RELEASE_NOTES_${tag}.md)\n`,
    [`docs/releases/RELEASE_NOTES_${tag}.md`]: `# Filament Manager ${tag}\n\nRelease date: 2026-08-10\n`,
    ...overrides,
  };

  for (const [relativePath, contents] of Object.entries(files)) {
    if (contents === null) {
      continue;
    }
    const path = resolve(root, relativePath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
}

function runFixture(t, overrides = {}) {
  const root = mkdtempSync(resolve(tmpdir(), "filament-version-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFixture(root, overrides);
  return spawnSync(process.execPath, [scriptPath], {
    cwd: root,
    encoding: "utf8",
  });
}

test("accepts matching version metadata and release notes", (t) => {
  const result = runFixture(t);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Version consistency ok \(v0\.23\.0\)\./);
});

test("rejects a core crate version that would leak into backups and catalog requests", (t) => {
  const result = runFixture(t, {
    "Cargo.toml": `[package]\nname = "filament-manager-core"\nversion = "0.1.0"\n`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /core Cargo\.toml package version is 0\.1\.0, expected 0\.23\.0/);
});

test("rejects a stale locked core crate version", (t) => {
  const result = runFixture(t, {
    "Cargo.lock": `[[package]]\nname = "bambu-filament-manager"\nversion = "${version}"\n\n[[package]]\nname = "filament-manager-core"\nversion = "0.1.0"\n`,
  });
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /Cargo\.lock filament-manager-core package version is 0\.1\.0, expected 0\.23\.0/,
  );
});

test("rejects a missing versioned release notes file", (t) => {
  const result = runFixture(t, { [`docs/releases/RELEASE_NOTES_${tag}.md`]: null });
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /release notes file docs\/releases\/RELEASE_NOTES_v0\.23\.0\.md is missing/,
  );
});

test("rejects a missing latest-release download link", (t) => {
  const result = runFixture(t, { "README.md": `${guides}\n` });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /README latest-release download link is missing/);
});

test("rejects labeling the latest published download with the candidate version", (t) => {
  const result = runFixture(t, {
    "README.md": `[**Download latest release · ${tag}**](${latestReleaseUrl}) · ${guides}\n`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /README latest-release download link is missing/);
});

test("rejects a stale README guide version even with the correct download link", (t) => {
  const result = runFixture(t, {
    "README.md": `${downloadLink} · Guides for v0.22.0\n`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /README guide version is 0\.22\.0, expected 0\.23\.0/);
});

test("rejects lookalike download destinations and an unlinked URL", async (t) => {
  for (const destination of [
    "https://github.com/bliatun-code/Filament-Manager/releases/latest/other",
    "https://example.invalid/https://github.com/bliatun-code/Filament-Manager/releases/latest",
  ]) {
    await t.test(destination, (t) => {
      const result = runFixture(t, {
        "README.md": `[Download latest release](${destination}) · ${guides}\n`,
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /README latest-release download link is missing/);
    });
  }
  await t.test("plain text is not a download link", (t) => {
    const result = runFixture(t, {
      "README.md": `Download latest release · ${guides}\n${latestReleaseUrl}\n`,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /README latest-release download link is missing/);
  });
});

test("rejects a mismatched release notes heading", (t) => {
  const result = runFixture(t, {
    [`docs/releases/RELEASE_NOTES_${tag}.md`]: "# Filament Manager v0.22.1\n",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release notes heading is # Filament Manager v0\.22\.1/);
});

test("rejects retaining more than three release notes", (t) => {
  const result = runFixture(t, {
    "docs/releases/RELEASE_NOTES_v0.20.0.md": "# Filament Manager v0.20.0\n",
    "docs/releases/RELEASE_NOTES_v0.21.0.md": "# Filament Manager v0.21.0\n",
    "docs/releases/RELEASE_NOTES_v0.22.0.md": "# Filament Manager v0.22.0\n",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release notes retention has 4 files, expected at most 3/);
});

test("rejects contributor links to release notes that are no longer retained", (t) => {
  const result = runFixture(t, {
    "CONTRIBUTING.md": `Release notes:\n\n- [${tag}](docs/releases/RELEASE_NOTES_${tag}.md)\n- [v0.22.0](docs/releases/RELEASE_NOTES_v0.22.0.md)\n`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CONTRIBUTING links to missing release notes file RELEASE_NOTES_v0\.22\.0\.md/);
});

test("rejects release notes at the repository root", (t) => {
  const result = runFixture(t, {
    "RELEASE_NOTES_v0.22.0.md": "# Filament Manager v0.22.0\n",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release notes must live under docs\/releases/);
});
