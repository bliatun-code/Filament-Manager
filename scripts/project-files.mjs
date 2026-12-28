import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import path from "node:path";

const PROJECT_FILE_PATTERN = /^[0-9a-f]{64}\.3mf$/;
// The app keeps files here for 30 days after the last project that used them is
// gone. A recovery snapshot can still refer to them.
const UNUSED_FOLDER = "unused";

/** The folder where the app keeps original 3MF files for this database. */
export function projectFilesFolder(databasePath) {
  // A recovery snapshot is named after the database it was taken from.
  const name = path.basename(databasePath).replace(/^(.+?\.db)\..+$/, "$1");
  return path.join(path.dirname(databasePath), `${path.parse(name).name}-projects`);
}

/** A copied database only refers to its 3MF files, so they have to come along. */
export function copyProjectFiles(sourceDatabasePath, targetDatabasePath, platform = process.platform) {
  const source = projectFilesFolder(sourceDatabasePath);
  const target = projectFilesFolder(targetDatabasePath);
  return (
    copyFolder(source, target, platform) +
    copyFolder(path.join(source, UNUSED_FOLDER), path.join(target, UNUSED_FOLDER), platform)
  );
}

function copyFolder(source, target, platform) {
  if (!existsSync(source)) return 0;
  const names = readdirSync(source, { withFileTypes: true })
    .filter((entry) => entry.isFile() && PROJECT_FILE_PATTERN.test(entry.name))
    .map((entry) => entry.name);
  if (names.length === 0) return 0;
  mkdirSync(target, { recursive: true, ...(platform === "win32" ? {} : { mode: 0o700 }) });
  for (const name of names) {
    const original = path.join(source, name);
    const file = path.join(target, name);
    copyFileSync(original, file);
    if (platform !== "win32") chmodSync(file, 0o600);
    // The app counts the 30 days from this time.
    const { atime, mtime } = statSync(original);
    utimesSync(file, atime, mtime);
  }
  return names.length;
}

export function removeProjectFiles(databasePath) {
  rmSync(projectFilesFolder(databasePath), { force: true, recursive: true });
}
