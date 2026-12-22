import assert from "node:assert/strict";
import test from "node:test";
import { backupProblem, cachedBackup, rememberBackup } from "./automatic_backup_health";

const target = { base_url: "http://studio.test", expected_library_id: "library-a", target_generation: 2 };
const last = 1_800_000_000;
const healthy = { enabled: true, failed: false, last };
const due = last * 1000 + 48 * 60 * 60 * 1000;

test("Dashboard alerts only for enabled backups, with failures ahead of the 48 hour warning", () => {
  assert.equal(backupProblem(null, due), null);
  assert.equal(backupProblem({ last: null, enabled: false, failed: true }, due), null);
  assert.equal(backupProblem(healthy, due - 1), null);
  assert.equal(backupProblem(healthy, due), "overdue");
  assert.equal(backupProblem({ ...healthy, last: null }, due), "overdue");
  assert.equal(backupProblem({ ...healthy, failed: true }, due), "failed");
  assert.equal(backupProblem({ ...healthy, failed: true }, last * 1000), "failed");
});

test("offline backup summary expires and cannot follow a different Host, library or generation", t => {
  t.mock.timers.enable({ apis: ["Date"], now: last * 1000 });
  t.after(() => rememberBackup(target, null));
  const privateDetails = { ...healthy, path: "private", management: true };
  rememberBackup(target, privateDetails);
  assert.deepEqual(cachedBackup(target), healthy);
  assert.equal(cachedBackup({ ...target, base_url: null }), null);
  assert.equal(cachedBackup({ ...target, base_url: "http://studio-b.test" }), null);
  assert.equal(cachedBackup({ ...target, expected_library_id: "library-b" }), null);
  assert.equal(cachedBackup({ ...target, target_generation: 4 }), null);
  t.mock.timers.tick(24 * 60 * 60 * 1000 + 1);
  assert.equal(cachedBackup(target), null);
  rememberBackup(target, healthy);
  rememberBackup(target, null);
  assert.equal(cachedBackup(target), null);
});
