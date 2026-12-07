import { useCallback, useLayoutEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { useSettingsMutationScope } from "../lib/use_settings_mutation_scope";
import { useI18n } from "../lib/i18n";
import { appErrorCode, toErrorMessage } from "../lib/error_text";
import {
  deleteLibrarySyncHostPrinter,
  deletePrinter,
  inspectBambuLiveTlsIdentity,
  type BambuAccessCodeAction,
  type BambuLiveIntegrationEntry,
  type BambuTlsTrustAction,
  type BambuTlsTrustState,
  type PrinterOverviewRow,
  type PrinterRow,
} from "../lib/tauri_client";
import {
  buildSettingsPrinterConfirmDeleteMessage,
  buildSettingsPrinterErrorMessage,
  buildSettingsPrinterRemovedMessage,
  buildSettingsPrinterRequiredMessage,
  buildSettingsPrinterUpdatedMessage,
  canUseSettingsPrinterWriteTarget,
  type SettingsPrinterMessageLabels,
} from "./settings_printer_model";

type UseSettingsPrinterActionsInput = {
  bambuLiveIntegrations: Record<string, BambuLiveIntegrationEntry["config"]>;
  busy: boolean;
  cancelPrinterEdit: () => void;
  confirmDeletePrinterId: string | null;
  editAmsUnits: string;
  editBambuLiveAccessCode: string;
  editBambuLiveAccessCodeAction: BambuAccessCodeAction;
  editBambuLiveAccessCodeConfigured: boolean;
  editBambuLiveEnabled: boolean;
  baselineMediaEnabled?: boolean;
  editBambuLiveMediaEnabled: boolean;
  editBambuLiveHost: string;
  editBambuLivePrinterSerial: string;
  editBambuLiveTlsCertificateFingerprint: string | null;
  editBambuLiveTlsSpkiFingerprint: string | null;
  editBambuLiveTlsTrustAction: BambuTlsTrustAction;
  editBambuLiveTlsTrustState: BambuTlsTrustState;
  editPrinterDirty: boolean;
  editPrinterId: string | null;
  editPrinterModel: string;
  editPrinterName: string;
  editSlotsPerUnit: string;
  printerOverview: PrinterOverviewRow[];
  printers: PrinterRow[];
  reloadSettings: () => Promise<void>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setConfirmDeletePrinterId: Dispatch<SetStateAction<string | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
  setEditBambuLiveTlsCertificateFingerprint: Dispatch<SetStateAction<string | null>>;
  setEditBambuLiveTlsSpkiFingerprint: Dispatch<SetStateAction<string | null>>;
  setEditBambuLiveTlsTrustAction: Dispatch<SetStateAction<BambuTlsTrustAction>>;
  setEditBambuLiveTlsTrustState: Dispatch<SetStateAction<BambuTlsTrustState>>;
  settingsClientHostBaseUrl: string | null;
  settingsClientHostWritePaired: boolean;
  settingsClientLibraryId: string | null;
  settingsClientTargetGeneration: number | null;
  settingsClientReadOnly: boolean;
  settingsPrinterMessageLabels: () => SettingsPrinterMessageLabels;
  startPrinterEdit: (input: {
    bambuLiveIntegrations: Record<string, BambuLiveIntegrationEntry["config"]>;
    printer: PrinterRow;
    printerOverview: PrinterOverviewRow[];
  }) => void;
  tauri: boolean;
};

export function useSettingsPrinterActions({
  bambuLiveIntegrations,
  busy,
  cancelPrinterEdit,
  confirmDeletePrinterId,
  editAmsUnits,
  editBambuLiveAccessCode,
  editBambuLiveAccessCodeAction,
  editBambuLiveAccessCodeConfigured,
  editBambuLiveEnabled,
  baselineMediaEnabled,
  editBambuLiveMediaEnabled,
  editBambuLiveHost,
  editBambuLivePrinterSerial,
  editBambuLiveTlsCertificateFingerprint,
  editBambuLiveTlsSpkiFingerprint,
  editBambuLiveTlsTrustAction,
  editBambuLiveTlsTrustState,
  editPrinterDirty,
  editPrinterId,
  editPrinterModel,
  editPrinterName,
  editSlotsPerUnit,
  printerOverview,
  printers,
  reloadSettings,
  setBusy,
  setConfirmDeletePrinterId,
  setError,
  setInfo,
  setEditBambuLiveTlsCertificateFingerprint,
  setEditBambuLiveTlsSpkiFingerprint,
  setEditBambuLiveTlsTrustAction,
  setEditBambuLiveTlsTrustState,
  settingsClientHostBaseUrl,
  settingsClientHostWritePaired,
  settingsClientLibraryId,
  settingsClientTargetGeneration,
  settingsClientReadOnly,
  settingsPrinterMessageLabels,
  startPrinterEdit,
  tauri,
}: UseSettingsPrinterActionsInput) {
  const { t } = useI18n();
  const target = useMemo(() => {
    if (!settingsClientLibraryId || settingsClientTargetGeneration == null ||
        (settingsClientReadOnly && !settingsClientHostBaseUrl)) return null;
    return {
      review: { library_id: settingsClientLibraryId, target_generation: settingsClientTargetGeneration },
      host: settingsClientReadOnly ? settingsClientHostBaseUrl : null,
    };
  }, [settingsClientHostBaseUrl, settingsClientLibraryId, settingsClientReadOnly, settingsClientTargetGeneration]);
  const currentTarget = useRef(target);
  const editTarget = useRef<typeof target>(null);
  const deleteTarget = useRef<typeof target>(null);
  const writing = useRef(false);
  useLayoutEffect(() => {
    currentTarget.current = target;
    return () => { currentTarget.current = null; };
  }, [target]);
  useLayoutEffect(() => {
    if (editTarget.current && editTarget.current !== target) {
      editTarget.current = null;
      cancelPrinterEdit();
    }
    if (deleteTarget.current && deleteTarget.current !== target) {
      deleteTarget.current = null;
      setConfirmDeletePrinterId(null);
      setInfo(null);
    }
  }, [target, cancelPrinterEdit, setConfirmDeletePrinterId, setInfo]);

  const handleStartEditPrinter = useCallback((printer: PrinterRow) => {
    if (busy || writing.current || !target || currentTarget.current !== target) return;
    editTarget.current = target;
    deleteTarget.current = null;
    startPrinterEdit({
      bambuLiveIntegrations,
      printer,
      printerOverview,
    });
    setConfirmDeletePrinterId(null);
  }, [busy, target, startPrinterEdit, bambuLiveIntegrations, printerOverview, setConfirmDeletePrinterId]);

  function handleCancelEditPrinter() {
    editTarget.current = null;
    cancelPrinterEdit();
  }

  const inspection = useSettingsMutationScope(JSON.stringify([
    target, editPrinterId, editBambuLiveHost, editBambuLivePrinterSerial,
  ]), setBusy);

  async function handleInspectBambuLiveTlsIdentity() {
    const host = editBambuLiveHost.trim();
    const printerSerial = editBambuLivePrinterSerial.trim();
    if (
      !tauri || !target || currentTarget.current !== target || editTarget.current !== target ||
      busy ||
      settingsClientReadOnly ||
      !editPrinterId ||
      !host ||
      !printerSerial
    ) {
      return;
    }

    const operation = inspection.begin();
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const inspected = await inspectBambuLiveTlsIdentity({
        host,
        printer_serial: printerSerial,
      });
      if (!operation.isCurrent() || editTarget.current !== target) return;
      const identityChanged =
        Boolean(editBambuLiveTlsSpkiFingerprint) &&
        editBambuLiveTlsSpkiFingerprint !== inspected.spki_sha256;
      setEditBambuLiveTlsCertificateFingerprint(
        inspected.certificate_sha256,
      );
      setEditBambuLiveTlsSpkiFingerprint(inspected.spki_sha256);
      setEditBambuLiveTlsTrustAction("KEEP");
      if (editBambuLiveTlsTrustState === "TRUSTED" && identityChanged) {
        setEditBambuLiveTlsTrustState("CHANGED");
      }
    } catch (inspectError) {
      if (!operation.isCurrent() || editTarget.current !== target) return;
      console.error(inspectError);
      setError(
        toErrorMessage(
          inspectError,
          buildSettingsPrinterErrorMessage(
            "bambuLiveIdentityCheckFailed",
            settingsPrinterMessageLabels(),
          ),
        ),
      );
    } finally {
      operation.finish();
    }
  }

  async function handleSavePrinterReconfigure() {
    if (!tauri || busy || writing.current || !target || currentTarget.current !== target || editTarget.current !== target || !editPrinterId || !editPrinterDirty) {
      return;
    }
    const canWrite = canUseSettingsPrinterWriteTarget({
      settingsClientReadOnly,
      settingsClientHostBaseUrl,
      settingsClientHostWritePaired,
      settingsClientLibraryId,
    });
    if (!canWrite) {
      setError(
        buildSettingsPrinterErrorMessage(
          "writeRequiresPairing",
          settingsPrinterMessageLabels(),
        ),
      );
      return;
    }

    writing.current = true;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const { preparePrinterReconfigure, saveReviewedPrinter } = await import("./save_reviewed_printer");
      if (currentTarget.current !== target) return;
      const current = printers.find((printer) => printer.id === editPrinterId) ?? null;
      const prepared = preparePrinterReconfigure({
        currentExists: Boolean(current),
        baselineMediaEnabled,
        manageBambuLive: !settingsClientReadOnly,
        draft: {
          id: editPrinterId,
          model: editPrinterModel,
          name: editPrinterName,
          amsUnits: editAmsUnits,
          slotsPerUnit: editSlotsPerUnit,
          bambuLiveEnabled: editBambuLiveEnabled,
          bambuLiveMediaEnabled: editBambuLiveMediaEnabled,
          bambuLiveHost: editBambuLiveHost,
          bambuLiveAccessCode: editBambuLiveAccessCode,
          bambuLiveAccessCodeAction: editBambuLiveAccessCodeAction,
          bambuLiveAccessCodeConfigured: editBambuLiveAccessCodeConfigured,
          bambuLivePrinterSerial: editBambuLivePrinterSerial,
          bambuLiveTlsCertificateFingerprint:
            editBambuLiveTlsCertificateFingerprint,
          bambuLiveTlsSpkiFingerprint: editBambuLiveTlsSpkiFingerprint,
          bambuLiveTlsTrustAction: editBambuLiveTlsTrustAction,
          bambuLiveTlsTrustState: editBambuLiveTlsTrustState,
        },
      });
      if (!prepared.ok) {
        if (prepared.reason === "missing_bambu_live_fields") {
          setError(
            buildSettingsPrinterErrorMessage(
              "bambuLiveFieldsRequired",
              settingsPrinterMessageLabels(),
            ),
          );
          return;
        }
        if (prepared.reason === "missing_bambu_live_trust") {
          setError(
            buildSettingsPrinterErrorMessage(
              "bambuLiveTrustRequired",
              settingsPrinterMessageLabels(),
            ),
          );
          return;
        }
        setError(buildSettingsPrinterRequiredMessage(settingsPrinterMessageLabels()));
        return;
      }

      await saveReviewedPrinter(target, prepared, Boolean(bambuLiveIntegrations[prepared.printer.id]));
      if (currentTarget.current !== target) return;
      handleCancelEditPrinter();
      await reloadSettings();
      if (currentTarget.current !== target) return;
      setInfo(
        buildSettingsPrinterUpdatedMessage(prepared.printer.name, settingsPrinterMessageLabels()),
      );
    } catch (updateError) {
      if (currentTarget.current !== target) return;
      if (appErrorCode(updateError) === "printers.trust_review_changed") {
        handleCancelEditPrinter();
        try {
          await reloadSettings();
        } catch (reloadError) {
          console.error(reloadError);
        }
        if (currentTarget.current === target) {
          setError(t("dashboard.printerTrustRequired", "Review live connection"));
        }
        return;
      }
      console.error(updateError);
      setError(
        toErrorMessage(
          updateError,
          buildSettingsPrinterErrorMessage("updatePrinterFailed", settingsPrinterMessageLabels()),
        ),
      );
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function handleDeletePrinter(printer: PrinterRow) {
    if (!tauri || busy || writing.current || !target || currentTarget.current !== target) {
      return;
    }
    if (confirmDeletePrinterId !== printer.id || deleteTarget.current !== target) {
      deleteTarget.current = target;
      setConfirmDeletePrinterId(printer.id);
      setError(null);
      setInfo(
        buildSettingsPrinterConfirmDeleteMessage(printer.name, settingsPrinterMessageLabels()),
      );
      return;
    }
    deleteTarget.current = null;
    setConfirmDeletePrinterId(null);

    const canWrite = canUseSettingsPrinterWriteTarget({
      settingsClientReadOnly,
      settingsClientHostBaseUrl,
      settingsClientHostWritePaired,
      settingsClientLibraryId,
    });
    if (!canWrite) {
      setError(
        buildSettingsPrinterErrorMessage(
          "writeRequiresPairing",
          settingsPrinterMessageLabels(),
        ),
      );
      return;
    }

    writing.current = true;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      if (target.host) {
        await deleteLibrarySyncHostPrinter(target.host, target.review.library_id, printer.id, target.review.target_generation);
      } else {
        await deletePrinter(printer.id, target.review);
      }
      if (currentTarget.current !== target) return;
      await reloadSettings();
      if (currentTarget.current !== target) return;
      setInfo(
        buildSettingsPrinterRemovedMessage(printer.name, settingsPrinterMessageLabels()),
      );
    } catch (deleteError) {
      if (currentTarget.current !== target) return;
      console.error(deleteError);
      setError(
        toErrorMessage(
          deleteError,
          buildSettingsPrinterErrorMessage("deletePrinterFailed", settingsPrinterMessageLabels()),
        ),
      );
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return {
    handleCancelEditPrinter,
    handleDeletePrinter,
    handleInspectBambuLiveTlsIdentity,
    handleSavePrinterReconfigure,
    handleStartEditPrinter,
  };
}
