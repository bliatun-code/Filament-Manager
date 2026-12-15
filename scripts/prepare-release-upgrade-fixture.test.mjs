import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import {
  assertPrivateFixturePath,
  assertPrivateFixturePlatform,
  hardenPrivateFixturePath,
  prepareReleaseUpgradeFixture,
  publishPrivateFixtureNoReplace,
  validateReleaseUpgradeFixtureOptions,
} from "./prepare-release-upgrade-fixture.mjs";
import {
  assertReleaseUpgradeFixtureSanitized,
  assertReleaseUpgradeProtectedValuesPreserved,
  parseStrictReleaseUpgradeInteger,
  RELEASE_UPGRADE_FIXTURE_MARKER_KEY,
  RELEASE_UPGRADE_FIXTURE_MARKER_VALUE,
  snapshotReleaseUpgradeProtectedValues,
} from "./release-upgrade-fixture-contract.mjs";
import { prepareCompatibilityReleaseUpgradeFixture } from "./prepare-compatibility-release-upgrade-fixture.mjs";
import {
  assertPreservedReleaseUpgradeData,
  snapshotReleaseUpgradeDatabase,
} from "./smoke-release-database-upgrade.mjs";

const batchMigration = readFileSync(
  new URL("../src/database/migrations/008_catalog_spool_batches.sql", import.meta.url),
  "utf8",
);
const catalogJobMigration = readFileSync(
  new URL("../src/database/migrations/007_catalog_refresh_jobs.sql", import.meta.url),
  "utf8",
);

