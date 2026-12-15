import {
  createManualSpool,
  listSpools,
  updateSpoolWeight,
} from "./tauri_inventory_client";
import {
  lendSpool,
  listSpoolLoans,
  returnSpoolLoan,
} from "./tauri_loan_client";
import {
  exportValidatedBackup,
  importFullBackupJson,
} from "./tauri_maintenance_client";
import {
  operatePrinterSlot,
  createPrinter,
  listPrinterOverview,
} from "./tauri_printer_client";
import {
  completePackagedDesktopE2e,
  type PackagedDesktopE2eCompletion,
  type PackagedDesktopE2eConfiguration,
  type PackagedDesktopBatchEvidence,
  type PackagedDesktopRestoreEvidence,
} from "./tauri_packaged_desktop_e2e_client";
import { createCatalogSpoolBatch } from "./tauri_catalog_spool_batch_client";
import { getLibrarySyncSettings } from "./tauri_library_sync_client";
import {
  createPackagedDesktopBatch,
  packagedDesktopLocalTarget,
  replayPackagedDesktopBatch,
  validatePackagedDesktopBatchBackup,
  type PackagedDesktopBatchDependencies,
} from "./packaged_desktop_batch_evidence";

export type {
  PackagedDesktopE2eCompletion,
  PackagedDesktopE2eConfiguration,
} from "./tauri_packaged_desktop_e2e_client";

type ScenarioDependencies = PackagedDesktopBatchDependencies & {
  createManualSpool: typeof createManualSpool;
  listSpools: typeof listSpools;
  updateSpoolWeight: typeof updateSpoolWeight;
  lendSpool: typeof lendSpool;
  listSpoolLoans: typeof listSpoolLoans;
  returnSpoolLoan: typeof returnSpoolLoan;
  createPrinter: typeof createPrinter;
  operatePrinterSlot: typeof operatePrinterSlot;
  listPrinterOverview: typeof listPrinterOverview;
  exportValidatedBackup: typeof exportValidatedBackup;
  importFullBackupJson: typeof importFullBackupJson;
  sha256: (content: string) => Promise<string>;
  complete: (input: PackagedDesktopE2eCompletion) => Promise<void>;
};

type BackupRoot = {
  format?: unknown;
  tables?: unknown;
};

type BackupRow = Record<string, unknown>;

export class PackagedDesktopE2eScenarioError extends Error {
  readonly step: string;

  constructor(step: string, message: string) {
    super(message);
    this.name = "PackagedDesktopE2eScenarioError";
    this.step = step;
  }
}

