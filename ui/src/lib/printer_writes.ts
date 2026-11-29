import {
  createLibrarySyncHostPrinter,
  createPrinter,
  deleteBambuLiveIntegration,
  deleteLibrarySyncHostBambuLiveIntegration,
  deleteLibrarySyncHostPrinter,
  deletePrinter,
  saveBambuLiveIntegration,
  saveLibrarySyncHostBambuLiveIntegration,
  type CreatePrinterInput,
  type SaveBambuLiveIntegrationInput,
} from "./tauri_client";
import { requireClientHostWriteTarget, resolveClientHostCacheTarget } from "./host_write_target";

export type PrinterWriteTarget = {
  clientReadOnly?: boolean;
  clientHostBaseUrl?: string | null;
  clientLibraryId?: string | null;
  clientTargetGeneration?: number | null;
};

type PrinterWriteDependencies = {
  createHostPrinter?: typeof createLibrarySyncHostPrinter;
  createLocalPrinter?: typeof createPrinter;
  deleteHostPrinter?: typeof deleteLibrarySyncHostPrinter;
  deleteLocalPrinter?: typeof deletePrinter;
  deleteHostBambuLiveIntegration?: typeof deleteLibrarySyncHostBambuLiveIntegration;
  deleteLocalBambuLiveIntegration?: typeof deleteBambuLiveIntegration;
  saveHostBambuLiveIntegration?: typeof saveLibrarySyncHostBambuLiveIntegration;
  saveLocalBambuLiveIntegration?: typeof saveBambuLiveIntegration;
};

export async function createManagedPrinter(
  input: CreatePrinterInput,
  target: PrinterWriteTarget = {},
  dependencies: PrinterWriteDependencies = {},
): Promise<void> {
  const createHostPrinter = dependencies.createHostPrinter ?? createLibrarySyncHostPrinter;
  const createLocalPrinter = dependencies.createLocalPrinter ?? createPrinter;

  if (target.clientReadOnly) {
    const hostTarget = requireClientHostWriteTarget(
      target,
      "Host connection details are missing for this printer action.",
    );
    await createHostPrinter(hostTarget.baseUrl, hostTarget.libraryId, input);
    return;
  }

  await createLocalPrinter(input);
}

export async function createManagedPrinterWithBambuLive(
  printer: CreatePrinterInput,
  bambuLive: SaveBambuLiveIntegrationInput | null,
  target: PrinterWriteTarget = {},
  dependencies: PrinterWriteDependencies = {},
): Promise<{ liveSetup: "complete" | "skipped" | "printer-unconfirmed" } | { liveSetup: "unconfirmed"; error: unknown }> {
  const { clientLibraryId, clientTargetGeneration } = target;
  if (!clientLibraryId || clientTargetGeneration == null) throw new Error("Missing printer onboarding target.");
  const review = { library_id: clientLibraryId, target_generation: clientTargetGeneration };
  if (target.clientReadOnly) {
    const host = resolveClientHostCacheTarget(target);
    if (!host) throw new Error("Host connection details are missing for this printer action.");
    const save = dependencies.createHostPrinter ?? createLibrarySyncHostPrinter;
    if (!await save(host.baseUrl, host.libraryId, printer, { onboarding_generation: host.targetGeneration })) {
      return { liveSetup: "printer-unconfirmed" };
    }
  } else {
    const create = dependencies.createLocalPrinter ?? createPrinter;
    await create(printer, review);
  }
  if (!bambuLive) {
    return { liveSetup: "skipped" };
  }
  try {
    if (target.clientReadOnly) {
      await saveManagedBambuLiveIntegration(bambuLive, target, dependencies);
    } else {
      const save = dependencies.saveLocalBambuLiveIntegration ?? saveBambuLiveIntegration;
      await save(bambuLive, review);
    }
    return { liveSetup: "complete" };
  } catch (error) {
    // The second write may have committed before its response was lost.
    return { liveSetup: "unconfirmed", error };
  }
}

export async function deleteManagedPrinter(
  printerId: string,
  target: PrinterWriteTarget = {},
  dependencies: PrinterWriteDependencies = {},
): Promise<void> {
  const deleteHostPrinter = dependencies.deleteHostPrinter ?? deleteLibrarySyncHostPrinter;
  const deleteLocalPrinter = dependencies.deleteLocalPrinter ?? deletePrinter;

  if (target.clientReadOnly) {
    const hostTarget = requireClientHostWriteTarget(
      target,
      "Host connection details are missing for this printer action.",
    );
    await deleteHostPrinter(hostTarget.baseUrl, hostTarget.libraryId, printerId);
    return;
  }

  await deleteLocalPrinter(printerId);
}

export async function saveManagedBambuLiveIntegration(
  input: SaveBambuLiveIntegrationInput,
  target: PrinterWriteTarget = {},
  dependencies: PrinterWriteDependencies = {},
): Promise<void> {
  const saveHostBambuLiveIntegration =
    dependencies.saveHostBambuLiveIntegration ?? saveLibrarySyncHostBambuLiveIntegration;
  const saveLocalBambuLiveIntegration = dependencies.saveLocalBambuLiveIntegration ?? saveBambuLiveIntegration;

  if (target.clientReadOnly) {
    const hostTarget = requireClientHostWriteTarget(
      target,
      "Host connection details are missing for this printer action.",
    );
    await saveHostBambuLiveIntegration(hostTarget.baseUrl, hostTarget.libraryId, input);
    return;
  }

  await saveLocalBambuLiveIntegration(input);
}

export async function deleteManagedBambuLiveIntegration(
  printerId: string,
  target: PrinterWriteTarget = {},
  dependencies: PrinterWriteDependencies = {},
): Promise<void> {
  const deleteHostBambuLiveIntegration =
    dependencies.deleteHostBambuLiveIntegration ?? deleteLibrarySyncHostBambuLiveIntegration;
  const deleteLocalBambuLiveIntegration = dependencies.deleteLocalBambuLiveIntegration ?? deleteBambuLiveIntegration;

  if (target.clientReadOnly) {
    const hostTarget = requireClientHostWriteTarget(
      target,
      "Host connection details are missing for this printer action.",
    );
    await deleteHostBambuLiveIntegration(hostTarget.baseUrl, hostTarget.libraryId, printerId);
    return;
  }

  await deleteLocalBambuLiveIntegration(printerId);
}
