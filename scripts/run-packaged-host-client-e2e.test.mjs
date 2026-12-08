import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";
import { currentSchemaVersion } from "./smoke-release-database-upgrade.mjs";
import {
  EXPECTED_PACKAGED_CATALOG_JOBS,
  validatePackagedCatalogJobSummary,
} from "./packaged-catalog-job-evidence.mjs";

import {
  capturePackagedCatalogBatch, EXPECTED_PACKAGED_CATALOG_BATCH,
  validatePackagedCatalogBatchSummary, validatePackagedCatalogBatchReceipt,
} from "./packaged-catalog-batch-evidence.mjs";

import {
  PACKAGED_HOST_CLIENT_CREDENTIAL_CLEANUP_SUMMARY_FORMAT,
  PACKAGED_HOST_CLIENT_WORK_CLEANUP_SUMMARY_FORMAT,
  PACKAGED_HOST_CLIENT_READY_FORMAT,
  PACKAGED_HOST_CLIENT_RESULT_FORMAT,
  PACKAGED_HOST_CLIENT_STOP_FORMAT,
  PackagedHostClientPhaseError,
  PackagedHostClientTerminationError,
  closeRawLogsPreservingFailure,
  forceStopHost,
  inspectPackagedHostClientDatabases,
  packagedHostClientE2eCliOptions,
  packagedHostClientPhaseEnvironment,
  preparePackagedHostClientE2eRun,
  removePackagedHostClientWorkDirectory,
  requestPackagedChildForcedTermination,
  resumePackagedHostClientCredentialCleanup,
  resumePackagedHostClientWorkCleanup,
  resolvePackagedHostClientPhaseCompletion,
  runPackagedHostClientE2e,
  runWindowsTaskkill,
  selectFreeLoopbackPort,
  startPackagedHost,
  stopPackagedHost,
  validatePackagedHostClientE2eOptions,
  validatePackagedHostClientPhaseResult,
  validatePackagedHostReady,
  validateRetainedPackagedHostClientE2eOptions,
  waitForPackagedHostClientChild,
  windowsTaskkillPath,
} from "./run-packaged-host-client-e2e.mjs";

const LIBRARY_ID = "packaged_host_client_e2e_library";
const SPOOL_ID = "packaged_host_client_e2e_spool";
const CATALOG_RUN_ID = "packaged-catalog-test-run";

function temporaryRoot(label) {
  const directory = mkdtempSync(
    path.join(tmpdir(), `packaged-host-client-${label}-`),
  );
  if (process.platform !== "win32") chmodSync(directory, 0o700);
  return directory;
}

function optionsFor(root) {
  const workParent = path.join(root, "private-work-parent");
  const logParent = path.join(root, "private-log-parent");
  mkdirSync(workParent, { mode: 0o700 });
  mkdirSync(logParent, { mode: 0o700 });
  return {
    executablePath: process.execPath,
    workDirectory: path.join(workParent, "run"),
    logDirectory: path.join(logParent, "logs"),
    launchTimeoutMs: 30_000,
  };
}