async function sha256(content: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(content),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const defaultDependencies: ScenarioDependencies = {
  createCatalogSpoolBatch,
  getLibrarySyncSettings,
  createManualSpool,
  listSpools,
  updateSpoolWeight,
  lendSpool,
  listSpoolLoans,
  returnSpoolLoan,
  createPrinter,
  operatePrinterSlot,
  listPrinterOverview,
  exportValidatedBackup,
  importFullBackupJson,
  sha256,
  complete: completePackagedDesktopE2e,
};

function scenarioFailure(step: string, message: string): never {
  throw new PackagedDesktopE2eScenarioError(step, message);
}

function expectExactNumber(
  step: string,
  label: string,
  actual: number | null | undefined,
  expected: number,
) {
  if (actual !== expected) {
    scenarioFailure(step, `${label} expected ${expected}, found ${String(actual)}`);
  }
}

async function readAndValidatePersistedState(
  config: PackagedDesktopE2eConfiguration,
  dependencies: ScenarioDependencies,
  step: string,
) {
  const [spools, loans, printers] = await Promise.all([
    dependencies.listSpools(500, 0),
    dependencies.listSpoolLoans(500, true, "OUTBOUND"),
    dependencies.listPrinterOverview(),
  ]);
  const spool = spools.find(({ spool: candidate }) => candidate.id === config.spool_id)
    ?.spool;
  if (!spool) {
    scenarioFailure(step, "The QA spool is missing");
  }
  if (spool.status !== "ASSIGNED") {
    scenarioFailure(step, "The QA spool is not in the printer");
  }
  expectExactNumber(
    step,
    "QA spool current weight",
    spool.current_weight_g,
    config.returned_weight_g,
  );
  expectExactNumber(
    step,
    "QA spool remaining weight",
    spool.remaining_g,
    config.returned_weight_g,
  );

  const matchingLoans = loans.filter(
    ({ loan }) => loan.spool_id === config.spool_id,
  );
  if (matchingLoans.length !== 1) {
    scenarioFailure(
      step,
      `Expected one QA loan, found ${matchingLoans.length}`,
    );
  }
  const loan = matchingLoans[0]?.loan;
  if (!loan || loan.loan_status !== "RETURNED" || !loan.returned_at) {
    scenarioFailure(step, "The QA loan is not returned");
  }
  expectExactNumber(step, "QA loan checkout weight", loan.grams_out, config.updated_weight_g);
  expectExactNumber(
    step,
    "QA loan returned weight",
    loan.returned_grams,
    config.returned_weight_g,
  );

  const matchingPrinters = printers.filter(
    ({ printer }) => printer.id === config.printer_id,
  );
  if (matchingPrinters.length !== 1) {
    scenarioFailure(
      step,
      `Expected one QA printer, found ${matchingPrinters.length}`,
    );
  }
  const slot = matchingPrinters[0]?.slots.find(
    (candidate) => candidate.slot_id === config.slot_id,
  );
  if (slot?.spool_id !== config.spool_id) {
    scenarioFailure(step, "The QA spool is not assigned to the expected printer slot");
  }
  expectExactNumber(step, "QA printer used grams", matchingPrinters[0]?.usage.total_used_g, 0);
  expectExactNumber(step, "QA printer total jobs", matchingPrinters[0]?.usage.total_jobs, 0);

  return { loan };
}

function parseBackupRows(content: string, step: string) {
  let root: BackupRoot;
  try {
    root = JSON.parse(content) as BackupRoot;
  } catch {
    return scenarioFailure(step, "The exported full backup is not valid JSON");
  }
  if (root.format !== "filament-manager-backup-v1" && root.format !== "filament-manager-backup-v2") {
    return scenarioFailure(step, "The exported full backup format is invalid");
  }
  if (!root.tables || typeof root.tables !== "object" || Array.isArray(root.tables)) {
    return scenarioFailure(step, "The exported full backup has no tables object");
  }
  for (const table of ["catalog_spool_batches", "catalog_refresh_jobs"]) {
    if (Object.hasOwn(root.tables, table)) {
      scenarioFailure(step, `The portable backup must exclude installation-local table ${table}`);
    }
  }
  for (const [table, rows] of Object.entries(root.tables)) {
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
      scenarioFailure(step, `The exported full backup has invalid rows in table ${table}`);
    }
  }
  return root.tables as Record<string, BackupRow[]>;
}

// Export metadata, table order and SQL row order can change between exports.
// Every portable table name, row and field remains part of this fingerprint.
function canonicalBackupTables(tables: Record<string, BackupRow[]>) {
  function canonicalValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalValue);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, entry]) => [key, canonicalValue(entry)]));
    }
    return value;
  }
  return JSON.stringify(Object.fromEntries(Object.keys(tables).sort().map(table => [
    table, tables[table]!.map(row => JSON.stringify(canonicalValue(row))).sort().map(row => JSON.parse(row)),
  ])));
}

function findSingleBackupRow(
  tables: Record<string, BackupRow[]>,
  table: string,
  field: string,
  value: string,
  step: string,
) {
  const rows = tables[table];
  if (!Array.isArray(rows)) {
    return scenarioFailure(step, `The full backup is missing table ${table}`);
  }
  const matches = rows.filter((row) => row?.[field] === value);
  if (matches.length !== 1) {
    return scenarioFailure(
      step,
      `Expected one ${table} backup row for ${value}, found ${matches.length}`,
    );
  }
  return matches[0] as BackupRow;
}

