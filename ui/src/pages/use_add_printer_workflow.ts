import {
  useCallback,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { commandErrorText } from "../lib/error_text";
import {
  buildCreatePrinterInput,
  defaultPrinterFormCapacityForModel,
  derivePrinterFormCapacity,
} from "../lib/printer_form_model";
import { resolvePrinterModelProfile } from "../lib/printer_profiles";
import { useSettingsMutationScope } from "../lib/use_settings_mutation_scope";
import { useI18n } from "../lib/i18n";
import {
  inspectBambuLiveTlsIdentity,
  type BambuTlsTrustAction,
} from "../lib/tauri_client";

type UseAddPrinterWorkflowInput = {
  busy: boolean;
  tauri: boolean;
  clientReadOnly: boolean;
  clientHostBaseUrl: string | null;
  clientLibraryId: string | null;
  clientTargetGeneration: number | null;
  ensureLocalWriteAllowed: () => boolean;
  canUseClientHostWrite: () => boolean;
  reloadData: () => Promise<void>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
};

export function useAddPrinterWorkflow({
  busy,
  tauri,
  clientReadOnly,
  clientHostBaseUrl,
  clientLibraryId,
  clientTargetGeneration,
  ensureLocalWriteAllowed,
  canUseClientHostWrite,
  reloadData,
  setBusy,
  setError,
  setInfo,
}: UseAddPrinterWorkflowInput) {
  const { t } = useI18n();
  const [opening, setOpening] = useState(0);
  const targetKey = JSON.stringify([clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration]);
  const openTarget = useRef<string | null>(null);
  const [showAddPrinterModal, setShowAddPrinterModal] = useState(false);
  const [newPrinterModel, setNewPrinterModel] = useState("");
  const [newPrinterName, setNewPrinterName] = useState("");
  const [newAmsUnits, setNewAmsUnits] = useState("0");
  const [newSlotsPerUnit, setNewSlotsPerUnit] = useState("4");
  const [newBambuLiveEnabled, setNewBambuLiveEnabled] = useState(false);
  const [newBambuLiveMediaEnabled, setNewBambuLiveMediaEnabled] = useState(false);
  const [newBambuLiveHost, setNewBambuLiveHost] = useState("");
  const [newBambuLiveAccessCode, setNewBambuLiveAccessCode] = useState("");
  const [newBambuLivePrinterSerial, setNewBambuLivePrinterSerial] =
    useState("");
  const [
    newBambuLiveTlsCertificateFingerprint,
    setNewBambuLiveTlsCertificateFingerprint,
  ] = useState<string | null>(null);
  const [newBambuLiveTlsSpkiFingerprint, setNewBambuLiveTlsSpkiFingerprint] =
    useState<string | null>(null);
  const [newBambuLiveTlsTrustAction, setNewBambuLiveTlsTrustAction] =
    useState<BambuTlsTrustAction>("KEEP");

  const sessionKey = JSON.stringify([targetKey, opening]);
  const { begin: beginSave, isActive: isCurrentSession, isBusy: isSaving } =
    useSettingsMutationScope(sessionKey, setBusy);
  const { begin: beginInspection, isBusy: isInspecting } = useSettingsMutationScope(
    JSON.stringify([sessionKey, showAddPrinterModal, newBambuLiveEnabled, newBambuLiveHost, newBambuLivePrinterSerial]),
    setBusy,
  );

  const selectedModelProfile = useMemo(
    () => resolvePrinterModelProfile(newPrinterModel || ""),
    [newPrinterModel],
  );
  const newPrinterCapacity = useMemo(
    () =>
      derivePrinterFormCapacity(newPrinterModel, newAmsUnits, newSlotsPerUnit),
    [newAmsUnits, newPrinterModel, newSlotsPerUnit],
  );

  const selectPrinterModel = useCallback((nextModel: string) => {
    setNewPrinterModel(nextModel);
    const nextDefaults = defaultPrinterFormCapacityForModel(nextModel);
    if (nextDefaults) {
      setNewAmsUnits(nextDefaults.amsUnits);
      setNewSlotsPerUnit(nextDefaults.slotsPerUnit);
    }
  }, []);

  const resetBambuLiveDraft = useCallback(() => {
    setNewBambuLiveEnabled(false);
    setNewBambuLiveMediaEnabled(false);
    setNewBambuLiveHost("");
    setNewBambuLiveAccessCode("");
    setNewBambuLivePrinterSerial("");
    setNewBambuLiveTlsCertificateFingerprint(null);
    setNewBambuLiveTlsSpkiFingerprint(null);
    setNewBambuLiveTlsTrustAction("KEEP");
  }, []);

  useLayoutEffect(() => {
    if (openTarget.current !== null && openTarget.current !== targetKey) {
      openTarget.current = null;
      setShowAddPrinterModal(false);
      resetBambuLiveDraft();
    }
  }, [targetKey, resetBambuLiveDraft]);

  const changeBambuLiveHost = useCallback((value: string) => {
    setNewBambuLiveHost(value);
    setNewBambuLiveTlsCertificateFingerprint(null);
    setNewBambuLiveTlsSpkiFingerprint(null);
    setNewBambuLiveTlsTrustAction("KEEP");
  }, []);

  const changeBambuLivePrinterSerial = useCallback((value: string) => {
    setNewBambuLivePrinterSerial(value);
    setNewBambuLiveTlsCertificateFingerprint(null);
    setNewBambuLiveTlsSpkiFingerprint(null);
    setNewBambuLiveTlsTrustAction("KEEP");
  }, []);

  const closeAddPrinterModal = useCallback(() => {
    if (busy || isSaving() || isInspecting()) {
      return;
    }
    openTarget.current = null;
    setShowAddPrinterModal(false);
    resetBambuLiveDraft();
  }, [busy, isSaving, isInspecting, resetBambuLiveDraft]);

  const openAddPrinterModalForVisualQa = useCallback(
    (options?: { showBambuLiveStep?: boolean }) => {
      if (!isCurrentSession() || isSaving() || isInspecting()) return;
      setOpening(value => value + 1);
      openTarget.current = targetKey;
      const showBambuLiveStep = options?.showBambuLiveStep === true;
      const model = showBambuLiveStep ? "Bambu Lab P1S" : "";
      const capacity = defaultPrinterFormCapacityForModel(model);
      setNewPrinterModel(model);
      setNewPrinterName(showBambuLiveStep ? "Atlas QA" : "");
      setNewAmsUnits(capacity?.amsUnits ?? "0");
      setNewSlotsPerUnit(capacity?.slotsPerUnit ?? "4");
      resetBambuLiveDraft();
      setNewBambuLiveEnabled(showBambuLiveStep);
      setShowAddPrinterModal(true);
      setError(null);
      setInfo(null);
    },
    [resetBambuLiveDraft, setError, setInfo, targetKey, isCurrentSession, isSaving, isInspecting],
  );

  const handleInspectBambuLiveIdentity = useCallback(async () => {
    const host = newBambuLiveHost.trim();
    const printerSerial = newBambuLivePrinterSerial.trim();
    if (!tauri || busy || clientReadOnly || !showAddPrinterModal || !newBambuLiveEnabled ||
        openTarget.current !== targetKey || isSaving() || !host || !printerSerial) {
      return;
    }
    const operation = beginInspection();
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const inspected = await inspectBambuLiveTlsIdentity({
        host,
        printer_serial: printerSerial,
      });
      if (!operation.isCurrent()) return;
      setNewBambuLiveTlsCertificateFingerprint(inspected.certificate_sha256);
      setNewBambuLiveTlsSpkiFingerprint(inspected.spki_sha256);
      setNewBambuLiveTlsTrustAction("KEEP");
    } catch (inspectError) {
      if (!operation.isCurrent()) return;
      console.error(inspectError);
      setError(
        commandErrorText(
          inspectError,
          t(
            "settings.error.bambuLiveIdentityCheckFailed",
            "Could not verify the printer identity.",
          ),
        ),
      );
    } finally {
      operation.finish();
    }
  }, [
    busy,
    clientReadOnly,
    newBambuLiveHost,
    newBambuLivePrinterSerial,
    showAddPrinterModal, newBambuLiveEnabled, beginInspection, targetKey, isSaving,
    setError,
    setInfo,
    tauri,
    t,
  ]);

  const openAddPrinterModal = useCallback(() => {
    if (!clientReadOnly && !ensureLocalWriteAllowed()) {
      return;
    }
    if (clientReadOnly && !canUseClientHostWrite()) {
      return;
    }
    openAddPrinterModalForVisualQa();
  }, [
    canUseClientHostWrite,
    clientReadOnly,
    ensureLocalWriteAllowed,
    openAddPrinterModalForVisualQa,
  ]);

  const handleAddPrinter = useCallback(async () => {
    if (!tauri || busy || !showAddPrinterModal || !isCurrentSession() || isInspecting() ||
        openTarget.current !== targetKey) return;
    if (!clientReadOnly && !ensureLocalWriteAllowed()) {
      return;
    }
    if (clientReadOnly && !canUseClientHostWrite()) {
      return;
    }
    const model = newPrinterModel.trim();
    const name = newPrinterName.trim();
    if (!model || !name) {
      setError(
        t(
          "settings.error.printerRequired",
          "Printer name and model are required.",
        ),
      );
      return;
    }
    if (
      newBambuLiveEnabled &&
      (!newBambuLiveHost.trim() ||
        !newBambuLiveAccessCode.trim() ||
        !newBambuLivePrinterSerial.trim())
    ) {
      setError(
        t(
          "settings.error.bambuLiveFieldsRequired",
          "Printer host, access code, and serial are required for Bambu Live.",
        ),
      );
      return;
    }
    if (
      newBambuLiveEnabled &&
      (!newBambuLiveTlsCertificateFingerprint ||
        !newBambuLiveTlsSpkiFingerprint ||
        newBambuLiveTlsTrustAction !== "TRUST_CURRENT")
    ) {
      setError(
        t(
          "settings.error.bambuLiveTrustRequired",
          "Check and trust the printer identity before enabling Bambu Live.",
        ),
      );
      return;
    }

    const operation = beginSave();
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const printerId = `printer_${crypto.randomUUID()}`;
      const createInput = buildCreatePrinterInput(
        printerId,
        model,
        name,
        newAmsUnits,
        newSlotsPerUnit,
      );
      const { createManagedPrinterWithBambuLive } = await import("../lib/printer_writes");
      if (!operation.isCurrent()) return;
      const result = await createManagedPrinterWithBambuLive(
        createInput,
        newBambuLiveEnabled
          ? {
              printer_id: printerId,
              enabled: true,
              media_enabled: newBambuLiveMediaEnabled,
              host: newBambuLiveHost.trim(),
              access_code_action: "REPLACE",
              access_code: newBambuLiveAccessCode.trim(),
              printer_serial: newBambuLivePrinterSerial.trim(),
              tls_trust_action: "TRUST_CURRENT",
              expected_tls_certificate_sha256:
                newBambuLiveTlsCertificateFingerprint,
              expected_tls_spki_sha256: newBambuLiveTlsSpkiFingerprint,
            }
          : null,
        { clientReadOnly, clientHostBaseUrl, clientLibraryId, clientTargetGeneration },
      );
      if (!operation.isCurrent()) return;
      setShowAddPrinterModal(false);
      resetBambuLiveDraft();
      try {
        await reloadData();
      } catch (error) {
        if (!operation.isCurrent()) return;
        setError(commandErrorText(error, t("printers.error.load", "Failed to load printer overview."), t));
      }
      if (!operation.isCurrent()) return;
      openTarget.current = null;
      if (result.liveSetup === "printer-unconfirmed") {
        setError(`${name} · ${t("common.status", "Status")}: ${t("common.unknown", "Unknown")}. ${t("nav.printers", "Printers")} → ${t("common.refresh", "Refresh")}`);
        return;
      }
      if (result.liveSetup === "unconfirmed") {
        const review = t("dashboard.printerTrustRequired", "Review live connection");
        const settings = t("nav.settings", "Settings");
        const printers = t("settings.tabPrinters", "3D printers");
        setError(`${commandErrorText(result.error, review, t)} (${settings} → ${printers} → Bambu Live)`);
      }
      setInfo(`${t("settings.addedPrinter", "Added printer")} "${name}".`);
    } catch (createError) {
      if (!operation.isCurrent()) return;
      setError(
        commandErrorText(
          createError,
          t("settings.error.addPrinter", "Failed to add printer."),
          t,
        ),
      );
    } finally {
      operation.finish();
    }
  }, [
    busy,
    canUseClientHostWrite,
    clientHostBaseUrl,
    clientLibraryId,
    clientTargetGeneration,
    targetKey,
    clientReadOnly,
    ensureLocalWriteAllowed,
    newAmsUnits,
    newBambuLiveAccessCode,
    newBambuLiveEnabled,
    newBambuLiveMediaEnabled,
    newBambuLiveHost,
    newBambuLivePrinterSerial,
    newBambuLiveTlsCertificateFingerprint,
    newBambuLiveTlsSpkiFingerprint,
    newBambuLiveTlsTrustAction,
    newPrinterModel,
    newPrinterName,
    newSlotsPerUnit,
    reloadData,
    resetBambuLiveDraft,
    beginSave, isCurrentSession, isInspecting, showAddPrinterModal,
    setError,
    setInfo,
    tauri,
    t,
  ]);

  return {
    showAddPrinterModal,
    newPrinterModel,
    newPrinterName,
    newAmsUnits,
    newSlotsPerUnit,
    selectedModelProfile,
    newPrinterCapacity,
    newBambuLiveEnabled,
    newBambuLiveMediaEnabled,
    newBambuLiveHost,
    newBambuLiveAccessCode,
    newBambuLivePrinterSerial,
    newBambuLiveTlsCertificateFingerprint,
    newBambuLiveTlsSpkiFingerprint,
    newBambuLiveTlsTrustAction,
    setNewPrinterName,
    setNewAmsUnits,
    setNewSlotsPerUnit,
    setNewBambuLiveEnabled,
    setNewBambuLiveMediaEnabled,
    changeBambuLiveHost,
    setNewBambuLiveAccessCode,
    changeBambuLivePrinterSerial,
    setNewBambuLiveTlsTrustAction,
    selectPrinterModel,
    closeAddPrinterModal,
    openAddPrinterModal,
    openAddPrinterModalForVisualQa,
    handleInspectBambuLiveIdentity,
    handleAddPrinter,
  };
}
