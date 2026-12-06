import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

function requireSafeName(name) {
  if (typeof name !== "string" || !name || name.startsWith(".") ||
      /[. ]$|[<>:"/\\|?*\x00-\x1f\x7f]/u.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error(`Unsafe release archive name: ${JSON.stringify(name)}`);
  }
}

function validateRelease(release) {
  requireSafeName(release.tag_name);
  if (!Number.isSafeInteger(release.id) || release.id <= 0 ||
      !Array.isArray(release.assets) || release.assets.length === 0) {
    throw new Error(`Missing release identity or assets for ${release.tag_name}`);
  }
  const names = new Set();
  for (const asset of release.assets) {
    requireSafeName(asset.name);
    const key = asset.name.normalize("NFC").toLowerCase();
    if (names.has(key)) throw new Error(`Duplicate asset name: ${asset.name}`);
    names.add(key);
    if (!Number.isSafeInteger(asset.id) || asset.id <= 0 || asset.state !== "uploaded" ||
        !Number.isSafeInteger(asset.size) || asset.size < 0 ||
        !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
      throw new Error(`Incomplete asset metadata for ${release.tag_name}/${asset.name}`);
    }
  }
}

// Downloading an asset changes its download count. Keep the original API
// response on disk and compare everything except volatile counters and order.
function comparableMetadata({ assets, reactions, ...release }) {
  return {
    ...release,
    assets: assets.map(({ download_count, ...asset }) => asset).sort((a, b) => a.id - b.id),
  };
}

async function requireDirectory(path) {
  if (!(await lstat(path)).isDirectory()) throw new Error(`Expected archive directory: ${path}`);
}

async function syncArchiveEntry(path, directory = false) {
  // Node cannot open a Windows directory handle for FlushFileBuffers. Flush
  // every regular file on Windows; POSIX also supports syncing directory entries.
  if (directory && process.platform === "win32") return;
  const handle = await open(path, process.platform === "win32" ? "r+" : "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function prepareArchiveRoot(path) {
  const firstCreated = await mkdir(path, { recursive: true, mode: 0o700 });
  await requireDirectory(path);
  // Persist the parent entries if the durable archive path was just created.
  let created = resolve(path);
  const top = resolve(firstCreated ?? path);
  while (true) {
    const parent = dirname(created);
    await syncArchiveEntry(parent, true);
    if (created === top || parent === created) break;
    created = parent;
  }
}

async function regularFileSize(path) {
  const stat = await lstat(path);
  if (!stat.isFile()) throw new Error(`Expected regular archive file: ${path}`);
  return stat.size;
}

async function readText(path) {
  await regularFileSize(path);
  return readFile(path, "utf8");
}

function verifyManifest(text, manifestName, digests) {
  const lines = text.trimEnd().split(/\r?\n/);
  for (const line of lines) {
    const match = /^([a-f0-9]{64})[ \t]+\*?(.+)$/i.exec(line);
    if (!match || digests.get(match[2]) !== match[1].toLowerCase()) {
      throw new Error(`Invalid published checksum in ${manifestName}: ${line}`);
    }
  }
}

async function verifyDirectory(directory, release, attestation) {
  await requireDirectory(directory);
  const metadata = JSON.parse(await readText(join(directory, "published-release.json")));
  validateRelease(metadata);
  if (!isDeepStrictEqual(comparableMetadata(metadata), comparableMetadata(release)) ||
      await readText(join(directory, "release-notes.md")) !== (release.body ?? "")) {
    throw new Error(`Archived release metadata differs from GitHub for ${release.tag_name}`);
  }
  if (attestation != null) {
    const expected = attestation.attestation?.bundle;
    const saved = JSON.parse(await readText(join(directory, "release-attestation.json")));
    if (!expected || !isDeepStrictEqual(saved.attestation?.bundle, expected)) {
      throw new Error(`Archived release attestation differs from GitHub for ${release.tag_name}`);
    }
  }
  const assetsDir = join(directory, "published-assets");
  await requireDirectory(assetsDir);
  if (!isDeepStrictEqual((await readdir(assetsDir)).sort(), release.assets.map(a => a.name).sort())) {
    throw new Error(`Archived asset list differs from GitHub for ${release.tag_name}`);
  }
  const digests = new Map();
  for (const asset of release.assets) {
    const file = join(assetsDir, asset.name);
    if (await regularFileSize(file) !== asset.size) throw new Error(`Size mismatch: ${file}`);
    const hash = createHash("sha256");
    for await (const part of createReadStream(file)) hash.update(part);
    const digest = hash.digest("hex");
    if (`sha256:${digest}` !== asset.digest) throw new Error(`SHA-256 mismatch: ${file}`);
    digests.set(asset.name, digest);
  }
  for (const name of digests.keys()) {
    if (/^SHA256SUMS(?:-[\w-]+)?(?:\.txt)?$/i.test(name)) {
      verifyManifest(await readText(join(assetsDir, name)), name, digests);
    }
  }
  return directory;
}

async function persistArchive(directory, release, attestation) {
  await verifyDirectory(directory, release, attestation);
  const assetsDir = join(directory, "published-assets");
  for (const asset of release.assets) await syncArchiveEntry(join(assetsDir, asset.name));
  await syncArchiveEntry(join(directory, "published-release.json"));
  await syncArchiveEntry(join(directory, "release-notes.md"));
  if (attestation != null) await syncArchiveEntry(join(directory, "release-attestation.json"));
  await syncArchiveEntry(assetsDir, true);
  await syncArchiveEntry(directory, true);
}

export async function verifyArchivedRelease({ archiveDir, release, attestation }) {
  validateRelease(release);
  await requireDirectory(archiveDir);
  return verifyDirectory(join(archiveDir, release.tag_name), release, attestation);
}

export async function archiveRelease({ archiveDir, release, downloadAsset, attestation }) {
  validateRelease(release);
  await prepareArchiveRoot(archiveDir);
  const destination = join(archiveDir, release.tag_name);
  const existing = await lstat(destination).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    await persistArchive(destination, release, attestation);
    await syncArchiveEntry(archiveDir, true);
    return destination;
  }

  const staging = await mkdtemp(join(archiveDir, `.${release.tag_name}-`));
  try {
    const assetsDir = join(staging, "published-assets");
    await mkdir(assetsDir);
    await writeFile(join(staging, "published-release.json"), JSON.stringify(release, null, 2) + "\n");
    await writeFile(join(staging, "release-notes.md"), release.body ?? "");
    if (attestation != null) {
      await writeFile(join(staging, "release-attestation.json"), JSON.stringify(attestation, null, 2) + "\n");
    }
    for (const asset of release.assets) await downloadAsset(asset, join(assetsDir, asset.name));
    await persistArchive(staging, release, attestation);
    try {
      await rename(staging, destination);
    } catch (error) {
      // Another release finalizer may have installed the same verified archive.
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      await persistArchive(destination, release, attestation);
    }
    await syncArchiveEntry(archiveDir, true);
    return destination;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