function validateBackupScenarioRows(
  content: string,
  config: PackagedDesktopE2eConfiguration,
  loanId: string,
  step: string,
) {
  const tables = parseBackupRows(content, step);
  const spool = findSingleBackupRow(
    tables,
    "filament_spools",
    "id",
    config.spool_id,
    step,
  );
  expectExactNumber(
    step,
    "Backup spool current weight",
    spool.current_weight_g as number | null | undefined,
    config.returned_weight_g,
  );
  expectExactNumber(
    step,
    "Backup spool remaining weight",
    spool.remaining_g as number | null | undefined,
    config.returned_weight_g,
  );

  const loan = findSingleBackupRow(
    tables,
    "spool_loans",
    "id",
    loanId,
    step,
  );
  if (
    loan.spool_id !== config.spool_id ||
    loan.loan_status !== "RETURNED" ||
    typeof loan.returned_at !== "string"
  ) {
    scenarioFailure(step, "The full backup does not preserve the returned QA loan");
  }
  expectExactNumber(
    step,
    "Backup loan returned weight",
    loan.returned_grams as number | null | undefined,
    config.returned_weight_g,
  );

  const printer = findSingleBackupRow(
    tables,
    "printers",
    "id",
    config.printer_id,
    step,
  );
  if (printer.id !== config.printer_id) {
    scenarioFailure(step, "The full backup does not preserve the QA printer");
  }
  const slot = findSingleBackupRow(
    tables,
    "ams_slots",
    "id",
    config.slot_id,
    step,
  );
  if (slot.spool_id !== config.spool_id) {
    scenarioFailure(step, "The full backup does not preserve the QA slot assignment");
  }
}

