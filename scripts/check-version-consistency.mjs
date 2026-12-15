#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const appPackagePath = resolve(repoRoot, "package.json");
const packageLockPath = resolve(repoRoot, "package-lock.json");
const coreCargoTomlPath = resolve(repoRoot, "Cargo.toml");
const cargoTomlPath = resolve(repoRoot, "src-tauri", "Cargo.toml");
const cargoLockPath = resolve(repoRoot, "Cargo.lock");
const tauriConfigPath = resolve(repoRoot, "src-tauri", "tauri.conf.json");
const readmePath = resolve(repoRoot, "README.md");
const contributingPath = resolve(repoRoot, "CONTRIBUTING.md");
const releaseNotesDirectory = resolve(repoRoot, "docs", "releases");

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function requireMatch(label, source, pattern) {
  const match = source.match(pattern);
  if (!match?.[1]) {
    throw new Error(`Could not find ${label}`);
  }
  return match[1];
}

const appVersion = readJson(appPackagePath).version;
const releaseTag = `v${appVersion}`;
const releaseNotesFilename = `RELEASE_NOTES_${releaseTag}.md`;
const releaseNotesRelativePath = `docs/releases/${releaseNotesFilename}`;
const releaseNotesPath = resolve(releaseNotesDirectory, releaseNotesFilename);
const retainedReleaseNotes = (existsSync(releaseNotesDirectory)
  ? readdirSync(releaseNotesDirectory, { withFileTypes: true })
  : []
)
  .filter(
    (entry) => entry.isFile() && /^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(entry.name),
  )
  .map((entry) => entry.name)
  .sort();
const rootReleaseNotes = readdirSync(repoRoot, { withFileTypes: true })
  .filter(
    (entry) => entry.isFile() && /^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(entry.name),
  )
  .map((entry) => entry.name)
  .sort();
const packageLock = readJson(packageLockPath);
const coreCargoToml = readText(coreCargoTomlPath);
const cargoToml = readText(cargoTomlPath);
const cargoLock = readText(cargoLockPath);
const tauriConfig = readJson(tauriConfigPath);
const readme = readText(readmePath);
const contributing = readText(contributingPath);

const versions = [
  ["package-lock root version", packageLock.version],
  ["package-lock package version", packageLock.packages?.[""]?.version],
  [
    "core Cargo.toml package version",
    requireMatch("core Cargo.toml package version", coreCargoToml, /^version = "([^"]+)"$/m),
  ],
  ["Cargo.toml package version", requireMatch("Cargo.toml package version", cargoToml, /^version = "([^"]+)"$/m)],
  [
    "Cargo.lock filament-manager-core package version",
    requireMatch(
      "Cargo.lock filament-manager-core package version",
      cargoLock,
      /\[\[package\]\]\r?\nname = "filament-manager-core"\r?\nversion = "([^"]+)"/,
    ),
  ],
  [
    "Cargo.lock package version",
    requireMatch(
      "Cargo.lock bambu-filament-manager package version",
      cargoLock,
      /\[\[package\]\]\r?\nname = "bambu-filament-manager"\r?\nversion = "([^"]+)"/,
    ),
  ],
  ["Tauri config version", tauriConfig.version],
];

const documentationVersions = [
  ["README guide version", requireMatch("README guide version", readme, /Guides for v(\d+\.\d+\.\d+)\b/)],
];
const mismatches = [];
if (rootReleaseNotes.length > 0) {
  mismatches.push(
    `release notes must live under docs/releases, not the repository root: ${rootReleaseNotes.join(", ")}`,
  );
}
if (retainedReleaseNotes.length > 3) {
  mismatches.push(
    `release notes retention has ${retainedReleaseNotes.length} files, expected at most 3: ${retainedReleaseNotes.join(", ")}`,
  );
}

const contributingReleaseNotes = new Set(
  Array.from(
    contributing.matchAll(
      /^- \[v\d+\.\d+\.\d+\]\(docs\/releases\/(RELEASE_NOTES_v\d+\.\d+\.\d+\.md)\)$/gm,
    ),
    (match) => match[1],
  ),
);
for (const filename of retainedReleaseNotes) {
  if (!contributingReleaseNotes.has(filename)) {
    mismatches.push(`CONTRIBUTING release notes link is missing for ${filename}`);
  }
}
for (const filename of contributingReleaseNotes) {
  if (!retainedReleaseNotes.includes(filename)) {
    mismatches.push(`CONTRIBUTING links to missing release notes file ${filename}`);
  }
}

for (const [label, version] of versions) {
  if (version !== appVersion) {
    mismatches.push(`${label} is ${version ?? "missing"}, expected ${appVersion}`);
  }
}
for (const [label, version] of documentationVersions) {
  if (version !== appVersion) {
    mismatches.push(`${label} is ${version}, expected ${appVersion}`);
  }
}

// main can contain a candidate while /releases/latest still serves the previous version.
const latestReleaseUrl = "https://github.com/bliatun-code/Filament-Manager/releases/latest";
if (
  !readme.includes(`[**Download latest release**](${latestReleaseUrl})`) &&
  !readme.includes(`[Download latest release](${latestReleaseUrl})`)
) {
  mismatches.push("README latest-release download link is missing");
}
const expectedReleaseNotesLink = `- [${releaseTag}](${releaseNotesRelativePath})`;
if (!contributing.split(/\r?\n/).includes(expectedReleaseNotesLink)) {
  mismatches.push(`CONTRIBUTING release notes link is missing, expected ${expectedReleaseNotesLink}`);
}

if (!existsSync(releaseNotesPath)) {
  mismatches.push(`release notes file ${releaseNotesRelativePath} is missing`);
} else {
  const releaseNotesHeading = readText(releaseNotesPath).split(/\r?\n/, 1)[0];
  const expectedReleaseNotesHeading = `# Filament Manager ${releaseTag}`;
  if (releaseNotesHeading !== expectedReleaseNotesHeading) {
    mismatches.push(
      `release notes heading is ${releaseNotesHeading || "missing"}, expected ${expectedReleaseNotesHeading}`,
    );
  }
}

if (mismatches.length > 0) {
  console.error("Version consistency check failed:");
  for (const mismatch of mismatches) {
    console.error(`  - ${mismatch}`);
  }
  process.exit(1);
}

console.log(`Version consistency ok (${releaseTag}).`);