test("Windows private work cleanup retries a disappearing-child ENOENT", async () => {
  const root = temporaryRoot("remove-child-race");
  let attempts = 0;
  const retryDelays = [];
  try {
    await removePackagedHostClientWorkDirectory(root, {
      platform: "win32",
      removeDirectory: (directoryPath, options) => {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error("synthetic disappearing child"), {
            code: "ENOENT",
          });
        }
        rmSync(directoryPath, options);
      },
      waitBeforeRetry: async (milliseconds) => {
        retryDelays.push(milliseconds);
      },
    });
    assert.equal(attempts, 2);
    assert.deepEqual(retryDelays, [100]);
    assert.equal(existsSync(root), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("private work cleanup accepts ENOENT only when the exact root is absent", async () => {
  const root = temporaryRoot("remove-absent-root");
  rmSync(root, { force: true, recursive: true });
  let attempts = 0;
  await removePackagedHostClientWorkDirectory(root, {
    platform: "win32",
    removeDirectory: () => {
      attempts += 1;
      throw Object.assign(new Error("synthetic absent root"), {
        code: "ENOENT",
      });
    },
  });
  assert.equal(attempts, 1);
});

test("Windows private work cleanup fails closed when ENOENT persists", async () => {
  const root = temporaryRoot("remove-persistent-race");
  let attempts = 0;
  const retryDelays = [];
  try {
    await assert.rejects(
      async () =>
        removePackagedHostClientWorkDirectory(root, {
          platform: "win32",
          removeDirectory: () => {
            attempts += 1;
            throw Object.assign(new Error("synthetic persistent child race"), {
              code: "ENOENT",
            });
          },
          waitBeforeRetry: async (milliseconds) => {
            retryDelays.push(milliseconds);
          },
        }),
      /synthetic persistent child race/,
    );
    assert.equal(attempts, 10);
    assert.deepEqual(retryDelays, [100, 200, 300, 400, 500, 600, 700, 800, 900]);
    assert.equal(existsSync(root), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Windows private work cleanup retries a transient EPERM", async () => {
  const root = temporaryRoot("remove-transient-access-error");
  let attempts = 0;
  const retryDelays = [];
  try {
    await removePackagedHostClientWorkDirectory(root, {
      platform: "win32",
      removeDirectory: (directoryPath, options) => {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error("synthetic transient access denied"), {
            code: "EPERM",
          });
        }
        rmSync(directoryPath, options);
      },
      waitBeforeRetry: async (milliseconds) => {
        retryDelays.push(milliseconds);
      },
    });
    assert.equal(attempts, 2);
    assert.deepEqual(retryDelays, [100]);
    assert.equal(existsSync(root), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Windows private work cleanup fails closed when EPERM persists", async () => {
  const root = temporaryRoot("remove-persistent-access-error");
  let attempts = 0;
  const retryDelays = [];
  try {
    await assert.rejects(
      async () =>
        removePackagedHostClientWorkDirectory(root, {
          platform: "win32",
          removeDirectory: () => {
            attempts += 1;
            throw Object.assign(
              new Error("synthetic persistent access denied"),
              { code: "EPERM" },
            );
          },
          waitBeforeRetry: async (milliseconds) => {
            retryDelays.push(milliseconds);
          },
        }),
      /synthetic persistent access denied/,
    );
    assert.equal(attempts, 10);
    assert.deepEqual(
      retryDelays,
      [100, 200, 300, 400, 500, 600, 700, 800, 900],
    );
    assert.equal(existsSync(root), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Windows private work cleanup retries a transient root-probe EPERM", async () => {
  const root = temporaryRoot("remove-transient-probe-error");
  let attempts = 0;
  const retryDelays = [];
  try {
    await removePackagedHostClientWorkDirectory(root, {
      platform: "win32",
      removeDirectory: (directoryPath, options) => {
        attempts += 1;
        if (attempts > 1) rmSync(directoryPath, options);
      },
      inspectPath: (candidate) => {
        if (attempts === 1) {
          throw Object.assign(new Error("synthetic transient probe denied"), {
            code: "EPERM",
          });
        }
        return lstatSync(candidate);
      },
      waitBeforeRetry: async (milliseconds) => {
        retryDelays.push(milliseconds);
      },
    });
    assert.equal(attempts, 2);
    assert.deepEqual(retryDelays, [100]);
    assert.equal(existsSync(root), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Windows private work cleanup fails closed when root-probe EPERM persists", async () => {
  const root = temporaryRoot("remove-persistent-probe-error");
  let attempts = 0;
  const retryDelays = [];
  try {
    await assert.rejects(
      async () =>
        removePackagedHostClientWorkDirectory(root, {
          platform: "win32",
          removeDirectory: () => {
            attempts += 1;
          },
          inspectPath: () => {
            throw Object.assign(
              new Error("synthetic persistent probe denied"),
              { code: "EPERM" },
            );
          },
          waitBeforeRetry: async (milliseconds) => {
            retryDelays.push(milliseconds);
          },
        }),
      /synthetic persistent probe denied/,
    );
    assert.equal(attempts, 10);
    assert.deepEqual(
      retryDelays,
      [100, 200, 300, 400, 500, 600, 700, 800, 900],
    );
    assert.equal(existsSync(root), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Windows private work cleanup does not retry unrelated root-probe errors", async () => {
  const root = temporaryRoot("remove-unrelated-probe-error");
  let attempts = 0;
  try {
    await assert.rejects(
      async () =>
        removePackagedHostClientWorkDirectory(root, {
          platform: "win32",
          removeDirectory: () => {
            attempts += 1;
          },
          inspectPath: () => {
            throw Object.assign(new Error("synthetic invalid probe"), {
              code: "EINVAL",
            });
          },
        }),
      /synthetic invalid probe/,
    );
    assert.equal(attempts, 1);
    assert.equal(existsSync(root), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Windows private work cleanup does not retry unrelated removal errors", async () => {
  const root = temporaryRoot("remove-access-error");
  let attempts = 0;
  try {
    await assert.rejects(
      async () =>
        removePackagedHostClientWorkDirectory(root, {
          platform: "win32",
          removeDirectory: () => {
            attempts += 1;
            throw Object.assign(new Error("synthetic access denied"), {
              code: "EACCES",
            });
          },
        }),
      /synthetic access denied/,
    );
    assert.equal(attempts, 1);
    assert.equal(existsSync(root), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

async function retainedCleanupFixture(root, port = 45_123) {
  const options = optionsFor(root);
  const context = await preparePackagedHostClientE2eRun(options);
  writeFileSync(
    context.credentialCleanupPendingPath,
    `${JSON.stringify({
      format:
        "filament-manager-packaged-host-client-e2e-credential-cleanup-pending-v1",
      run_id: context.runId,
      listen_port: port,
    })}\n`,
  );
  if (process.platform !== "win32") {
    chmodSync(context.credentialCleanupPendingPath, 0o600);
  }
  return { options, context, port };
}

function resultEnvelope(role, phase, runId, completion) {
  return {
    format: PACKAGED_HOST_CLIENT_RESULT_FORMAT,
    status: "pass",
    role,
    phase,
    run_id: runId,
    completion,
  };
}

function batchReceipt(runId = CATALOG_RUN_ID) {
  return { batch_id: `${runId}-catalog-batch`, spool_ids: [`spool_${"1".repeat(32)}`, `spool_${"2".repeat(32)}`] };
}
const batchBaselines = new Map();

function clientCompletion(phase, generation = 7, runId = "packaged-host-client-0123456789") {
  const common = {
    library_id: LIBRARY_ID,
    spool_id: SPOOL_ID,
    local_weight_g: 333,
    target_generation: generation,
    paired_before_cleanup: true,
    batch_receipt: batchReceipt(runId),
    batch_replayed: phase === "recover",
  };
  if (phase === "pair") {
    return {
      ...common,
      host_weight_g: 875,
      cache_weight_g: 875,
      live_read_failed: false,
      live_write_failed: false,
      auth_cleared: false,
      session_renewed: false,
    };
  }
  if (phase === "offline") {
    return {
      ...common,
      host_weight_g: null,
      cache_weight_g: 875,
      live_read_failed: true,
      live_write_failed: true,
      auth_cleared: false,
      session_renewed: false,
    };
  }
  return {
    ...common,
    host_weight_g: 760,
    cache_weight_g: 760,
    live_read_failed: false,
    live_write_failed: false,
    auth_cleared: true,
    session_renewed: true,
  };
}

function createAuthorityDatabases(hostPath, clientPath, port = 45_123) {
  const schema = `
    PRAGMA user_version = ${currentSchemaVersion()};
    CREATE TABLE filament_spools (
      id TEXT PRIMARY KEY,
      current_weight_g INTEGER,
      remaining_g INTEGER,
      master_id TEXT, initial_weight_g INTEGER, ownership_type TEXT, owner_name TEXT,
      status TEXT DEFAULT 'IN_STOCK', owner_contact TEXT, ownership_note TEXT,
      location_id TEXT, home_location_id TEXT, deleted_at TEXT
    );
    CREATE TABLE spool_loans (id TEXT PRIMARY KEY, spool_id TEXT, loan_direction TEXT, loan_status TEXT, grams_out INTEGER,
      borrower_name TEXT, counterparty_name TEXT, counterparty_contact TEXT, counterparty_note TEXT, lent_note TEXT,
      expected_return_at TEXT, returned_at TEXT, returned_grams INTEGER, consumed_grams INTEGER, return_note TEXT);
    CREATE TABLE spool_history_events (
      id INTEGER PRIMARY KEY,
      spool_id TEXT NOT NULL,
      event_type TEXT NOT NULL, payload_json TEXT
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE printers (id TEXT PRIMARY KEY, access_token TEXT);
    CREATE TABLE catalog_refresh_jobs (
      job_id TEXT PRIMARY KEY, vendor TEXT, material TEXT, status TEXT,
      started_at TEXT, finished_at TEXT, result_json TEXT, error TEXT
    );
    CREATE TABLE filament_master_list (
      vendor TEXT, material TEXT, filament_name TEXT, color_name TEXT,
      hex_color TEXT, default_weight INTEGER, product_url TEXT
    );
  `;
  const host = new Database(hostPath);
  const client = new Database(clientPath);
  try {
    host.transaction(() => client.transaction(() => {
      host.exec(schema);
      client.exec(schema);
      const journal = readFileSync(new URL("../src/database/migrations/008_catalog_spool_batches.sql", import.meta.url), "utf8");
      host.exec(journal); client.exec(journal);
      host.prepare("INSERT INTO catalog_refresh_jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
        `${CATALOG_RUN_ID}-catalog-complete`, "Bambu", "PLA", "SUCCEEDED",
        "2026-09-05T12:00:00Z", "2026-09-05T12:00:01Z",
        JSON.stringify({ imported: 1, reactivated_count: 0, discontinued_count: 0 }), null,
      );
      host.prepare("INSERT INTO catalog_refresh_jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
        `${CATALOG_RUN_ID}-catalog-interrupt`, "eSUN", "PETG", "INTERRUPTED",
        "2026-09-05T12:00:02Z", "2026-09-05T12:00:03Z", null, "Process interrupted.",
      );
      host.prepare("INSERT INTO filament_master_list VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        "Bambu", "PLA", "Packaged catalog job QA", "QA blue", "#1A73E8", 1000,
        "https://example.invalid/packaged-catalog-job",
      );
      host
        .prepare("INSERT INTO filament_spools (id, current_weight_g, remaining_g, master_id, initial_weight_g, ownership_type, owner_name) VALUES (?, 760, 760, 'qa-master', 1000, 'OWNED', NULL)")
        .run(SPOOL_ID);
      client
        .prepare("INSERT INTO filament_spools (id, current_weight_g, remaining_g, master_id, initial_weight_g, ownership_type, owner_name) VALUES (?, 333, 333, 'shadow-master', 333, 'OWNED', NULL)")
        .run(SPOOL_ID);
      host
        .prepare("INSERT INTO spool_history_events (id, spool_id, event_type) VALUES (?, ?, ?)")
        .run(1, SPOOL_ID, "CREATED");
      host
        .prepare("INSERT INTO spool_history_events (id, spool_id, event_type) VALUES (?, ?, ?)")
        .run(2, SPOOL_ID, "WEIGHT_UPDATED");
      host
        .prepare("INSERT INTO spool_history_events (id, spool_id, event_type) VALUES (?, ?, ?)")
        .run(3, SPOOL_ID, "WEIGHT_UPDATED");
      client
        .prepare("INSERT INTO spool_history_events (id, spool_id, event_type) VALUES (?, ?, ?)")
        .run(1, SPOOL_ID, "CREATED");
      const receipt = batchReceipt();
      host.prepare("INSERT INTO catalog_spool_batches (batch_id, library_id, request_json, receipt_json) VALUES (?, ?, ?, ?)").run(
        receipt.batch_id, LIBRARY_ID, JSON.stringify({ batch_id: receipt.batch_id, master_ids: ["qa-master", "qa-master"],
          initial_weight_g: 500, ownership_type: "BORROWED_IN", owner_name: "Packaged batch QA owner", owner_contact: null,
          ownership_note: "Isolated packaged Host-Client batch fixture", location: null }), JSON.stringify(receipt),
      );
      receipt.spool_ids.forEach((id, index) => {
        host.prepare("INSERT INTO filament_spools (id, current_weight_g, remaining_g, master_id, initial_weight_g, ownership_type, owner_name) VALUES (?, 500, 500, 'qa-master', 500, 'BORROWED_IN', 'Packaged batch QA owner')").run(id);
        host.prepare("UPDATE filament_spools SET ownership_note = ? WHERE id = ?")
          .run("Isolated packaged Host-Client batch fixture", id);
        host.prepare("INSERT INTO spool_loans (id, spool_id, loan_direction, loan_status, grams_out, borrower_name, counterparty_name, counterparty_note, lent_note) VALUES (?, ?, 'INBOUND', 'ACTIVE', 500, ?, ?, ?, ?)")
          .run(`loan-${index}`, id, "Packaged batch QA owner", "Packaged batch QA owner",
            "Isolated packaged Host-Client batch fixture", "Isolated packaged Host-Client batch fixture");
        host.prepare("INSERT INTO spool_history_events (id, spool_id, event_type, payload_json) VALUES (?, ?, ?, ?)")
          .run(4 + index * 2, id, "CREATED", JSON.stringify({ status: "IN_STOCK", ownership_type: "BORROWED_IN" }));
        host.prepare("INSERT INTO spool_history_events (id, spool_id, event_type, payload_json) VALUES (?, ?, ?, ?)")
          .run(5 + index * 2, id, "BORROWED_IN_REGISTERED", JSON.stringify({
            loan_id: `loan-${index}`, ownership_type: "BORROWED_IN", owner_name: "Packaged batch QA owner",
            owner_contact: null, ownership_note: "Isolated packaged Host-Client batch fixture",
            loan_direction: "INBOUND", counterparty_name: "Packaged batch QA owner", grams_out: 500,
          }));
      });
      host
        .prepare("INSERT INTO settings VALUES (?, ?)")
        .run("library_sync_mode", "HOST");
      host
        .prepare("INSERT INTO settings VALUES (?, ?)")
        .run("library_sync_library_id", LIBRARY_ID);
      const clientSettings = [
        ["library_sync_mode", "CLIENT"],
        ["library_sync_library_id", LIBRARY_ID],
        ["library_sync_host_base_url", `http://127.0.0.1:${port}`],
        ["library_sync_target_generation", "7"],
        [
          "library_sync_cached_spools_json",
          JSON.stringify({
            captured_at: "2026-08-31T21:00:00Z",
            rows: [
              ...batchReceipt().spool_ids.map((id) => ({ spool: { id, current_weight_g: 500, remaining_g: 500 } })),
              {
                spool: {
                  id: SPOOL_ID,
                  current_weight_g: 760,
                  remaining_g: 760,
                },
              },
            ],
          }),
        ],
        [
          "library_sync_cached_printers_json",
          JSON.stringify({
            captured_at: "2026-08-31T21:00:00Z",
            rows: [],
          }),
        ],
      ];
      const insertSetting = client.prepare("INSERT INTO settings VALUES (?, ?)");
      for (const row of clientSettings) insertSetting.run(...row);
    })())();
  } finally {
    host.close();
    client.close();
  }
  batchBaselines.set(hostPath, capturePackagedCatalogBatch({ hostDatabasePath: hostPath, clientDatabasePath: clientPath,
    runId: CATALOG_RUN_ID }, batchReceipt()));
}

test("packaged Host-Client options require fresh disjoint private roots", () => {
  const root = temporaryRoot("options");
  try {
    const options = optionsFor(root);
    assert.deepEqual(validatePackagedHostClientE2eOptions(options), options);
    assert.throws(
      () =>
        validatePackagedHostClientE2eOptions({
          ...options,
          workDirectory: path.join(options.logDirectory, "nested"),
        }),
      /must be disjoint/,
    );
    assert.throws(
      () =>
        validatePackagedHostClientE2eOptions({
          ...options,
          launchTimeoutMs: 9_999,
        }),
      /Launch timeout must be an integer/,
    );
    const linkedExecutable = path.join(root, "linked-node");
    symlinkSync(process.execPath, linkedExecutable);
    assert.throws(
      () =>
        validatePackagedHostClientE2eOptions({
          ...options,
          executablePath: linkedExecutable,
        }),
      /real file, not a symbolic link/,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("packaged Host-Client setup creates exact private marker and database names", async () => {
  const root = temporaryRoot("setup");
  try {
    const context = await preparePackagedHostClientE2eRun(optionsFor(root));
    assert.match(
      readFileSync(context.markerPath, "utf8"),
      /^filament-manager-packaged-host-client-e2e-v1\npackaged-host-client-[a-f0-9-]+\n$/,
    );
    assert.equal(path.basename(context.hostDatabasePath), "host.db");
    assert.equal(path.basename(context.clientDatabasePath), "client.db");
    assert.deepEqual(
      JSON.parse(readFileSync(context.credentialCleanupPendingPath, "utf8")),
      {
        format:
          "filament-manager-packaged-host-client-e2e-credential-cleanup-pending-v1",
        run_id: context.runId,
        listen_port: null,
      },
    );
    assert.deepEqual(
      JSON.parse(readFileSync(context.runIdentityPath, "utf8")),
      {
        format: "filament-manager-packaged-host-client-e2e-run-identity-v1",
        run_id: context.runId,
      },
    );
    assert.equal(lstatSync(context.markerPath).isSymbolicLink(), false);
    if (process.platform !== "win32") {
      assert.equal(statSync(context.workDirectory).mode & 0o777, 0o700);
      assert.equal(statSync(context.markerPath).mode & 0o777, 0o600);
      assert.equal(statSync(context.hostDatabasePath).mode & 0o777, 0o600);
      assert.equal(statSync(context.clientDatabasePath).mode & 0o777, 0o600);
      assert.equal(
        statSync(context.credentialCleanupPendingPath).mode & 0o777,
        0o600,
      );
      assert.equal(statSync(context.runIdentityPath).mode & 0o777, 0o600);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("packaged Host-Client CLI rejects partial timeout values", () => {
  const options = packagedHostClientE2eCliOptions([
    `--executable=${process.execPath}`,
    `--work-dir=${path.resolve("private-host-client-work")}`,
    `--log-dir=${path.resolve("private-host-client-logs")}`,
    "--launch-timeout-ms=120000junk",
  ]);
  assert.equal(Number.isNaN(options.launchTimeoutMs), true);
});

test("packaged Host-Client CLI recognizes cleanup resume explicitly", () => {
  const options = packagedHostClientE2eCliOptions([
    `--executable=${process.execPath}`,
    `--work-dir=${path.resolve("private-host-client-work")}`,
    `--log-dir=${path.resolve("private-host-client-logs")}`,
    "--resume-credential-cleanup",
  ]);
  assert.equal(options.resumeCredentialCleanup, true);
  assert.equal(options.resumeWorkCleanup, false);
  assert.equal(packagedHostClientE2eCliOptions(["--resume-work-cleanup"]).resumeWorkCleanup, true);
  assert.throws(() => packagedHostClientE2eCliOptions([
    "--resume-credential-cleanup", "--resume-work-cleanup",
  ]), /Usage:/);
});

test("packaged Host-Client CLI exits promptly on a sanitized setup failure", () => {
  const result = spawnSync(
    process.execPath,
    [
      path.resolve("scripts/run-packaged-host-client-e2e.mjs"),
      "--unsupported-option",
    ],
    { encoding: "utf8", shell: false, timeout: 5_000 },
  );
  assert.equal(result.status, 1);
  assert.equal(result.signal, null);
  assert.match(
    result.stderr,
    /Usage: node scripts\/run-packaged-host-client-e2e/,
  );
});

test("packaged phase environments isolate databases and Windows WebView2 profiles", () => {
  const context = {
    hostDatabasePath: "/private/host.db",
    clientDatabasePath: "/private/client.db",
    workDirectory: "/private/run",
    runId: "packaged-host-client-0123456789",
  };
  const inherited = process.env.WEBVIEW2_USER_DATA_FOLDER;
  process.env.WEBVIEW2_USER_DATA_FOLDER = "/unsafe/inherited";
  try {
    const host = packagedHostClientPhaseEnvironment(
      context,
      "host",
      "generation-1",
      45_123,
      "win32",
    );
    const client = packagedHostClientPhaseEnvironment(
      context,
      "client",
      "pair",
      45_123,
      "win32",
    );
    assert.equal(host.FILAMENT_MANAGER_DB_PATH, context.hostDatabasePath);
    assert.equal(client.FILAMENT_MANAGER_DB_PATH, context.clientDatabasePath);
    assert.equal(host.FILAMENT_MANAGER_PACKAGED_HOST_CLIENT_E2E, "1");
    assert.equal(host.FILAMENT_MANAGER_PACKAGED_HOST_CLIENT_E2E_PORT, "45123");
    assert.equal(host.FILAMENT_MANAGER_VISUAL_QA, "1");
    assert.equal(
      host.WEBVIEW2_USER_DATA_FOLDER,
      path.join(context.workDirectory, "webview2-host-generation-1"),
    );
    assert.equal(
      client.WEBVIEW2_USER_DATA_FOLDER,
      path.join(context.workDirectory, "webview2-client-pair"),
    );
    assert.notEqual(
      host.WEBVIEW2_USER_DATA_FOLDER,
      client.WEBVIEW2_USER_DATA_FOLDER,
    );
    const mac = packagedHostClientPhaseEnvironment(
      context,
      "client",
      "offline",
      45_123,
      "darwin",
    );
    assert.equal("WEBVIEW2_USER_DATA_FOLDER" in mac, false);
  } finally {
    if (inherited === undefined) delete process.env.WEBVIEW2_USER_DATA_FOLDER;
    else process.env.WEBVIEW2_USER_DATA_FOLDER = inherited;
  }
});

test("free-port selection returns a bounded IPv4 loopback port", async () => {
  const port = await selectFreeLoopbackPort();
  assert.equal(Number.isSafeInteger(port), true);
  assert.equal(port >= 1_024 && port <= 65_535, true);
});

test("ready contract keeps pairing material private and rejects insecure URLs", () => {
  const context = {
    runId: "packaged-host-client-0123456789",
    sensitiveValues: new Set(),
  };
  const pairingToken = "0123456789abcdef".repeat(3); // gitleaks:allow deterministic loopback fixture
  const pairingUrl = `http://127.0.0.1:45123/companion?pairing=${pairingToken}`;
  const ready = {
    format: PACKAGED_HOST_CLIENT_READY_FORMAT,
    run_id: context.runId,
    role: "host",
    phase: "generation-1",
    library_id: LIBRARY_ID,
    spool_id: SPOOL_ID,
    listen_port: 45_123,
    base_url: "http://127.0.0.1:45123",
    pairing_url: pairingUrl,
  };
  assert.equal(
    validatePackagedHostReady(ready, {
      context,
      phase: "generation-1",
      port: 45_123,
    }),
    ready,
  );
  assert.equal(context.sensitiveValues.has(pairingUrl), true);
  assert.equal(context.sensitiveValues.has(pairingToken), true);
  const invalidPairingUrls = [
    `https://host.local:45123/companion?pairing=${pairingToken}`,
    `http://host.local:45124/companion?pairing=${pairingToken}`,
    `http://host.local:45123/pair?pairing=${pairingToken}`,
    `http://host.local:45123/companion?token=${pairingToken}`,
    `http://host.local:45123/companion?pairing=${pairingToken}&extra=1`,
    `http://host.local:45123/companion?pairing=%30${pairingToken.slice(1)}`,
    `http://host.local:45123/companion?pairing=${pairingToken}#fragment`,
    `http://user:pass@host.local:45123/companion?pairing=${pairingToken}`,
    `http://host.local:45123/companion?pairing=${pairingToken.toUpperCase()}`,
  ];
  for (const invalidPairingUrl of invalidPairingUrls) {
    assert.throws(
      () =>
        validatePackagedHostReady(
          { ...ready, pairing_url: invalidPairingUrl },
          { context, phase: "generation-1", port: 45_123 },
        ),
      /does not match the private pairing contract/,
    );
  }
  assert.doesNotThrow(() =>
    validatePackagedHostReady(
      {
        ...ready,
        phase: "generation-2",
        pairing_url: null,
      },
      { context, phase: "generation-2", port: 45_123 },
    ),
  );
  assert.doesNotThrow(() =>
    validatePackagedHostReady(
      {
        ...ready,
        pairing_url: `http://filament-host.local:45123/companion?pairing=${pairingToken}`,
      },
      { context, phase: "generation-1", port: 45_123 },
    ),
  );
});

test("phase result contract accepts only exact Host, Client and cleanup completions", () => {
  const runId = "packaged-host-client-0123456789";
  const hostCompletion = {
    pairing_issued: true,
    listen_port: 45_123,
    spool_id: SPOOL_ID,
    library_id: LIBRARY_ID,
  };
  assert.deepEqual(
    validatePackagedHostClientPhaseResult(
      resultEnvelope("host", "generation-1", runId, hostCompletion),
      { role: "host", phase: "generation-1", runId, port: 45_123 },
    ),
    hostCompletion,
  );
  for (const phase of ["pair", "offline", "recover"]) {
    const completion = clientCompletion(phase);
    assert.deepEqual(
      validatePackagedHostClientPhaseResult(
        resultEnvelope("client", phase, runId, completion),
        {
          role: "client",
          phase,
          runId,
          port: 45_123,
          targetGeneration: 7,
        },
      ),
      completion,
    );
  }
  assert.deepEqual(
    validatePackagedHostClientPhaseResult(
      resultEnvelope("client", "cleanup", runId, { auth_cleared: true }),
      { role: "client", phase: "cleanup", runId, port: 45_123 },
    ),
    { auth_cleared: true },
  );
  assert.throws(
    () =>
      validatePackagedHostClientPhaseResult(
        resultEnvelope("client", "recover", runId, {
          ...clientCompletion("recover"),
          local_weight_g: 760,
        }),
        {
          role: "client",
          phase: "recover",
          runId,
          port: 45_123,
          targetGeneration: 7,
        },
      ),
    /completion is invalid/,
  );

  const failure = {
    format: PACKAGED_HOST_CLIENT_RESULT_FORMAT,
    status: "fail",
    role: "host",
    phase: "generation-1",
    run_id: runId,
    step: "enable-host-runtime",
    message: "Packaged Host-Client E2E scenario failed.",
    failure_kind: "port-in-use",
  };
  assert.throws(
    () =>
      validatePackagedHostClientPhaseResult(failure, {
        role: "host",
        phase: "generation-1",
        runId,
        port: 45_123,
      }),
    (error) => {
      assert.equal(error instanceof PackagedHostClientPhaseError, true);
      assert.equal(error.step, "enable-host-runtime");
      assert.equal(error.failureKind, "port-in-use");
      return true;
    },
  );
  assert.throws(
    () =>
      validatePackagedHostClientPhaseResult(
        { ...failure, failure_kind: "unknown" },
        {
          role: "host",
          phase: "generation-1",
          runId,
          port: 45_123,
        },
      ),
    /failure kind is invalid/,
  );
  const missingFailureKind = { ...failure };
  delete missingFailureKind.failure_kind;
  assert.throws(
    () =>
      validatePackagedHostClientPhaseResult(missingFailureKind, {
        role: "host",
        phase: "generation-1",
        runId,
        port: 45_123,
      }),
    /unexpected or missing fields/,
  );
});

test("nonzero child exits preserve an existing structured phase failure", async () => {
  const root = temporaryRoot("structured-nonzero-exit");
  try {
    const context = await preparePackagedHostClientE2eRun(optionsFor(root));
    const resultPath = path.join(
      context.workDirectory,
      "client-pair-result.json",
    );
    writeFileSync(
      resultPath,
      JSON.stringify({
        format: PACKAGED_HOST_CLIENT_RESULT_FORMAT,
        status: "fail",
        role: "client",
        phase: "pair",
        run_id: context.runId,
        step: "pair-client",
        message: "Packaged Host-Client E2E scenario failed.",
        failure_kind: "scenario",
      }),
      { mode: 0o600 },
    );
    assert.throws(
      () =>
        resolvePackagedHostClientPhaseCompletion({
          context,
          role: "client",
          phase: "pair",
          port: 45_123,
          exit: { exitCode: 1, signal: null },
        }),
      (error) => {
        assert.equal(error instanceof PackagedHostClientPhaseError, true);
        assert.equal(error.step, "pair-client");
        assert.equal(error.failureKind, "scenario");
        return true;
      },
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("closed databases preserve Host authority, Client shadow and exact histories", () => {
  const root = temporaryRoot("database");
  const hostPath = path.join(root, "host.db");
  const clientPath = path.join(root, "client.db");
  try {
    createAuthorityDatabases(hostPath, clientPath);
    const result = inspectPackagedHostClientDatabases(
      { hostDatabasePath: hostPath, clientDatabasePath: clientPath, runId: CATALOG_RUN_ID },
      { targetGeneration: 7, port: 45_123, batchReceipt: batchReceipt(), batchSnapshot: batchBaselines.get(hostPath) },
    );
    assert.deepEqual(
      {
        host: result.hostWeightG,
        client: result.clientLocalWeightG,
        cache: result.cacheWeightG,
        hostHistory: result.hostHistoryCount,
        clientHistory: result.clientHistoryCount,
        auth: result.authSettingCount,
      },
      {
        host: 760,
        client: 333,
        cache: 760,
        hostHistory: 3,
        clientHistory: 1,
        auth: 0,
      },
    );

    assert.deepEqual(result.catalogJobs, EXPECTED_PACKAGED_CATALOG_JOBS);
    assert.deepEqual(result.catalogBatch, EXPECTED_PACKAGED_CATALOG_BATCH);
    const client = new Database(clientPath);
    try {
      client
        .prepare("INSERT INTO settings VALUES (?, ?)")
        .run("library_sync_client_device_token", "plaintext-secret");
    } finally {
      client.close();
    }
    assert.throws(
      () =>
        inspectPackagedHostClientDatabases(
          { hostDatabasePath: hostPath, clientDatabasePath: clientPath, runId: CATALOG_RUN_ID },
          { targetGeneration: 7, port: 45_123, batchReceipt: batchReceipt(), batchSnapshot: batchBaselines.get(hostPath) },
        ),
      /authentication metadata/,
    );
    const clientWithCredentialBytes = new Database(clientPath);
    try {
      clientWithCredentialBytes
        .prepare("INSERT INTO settings VALUES (?, ?)")
        .run("unrelated_private_note", "unexpected-pairing-secret");
    } finally {
      clientWithCredentialBytes.close();
    }
    assert.throws(
      () =>
        inspectPackagedHostClientDatabases(
          {
            hostDatabasePath: hostPath,
            clientDatabasePath: clientPath,
            sensitiveValues: new Set(["unexpected-pairing-secret"]),
          },
          { targetGeneration: 7, port: 45_123, batchReceipt: batchReceipt(), batchSnapshot: batchBaselines.get(hostPath) },
        ),
      /retained credential bytes/,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("catalog evidence rejects partial imports, stale receipts and Client fallback", () => {
  const corruptions = [
    ["host", "DELETE FROM catalog_refresh_jobs WHERE status = 'SUCCEEDED'", /receipts/],
    ["host", "UPDATE catalog_refresh_jobs SET job_id = 'other-run' WHERE status = 'SUCCEEDED'", /receipts/],
    ["host", "UPDATE catalog_refresh_jobs SET status = 'RUNNING' WHERE status = 'INTERRUPTED'", /receipts/],
    ["host", "UPDATE catalog_refresh_jobs SET result_json = '{\"imported\":2}' WHERE status = 'SUCCEEDED'", /import result/],
    ["host", "DELETE FROM filament_master_list", /exactly one synthetic/],
    ["host", "INSERT INTO filament_master_list SELECT * FROM filament_master_list", /exactly one synthetic/],
    ["host", "UPDATE filament_master_list SET product_url = 'https://example.invalid/wrong'", /exactly one synthetic/],
    ["client", "INSERT INTO catalog_refresh_jobs (job_id) VALUES ('local-fallback')", /Client local library/],
    ["client", "INSERT INTO filament_master_list (filament_name) VALUES ('Packaged catalog job QA')", /Client local library/],
  ];
  for (const [role, sql, error] of corruptions) {
    const root = temporaryRoot("catalog-evidence");
    const hostPath = path.join(root, "host.db");
    const clientPath = path.join(root, "client.db");
    try {
      createAuthorityDatabases(hostPath, clientPath);
      const database = new Database(role === "host" ? hostPath : clientPath);
      try { database.exec(sql); } finally { database.close(); }
      assert.throws(() => inspectPackagedHostClientDatabases(
        { hostDatabasePath: hostPath, clientDatabasePath: clientPath, runId: CATALOG_RUN_ID },
        { targetGeneration: 7, port: 45_123, batchReceipt: batchReceipt(), batchSnapshot: batchBaselines.get(hostPath) },
      ), error, sql);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }
});

test("catalog summary requires exact counts and rejects unexpected data", () => {
  assert.doesNotThrow(() => validatePackagedCatalogJobSummary(EXPECTED_PACKAGED_CATALOG_JOBS));
  for (const value of [undefined, {}, { ...EXPECTED_PACKAGED_CATALOG_JOBS, interrupted: 0 },
    { ...EXPECTED_PACKAGED_CATALOG_JOBS, private_note: "unexpected" }]) {
    assert.throws(() => validatePackagedCatalogJobSummary(value), /summary is invalid/);
  }
});

test("batch evidence rejects schema drift, extra rows and mutations hidden behind an unchanged receipt", () => {
  const id = batchReceipt().spool_ids[0];
  const corruptions = [
    ["host", `PRAGMA user_version = ${currentSchemaVersion() - 1}`, /current application schema/],
    ["client", "DROP TABLE catalog_spool_batches", /requires the catalog_spool_batches table/],
    ["host", "INSERT INTO filament_spools (id) VALUES ('extra-roll')", /exact authoritative/],
    ["host", `INSERT INTO spool_history_events (id, spool_id, event_type) VALUES (99, '${id}', 'CREATED')`, /physical rolls, loans or history/],
    ["host", `UPDATE spool_loans SET grams_out = 499 WHERE spool_id = '${id}'`, /physical rolls, loans or history/],
    ["host", "UPDATE catalog_spool_batches SET created_at = '2026-09-06T12:00:00Z'", /changed across restart replay/],
    ["host", `UPDATE spool_loans SET id = 'replacement-loan' WHERE spool_id = '${id}'`, /history payload/],
    ["client", "INSERT INTO spool_loans (id) VALUES ('shadow-loan')", /Client local inventory/],
    ["client", "UPDATE filament_spools SET owner_name = 'unexpected'", /changed across restart replay/],
  ];
  for (const [role, sql, error] of corruptions) {
    const root = temporaryRoot("batch-evidence");
    const hostPath = path.join(root, "host.db"); const clientPath = path.join(root, "client.db");
    try {
      createAuthorityDatabases(hostPath, clientPath);
      const database = new Database(role === "host" ? hostPath : clientPath);
      try { database.exec(sql); } finally { database.close(); }
      assert.throws(() => inspectPackagedHostClientDatabases(
        { hostDatabasePath: hostPath, clientDatabasePath: clientPath, runId: CATALOG_RUN_ID },
        { targetGeneration: 7, port: 45_123, batchReceipt: batchReceipt(), batchSnapshot: batchBaselines.get(hostPath) },
      ), error, sql);
    } finally { rmSync(root, { force: true, recursive: true }); }
  }
});

test("initial batch capture rejects incorrect lender, locations and registration payloads before a baseline exists", () => {
  const id = batchReceipt().spool_ids[0];
  const corruptions = [
    `UPDATE filament_spools SET status = 'CONSUMED' WHERE id = '${id}'`,
    `UPDATE filament_spools SET owner_contact = 'wrong@example.invalid' WHERE id = '${id}'`,
    `UPDATE filament_spools SET ownership_note = 'wrong note' WHERE id = '${id}'`,
    `UPDATE filament_spools SET location_id = 'wrong-location' WHERE id = '${id}'`,
    `UPDATE filament_spools SET home_location_id = 'wrong-location' WHERE id = '${id}'`,
    `UPDATE spool_loans SET counterparty_name = 'wrong lender' WHERE spool_id = '${id}'`,
    `UPDATE spool_loans SET counterparty_contact = 'wrong@example.invalid' WHERE spool_id = '${id}'`,
    `UPDATE spool_loans SET counterparty_note = 'wrong note' WHERE spool_id = '${id}'`,
    `UPDATE spool_loans SET returned_grams = 500 WHERE spool_id = '${id}'`,
    `UPDATE spool_history_events SET payload_json = '{"status":"IN_STOCK","ownership_type":"OWNED"}' WHERE spool_id = '${id}' AND event_type = 'CREATED'`,
    `UPDATE spool_history_events SET payload_json = json_set(payload_json, '$.loan_id', 'wrong-loan') WHERE spool_id = '${id}' AND event_type = 'BORROWED_IN_REGISTERED'`,
    `UPDATE spool_history_events SET payload_json = json_set(payload_json, '$.owner_name', 'wrong lender') WHERE spool_id = '${id}' AND event_type = 'BORROWED_IN_REGISTERED'`,
    `UPDATE spool_history_events SET payload_json = json_set(payload_json, '$.private_extra', 'unexpected') WHERE spool_id = '${id}' AND event_type = 'BORROWED_IN_REGISTERED'`,
  ];
  for (const sql of corruptions) {
    const root = temporaryRoot("batch-initial-values");
    const hostPath = path.join(root, "host.db"); const clientPath = path.join(root, "client.db");
    try {
      createAuthorityDatabases(hostPath, clientPath);
      const host = new Database(hostPath);
      try { host.exec(sql); } finally { host.close(); }
      assert.throws(() => capturePackagedCatalogBatch({
        hostDatabasePath: hostPath, clientDatabasePath: clientPath, runId: CATALOG_RUN_ID,
      }, batchReceipt()), /physical rolls, loans or history|history payload/, sql);
    } finally { rmSync(root, { force: true, recursive: true }); }
  }
});

test("batch summaries and phase receipts reject additional fields and unproven replay", () => {
  assert.doesNotThrow(() => validatePackagedCatalogBatchSummary(EXPECTED_PACKAGED_CATALOG_BATCH));
  for (const value of [undefined, {}, { ...EXPECTED_PACKAGED_CATALOG_BATCH, replayed: false },
    { ...EXPECTED_PACKAGED_CATALOG_BATCH, replay_revisions_unchanged: false },
    { ...EXPECTED_PACKAGED_CATALOG_BATCH, private_note: "unexpected" }]) {
    assert.throws(() => validatePackagedCatalogBatchSummary(value), /summary is invalid/);
  }
  for (const value of [{ ...batchReceipt(), private_note: "unexpected" },
    { ...batchReceipt(), spool_ids: [batchReceipt().spool_ids[0], batchReceipt().spool_ids[0]] }]) {
    assert.throws(() => validatePackagedCatalogBatchReceipt(value, CATALOG_RUN_ID), /receipt is invalid/);
  }
});

test("database inspection closes every resource across open and close failures", () => {
  const root = temporaryRoot("database-resource-cleanup");
  const hostPath = path.join(root, "host.db");
  const clientPath = path.join(root, "client.db");
  let hostCloseCount = 0;
  try {
    assert.throws(
      () =>
        inspectPackagedHostClientDatabases(
          { hostDatabasePath: hostPath, clientDatabasePath: clientPath, runId: CATALOG_RUN_ID },
          { targetGeneration: 7, port: 45_123, batchReceipt: batchReceipt(), batchSnapshot: batchBaselines.get(hostPath) },
          (databasePath) => {
            if (databasePath === hostPath) {
              return { close: () => (hostCloseCount += 1) };
            }
            throw new Error("synthetic Client open failure");
          },
        ),
      /synthetic Client open failure/,
    );
    assert.equal(hostCloseCount, 1);

    const closeCalls = [];
    assert.throws(
      () =>
        inspectPackagedHostClientDatabases(
          { hostDatabasePath: hostPath, clientDatabasePath: clientPath, runId: CATALOG_RUN_ID },
          { targetGeneration: 7, port: 45_123, batchReceipt: batchReceipt(), batchSnapshot: batchBaselines.get(hostPath) },
          (databasePath) =>
            databasePath === hostPath
              ? {
                  close: () => closeCalls.push("host"),
                }
              : {
                  close: () => {
                    closeCalls.push("client");
                    throw new Error("synthetic Client close failure");
                  },
                },
        ),
      /pragma is not a function/,
    );
    assert.deepEqual(closeCalls, ["client", "host"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("partial raw-log opens remove only files created by the failed phase", async () => {
  const root = temporaryRoot("partial-log-open");
  const workDirectory = path.join(root, "work");
  const logDirectory = path.join(root, "logs");
  mkdirSync(workDirectory, { mode: 0o700 });
  mkdirSync(logDirectory, { mode: 0o700 });
  const stderrPath = path.join(workDirectory, "host-generation-1-stderr.log");
  writeFileSync(stderrPath, "pre-existing blocker", { mode: 0o600 });
  try {
    await assert.rejects(
      startPackagedHost({
        context: {
          executablePath: process.execPath,
          workDirectory,
          logDirectory,
          launchTimeoutMs: 10_000,
          runId: "packaged-host-client-0123456789",
        },
        phase: "generation-1",
        port: 45_123,
      }),
      /EEXIST/,
    );
    assert.equal(
      existsSync(path.join(workDirectory, "host-generation-1-stdout.log")),
      false,
    );
    assert.equal(readFileSync(stderrPath, "utf8"), "pre-existing blocker");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("synchronous spawn setup failures close and remove both raw logs", async () => {
  const root = temporaryRoot("synchronous-spawn-failure");
  const workDirectory = path.join(root, "work");
  const logDirectory = path.join(root, "logs");
  mkdirSync(workDirectory, { mode: 0o700 });
  mkdirSync(logDirectory, { mode: 0o700 });
  try {
    await assert.rejects(
      startPackagedHost({
        context: {
          executablePath: null,
          workDirectory,
          logDirectory,
          launchTimeoutMs: 10_000,
          runId: "packaged-host-client-0123456789",
        },
        phase: "generation-1",
        port: 45_123,
      }),
      /path.*string/i,
    );
    assert.deepEqual(readdirSync(workDirectory), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("graceful Host stop writes atomic strict JSON and only sanitized phase logs", async () => {
  const root = temporaryRoot("stop");
  const workDirectory = path.join(root, "work");
  const logDirectory = path.join(root, "logs");
  mkdirSync(workDirectory, { mode: 0o700 });
  mkdirSync(logDirectory, { mode: 0o700 });
  const secret = "secret-pairing-token";
  const secretUrl = `http://127.0.0.1:45123/pair?token=${secret}`;
  const stdoutPath = path.join(workDirectory, "host-generation-1-stdout.log");
  const stderrPath = path.join(workDirectory, "host-generation-1-stderr.log");
  const stdoutDescriptor = openSync(stdoutPath, "wx", 0o600);
  const stderrDescriptor = openSync(stderrPath, "wx", 0o600);
  writeFileSync(
    stdoutDescriptor,
    `${"x".repeat(1024 * 1024 - 8)}${secretUrl}\ntruncated tail`,
  );
  writeFileSync(stderrDescriptor, `pairing_token=${secret}\n`);
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => false;
  const context = {
    workDirectory,
    logDirectory,
    launchTimeoutMs: 10_000,
    runId: "packaged-host-client-0123456789",
    sensitiveValues: new Set([secret, secretUrl]),
  };
  const handle = {
    context,
    phase: "generation-1",
    port: 45_123,
    child,
    logs: {
      stdoutPath,
      stderrPath,
      stdoutDescriptor,
      stderrDescriptor,
      closed: false,
    },
  };
  try {
    const stopPromise = stopPackagedHost(handle);
    const stopPath = path.join(workDirectory, "host-generation-1.stop");
    for (
      let attempt = 0;
      attempt < 100 && !existsSync(stopPath);
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.deepEqual(JSON.parse(readFileSync(stopPath, "utf8")), {
      format: PACKAGED_HOST_CLIENT_STOP_FORMAT,
      role: "host",
      phase: "generation-1",
      run_id: context.runId,
    });
    assert.equal(
      readdirSync(workDirectory).some((name) => name.includes(".tmp")),
      false,
    );
    const resultPath = path.join(
      workDirectory,
      "host-generation-1-result.json",
    );
    writeFileSync(
      resultPath,
      JSON.stringify(
        resultEnvelope("host", "generation-1", context.runId, {
          library_id: LIBRARY_ID,
          spool_id: SPOOL_ID,
          listen_port: 45_123,
          pairing_issued: true,
        }),
      ),
      { mode: 0o600 },
    );
    child.exitCode = 0;
    child.emit("close", 0, null);
    await stopPromise;

    for (const name of [
      "host-generation-1-stdout.log",
      "host-generation-1-stderr.log",
    ]) {
      const published = readFileSync(path.join(logDirectory, name), "utf8");
      assert.equal(published.includes(secret), false);
      assert.equal(published.includes(secretUrl), false);
      if (name.includes("stdout")) {
        assert.match(published, /\[REDACT/);
        assert.match(published, /TRUNCATED BY PACKAGED HOST-CLIENT E2E/);
      } else {
        assert.match(published, /\[REDACTED/);
      }
      if (process.platform !== "win32") {
        assert.equal(
          statSync(path.join(logDirectory, name)).mode & 0o777,
          0o600,
        );
      }
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Host stop closes raw logs when the atomic stop-file write fails", async () => {
  const root = temporaryRoot("stop-write-failure");
  const invalidWorkDirectory = path.join(root, "work-is-a-file");
  const logDirectory = path.join(root, "logs");
  mkdirSync(logDirectory, { mode: 0o700 });
  writeFileSync(invalidWorkDirectory, "not a directory", { mode: 0o600 });
  const stdoutPath = path.join(root, "host-stdout.log");
  const stderrPath = path.join(root, "host-stderr.log");
  const stdoutDescriptor = openSync(stdoutPath, "wx", 0o600);
  const stderrDescriptor = openSync(stderrPath, "wx", 0o600);
  writeFileSync(stdoutDescriptor, "stdout\n");
  writeFileSync(stderrDescriptor, "stderr\n");
  const logs = {
    stdoutPath,
    stderrPath,
    stdoutDescriptor,
    stderrDescriptor,
    closed: false,
  };
  try {
    await assert.rejects(
      stopPackagedHost({
        context: {
          workDirectory: invalidWorkDirectory,
          logDirectory,
          launchTimeoutMs: 10_000,
          runId: "packaged-host-client-0123456789",
          sensitiveValues: new Set(),
        },
        phase: "generation-1",
        port: 45_123,
        child: new EventEmitter(),
        logs,
      }),
      (error) => {
        assert.ok(error && typeof error === "object" && "code" in error);
        assert.ok(
          error.code === "ENOTDIR" || error.code === "ENOENT",
          `unexpected atomic-write error code: ${error.code}`,
        );
        return true;
      },
    );
    assert.equal(logs.closed, true);
    assert.equal(existsSync(path.join(logDirectory, "host-stdout.log")), true);
    assert.equal(existsSync(path.join(logDirectory, "host-stderr.log")), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("unconfirmed termination stays primary when sanitized log publishing also fails", async () => {
  const child = {};
  const terminationFailure = new PackagedHostClientTerminationError(
    "Synthetic Client timeout",
    child,
  );
  const logFailure = new Error("synthetic sanitized log publishing failure");

  await assert.rejects(
    closeRawLogsPreservingFailure({}, {}, terminationFailure, async () => {
      throw logFailure;
    }),
    (error) => {
      assert.strictEqual(error, terminationFailure);
      assert.ok(error instanceof PackagedHostClientTerminationError);
      assert.strictEqual(error.child, child);
      assert.strictEqual(error.secondaryFailure, logFailure);
      return true;
    },
  );
});

test("child wait reports a bounded timeout after confirmed termination", async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = (signal) => {
    assert.equal(signal, "SIGKILL");
    child.signalCode = "SIGKILL";
    queueMicrotask(() => child.emit("close", null, "SIGKILL"));
    return true;
  };
  await assert.rejects(
    waitForPackagedHostClientChild(child, 5, "test child", 5_000, (target) =>
      target.kill("SIGKILL"),
    ),
    /exceeded 5 milliseconds/,
  );
});

test("child wait observes a process that closed before listeners were installed", async () => {
  const child = new EventEmitter();
  child.exitCode = 17;
  child.signalCode = null;
  child.kill = () => assert.fail("an exited child must not be killed");

  assert.deepEqual(
    await waitForPackagedHostClientChild(child, 5, "exited child"),
    { exitCode: 17, signal: null },
  );
});

test("Windows forced termination targets and requires the complete child tree", () => {
  const calls = [];
  const child = { pid: 42_424 };
  requestPackagedChildForcedTermination(child, "Windows packaged child", {
    platform: "win32",
    windowsTreeKiller: (pid) => {
      calls.push(pid);
      return { status: 0, error: undefined };
    },
  });
  assert.deepEqual(calls, [42_424]);
  assert.throws(
    () =>
      requestPackagedChildForcedTermination(child, "Windows packaged child", {
        platform: "win32",
        windowsTreeKiller: () => ({ status: 1, error: undefined }),
      }),
    PackagedHostClientTerminationError,
  );
});

test("Windows tree termination uses bounded explicit System32 taskkill", () => {
  const calls = [];
  const environment = { SystemRoot: "C:\\Windows" };
  const result = runWindowsTaskkill(42_424, {
    environment,
    spawnCommand: (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0, error: undefined };
    },
  });
  assert.equal(result.status, 0);
  assert.equal(
    windowsTaskkillPath(environment),
    "C:\\Windows\\System32\\taskkill.exe",
  );
  assert.deepEqual(calls, [
    {
      command: "C:\\Windows\\System32\\taskkill.exe",
      args: ["/PID", "42424", "/T", "/F"],
      options: {
        shell: false,
        stdio: "ignore",
        timeout: 5_000,
        windowsHide: true,
      },
    },
  ]);
  assert.throws(
    () => windowsTaskkillPath({ SystemRoot: "relative-windows" }),
    /SystemRoot is unavailable or invalid/,
  );
});

test("forced Host cleanup rejects an unconfirmed termination", async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  let killCount = 0;
  child.kill = (signal) => {
    assert.equal(signal, "SIGKILL");
    killCount += 1;
    return true;
  };
  await assert.rejects(
    forceStopHost(
      {
        context: { launchTimeoutMs: 10_000 },
        phase: "generation-1",
        child,
        logs: { closed: true },
      },
      5,
      5,
      (target) => target.kill("SIGKILL"),
    ),
    PackagedHostClientTerminationError,
  );
  assert.equal(killCount, 1);
});

test("forced Host cleanup closes logs for an already exited process", async () => {
  const root = temporaryRoot("exited-force-cleanup");
  const workDirectory = path.join(root, "work");
  const logDirectory = path.join(root, "logs");
  mkdirSync(workDirectory, { mode: 0o700 });
  mkdirSync(logDirectory, { mode: 0o700 });
  const stdoutPath = path.join(workDirectory, "stdout.log");
  const stderrPath = path.join(workDirectory, "stderr.log");
  const logs = {
    stdoutPath,
    stderrPath,
    stdoutDescriptor: openSync(stdoutPath, "wx", 0o600),
    stderrDescriptor: openSync(stderrPath, "wx", 0o600),
    closed: false,
  };
  const child = {
    exitCode: 0,
    signalCode: null,
    kill: () => assert.fail("an exited child must not be killed"),
  };
  try {
    await forceStopHost({
      context: { workDirectory, logDirectory, sensitiveValues: new Set() },
      phase: "generation-1",
      child,
      logs,
    });
    assert.equal(logs.closed, true);
    assert.equal(existsSync(path.join(logDirectory, "stdout.log")), true);
    assert.equal(existsSync(path.join(logDirectory, "stderr.log")), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("orchestrator runs both generations, offline proof and unconditional cleanup", async () => {
  const root = temporaryRoot("orchestration");
  const options = optionsFor(root);
  const calls = [];
  try {
    const result = await runPackagedHostClientE2e(options, {
      selectPort: async () => 45_123,
      startHost: async ({ context, phase, port }) => {
        calls.push(`start:${phase}:${port}`);
        context.sensitiveValues.add("secret-pairing-token");
        return { context, phase, port };
      },
      stopHost: async ({ phase, port }) => {
        calls.push(`stop:${phase}:${port}`);
      },
      runClient: async ({ phase, port }) => {
        calls.push(`client:${phase}:${port}`);
        if (phase === "cleanup") return { auth_cleared: true };
        return clientCompletion(phase);
      },
      captureCatalogBatch: () => ({ synthetic: true }),
      inspectDatabases: (_context, { port }) => {
        calls.push(`inspect:${port}`);
        return {
          hostSchemaVersion: 7,
          clientSchemaVersion: 7,
          hostWeightG: 760,
          clientLocalWeightG: 333,
          cacheWeightG: 760,
          targetGeneration: 7,
          hostHistoryCount: 3,
          clientHistoryCount: 1,
          cacheSettingCount: 1,
          authSettingCount: 0,
          catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
        };
      },
    });
    assert.deepEqual(calls, [
      "start:generation-1:45123",
      "client:pair:45123",
      "stop:generation-1:45123",
      "client:offline:45123",
      "start:generation-2:45123",
      "client:recover:45123",
      "stop:generation-2:45123",
      "inspect:45123",
      "client:cleanup:45123",
    ]);
    assert.equal(result.status, "pass");
    assert.deepEqual(result.catalog_jobs, EXPECTED_PACKAGED_CATALOG_JOBS);
    assert.deepEqual(result.catalog_batch, EXPECTED_PACKAGED_CATALOG_BATCH);
    assert.equal(result.auth_cleanup, "pass");
    assert.equal(result.phases.at(-1), "client-cleanup");
    assert.equal(existsSync(options.workDirectory), false);
    assert.equal(
      existsSync(path.join(options.logDirectory, "summary.json")),
      true,
    );
    assert.equal(
      readdirSync(options.logDirectory).some((name) => name.endsWith(".tmp")),
      false,
    );
    assert.equal(
      readFileSync(
        path.join(options.logDirectory, "summary.json"),
        "utf8",
      ).includes("secret-pairing-token"),
      false,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("orchestrator retries only OS-classified Host port collisions and clears every SQLite sidecar", async () => {
  const root = temporaryRoot("port-collision-retry");
  const options = optionsFor(root);
  const ports = [45_123, 45_124];
  const calls = [];
  try {
    const result = await runPackagedHostClientE2e(options, {
      selectPort: async () => {
        const port = ports.shift();
        assert.notEqual(port, undefined);
        calls.push(`select:${port}`);
        return port;
      },
      retryDelay: async (milliseconds) => {
        calls.push(`delay:${milliseconds}`);
      },
      startHost: async ({ context, phase, port, attempt }) => {
        calls.push(`start:${phase}:${port}:${attempt}`);
        if (attempt === 1) {
          if (phase === "generation-1") {
            writeFileSync(context.hostDatabasePath, "stale-host-database");
            for (const suffix of ["-journal", "-wal", "-shm"]) {
              writeFileSync(`${context.hostDatabasePath}${suffix}`, suffix);
            }
          }
          throw new PackagedHostClientPhaseError(
            "host",
            phase,
            "enable-host-runtime",
            "Packaged Host-Client E2E scenario failed.",
            "port-in-use",
          );
        }
        if (phase === "generation-1") {
          assert.equal(readFileSync(context.hostDatabasePath, "utf8"), "");
          for (const suffix of ["-journal", "-wal", "-shm"]) {
            assert.equal(
              existsSync(`${context.hostDatabasePath}${suffix}`),
              false,
            );
          }
          if (process.platform !== "win32") {
            assert.equal(
              statSync(context.hostDatabasePath).mode & 0o777,
              0o600,
            );
          }
        }
        return { context, phase, port };
      },
      stopHost: async ({ phase, port }) => {
        calls.push(`stop:${phase}:${port}`);
      },
      runClient: async ({ phase, port }) => {
        calls.push(`client:${phase}:${port}`);
        if (phase === "cleanup") return { auth_cleared: true };
        return clientCompletion(phase);
      },
      captureCatalogBatch: () => ({ synthetic: true }),
      inspectDatabases: () => ({
        hostSchemaVersion: 7,
        clientSchemaVersion: 7,
        hostWeightG: 760,
        clientLocalWeightG: 333,
        cacheWeightG: 760,
        targetGeneration: 7,
        hostHistoryCount: 3,
        clientHistoryCount: 1,
        cacheSettingCount: 1,
        authSettingCount: 0,
        catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
      }),
    });
    assert.deepEqual(calls, [
      "select:45123",
      "start:generation-1:45123:1",
      "select:45124",
      "start:generation-1:45124:2",
      "client:pair:45124",
      "stop:generation-1:45124",
      "client:offline:45124",
      "start:generation-2:45124:1",
      "delay:250",
      "start:generation-2:45124:2",
      "client:recover:45124",
      "stop:generation-2:45124",
      "client:cleanup:45124",
    ]);
    assert.equal(result.status, "pass");
    assert.deepEqual(result.catalog_jobs, EXPECTED_PACKAGED_CATALOG_JOBS);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("orchestrator never retries or resets a generic Host startup failure", async () => {
  const root = temporaryRoot("generic-startup-failure");
  const options = optionsFor(root);
  const calls = [];
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => {
          calls.push("select");
          return 45_123;
        },
        retryDelay: async () => {
          calls.push("delay");
        },
        startHost: async ({ context, phase }) => {
          calls.push(`start:${phase}`);
          writeFileSync(context.hostDatabasePath, "keep-host-database");
          writeFileSync(`${context.hostDatabasePath}-journal`, "keep-journal");
          throw new PackagedHostClientPhaseError(
            "host",
            phase,
            "enable-host-runtime",
            "Packaged Host-Client E2E scenario failed.",
            "scenario",
          );
        },
        runClient: async ({ context, phase }) => {
          calls.push(`client:${phase}`);
          assert.equal(
            readFileSync(context.hostDatabasePath, "utf8"),
            "keep-host-database",
          );
          assert.equal(
            readFileSync(`${context.hostDatabasePath}-journal`, "utf8"),
            "keep-journal",
          );
          return { auth_cleared: true };
        },
      }),
      /failed at enable-host-runtime/,
    );
    assert.deepEqual(calls, ["select", "start:generation-1", "client:cleanup"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("orchestrator preserves and redacts the original failure when cleanup also fails", async () => {
  const root = temporaryRoot("cleanup-failure");
  const options = optionsFor(root);
  const secret = "secret-pairing-token";
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => {
          context.sensitiveValues.add(secret);
          return { context, phase, port };
        },
        stopHost: async () => {},
        runClient: async ({ phase }) => {
          if (phase === "pair") {
            throw new Error(`original pair failure ${secret}`);
          }
          if (phase === "cleanup") throw new Error("secondary cleanup failure");
          return clientCompletion(phase);
        },
      }),
      (error) => {
        assert.match(error.message, /original pair failure \[REDACTED\]/);
        assert.doesNotMatch(error.message, /secondary cleanup failure/);
        assert.equal(error.message.includes(secret), false);
        return true;
      },
    );
    const summary = JSON.parse(
      readFileSync(path.join(options.logDirectory, "summary.json"), "utf8"),
    );
    assert.equal(summary.status, "fail");
    assert.equal(summary.auth_cleanup, "failed");
    assert.equal(existsSync(path.join(options.logDirectory, "work-cleanup-authorized.json")), false);
    assert.equal(summary.message.includes(secret), false);
    assert.match(summary.message, /original pair failure \[REDACTED\]/);
    assert.equal(existsSync(options.workDirectory), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("orchestrator retains private work when the sanitized summary cannot be written", async () => {
  const root = temporaryRoot("summary-write-failure");
  const options = optionsFor(root);
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
        }),
        stopHost: async () => {},
        runClient: async ({ phase }) =>
          phase === "cleanup"
            ? { auth_cleared: true }
            : clientCompletion(phase),
        captureCatalogBatch: () => ({ synthetic: true }),
      inspectDatabases: () => {
          const summaryBlocker = path.join(
            options.logDirectory,
            "summary.json",
          );
          mkdirSync(summaryBlocker);
          writeFileSync(path.join(summaryBlocker, "blocker"), "not a file");
          return {
            hostSchemaVersion: 7,
            clientSchemaVersion: 7,
            hostWeightG: 760,
            clientLocalWeightG: 333,
            cacheWeightG: 760,
            targetGeneration: 7,
            hostHistoryCount: 3,
            clientHistoryCount: 1,
            cacheSettingCount: 1,
            authSettingCount: 0,
            catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
          };
        },
      }),
      /summary could not be written/,
    );
    assert.equal(existsSync(options.workDirectory), true);
    assert.equal(existsSync(path.join(options.logDirectory, "work-cleanup-authorized.json")), false);
    assert.equal(
      readdirSync(options.logDirectory).some((name) => name.endsWith(".tmp")),
      false,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("orchestrator continues private cleanup when graceful and forced Host cleanup fail", async () => {
  const root = temporaryRoot("host-cleanup-failure");
  const options = optionsFor(root);
  const calls = [];
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
        }),
        stopHost: async () => {
          calls.push("stop");
          throw new Error("synthetic graceful stop failure");
        },
        forceStopHost: async () => {
          calls.push("force-stop");
          throw new Error("synthetic forced stop failure");
        },
        runClient: async ({ phase }) => {
          calls.push(`client:${phase}`);
          return phase === "cleanup"
            ? { auth_cleared: true }
            : clientCompletion(phase);
        },
      }),
      /Host cleanup failed/,
    );
    assert.deepEqual(calls, [
      "client:pair",
      "stop",
      "force-stop",
      "client:cleanup",
    ]);
    assert.equal(existsSync(options.workDirectory), false);
    const summary = JSON.parse(
      readFileSync(path.join(options.logDirectory, "summary.json"), "utf8"),
    );
    assert.equal(summary.status, "fail");
    assert.match(summary.message, /Host cleanup failed/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("orchestrator retains private work when Host termination cannot be confirmed", async () => {
  const root = temporaryRoot("unconfirmed-host-termination");
  const options = optionsFor(root);
  const clientPhases = [];
  let forceStopCalls = 0;
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
        }),
        stopHost: async () => {
          throw new PackagedHostClientTerminationError(
            "Synthetic graceful Host cleanup",
          );
        },
        forceStopHost: async () => {
          forceStopCalls += 1;
          throw new PackagedHostClientTerminationError(
            "Synthetic forced Host cleanup",
          );
        },
        runClient: async ({ phase }) => {
          clientPhases.push(phase);
          if (phase === "pair") throw new Error("synthetic pair failure");
          if (phase === "cleanup") return { auth_cleared: true };
          return clientCompletion(phase);
        },
      }),
      /Host cleanup failed/,
    );
    assert.deepEqual(clientPhases, ["pair", "cleanup"]);
    assert.equal(forceStopCalls, 0);
    assert.equal(existsSync(options.workDirectory), true);
    const summary = JSON.parse(
      readFileSync(path.join(options.logDirectory, "summary.json"), "utf8"),
    );
    assert.equal(summary.status, "fail");
    assert.equal(summary.auth_cleanup, "pass");
    assert.match(summary.message, /Host cleanup failed/);
    assert.equal(existsSync(path.join(options.logDirectory, "work-cleanup-authorized.json")), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a timed-out ordinary Host stop is never signalled again", async () => {
  const root = temporaryRoot("ordinary-host-stop-unconfirmed");
  const options = optionsFor(root);
  const child = {};
  let stopCalls = 0;
  let forceStopCalls = 0;
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
          child,
        }),
        stopHost: async () => {
          stopCalls += 1;
          throw new PackagedHostClientTerminationError(
            "Synthetic ordinary Host stop",
            child,
          );
        },
        forceStopHost: async () => {
          forceStopCalls += 1;
        },
        runClient: async ({ phase }) =>
          phase === "cleanup"
            ? { auth_cleared: true }
            : clientCompletion(phase),
      }),
      /Host cleanup failed/,
    );
    assert.equal(stopCalls, 1);
    assert.equal(forceStopCalls, 0);
    assert.equal(existsSync(options.workDirectory), true);
    const summary = JSON.parse(
      readFileSync(path.join(options.logDirectory, "summary.json"), "utf8"),
    );
    assert.equal(summary.status, "fail");
    assert.equal(summary.auth_cleanup, "pass");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("an unconfirmed earlier Client blocks a second cleanup Client", async () => {
  const root = temporaryRoot("unconfirmed-client-before-cleanup");
  const options = optionsFor(root);
  const pairChild = {};
  const clientPhases = [];
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
        }),
        stopHost: async () => {},
        runClient: async ({ phase }) => {
          clientPhases.push(phase);
          if (phase === "pair") {
            throw new PackagedHostClientTerminationError(
              "Synthetic Client pair",
              pairChild,
            );
          }
          return phase === "cleanup"
            ? { auth_cleared: true }
            : clientCompletion(phase);
        },
      }),
      /Synthetic Client pair termination was not confirmed/,
    );
    assert.deepEqual(clientPhases, ["pair"]);
    assert.equal(existsSync(options.workDirectory), true);
    const summary = JSON.parse(
      readFileSync(path.join(options.logDirectory, "summary.json"), "utf8"),
    );
    assert.equal(summary.status, "fail");
    assert.equal(summary.auth_cleanup, "skipped-unconfirmed-process");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("confirmed forced Host cleanup after a pre-signal failure permits private-work removal", async () => {
  const root = temporaryRoot("confirmed-forced-host-cleanup");
  const options = optionsFor(root);
  const child = {};
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
          child,
        }),
        stopHost: async () => {
          throw new Error(
            "synthetic stop-file write failure before signalling",
          );
        },
        forceStopHost: async () => {},
        runClient: async ({ phase }) => {
          if (phase === "pair") throw new Error("synthetic pair failure");
          if (phase === "cleanup") return { auth_cleared: true };
          return clientCompletion(phase);
        },
      }),
      /synthetic pair failure/,
    );
    assert.equal(existsSync(options.workDirectory), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("cleanup-phase unconfirmed termination retains private work", async () => {
  const root = temporaryRoot("cleanup-unconfirmed-termination");
  const options = optionsFor(root);
  const cleanupChild = {};
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
        }),
        stopHost: async () => {},
        runClient: async ({ phase }) => {
          if (phase === "cleanup") {
            throw new PackagedHostClientTerminationError(
              "Synthetic Client cleanup",
              cleanupChild,
            );
          }
          return clientCompletion(phase);
        },
        captureCatalogBatch: () => ({ synthetic: true }),
      inspectDatabases: () => ({
          hostSchemaVersion: 7,
          clientSchemaVersion: 7,
          hostWeightG: 760,
          clientLocalWeightG: 333,
          cacheWeightG: 760,
          targetGeneration: 7,
          hostHistoryCount: 3,
          clientHistoryCount: 1,
          cacheSettingCount: 1,
          authSettingCount: 0,
          catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
        }),
      }),
      /Synthetic Client cleanup termination was not confirmed/,
    );
    assert.equal(existsSync(options.workDirectory), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("credential cleanup resume requires confirmed exact-process termination", async () => {
  const root = temporaryRoot("resume-unconfirmed");
  try {
    const { options } = await retainedCleanupFixture(root);
    await assert.rejects(
      resumePackagedHostClientCredentialCleanup(options),
      /requires confirmed exact-process termination/,
    );
    assert.equal(existsSync(options.workDirectory), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

async function authorizedWorkCleanupFixture(root) {
  const fixture = await retainedCleanupFixture(root);
  await resumePackagedHostClientCredentialCleanup(
    { ...fixture.options, processTerminationConfirmed: true },
    {
      runClient: async () => ({ auth_cleared: true }),
      inspectCredentials: () => ({ clientSchemaVersion: 7, authSettingCount: 0 }),
      removeWork: async () => {},
    },
  );
  return {
    ...fixture,
    authorizationPath: path.join(fixture.options.logDirectory, "work-cleanup-authorized.json"),
    summaryPath: path.join(fixture.options.logDirectory, "work-cleanup-summary.json"),
  };
}

test("authorized work cleanup recovers after partial deletion without a Client or work marker", async () => {
  const root = temporaryRoot("partial-work-deletion");
  try {
    const { options, context, authorizationPath, summaryPath } = await authorizedWorkCleanupFixture(root);
    let attempts = 0;
    await assert.rejects(removePackagedHostClientWorkDirectory(options.workDirectory, {
      platform: "win32",
      removeDirectory: () => {
        attempts += 1;
        for (const filePath of [context.markerPath, context.hostDatabasePath,
          context.clientDatabasePath, context.credentialCleanupPendingPath]) {
          rmSync(filePath, { force: true });
        }
        throw Object.assign(new Error("synthetic locked profile"), { code: "EPERM" });
      },
      waitBeforeRetry: async () => {},
    }), /synthetic locked profile/);
    assert.equal(attempts, 10);
    assert.equal(existsSync(authorizationPath), true);
    assert.throws(() => validateRetainedPackagedHostClientE2eOptions(options), { code: "ENOENT" });
    const result = await resumePackagedHostClientWorkCleanup(
      { ...options, processTerminationConfirmed: true },
      { runClient: () => assert.fail("Deletion recovery must never launch a Client") },
    );
    assert.deepEqual(result, {
      format: PACKAGED_HOST_CLIENT_WORK_CLEANUP_SUMMARY_FORMAT,
      status: "pass",
      run_id: context.runId,
      auth_cleared: true,
      process_termination_confirmed: true,
      work_directory_removed: true,
    });
    assert.equal(existsSync(options.workDirectory), false);
    assert.deepEqual(JSON.parse(readFileSync(summaryPath, "utf8")), result);
    // A crash after removal but before reporting completion is retryable too.
    assert.deepEqual(await resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }), result);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("work cleanup rejects unconfirmed termination, altered authorization and unrelated roots", async () => {
  const root = temporaryRoot("work-authorization-validation");
  try {
    const { options, authorizationPath } = await authorizedWorkCleanupFixture(root);
    const original = JSON.parse(readFileSync(authorizationPath, "utf8"));
    const forbiddenRemoval = () => assert.fail("Invalid authorization must not remove work");
    await assert.rejects(resumePackagedHostClientWorkCleanup(options, {
      removeWork: forbiddenRemoval,
    }), /requires confirmed exact-process termination/);
    for (const mutation of [
      { auth_cleared: false },
      { process_termination_confirmed: false },
      { run_id: "packaged-host-client-00000000-0000-0000-0000-000000000000" },
      { work_directory: path.dirname(options.workDirectory) },
      { log_directory: path.dirname(options.logDirectory) },
      { work_root_identity: { ...original.work_root_identity, ino: "0" } },
      { work_root_identity: { dev: "not-a-device", ino: "1" } },
      { log_root_identity: { ...original.log_root_identity, ino: "0" } },
    ]) {
      writeFileSync(authorizationPath, JSON.stringify({ ...original, ...mutation }));
      await assert.rejects(resumePackagedHostClientWorkCleanup({
        ...options, processTerminationConfirmed: true,
      }, { removeWork: forbiddenRemoval }), /identity/);
    }
    writeFileSync(authorizationPath, JSON.stringify(original));
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, workDirectory: path.dirname(options.workDirectory), processTerminationConfirmed: true,
    }, { removeWork: forbiddenRemoval }), /identity/);
    assert.equal(existsSync(options.workDirectory), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("work cleanup rejects a replaced root and symlinked work or log root", async () => {
  const root = temporaryRoot("work-replacement-validation");
  try {
    const { options } = await authorizedWorkCleanupFixture(root);
    const movedWork = `${options.workDirectory}-original`;
    renameSync(options.workDirectory, movedWork);
    mkdirSync(options.workDirectory, { mode: 0o700 });
    const sentinel = path.join(options.workDirectory, "keep");
    writeFileSync(sentinel, "unrelated replacement");
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }), /root identity changed/);
    assert.equal(readFileSync(sentinel, "utf8"), "unrelated replacement");
    rmSync(options.workDirectory, { recursive: true });
    const linkKind = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(movedWork, options.workDirectory, linkKind);
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }), /not a symbolic link/);
    rmSync(options.workDirectory);
    renameSync(movedWork, options.workDirectory);
    const logAlias = `${options.logDirectory}-alias`;
    symlinkSync(options.logDirectory, logAlias, linkKind);
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, logDirectory: logAlias, processTerminationConfirmed: true,
    }), /not a symbolic link/);
    rmSync(logAlias);
    const movedLogs = `${options.logDirectory}-original`;
    renameSync(options.logDirectory, movedLogs);
    mkdirSync(options.logDirectory, { mode: 0o700 });
    for (const fileName of ["work-cleanup-authorized.json", "run-identity.json"]) {
      writeFileSync(path.join(options.logDirectory, fileName),
        readFileSync(path.join(movedLogs, fileName)), { mode: 0o600 });
    }
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }), /log directory identity changed/);
    assert.equal(existsSync(options.workDirectory), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("work cleanup rechecks root identity between Windows deletion retries", async () => {
  const root = temporaryRoot("work-replacement-retry");
  try {
    const { options } = await authorizedWorkCleanupFixture(root);
    let attempts = 0;
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }, {
      removeWork: (work, guard) => removePackagedHostClientWorkDirectory(work, {
        ...guard,
        platform: "win32",
        removeDirectory: () => {
          attempts += 1;
          renameSync(work, `${work}-original`);
          mkdirSync(work, { mode: 0o700 });
          writeFileSync(path.join(work, "keep"), "replacement");
          throw Object.assign(new Error("synthetic partial removal"), { code: "EPERM" });
        },
        waitBeforeRetry: async () => {},
      }),
    }), /Authorized private work cleanup failed/);
    assert.equal(attempts, 1);
    assert.equal(readFileSync(path.join(options.workDirectory, "keep"), "utf8"), "replacement");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("work cleanup reports bounded sanitized failures and retains retry authorization", async () => {
  const root = temporaryRoot("work-cleanup-remains-locked");
  try {
    const { options, authorizationPath, summaryPath } = await authorizedWorkCleanupFixture(root);
    const secretPath = path.join(options.workDirectory, "webview2-client-cleanup", "secret-token");
    let attempts = 0;
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }, {
      removeWork: (work, guard) => removePackagedHostClientWorkDirectory(work, {
        ...guard,
        platform: "win32",
        removeDirectory: () => {
          attempts += 1;
          throw Object.assign(new Error(secretPath), { code: "EPERM", syscall: "unlink", path: secretPath });
        },
        waitBeforeRetry: async () => {},
      }),
    }), (error) => {
      assert.match(error.message, /EPERM.*operation: unlink; target: webview2-profile/);
      assert.equal(error.message.includes(root), false);
      assert.equal(error.message.includes("secret-token"), false);
      return true;
    });
    assert.equal(attempts, 10);
    assert.equal(existsSync(authorizationPath), true);
    assert.equal(existsSync(summaryPath), false);
    assert.equal(existsSync(options.workDirectory), true);
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }, { removeWork: async () => {} }), /retained its authorized root/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a fresh failed credential cleanup invalidates prior work deletion authorization", async () => {
  const root = temporaryRoot("work-authorization-invalidated");
  try {
    const { options, authorizationPath } = await authorizedWorkCleanupFixture(root);
    await assert.rejects(resumePackagedHostClientCredentialCleanup({
      ...options, processTerminationConfirmed: true,
    }, {
      runClient: async () => { throw new Error("fresh credentials not cleared"); },
    }), /fresh credentials not cleared/);
    assert.equal(existsSync(authorizationPath), false);
    await assert.rejects(resumePackagedHostClientWorkCleanup({
      ...options, processTerminationConfirmed: true,
    }, { removeWork: () => assert.fail("No authorization") }), { code: "ENOENT" });
    assert.equal(existsSync(options.workDirectory), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a normal-run partial work removal failure can be recovered by deletion-only resume", async () => {
  const root = temporaryRoot("main-remove-resume");
  const options = optionsFor(root);
  try {
    await assert.rejects(
      runPackagedHostClientE2e(options, {
        selectPort: async () => 45_123,
        startHost: async ({ context, phase, port }) => ({
          context,
          phase,
          port,
        }),
        stopHost: async () => {},
        runClient: async ({ phase }) =>
          phase === "cleanup"
            ? { auth_cleared: true }
            : clientCompletion(phase),
        captureCatalogBatch: () => ({ synthetic: true }),
      inspectDatabases: () => ({
          hostSchemaVersion: 7,
          clientSchemaVersion: 7,
          hostWeightG: 760,
          clientLocalWeightG: 333,
          cacheWeightG: 760,
          targetGeneration: 7,
          hostHistoryCount: 3,
          clientHistoryCount: 1,
          cacheSettingCount: 1,
          authSettingCount: 0,
          catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
        }),
        removeWork: (work) => {
          for (const fileName of [".filament-manager-packaged-host-client-e2e",
            "credential-cleanup-pending.json", "host.db", "client.db"]) {
            rmSync(path.join(work, fileName));
          }
          throw Object.assign(new Error("synthetic main work removal failure"), {
            code: "EPERM",
          });
        },
      }),
      /private work cleanup failed \(EPERM after bounded retries\)/,
    );
    assert.equal(existsSync(options.workDirectory), true);
    const prior = JSON.parse(
      readFileSync(path.join(options.logDirectory, "summary.json"), "utf8"),
    );
    assert.equal(prior.status, "pass");
    assert.equal(prior.auth_cleanup, "pass");

    await resumePackagedHostClientWorkCleanup(
      { ...options, processTerminationConfirmed: true },
      {
        runClient: () => assert.fail("A completed cleanup must not relaunch a Client"),
      },
    );
    assert.equal(existsSync(options.workDirectory), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("credential cleanup resume reuses the identity-bound original port", async () => {
  const root = temporaryRoot("resume-original-port");
  try {
    const { options, context, port } = await retainedCleanupFixture(root);
    const staleResultPath = path.join(
      options.workDirectory,
      "client-cleanup-result.json",
    );
    writeFileSync(
      staleResultPath,
      `${JSON.stringify(
        resultEnvelope("client", "cleanup", context.runId, {
          auth_cleared: true,
        }),
      )}\n`,
      { mode: 0o600 },
    );
    if (process.platform !== "win32") chmodSync(staleResultPath, 0o600);
    let launchCount = 0;
    const result = await resumePackagedHostClientCredentialCleanup(
      { ...options, processTerminationConfirmed: true },
      {
        selectPort: async () => {
          throw new Error("resume must not select a replacement port");
        },
        runClient: async ({ phase, port: actualPort, attempt }) => {
          launchCount += 1;
          assert.equal(phase, "cleanup");
          assert.equal(actualPort, port);
          assert.equal(attempt, 2);
          return { auth_cleared: true };
        },
        inspectCredentials: () => ({
          clientSchemaVersion: 7,
          authSettingCount: 0,
          catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
        }),
      },
    );
    assert.equal(launchCount, 1);
    assert.equal(result.cleanup_launch, "attempt-2");
    assert.equal(result.run_id, context.runId);
    assert.equal(existsSync(options.workDirectory), false);
    const summary = JSON.parse(
      readFileSync(
        path.join(options.logDirectory, "credential-cleanup-summary.json"),
        "utf8",
      ),
    );
    assert.equal(
      summary.format,
      PACKAGED_HOST_CLIENT_CREDENTIAL_CLEANUP_SUMMARY_FORMAT,
    );
    assert.equal(summary.status, "pass");
    assert.equal(summary.run_id, context.runId);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("credential cleanup resume retains work on failure and can retry", async () => {
  const root = temporaryRoot("resume-retry");
  try {
    const { options, context } = await retainedCleanupFixture(root);
    await assert.rejects(
      resumePackagedHostClientCredentialCleanup(
        { ...options, processTerminationConfirmed: true },
        {
          runClient: async () => {
            throw new Error("synthetic cleanup retry failure");
          },
        },
      ),
      /synthetic cleanup retry failure/,
    );
    assert.equal(existsSync(options.workDirectory), true);
    const failed = JSON.parse(
      readFileSync(
        path.join(options.logDirectory, "credential-cleanup-summary.json"),
        "utf8",
      ),
    );
    assert.deepEqual(Object.keys(failed).sort(), [
      "format",
      "message",
      "process_termination_confirmed",
      "run_id",
      "status",
    ]);
    assert.equal(failed.status, "fail");
    assert.equal(failed.run_id, context.runId);

    const passed = await resumePackagedHostClientCredentialCleanup(
      { ...options, processTerminationConfirmed: true },
      {
        runClient: async () => ({ auth_cleared: true }),
        inspectCredentials: () => ({
          clientSchemaVersion: 7,
          authSettingCount: 0,
          catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
        }),
      },
    );
    assert.equal(passed.status, "pass");
    assert.equal(existsSync(options.workDirectory), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("credential cleanup resume recovers after private work removal fails", async () => {
  const root = temporaryRoot("resume-remove-failure");
  try {
    const { options, context } = await retainedCleanupFixture(root);
    await assert.rejects(
      resumePackagedHostClientCredentialCleanup(
        { ...options, processTerminationConfirmed: true },
        {
          runClient: async () => ({ auth_cleared: true }),
          inspectCredentials: () => ({
            clientSchemaVersion: 7,
            authSettingCount: 0,
            catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
          }),
          removeWork: () => {
            throw new Error("synthetic retained-work removal failure");
          },
        },
      ),
      /synthetic retained-work removal failure/,
    );
    assert.equal(existsSync(options.workDirectory), true);
    const priorPass = JSON.parse(
      readFileSync(
        path.join(options.logDirectory, "credential-cleanup-summary.json"),
        "utf8",
      ),
    );
    assert.equal(priorPass.status, "pass");
    assert.equal(priorPass.run_id, context.runId);

    let retries = 0;
    await resumePackagedHostClientCredentialCleanup(
      { ...options, processTerminationConfirmed: true },
      {
        runClient: async () => {
          retries += 1;
          return { auth_cleared: true };
        },
        inspectCredentials: () => ({
          clientSchemaVersion: 7,
          authSettingCount: 0,
          catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
        }),
      },
    );
    assert.equal(retries, 1);
    assert.equal(existsSync(options.workDirectory), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("credential cleanup resume rejects a mismatched log identity", async () => {
  const root = temporaryRoot("resume-log-identity");
  try {
    const { options, context } = await retainedCleanupFixture(root);
    writeFileSync(
      context.runIdentityPath,
      `${JSON.stringify({
        format: "filament-manager-packaged-host-client-e2e-run-identity-v1",
        run_id: "packaged-host-client-00000000-0000-0000-0000-000000000000",
      })}\n`,
    );
    if (process.platform !== "win32") chmodSync(context.runIdentityPath, 0o600);
    assert.throws(
      () => validateRetainedPackagedHostClientE2eOptions(options),
      /log identity is invalid/,
    );
    await assert.rejects(
      resumePackagedHostClientCredentialCleanup({
        ...options,
        processTerminationConfirmed: true,
      }),
      /log identity is invalid/,
    );
    assert.equal(existsSync(options.workDirectory), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("credential cleanup resume tolerates only the known summary directory blocker", async () => {
  const root = temporaryRoot("resume-summary-blocker");
  try {
    const { options } = await retainedCleanupFixture(root);
    mkdirSync(path.join(options.logDirectory, "summary.json"));
    await resumePackagedHostClientCredentialCleanup(
      { ...options, processTerminationConfirmed: true },
      {
        runClient: async () => ({ auth_cleared: true }),
        inspectCredentials: () => ({
          clientSchemaVersion: 7,
          authSettingCount: 0,
          catalogJobs: { ...EXPECTED_PACKAGED_CATALOG_JOBS },
          catalogBatch: { ...EXPECTED_PACKAGED_CATALOG_BATCH },
        }),
      },
    );
    assert.equal(existsSync(options.workDirectory), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