async function runMutationPhase(
  config: PackagedDesktopE2eConfiguration,
  dependencies: ScenarioDependencies,
) {
  let step = "create-spool";
  try {
    await dependencies.createManualSpool({
      id: config.spool_id,
      material: "PLA",
      filament_name: "Packaged desktop E2E",
      color_name: "QA blue",
      hex_color: "#1A73E8",
      product_url: null,
      vendor: "Filament Manager QA",
      default_weight_g: config.initial_weight_g,
      qr_code: null,
      status: "IN_STOCK",
      ownership_type: "OWNED",
      owner_name: null,
      owner_contact: null,
      ownership_note: "Isolated packaged desktop E2E fixture",
      initial_weight_g: config.initial_weight_g,
      location: "Private packaged desktop QA",
    });
    const created = (await dependencies.listSpools(500, 0)).find(
      ({ spool }) => spool.id === config.spool_id,
    )?.spool;
    if (!created) {
      scenarioFailure(step, "The QA spool was not created");
    }
    expectExactNumber(
      step,
      "Created QA spool weight",
      created.remaining_g,
      config.initial_weight_g,
    );

    step = "update-weight";
    await dependencies.updateSpoolWeight(config.spool_id, config.updated_weight_g);
    const updated = (await dependencies.listSpools(500, 0)).find(
      ({ spool }) => spool.id === config.spool_id,
    )?.spool;
    expectExactNumber(
      step,
      "Updated QA spool weight",
      updated?.remaining_g,
      config.updated_weight_g,
    );

    step = "lend-spool";
    const createdLoan = await dependencies.lendSpool({
      spool_id: config.spool_id,
      borrower_name: "Packaged desktop E2E borrower",
      grams_out: config.updated_weight_g,
      note: "Mutating packaged desktop release gate",
    });
    if (!createdLoan.id || createdLoan.spool_id !== config.spool_id) {
      scenarioFailure(step, "The QA loan was not created for the expected spool");
    }

    step = "return-spool";
    const returnedLoan = await dependencies.returnSpoolLoan({
      loan_id: createdLoan.id,
      returned_grams: config.returned_weight_g,
      note: "Returned by packaged desktop release gate",
    });
    if (
      returnedLoan.id !== createdLoan.id ||
      returnedLoan.loan_status !== "RETURNED"
    ) {
      scenarioFailure(step, "The QA loan was not returned");
    }

    step = "create-printer";
    await dependencies.createPrinter({
      id: config.printer_id,
      model: "Generic QA printer",
      name: "Packaged desktop E2E printer",
      ams_units: 1,
      slots_per_ams: 1,
    });

    step = "assign-printer-slot";
    const { clientLibraryId, clientTargetGeneration } = await packagedDesktopLocalTarget(dependencies);
    const slot = {
      printer_id: config.printer_id,
      slot_id: config.slot_id,
      target_spool_id: config.spool_id,
      outgoing_measured_total_g: null,
    };
    const submit = (expected: string | null, measured: number | null) => dependencies.operatePrinterSlot({
      ...slot, expected_current_spool_id: expected, incoming_measured_total_g: measured,
    }, clientLibraryId, clientTargetGeneration);
    const checkWeight = async (expected: number) => {
      const spool = (await dependencies.listSpools(500, 0)).find(
        ({ spool }) => spool.id === config.spool_id,
      )?.spool;
      expectExactNumber(step, "Loaded QA spool current weight", spool?.current_weight_g, expected);
      expectExactNumber(step, "Loaded QA spool remaining weight", spool?.remaining_g, expected);
    };
    await submit(null, null);
    await checkWeight(config.returned_weight_g);

    step = "measure-printer-slot";
    const higherWeight = config.returned_weight_g + 100;
    await submit(config.spool_id, higherWeight);
    await checkWeight(higherWeight);
    await submit(config.spool_id, config.returned_weight_g);
    await checkWeight(config.returned_weight_g);
    step = "replay-printer-slot-measurement";
    await submit(config.spool_id, config.returned_weight_g);

    step = "validate-mutated-state";
    const { loan } = await readAndValidatePersistedState(config, dependencies, step);
    if (loan.id !== createdLoan.id) {
      scenarioFailure(step, "The returned QA loan identity changed");
    }
    step = "create-catalog-batch";
    const batchEvidence = await createPackagedDesktopBatch(config.run_id, created.master_id, dependencies);
    await dependencies.complete({
      phase: "mutate",
      run_id: config.run_id,
      spool_id: config.spool_id,
      printer_id: config.printer_id,
      slot_id: config.slot_id,
      loan_id: loan.id,
      final_weight_g: config.returned_weight_g,
      loan_status: "RETURNED",
      backup_sha256: null,
      backup_total_rows: null,
      batch_evidence: batchEvidence,
      restore_evidence: null,
    });
  } catch (error) {
    if (error instanceof PackagedDesktopE2eScenarioError) {
      throw error;
    }
    scenarioFailure(
      step,
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function exportAndValidateBackup(
  config: PackagedDesktopE2eConfiguration,
  dependencies: ScenarioDependencies,
  loanId: string,
  batchEvidence: PackagedDesktopBatchEvidence,
) {
  const backupStep = "export-and-validate-full-backup";
  const target = await packagedDesktopLocalTarget(dependencies);
  const { content, validation } = await dependencies.exportValidatedBackup({
    base_url: null, expected_library_id: target.clientLibraryId, target_generation: target.clientTargetGeneration,
  });
  if (
    (validation.format !== "filament-manager-backup-v1" && validation.format !== "filament-manager-backup-v2") ||
    validation.expected_tables !== validation.present_tables ||
    validation.missing_tables.length !== 0 ||
    validation.extra_tables.length !== 0 ||
    validation.total_rows <= 0
  ) {
    scenarioFailure(backupStep, "The exported full backup is incomplete");
  }
  validateBackupScenarioRows(content, config, loanId, backupStep);
  const tables = parseBackupRows(content, backupStep);
  try {
    validatePackagedDesktopBatchBackup(tables, batchEvidence);
  } catch (error) {
    scenarioFailure(backupStep, error instanceof Error ? error.message : String(error));
  }
  return { content, tables, totalRows: validation.total_rows, review: { library_id: target.clientLibraryId, target_generation: target.clientTargetGeneration } };
}

async function replayBatch(
  config: PackagedDesktopE2eConfiguration,
  dependencies: ScenarioDependencies,
) {
  return replayPackagedDesktopBatch(config.batch_evidence, config.run_id, dependencies)
    .catch(error => scenarioFailure("replay-catalog-batch", error instanceof Error ? error.message : String(error)));
}

async function runVerificationPhase(
  config: PackagedDesktopE2eConfiguration,
  dependencies: ScenarioDependencies,
) {
  const { loan } = await readAndValidatePersistedState(config, dependencies, "validate-state-after-restart");
  let batchEvidence = await replayBatch(config, dependencies);
  let backup = await exportAndValidateBackup(config, dependencies, loan.id, batchEvidence);
  let restoreEvidence: PackagedDesktopRestoreEvidence | null = config.restore_evidence;

  if (config.phase === "restore") {
    const originalTablesHash = await dependencies.sha256(canonicalBackupTables(backup.tables));
    const perturbStep = "perturb-spool-before-restore";
    await dependencies.updateSpoolWeight(config.spool_id, RESTORE_PERTURBED_WEIGHT_G);
    const perturbed = (await dependencies.listSpools(500, 0))
      .find(({ spool }) => spool.id === config.spool_id)?.spool;
    expectExactNumber(perturbStep, "Perturbed QA spool current weight", perturbed?.current_weight_g, RESTORE_PERTURBED_WEIGHT_G);
    expectExactNumber(perturbStep, "Perturbed QA spool remaining weight", perturbed?.remaining_g, RESTORE_PERTURBED_WEIGHT_G);

    await dependencies.importFullBackupJson(backup.content, backup.review);
    const restored = await readAndValidatePersistedState(config, dependencies, "validate-restored-state");
    if (restored.loan.id !== loan.id) {
      scenarioFailure("validate-restored-state", "The original QA loan identity changed during restore");
    }
    // Import replaces the local target generation; resolve it again for replay.
    batchEvidence = await replayBatch(config, dependencies);
    backup = await exportAndValidateBackup(config, dependencies, loan.id, batchEvidence);
    restoreEvidence = { backup_tables_sha256: originalTablesHash, perturbed_weight_g: RESTORE_PERTURBED_WEIGHT_G };
  }
  if (restoreEvidence && await dependencies.sha256(canonicalBackupTables(backup.tables)) !== restoreEvidence.backup_tables_sha256) {
    scenarioFailure("validate-restored-backup", "The restored portable backup tables differ from the original backup");
  }

  await dependencies.complete({
    phase: config.phase,
    run_id: config.run_id,
    spool_id: config.spool_id,
    printer_id: config.printer_id,
    slot_id: config.slot_id,
    loan_id: loan.id,
    final_weight_g: config.returned_weight_g,
    loan_status: "RETURNED",
    backup_sha256: await dependencies.sha256(backup.content),
    backup_total_rows: backup.totalRows,
    batch_evidence: batchEvidence,
    restore_evidence: restoreEvidence,
  });
}

const RESTORE_PERTURBED_WEIGHT_G = 123;

function validateRestoreEvidence(config: PackagedDesktopE2eConfiguration) {
  const evidence = config.restore_evidence;
  if (config.phase !== "verify-restored") {
    if (evidence !== null) scenarioFailure("configuration", "Unexpected backup restore evidence");
    return;
  }
  if (!evidence || Object.keys(evidence).length !== 2 ||
    typeof evidence.backup_tables_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(evidence.backup_tables_sha256) ||
    evidence.perturbed_weight_g !== RESTORE_PERTURBED_WEIGHT_G) {
    scenarioFailure("configuration", "The original backup restore evidence is missing or invalid");
  }
}

export async function runPackagedDesktopE2eScenario(
  config: PackagedDesktopE2eConfiguration,
  dependencies: ScenarioDependencies = defaultDependencies,
) {
  validateRestoreEvidence(config);
  if (config.phase === "mutate") {
    await runMutationPhase(config, dependencies);
    return;
  }
  if (["verify", "restore", "verify-restored"].includes(config.phase)) {
    await runVerificationPhase(config, dependencies);
    return;
  }
  scenarioFailure("configuration", "The packaged desktop E2E phase is invalid");
}
