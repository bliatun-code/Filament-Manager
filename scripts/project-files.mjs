import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

const PROJECT_FILE_PATTERN = /^[0-9a-f]{64}\.3mf$/;

/** The folder where the app keeps original 3MF files for this database. */
export function projectFilesFolder(databasePath) {
  // A recovery snapshot is named after the database it was taken from.
  const name = path.basename(databasePath).replace(/^(.+?\.db)\..+$/, "$1");
  return path.join(path.dirname(databasePath), `${path.parse(name).name}-projects`);
}

/** A copied database only refers to its 3MF files, so they have to come along. */
export function copyProjectFiles(sourceDatabasePath, targetDatabasePath, platform = process.platform) {
  const source = projectFilesFolder(sourceDatabasePath);
  if (!existsSync(source)) return 0;
  const target = projectFilesFolder(targetDatabasePath);
  mkdirSync(target, { recursive: true, ...(platform === "win32" ? {} : { mode: 0o700 }) });
  let copied = 0;
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (!entry.isFile() || !PROJECT_FILE_PATTERN.test(entry.name)) continue;
    const file = path.join(target, entry.name);
    copyFileSync(path.join(source, entry.name), file);
    if (platform !== "win32") chmodSync(file, 0o600);
    copied += 1;
  }
  return copied;
}

export function removeProjectFiles(databasePath) {
  rmSync(projectFilesFolder(databasePath), { force: true, recursive: true });
}
