import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { copyProjectFiles, projectFilesFolder, removeProjectFiles } from "./project-files.mjs";

const FILE = `${"a".repeat(64)}.3mf`;

test("the original files follow a copied database and are removed with it", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "fm-project-files-"));
  try {
    const source = path.join(directory, "filament-manager.db");
    const target = path.join(directory, "copy.db");
    assert.equal(copyProjectFiles(source, target), 0);
    assert.equal(existsSync(projectFilesFolder(target)), false);

    const folder = projectFilesFolder(source);
    assert.equal(folder, path.join(directory, "filament-manager-projects"));
    mkdirSync(path.join(folder, "unused"), { recursive: true });
    writeFileSync(path.join(folder, FILE), "model");
    writeFileSync(path.join(folder, "my notes.3mf"), "private");
    const snapshot = `${source}.recovery-schema-upgrade-successful-1.sqlite`;
    assert.equal(projectFilesFolder(snapshot), folder);

    assert.equal(copyProjectFiles(snapshot, target), 1);
    assert.deepEqual(readdirSync(projectFilesFolder(target)), [FILE]);
    if (process.platform !== "win32") {
      assert.equal(statSync(path.join(projectFilesFolder(target), FILE)).mode & 0o777, 0o600);
    }
    removeProjectFiles(target);
    assert.equal(existsSync(projectFilesFolder(target)), false);
    assert.equal(existsSync(path.join(folder, FILE)), true);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("files that only an older snapshot refers to come along with their waiting time", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "fm-project-files-"));
  try {
    const source = path.join(directory, "filament-manager.db");
    const target = path.join(directory, "copy.db");
    const unused = path.join(projectFilesFolder(source), "unused");
    mkdirSync(unused, { recursive: true });
    writeFileSync(path.join(unused, FILE), "model");
    writeFileSync(path.join(unused, "my notes.3mf"), "private");
    const movedAt = new Date("2026-12-01T10:00:00Z");
    utimesSync(path.join(unused, FILE), movedAt, movedAt);

    assert.equal(copyProjectFiles(`${source}.recovery-schema-upgrade-successful-1.sqlite`, target), 1);
    const copied = path.join(projectFilesFolder(target), "unused");
    assert.deepEqual(readdirSync(copied), [FILE]);
    assert.equal(statSync(path.join(copied, FILE)).mtime.toISOString(), movedAt.toISOString());
    if (process.platform !== "win32") {
      assert.equal(statSync(copied).mode & 0o777, 0o700);
      assert.equal(statSync(path.join(copied, FILE)).mode & 0o777, 0o600);
    }
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});