function createLegacyDatabase(databasePath) {
  const database = new Database(databasePath);
  database.exec(`
    PRAGMA user_version = 0;
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE printers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      ip_address TEXT,
      access_token TEXT
    );
    CREATE TABLE filament_master_list (
      id TEXT PRIMARY KEY,
      material TEXT NOT NULL,
      filament_name TEXT NOT NULL,
      color_name TEXT NOT NULL,
      vendor TEXT NOT NULL,
      catalog_source TEXT NOT NULL,
      catalog_seed_version TEXT,
      catalog_user_edited INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE filament_spools (
      id TEXT PRIMARY KEY,
      master_id TEXT NOT NULL,
      owner_name TEXT,
      owner_contact TEXT,
      ownership_note TEXT,
      batch_code TEXT,
      supplier_reference TEXT,
      qr_code TEXT,
      rfid_tag TEXT,
      rfid_observed_at TEXT
    );
    CREATE TABLE spool_history_events (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE printer_live_events (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE spool_loans (
      id TEXT PRIMARY KEY,
      borrower_name TEXT,
      counterparty_name TEXT,
      counterparty_contact TEXT,
      counterparty_note TEXT,
      lent_note TEXT,
      return_note TEXT
    );
    CREATE TABLE trusted_lan_pairings (id TEXT PRIMARY KEY);
    CREATE TABLE trusted_lan_paired_browsers (id TEXT PRIMARY KEY);
    CREATE TABLE inventory_locations (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE print_jobs (id TEXT PRIMARY KEY, job_name TEXT);
    CREATE TABLE printer_live_usage_sessions (id TEXT PRIMARY KEY, job_name TEXT, plate_evidence_json TEXT);
    CREATE TABLE wishlist_items (id TEXT PRIMARY KEY, note TEXT);
    CREATE TABLE sync_queue (id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
    CREATE TABLE scales (id TEXT PRIMARY KEY, name TEXT, device_id TEXT);
    CREATE TABLE scan_events (id TEXT PRIMARY KEY, qr_code TEXT);
    CREATE TABLE ams_slots (
      id TEXT PRIMARY KEY,
      rfid_override_tray_uuid TEXT
    );
    CREATE TABLE alerts (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL
    );
  `);
  const secret = "release-qa-plaintext-secret";
  database
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
    .run(
      "bambu_live_integration:printer-private",
      JSON.stringify({
        access_code: secret,
        access_code_configured: true,
        enabled: true,
        host: "192.0.2.99",
        observed_state: { online: true },
        printer_serial: "01PRIVATE",
        tls_identity: { trusted_spki_sha256: "private-fingerprint" },
        unknown_future_auth: {
          password: secret,
        },
      }),
    );
  database
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
    .run("library_sync_client_device_token", secret);
  database
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
    .run("credential_store_profile_id", "credential_profile_private");
  database
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
    .run("library_sync_cached_inventory", secret);
  database
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
    .run("theme_mode", "dark");
  database
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
    .run("language", "nb");
  database
    .prepare(
      "INSERT INTO printers (id, name, ip_address, access_token) VALUES (?, ?, ?, ?)",
    )
    .run("printer-1", "Private printer", "192.0.2.10", secret);
  database
    .prepare(
      `INSERT INTO filament_master_list (
         id, material, filament_name, color_name, vendor, catalog_source,
         catalog_seed_version, catalog_user_edited, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "master-1",
      "PLA",
      "Basic",
      "Black",
      "Bambu Lab",
      "seeded",
      "seed-v1",
      0,
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00Z",
    );
  database
    .prepare(
      `INSERT INTO filament_master_list (
         id, material, filament_name, color_name, vendor, catalog_source,
         catalog_seed_version, catalog_user_edited, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "master-manual",
      "PETG",
      "Workshop blend",
      "Ocean",
      "Local vendor",
      "manual",
      null,
      1,
      "2026-01-02T00:00:00Z",
      "2026-01-02T00:00:00Z",
    );
  database
    .prepare(
      `INSERT INTO filament_spools
       (id, master_id, owner_name, owner_contact, ownership_note, batch_code,
        supplier_reference, qr_code, rfid_tag, rfid_observed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "spool-1",
      "master-1",
      "Private owner",
      "private@example.test",
      secret,
      secret,
      secret,
      "http://192.0.2.10/private",
      secret,
      "2026-07-29T00:00:00Z",
    );
  database
    .prepare("INSERT INTO spool_history_events (id, payload_json) VALUES (?, ?)")
    .run("history-1", JSON.stringify({ private_note: secret }));
  database
    .prepare("INSERT INTO printer_live_events (id, payload_json) VALUES (?, ?)")
    .run("live-1", JSON.stringify({ job_name: secret, raw_payload: secret }));
  database
    .prepare(
      `INSERT INTO spool_loans
       (id, borrower_name, counterparty_name, counterparty_contact,
        counterparty_note, lent_note, return_note)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "loan-1",
      "Private borrower",
      "Private borrower",
      "private@example.test",
      secret,
      secret,
      secret,
    );
  database
    .prepare("INSERT INTO trusted_lan_pairings (id) VALUES (?)")
    .run(secret);
  database
    .prepare("INSERT INTO trusted_lan_paired_browsers (id) VALUES (?)")
    .run(secret);
  database
    .prepare("INSERT INTO sync_queue (id, payload_json) VALUES (?, ?)")
    .run("sync-1", JSON.stringify({ token: secret }));
  database
    .prepare("INSERT INTO scales (id, name, device_id) VALUES (?, ?, ?)")
    .run("scale-1", "Private scale", secret);
  database
    .prepare("INSERT INTO scan_events (id, qr_code) VALUES (?, ?)")
    .run("scan-1", `http://192.0.2.10/${secret}`);
  database
    .prepare("INSERT INTO inventory_locations (id, name) VALUES (?, ?)")
    .run("location-1", secret);
  database
    .prepare("INSERT INTO print_jobs (id, job_name) VALUES (?, ?)")
    .run("job-1", secret);
  database
    .prepare(
      "INSERT INTO printer_live_usage_sessions (id, job_name, plate_evidence_json) VALUES (?, ?, ?)",
    )
    .run("session-1", secret, JSON.stringify({ sha256: secret }));
  database
    .prepare("INSERT INTO wishlist_items (id, note) VALUES (?, ?)")
    .run("wishlist-1", secret);
  database
    .prepare(
      "INSERT INTO ams_slots (id, rfid_override_tray_uuid) VALUES (?, ?)",
    )
    .run("slot-1", secret);
  database
    .prepare("INSERT INTO alerts (id, payload_json) VALUES (?, ?)")
    .run("alert-1", JSON.stringify({ private_note: secret }));
  database.close();
  return secret;
}

test("release upgrade fixture requires distinct explicit paths", () => {
  assert.throws(
    () =>
      validateReleaseUpgradeFixtureOptions({
        outputPath: "",
        sourcePath: "source.db",
      }),
    /output path is required/,
  );
  assert.throws(
    () =>
      validateReleaseUpgradeFixtureOptions({
        outputPath: "copy.db",
        sourcePath: "",
      }),
    /source database path is required/,
  );
});

test("release upgrade fixture refuses platforms without owner-only file ACL guarantees", () => {
  assert.throws(
    () => assertPrivateFixturePlatform("win32"),
    /cannot guarantee an owner-only ACL/,
  );
  assert.doesNotThrow(() => assertPrivateFixturePlatform("darwin"));
  assert.doesNotThrow(() => assertPrivateFixturePlatform("linux"));
  assert.throws(
    () => assertPrivateFixturePlatform("freebsd"),
    /cannot guarantee an owner-only ACL/,
  );
});

test("release upgrade fixture parses bounded integers without truncation", () => {
  const bounds = { label: "Launch count", maximum: 5, minimum: 2 };
  assert.equal(parseStrictReleaseUpgradeInteger("2", bounds), 2);
  assert.equal(parseStrictReleaseUpgradeInteger(5, bounds), 5);
  for (const invalid of ["2.5", "2junk", "02", " 2", 2.5, 6]) {
    assert.throws(
      () => parseStrictReleaseUpgradeInteger(invalid, bounds),
      /must be an integer from 2 to 5/,
    );
  }
});

test(
  "release upgrade fixture verifies private mode and ACL state",
  { skip: process.platform === "win32" },
  () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), "filament-manager-private-path-test-"),
    );
    const privatePath = path.join(directory, "fixture.sqlite");
    writeFileSync(privatePath, "private", { mode: 0o600 });
    try {
      hardenPrivateFixturePath(privatePath, 0o600);
      assert.doesNotThrow(() =>
        assertPrivateFixturePath(privatePath, 0o600),
      );
      chmodSync(privatePath, 0o644);
      assert.throws(
        () => assertPrivateFixturePath(privatePath, 0o600),
        /must use mode 600/,
      );
      hardenPrivateFixturePath(privatePath, 0o600);
      assert.doesNotThrow(() =>
        assertPrivateFixturePath(privatePath, 0o600),
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

test("release upgrade fixture publishes without replacing an existing path", () => {
  const directory = mkdtempSync(
    path.join(tmpdir(), "filament-manager-no-replace-test-"),
  );
  try {
    const stagingPath = path.join(directory, "staging.sqlite");
    const outputPath = path.join(directory, "fixture.sqlite");
    writeFileSync(stagingPath, "sanitized", { mode: 0o600 });
    writeFileSync(outputPath, "existing", { mode: 0o600 });
    assert.throws(
      () => publishPrivateFixtureNoReplace(stagingPath, outputPath),
      (error) => error?.code === "EEXIST",
    );
    assert.equal(readFileSync(stagingPath, "utf8"), "sanitized");
    assert.equal(readFileSync(outputPath, "utf8"), "existing");

    rmSync(outputPath);
    publishPrivateFixtureNoReplace(stagingPath, outputPath);
    assert.equal(existsSync(stagingPath), false);
    assert.equal(readFileSync(outputPath, "utf8"), "sanitized");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("release upgrade fixture contract rejects unknown Bambu credential fields", () => {
  const database = new Database(":memory:");
  try {
    database.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE trusted_lan_pairings (id TEXT PRIMARY KEY);
      CREATE TABLE trusted_lan_paired_browsers (id TEXT PRIMARY KEY);
      CREATE TABLE sync_queue (id TEXT PRIMARY KEY);
    `);
    const insert = database.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?)",
    );
    insert.run(
      RELEASE_UPGRADE_FIXTURE_MARKER_KEY,
      RELEASE_UPGRADE_FIXTURE_MARKER_VALUE,
    );
    insert.run("trusted_lan_enabled", "0");
    insert.run("library_sync_mode", "STANDALONE");
    insert.run(
      "bambu_live_integration:printer-1",
      JSON.stringify({
        access_code_configured: false,
        enabled: false,
        last_error: null,
        observed_state: null,
        unknown_future_auth: {
          password: "must-not-survive",
        },
      }),
    );
    assert.throws(
      () => assertReleaseUpgradeFixtureSanitized(database),
      /minimal safe shape/,
    );
  } finally {
    database.close();
  }
});

test(
  "release upgrade fixture preserves domain identities and removes private data",
  { skip: process.platform === "win32" },
  async () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), "filament-manager-release-upgrade-test-"),
    );
    const sourcePath = path.join(directory, "source.db");
    const outputPath = path.join(directory, "fixture.db");
    const secret = createLegacyDatabase(sourcePath);
    try {
      const result = await prepareReleaseUpgradeFixture({
        outputPath,
        sourcePath,
      });
      assert.equal(result.source.schemaVersion, 0);
      assert.deepEqual(result.fixture.counts, result.source.counts);
      assert.deepEqual(result.fixture.ids, result.source.ids);
      assert.equal(statSync(outputPath).mode & 0o777, 0o600);

      const fixture = new Database(outputPath, {
        fileMustExist: true,
        readonly: true,
      });
      try {
        assert.equal(
          fixture
            .prepare("SELECT COUNT(*) AS count FROM trusted_lan_pairings")
            .get().count,
          0,
        );
        assert.equal(
          fixture
            .prepare("SELECT COUNT(*) AS count FROM trusted_lan_paired_browsers")
            .get().count,
          0,
        );
        assert.equal(
          fixture
            .prepare(
              "SELECT COUNT(*) AS count FROM settings WHERE key = 'library_sync_client_device_token'",
            )
            .get().count,
          0,
        );
        const config = JSON.parse(
          fixture
            .prepare(
              "SELECT value FROM settings WHERE key LIKE 'bambu_live_integration:%'",
            )
            .get().value,
        );
        assert.equal(config.enabled, false);
        assert.equal(config.access_code_configured, false);
        assert.deepEqual(config, {
          access_code_configured: false,
          enabled: false,
          last_error: null,
          observed_state: null,
        });
        assert.equal(
          fixture
            .prepare("SELECT value FROM settings WHERE key = ?")
            .get(RELEASE_UPGRADE_FIXTURE_MARKER_KEY).value,
          RELEASE_UPGRADE_FIXTURE_MARKER_VALUE,
        );
        assert.equal(
          fixture
            .prepare(
              "SELECT COUNT(*) AS count FROM settings WHERE key LIKE 'library_sync_cached_%'",
            )
            .get().count,
          0,
        );
        assert.equal(
          fixture
            .prepare(
              "SELECT name, ip_address, access_token FROM printers WHERE id = ?",
            )
            .get("printer-1").name,
          "Release QA printer",
        );
        assert.deepEqual(
          fixture
            .prepare(
              "SELECT ip_address, access_token FROM printers WHERE id = ?",
            )
            .get("printer-1"),
          { access_token: null, ip_address: null },
        );
        assert.equal(
          fixture
            .prepare("SELECT payload_json FROM printer_live_events WHERE id = ?")
            .get("live-1").payload_json,
          "{}",
        );
        assert.equal(
          fixture
            .prepare(
              "SELECT rfid_override_tray_uuid FROM ams_slots WHERE id = ?",
            )
            .get("slot-1").rfid_override_tray_uuid,
          null,
        );
        assert.deepEqual(
          fixture
            .prepare(
              `SELECT
                 (SELECT name FROM inventory_locations WHERE id = 'location-1') AS location_name,
                 (SELECT job_name FROM print_jobs WHERE id = 'job-1') AS print_name,
                 (SELECT job_name FROM printer_live_usage_sessions WHERE id = 'session-1') AS live_name,
                 (SELECT plate_evidence_json FROM printer_live_usage_sessions WHERE id = 'session-1') AS plate_evidence,
                 (SELECT name FROM scales WHERE id = 'scale-1') AS scale_name`,
            )
            .get(),
          {
            live_name: "Release QA print",
            plate_evidence: null,
            location_name: "Release QA location",
            print_name: "Release QA print",
            scale_name: "Release QA scale",
          },
        );
        assert.equal(
          fixture.prepare("SELECT COUNT(*) AS count FROM sync_queue").get().count,
          0,
        );
        assert.equal(
          fixture
            .prepare("SELECT value FROM settings WHERE key = 'theme_mode'")
            .get().value,
          "dark",
        );
        assert.equal(
          fixture
            .prepare(
              "SELECT vendor FROM filament_master_list WHERE id = 'master-manual'",
            )
            .get().vendor,
          "Local vendor",
        );
      } finally {
        fixture.close();
      }

      assert.equal(readFileSync(outputPath).includes(Buffer.from(secret)), false);
      assert.deepEqual(
        result.protectedValues,
        (() => {
          const fixture = new Database(outputPath, {
            fileMustExist: true,
            readonly: true,
          });
          try {
            return snapshotReleaseUpgradeProtectedValues(fixture);
          } finally {
            fixture.close();
          }
        })(),
      );
      const source = new Database(sourcePath, {
        fileMustExist: true,
        readonly: true,
      });
      try {
        assert.equal(
          source
            .prepare("SELECT value FROM settings WHERE key = ?")
            .get("library_sync_client_device_token").value,
          secret,
        );
      } finally {
        source.close();
      }
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

test(
  "release upgrade fixture protects safe settings and user catalog data only",
  { skip: process.platform === "win32" },
  async () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), "filament-manager-protected-values-test-"),
    );
    const sourcePath = path.join(directory, "source.db");
    const outputPath = path.join(directory, "fixture.db");
    createLegacyDatabase(sourcePath);
    try {
      const result = await prepareReleaseUpgradeFixture({
        outputPath,
        sourcePath,
      });
      const before = result.protectedValues;

      let database = new Database(outputPath);
      database
        .prepare(
          "UPDATE filament_master_list SET vendor = ?, catalog_seed_version = ?, updated_at = ? WHERE id = ?",
        )
        .run("Updated seed vendor", "seed-v2", "2026-07-29T00:00:00Z", "master-1");
      database
        .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
        .run("new_release_setting", "allowed");
      database.close();

      database = new Database(outputPath, { readonly: true });
      let after;
      try {
        after = snapshotReleaseUpgradeProtectedValues(database);
      } finally {
        database.close();
      }
      assert.doesNotThrow(() =>
        assertReleaseUpgradeProtectedValuesPreserved(before, after),
      );

      database = new Database(outputPath);
      database
        .prepare("UPDATE settings SET value = ? WHERE key = ?")
        .run("light", "theme_mode");
      database.close();
      database = new Database(outputPath, { readonly: true });
      try {
        after = snapshotReleaseUpgradeProtectedValues(database);
      } finally {
        database.close();
      }
      assert.throws(
        () => assertReleaseUpgradeProtectedValuesPreserved(before, after),
        /changed the protected setting theme_mode/,
      );

      database = new Database(outputPath);
      database
        .prepare("UPDATE settings SET value = ? WHERE key = ?")
        .run("dark", "theme_mode");
      database
        .prepare(
          "UPDATE filament_master_list SET vendor = ? WHERE id = 'master-manual'",
        )
        .run("Overwritten vendor");
      database.close();
      database = new Database(outputPath, { readonly: true });
      try {
        after = snapshotReleaseUpgradeProtectedValues(database);
      } finally {
        database.close();
      }
      assert.throws(
        () => assertReleaseUpgradeProtectedValuesPreserved(before, after),
        /changed protected catalog row master-manual/,
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

test(
  "release upgrade fixture never publishes a raw copy when sanitization fails",
  { skip: process.platform === "win32" },
  async () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), "filament-manager-release-upgrade-failure-"),
    );
    const sourcePath = path.join(directory, "source.db");
    const outputPath = path.join(directory, "fixture.db");
    const source = new Database(sourcePath);
    source.exec(
      "PRAGMA user_version = 0; CREATE TABLE settings (unexpected TEXT);",
    );
    source.close();
    try {
      await assert.rejects(
        () =>
          prepareReleaseUpgradeFixture({
            outputPath,
            sourcePath,
          }),
        /no such column: key/,
      );
      assert.equal(existsSync(outputPath), false);
      assert.deepEqual(
        readdirSync(directory).filter((name) =>
          name.startsWith(".release-upgrade-fixture-"),
        ),
        [],
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

test("current-schema fixtures sanitize copied batch requests and preserve exact receipts without changing the source", { skip: process.platform === "win32" }, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "release-batch-fixture-"));
  const sourcePath = path.join(directory, "source.db");
  const outputPath = path.join(directory, "sanitized.db");
  try {
    createLegacyDatabase(sourcePath);
    const source = new Database(sourcePath);
    source.exec(catalogJobMigration);
    source.exec(batchMigration);
    source.pragma("user_version = 7");
    source.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run("library_sync_library_id", " private-active-library ");
    const insert = source.prepare("INSERT INTO catalog_spool_batches (batch_id, library_id, request_json, receipt_json, created_at) VALUES (?, ?, ?, ?, ?)");
    const originalReceipts = [];
    for (const [batchId, libraryId, ownership] of [
      ["batch-owned", "private-active-library", "OWNED"],
      ["batch-borrowed", "private-other-library", "BORROWED_IN"],
    ]) {
      const receipt = JSON.stringify({ batch_id: batchId, spool_ids: ["spool-1", "spool-removed"] });
      originalReceipts.push({ batch_id: batchId, receipt_json: receipt, created_at: "2026-09-06T00:00:00Z" });
      insert.run(batchId, libraryId, JSON.stringify({
        batch_id: batchId, master_ids: ["master-1", "master-1"], initial_weight_g: 850,
        ownership_type: ownership, owner_name: ownership === "BORROWED_IN" ? "Private owner" : null,
        owner_contact: "private@example.test", ownership_note: "Private note", location: "Private room",
      }), receipt, "2026-09-06T00:00:00Z");
    }
    source.close();
    const sourceBytes = readFileSync(sourcePath);
    const result = await prepareReleaseUpgradeFixture({ sourcePath, outputPath });
    assert.deepEqual(readFileSync(sourcePath), sourceBytes);
    assert.equal(result.fixture.schemaVersion, 7);
    assert.equal(result.fixture.catalogBatchJournal.receiptCount, 2);
    assert.equal(result.sanitization.sanitizedBatchReceipts, 2);
    const fixture = new Database(outputPath, { readonly: true, fileMustExist: true });
    try {
      assertReleaseUpgradeFixtureSanitized(fixture);
      assert.deepEqual(fixture.prepare("SELECT batch_id, receipt_json, created_at FROM catalog_spool_batches ORDER BY batch_id").all(), originalReceipts.sort((left, right) => left.batch_id.localeCompare(right.batch_id)));
      const entries = fixture.prepare("SELECT * FROM catalog_spool_batches ORDER BY batch_id").all();
      for (const row of entries) {
        const request = JSON.parse(row.request_json);
        assert.deepEqual(request.master_ids, ["master-1", "master-1"]);
        assert.equal(request.initial_weight_g, 850);
        assert.equal(request.owner_name, request.ownership_type === "BORROWED_IN" ? "Release QA borrower" : null);
        assert.equal(request.owner_contact, null);
        assert.equal(request.ownership_note, null);
        assert.equal(request.location, "Release QA location");
        if (row.batch_id === "batch-owned") assert.equal(row.library_id, "release-candidate-qa-library");
        else assert.match(row.library_id, /^release-candidate-qa-library-[a-f0-9]{16}$/);
      }
    } finally {
      fixture.close();
    }
    const sanitized = snapshotReleaseUpgradeDatabase(outputPath);
    assert.doesNotThrow(() => assertPreservedReleaseUpgradeData(sanitized, snapshotReleaseUpgradeDatabase(outputPath)));
    const tampered = new Database(outputPath);
    tampered.exec("UPDATE catalog_spool_batches SET receipt_json = '{}'");
    tampered.close();
    assert.throws(() => assertPreservedReleaseUpgradeData(sanitized, snapshotReleaseUpgradeDatabase(outputPath)), /changed preserved values in catalog_spool_batches/);
    assert.deepEqual(readFileSync(sourcePath), sourceBytes);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("fixture preparation rejects unrecognized batch payload fields and mismatched historical schema without publishing or changing source", { skip: process.platform === "win32" }, async () => {
  for (const variant of ["private-request-field", "private-receipt-field", "missing-table", "premature-table"]) {
    const directory = mkdtempSync(path.join(tmpdir(), "release-batch-invalid-"));
    const sourcePath = path.join(directory, "source.db");
    const outputPath = path.join(directory, "sanitized.db");
    try {
      createLegacyDatabase(sourcePath);
      const source = new Database(sourcePath);
      if (variant !== "premature-table") source.exec(catalogJobMigration);
      source.pragma(`user_version = ${variant === "premature-table" ? 5 : 7}`);
      if (variant !== "missing-table") {
        source.exec(batchMigration);
        const request = {
          batch_id: "batch-a", master_ids: ["master-1"], initial_weight_g: 850,
          ownership_type: "OWNED", owner_name: null, owner_contact: null, ownership_note: null, location: null,
        };
        const receipt = { batch_id: "batch-a", spool_ids: ["spool-1"] };
        if (variant === "private-request-field") request.secret = "must-not-publish";
        if (variant === "private-receipt-field") receipt.secret = "must-not-publish";
        source.prepare("INSERT INTO catalog_spool_batches (batch_id, library_id, request_json, receipt_json) VALUES (?, ?, ?, ?)").run("batch-a", "private", JSON.stringify(request), JSON.stringify(receipt));
      }
      source.close();
      const original = readFileSync(sourcePath);
      await assert.rejects(prepareReleaseUpgradeFixture({ sourcePath, outputPath }), /exact known contract|requires the catalog_spool_batches table|historical schema below 7/);
      assert.equal(existsSync(outputPath), false);
      assert.deepEqual(readFileSync(sourcePath), original);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }
});

test("current-schema fixtures remove catalog job identities and diagnostics while preserving terminal outcomes", { skip: process.platform === "win32" }, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "release-catalog-job-fixture-"));
  const sourcePath = path.join(directory, "source.db");
  const outputPath = path.join(directory, "sanitized.db");
  const privateValues = [
    "private-catalog-library", "private-catalog-credential-profile",
    "private-catalog-process-owner", "private-catalog-error",
    "https://private-catalog-store.test/token", "private-catalog-collection",
    "private-catalog-discovery", "private-catalog-output",
  ];
  try {
    createLegacyDatabase(sourcePath);
    const source = new Database(sourcePath);
    source.exec(catalogJobMigration);
    source.exec(batchMigration);
    source.pragma("user_version = 7");
    const insert = source.prepare(`
      INSERT INTO catalog_refresh_jobs
        (job_id, authority_key, owner_id, vendor, material, status,
         started_at, finished_at, result_json, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const startedAt = "2026-09-08T12:00:00Z";
    const finishedAt = "2026-09-08T12:01:00Z";
    const originalResult = {
      imported: 12, detected_store: privateValues[4], detected_collection: privateValues[5],
      discovered_materials: [privateValues[6]], reactivated_count: 2, discontinued_count: 0,
      reused_cached_products: 8, detail_fetches: null, output: privateValues[7],
    };
    for (const status of ["SUCCEEDED", "FAILED", "INTERRUPTED", "RUNNING"]) {
      insert.run(
        `job-${status.toLowerCase()}`, JSON.stringify([privateValues[0], 27, privateValues[1]]),
        privateValues[2], status === "SUCCEEDED" ? "Bambu" : "eSUN", "PETG", status,
        startedAt, status === "RUNNING" ? null : finishedAt,
        status === "SUCCEEDED" ? JSON.stringify(originalResult) : null,
        ["FAILED", "INTERRUPTED"].includes(status) ? privateValues[3] : null,
      );
    }
    const terminalRows = source.prepare(`
      SELECT job_id, vendor, material, status, started_at, finished_at
      FROM catalog_refresh_jobs WHERE status != 'RUNNING' ORDER BY job_id
    `).all();
    source.close();
    const sourceBytes = readFileSync(sourcePath);
    const result = await prepareReleaseUpgradeFixture({ sourcePath, outputPath });
    assert.deepEqual(readFileSync(sourcePath), sourceBytes);
    for (const value of privateValues) {
      assert.equal(readFileSync(outputPath).includes(Buffer.from(value)), false, `Copied private catalog value: ${value}`);
    }
    assert.equal(result.sanitization.sanitizedCatalogJobs, 4);
    assert.equal(result.sanitization.interruptedCatalogJobs, 1);
    assert.equal(result.fixture.counts.catalog_refresh_jobs, 4);
    const fixture = new Database(outputPath, { readonly: true, fileMustExist: true });
    try {
      assertReleaseUpgradeFixtureSanitized(fixture);
      assert.deepEqual(fixture.prepare(`
        SELECT job_id, vendor, material, status, started_at, finished_at
        FROM catalog_refresh_jobs WHERE job_id != 'job-running' ORDER BY job_id
      `).all(), terminalRows);
      const jobs = fixture.prepare("SELECT * FROM catalog_refresh_jobs ORDER BY job_id").all();
      for (const job of jobs) {
        assert.equal(job.authority_key, '["release-qa-catalog-library",0,"release-qa-credential-profile"]');
        assert.equal(job.owner_id, "release-qa-catalog-owner");
        assert.equal(job.error, job.status === "SUCCEEDED" ? null : "catalogJob.interrupted");
      }
      const completed = jobs.find((job) => job.job_id === "job-succeeded");
      assert.deepEqual(JSON.parse(completed.result_json), {
        imported: 12, detected_store: null, detected_collection: null,
        discovered_materials: null, reactivated_count: 2, discontinued_count: 0,
        reused_cached_products: 8, detail_fetches: null, output: "Release QA catalog result",
      });
      const interrupted = jobs.find((job) => job.job_id === "job-running");
      assert.equal(interrupted.status, "INTERRUPTED");
      assert.equal(interrupted.finished_at, startedAt);
      assert.equal(interrupted.started_at, startedAt);
      assert.equal(interrupted.result_json, null);
    } finally {
      fixture.close();
    }
    const before = snapshotReleaseUpgradeDatabase(outputPath);
    const reopened = new Database(outputPath);
    try {
      // The runtime's foreign-owner recovery must have no copied worker left to retire.
      const recovered = reopened.prepare(`
        UPDATE catalog_refresh_jobs SET status = 'INTERRUPTED',
          finished_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), error = 'runtime interruption'
        WHERE status = 'RUNNING' AND owner_id != ?
      `).run("new-native-process");
      assert.equal(recovered.changes, 0);
    } finally {
      reopened.close();
    }
    assertPreservedReleaseUpgradeData(before, snapshotReleaseUpgradeDatabase(outputPath));
    const tampered = new Database(outputPath);
    tampered.prepare("UPDATE catalog_refresh_jobs SET material = 'PLA' WHERE job_id = 'job-succeeded'").run();
    tampered.close();
    assert.throws(
      () => assertPreservedReleaseUpgradeData(before, snapshotReleaseUpgradeDatabase(outputPath)),
      /changed preserved values in catalog_refresh_jobs/,
    );
    assert.deepEqual(readFileSync(sourcePath), sourceBytes);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("invalid catalog jobs never publish a fixture or modify the source database", { skip: process.platform === "win32" }, async () => {
  for (const variant of ["unknown-result-field", "invalid-count", "unknown-column", "missing-table", "premature-table"]) {
    const directory = mkdtempSync(path.join(tmpdir(), "release-catalog-job-invalid-"));
    const sourcePath = path.join(directory, "source.db");
    const outputPath = path.join(directory, "sanitized.db");
    try {
      createLegacyDatabase(sourcePath);
      const source = new Database(sourcePath);
      source.pragma(`user_version = ${variant === "premature-table" ? 5 : 6}`);
      if (variant !== "missing-table") {
        source.exec(catalogJobMigration);
        const result = {
          imported: 1, detected_store: null, detected_collection: null,
          discovered_materials: null, reactivated_count: 0, discontinued_count: 0,
          reused_cached_products: null, detail_fetches: null, output: "private-job-diagnostic",
        };
        if (variant === "unknown-result-field") result.token = "private-job-diagnostic";
        if (variant === "invalid-count") result.imported = "private-job-diagnostic";
        if (variant === "unknown-column") source.exec("ALTER TABLE catalog_refresh_jobs ADD COLUMN private_metadata TEXT");
        source.prepare(`
          INSERT INTO catalog_refresh_jobs
            (job_id, authority_key, owner_id, vendor, material, status,
             started_at, finished_at, result_json, error)
          VALUES ('job-a', 'private-job-diagnostic', 'private-job-diagnostic', 'Bambu', 'PLA',
            'SUCCEEDED', '2026-09-08T12:00:00Z', '2026-09-08T12:01:00Z', ?, NULL)
        `).run(JSON.stringify(result));
      }
      source.close();
      const original = readFileSync(sourcePath);
      await assert.rejects(
        () => prepareReleaseUpgradeFixture({ sourcePath, outputPath }),
        (error) => /catalog jobs/.test(error.message) && !error.message.includes("private-job-diagnostic"),
        variant,
      );
      assert.equal(existsSync(outputPath), false, variant);
      assert.deepEqual(readFileSync(sourcePath), original, variant);
      assert.deepEqual(readdirSync(directory).filter((name) => name.startsWith(".release-upgrade-fixture-")), [], variant);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }
});

test("release upgrade fixtures remove wishlist receipts, AMS feeder evidence and correctable local assignments", {
  skip: process.platform === "win32",
}, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "release-wishlist-receipt-fixture-"));
  const sourcePath = path.join(directory, "source.db");
  const outputPath = path.join(directory, "sanitized.db");
  const supplierReference = "private-wishlist-receipt-reference";
  const trayUuid = "private-refill-rfid";
  try {
    await prepareCompatibilityReleaseUpgradeFixture({ outputPath: sourcePath });
    const source = new Database(sourcePath);
    try {
      for (const file of [
        "009_wishlist_receipt_requests.sql",
        "010_printer_trust_versions.sql",
        "011_bambu_live_slot_feeders.sql",
        "012_bambu_plate_usage.sql",
        "013_estimated_slot_assignments.sql",
        "014_spool_plate_rounding_remainder.sql",
        "015_project_plate_archive.sql",
        "016_project_library.sql",
      ]) {
        source.exec(readFileSync(new URL(`../src/database/migrations/${file}`, import.meta.url), "utf8"));
      }
      source.pragma("user_version = 15");
      source.prepare("UPDATE filament_spools SET plate_rounding_remainder_mg = ? WHERE id = ?").run(-217, "compat-spool-1");
      source.exec(`
        INSERT INTO printers (id, model, name) VALUES ('printer-1', 'P1S', 'Test printer');
        INSERT INTO ams_units (id, printer_id) VALUES ('ams-1', 'printer-1');
        INSERT INTO ams_slots (id, ams_id, slot_index, spool_id)
        VALUES ('slot-1', 'ams-1', 2, 'compat-spool-1');
        INSERT INTO project_library(id,revision,model) VALUES('private-model-project',1,'{}');
        INSERT INTO project_capture_settings VALUES(1,1);
        INSERT INTO project_plate_archive(printer_id,digest,plate,metadata,picture)
          VALUES ('printer-1',hex(zeroblob(32)),1,'{"name":"private-model-name"}',CAST('private-model-picture' AS BLOB));
        INSERT INTO bambu_estimated_slot_assignments (slot_id, spool_id) VALUES ('slot-1', 'compat-spool-1');
      `);
      source.prepare(`INSERT INTO bambu_live_slot_feeders
        (slot_id, spool_id, job_key, last_fed_at, tray_uuid, held_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run("slot-1", "compat-spool-1", "private-job", "2026-11-30T12:00:00Z", trayUuid, "2026-11-30T12:01:00Z");
      source.prepare(
        "INSERT INTO wishlist_receipt_requests (request_id, library_id, request_json, receipt_json) VALUES (?, ?, ?, ?)",
      ).run(
        "private-receipt-request",
        "private-library",
        JSON.stringify({ purchase_metadata: { supplier_reference: supplierReference } }),
        JSON.stringify({ spool_ids: ["private-receipt-roll"] }),
      );
    } finally {
      source.close();
    }

    const original = readFileSync(sourcePath);
    await prepareReleaseUpgradeFixture({ sourcePath, outputPath });
    const fixture = new Database(outputPath, { readonly: true });
    try {
      assert.equal(fixture.pragma("user_version", { simple: true }), 15);
      assert.equal(fixture.prepare("SELECT plate_rounding_remainder_mg FROM filament_spools WHERE id = ?").get("compat-spool-1").plate_rounding_remainder_mg, -217);
      assert.equal(fixture.prepare("SELECT count(*) AS count FROM wishlist_receipt_requests").get().count, 0);
      assert.equal(fixture.prepare("SELECT count(*) AS count FROM bambu_live_slot_feeders").get().count, 0);
      assert.equal(fixture.prepare("SELECT count(*) AS count FROM project_library").get().count, 0);
      assert.equal(fixture.prepare("SELECT count(*) AS count FROM project_capture_settings").get().count, 0);
      assert.equal(fixture.prepare("SELECT count(*) AS count FROM project_plate_archive").get().count, 0);
      assert.equal(fixture.prepare("SELECT count(*) AS count FROM bambu_estimated_slot_assignments").get().count, 0);
      assert.equal(fixture.prepare("SELECT spool_id FROM ams_slots WHERE id = 'slot-1'").get().spool_id, "compat-spool-1");
    } finally {
      fixture.close();
    }
    assert.ok(!readFileSync(outputPath).includes(supplierReference));
    assert.ok(!readFileSync(outputPath).includes(trayUuid));
    assert.ok(!readFileSync(outputPath).includes("private-model-"));
    assert.deepEqual(readFileSync(sourcePath), original);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});
