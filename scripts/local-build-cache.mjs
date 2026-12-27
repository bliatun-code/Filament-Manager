import { lstatSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const DAY_MS = 86_400_000;
const MIB = 1024 ** 2;
const DATABASE = /\.(?:db|sqlite3?)(?:-(?:wal|shm|journal))?$/i;
const BACKUP = /(?:^filament-manager-\d+-|backup).*\.json$/i;
const PROTECTED_FILE = /\.(?:3mf|gcode|bak|backup|pem|p12|key|dmg|msi|zip)$/i;

// Recognize compiler output, never a whole crate, the profile's binaries or deps.
// The pinned Cargo and older toolchains use different build directory layouts.
export function isCacheUnit(profile, path) {
  const name = relative(profile, path).split(sep).join("/");
  const child = (file) => lstatSync(join(path, file), { throwIfNoEntry: false });
  if (/^build\/[\w-]+\/[a-f0-9]{16}$/.test(name)) {
    return child("fingerprint")?.isDirectory() && child("out")?.isDirectory();
  }
  if (/^build\/[\w-]+-[a-f0-9]{16}$/.test(name)) {
    return child("invoked.timestamp")?.isFile() && child("out")?.isDirectory();
  }
  if (/^incremental\/[\w-]+-[a-z0-9]{10,16}$/.test(name)) {
    return readdirSync(path, { withFileTypes: true }).some(
      (entry) => entry.isDirectory() && /^s-[a-z0-9]+-[a-z0-9]+-/.test(entry.name),
    );
  }
  return false;
}

// Visit each tree once. Fold the activity of a cache into the parent profile,
// but keep its own age so an unrelated rebuild cannot refresh it.
export function inspectBuildTree(
  path,
  initialStat,
  { collectCache = false, cacheOnly = false, cacheUnit = false } = {},
) {
  const info = {
    path,
    identity: [initialStat.dev, initialStat.ino].join(":"),
    mtimeMs: initialStat.mtimeMs,
    retainedByMarker: false,
    unsafe: false,
    caches: [],
    bytes: 0,
    links: [],
  };
  const pending = [path];
  while (pending.length > 0) {
    const directory = pending.pop();
    const before = lstatSync(directory, { throwIfNoEntry: false });
    if (!before?.isDirectory() || before.dev !== initialStat.dev) {
      info.unsafe = true;
      break;
    }
    info.mtimeMs = Math.max(info.mtimeMs, before.mtimeMs);
    for (const name of readdirSync(directory)) {
      if (cacheOnly && directory === path && !["build", "incremental"].includes(name)) {
        continue;
      }
      const item = join(directory, name);
      if (name === ".cleanup-keep") info.retainedByMarker = true;
      const stat = lstatSync(item, { throwIfNoEntry: false });
      if (!stat || stat.dev !== initialStat.dev) {
        info.unsafe = true;
        continue;
      }
      if (stat.isSymbolicLink()) {
        if (cacheUnit) info.unsafe = true;
        continue;
      }
      info.mtimeMs = Math.max(info.mtimeMs, stat.mtimeMs);
      if (
        name === ".git" ||
        DATABASE.test(name) ||
        BACKUP.test(name) ||
        PROTECTED_FILE.test(name)
      ) {
        info.unsafe = true;
      }
      if (stat.isDirectory()) {
        if (collectCache && isCacheUnit(path, item)) {
          const cache = inspectBuildTree(item, stat, { cacheUnit: true });
          info.mtimeMs = Math.max(info.mtimeMs, cache.mtimeMs);
          info.retainedByMarker ||= cache.retainedByMarker;
          info.unsafe ||= cache.unsafe;
          info.caches.push(cache);
        } else {
          pending.push(item);
        }
      } else if (!stat.isFile()) {
        info.unsafe = true;
      } else if (cacheUnit) {
        const bytes = stat.blocks > 0 ? stat.blocks * 512 : stat.size;
        if (stat.nlink > 1) {
          info.links.push({ ino: stat.ino, count: stat.nlink, bytes });
        } else {
          info.bytes += bytes;
        }
      }
    }
    const after = lstatSync(directory, { throwIfNoEntry: false });
    if (
      !after?.isDirectory() ||
      after.ino !== before.ino ||
      after.mtimeMs !== before.mtimeMs
    ) {
      info.unsafe = true;
      break;
    }
  }
  return info;
}

// Charge a hard-linked file to the last copy we would remove. If a link is
// outside these caches, removing the cache cannot reclaim those blocks.
function accountForLinks(ordered) {
  const links = new Map();
  for (const cache of ordered) {
    for (const file of cache.links) {
      if (!links.has(file.ino)) {
        links.set(file.ino, { owner: cache, remaining: file.count });
      }
      const record = links.get(file.ino);
      record.remaining -= 1;
      if (record.remaining === 0) record.owner.bytes += file.bytes;
    }
  }
}

export function planCacheRetention(caches, nowMs, { buildDays, cacheLimitMiB }) {
  // Protected entries and then newer ones survive longest. Use working copies
  // so planning against the same measurements never counts a link twice.
  const ordered = caches.map((cache) => ({ ...cache })).sort(
    (a, b) =>
      Number(Boolean(b.protection)) - Number(Boolean(a.protection)) ||
      b.mtimeMs - a.mtimeMs ||
      a.path.localeCompare(b.path),
  );
  accountForLinks(ordered);
  let retainedBytes = ordered.reduce((sum, info) => sum + info.bytes, 0);
  return ordered.reverse().map((info) => {
    const ageDays = Math.max(0, (nowMs - info.mtimeMs) / DAY_MS);
    if (info.protection) {
      return { ageDays, info, keep: true, reason: info.protection };
    }
    const expired = ageDays >= buildDays;
    if (expired || (ageDays >= 1 && retainedBytes > cacheLimitMiB * MIB)) {
      retainedBytes -= info.bytes;
      const reason = expired ? `inactive for ${buildDays} days` : "over the cache limit";
      return { ageDays, info, keep: false, reason };
    }
    const reason = ageDays < 1 ? "modified in the last 24 hours" : "within the cache limit";
    return { ageDays, info, keep: true, reason };
  });
}
