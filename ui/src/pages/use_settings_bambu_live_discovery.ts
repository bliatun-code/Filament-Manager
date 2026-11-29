import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useSettingsMutationScope } from "../lib/use_settings_mutation_scope";
import { toErrorMessage } from "../lib/error_text";
import { useI18n } from "../lib/i18n";
import {
  discoverBambuLivePrinters,
  recoverBambuLiveHost,
  type BambuLiveHostRecovery,
  type BambuPrinterDiscoveryCandidate,
  type BambuTlsTrustAction,
  type BambuTlsTrustState,
  type TrustedLanInterfaceOption,
} from "../lib/tauri_client";
import { chooseBambuDiscoveryAutoFillCandidate } from "./settings_bambu_live_discovery_model";

type UseSettingsBambuLiveDiscoveryInput = {
  busy: boolean;
  editBambuLiveHost: string;
  editBambuLivePrinterSerial: string;
  editBambuLiveTlsCertificateFingerprint: string | null;
  editBambuLiveTlsSpkiFingerprint: string | null;
  editBambuLiveTlsTrustState: BambuTlsTrustState;
  editPrinterDirty: boolean;
  editPrinterId: string | null;
  interfaces: TrustedLanInterfaceOption[];
  reloadSettings: () => Promise<void>;
  settingsClientLibraryId: string | null;
  settingsClientTargetGeneration: number | null;
  settingsClientReadOnly: boolean;
  tauri: boolean;
  acceptRecoveredBambuLiveHost: (recovery: BambuLiveHostRecovery) => void;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setEditBambuLiveHost: Dispatch<SetStateAction<string>>;
  setEditBambuLivePrinterSerial: Dispatch<SetStateAction<string>>;
  setEditBambuLiveTlsCertificateFingerprint: Dispatch<SetStateAction<string | null>>;
  setEditBambuLiveTlsSpkiFingerprint: Dispatch<SetStateAction<string | null>>;
  setEditBambuLiveTlsTrustAction: Dispatch<SetStateAction<BambuTlsTrustAction>>;
  setEditBambuLiveTlsTrustState: Dispatch<SetStateAction<BambuTlsTrustState>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setInfo: Dispatch<SetStateAction<string | null>>;
};

function samePrinterSerial(left: string, right: string) {
  return left.trim().toUpperCase() === right.trim().toUpperCase();
}

export function useSettingsBambuLiveDiscovery({
  busy,
  editBambuLiveHost,
  editBambuLivePrinterSerial,
  editBambuLiveTlsCertificateFingerprint,
  editBambuLiveTlsSpkiFingerprint,
  editBambuLiveTlsTrustState,
  editPrinterDirty,
  editPrinterId,
  interfaces,
  reloadSettings,
  settingsClientLibraryId,
  settingsClientTargetGeneration,
  settingsClientReadOnly,
  tauri,
  acceptRecoveredBambuLiveHost,
  setBusy,
  setEditBambuLiveHost,
  setEditBambuLivePrinterSerial,
  setEditBambuLiveTlsCertificateFingerprint,
  setEditBambuLiveTlsSpkiFingerprint,
  setEditBambuLiveTlsTrustAction,
  setEditBambuLiveTlsTrustState,
  setError,
  setInfo,
}: UseSettingsBambuLiveDiscoveryInput) {
  const { t } = useI18n();
  const [candidates, setCandidates] = useState<BambuPrinterDiscoveryCandidate[]>([]);
  const [hasScanned, setHasScanned] = useState(false);
  const [interfaceAddress, setInterfaceAddress] = useState("");
  const scopeKey = JSON.stringify([
    settingsClientReadOnly, settingsClientLibraryId, settingsClientTargetGeneration,
    editPrinterId, interfaceAddress,
  ]);
  const scan = useSettingsMutationScope(scopeKey);
  const recover = useSettingsMutationScope(JSON.stringify([
    scopeKey, editPrinterDirty, editBambuLivePrinterSerial, editBambuLiveTlsTrustState,
  ]), setBusy);
  const canDiscover = tauri && !settingsClientReadOnly && !!settingsClientLibraryId &&
    settingsClientTargetGeneration != null && !!editPrinterId && !!interfaceAddress;
  const currentCandidates = useRef(candidates);
  useLayoutEffect(() => { currentCandidates.current = candidates; }, [candidates]);
  const setupDraft = {
    host: editBambuLiveHost,
    printerSerial: editBambuLivePrinterSerial,
    tlsCertificateFingerprint: editBambuLiveTlsCertificateFingerprint,
    tlsSpkiFingerprint: editBambuLiveTlsSpkiFingerprint,
    tlsTrustState: editBambuLiveTlsTrustState,
  };
  const setupDraftRef = useRef(setupDraft);
  useLayoutEffect(() => { setupDraftRef.current = setupDraft; });

  useEffect(() => {
    setInterfaceAddress((current) => {
      if (interfaces.some((option) => option.address === current)) {
        return current;
      }
      return interfaces[0]?.address ?? "";
    });
  }, [interfaces]);

  useLayoutEffect(() => {
    setCandidates([]);
    setHasScanned(false);
  }, [scopeKey]);

  async function handleScan() {
    if (!canDiscover || busy || recover.isBusy()) return;
    const operation = scan.begin();
    if (!operation) return;
    setCandidates([]);
    setHasScanned(false);
    setError(null);
    setInfo(null);
    try {
      const discoveredCandidates = await discoverBambuLivePrinters(interfaceAddress);
      if (!operation.isCurrent()) return;
      setCandidates(discoveredCandidates);
      setHasScanned(true);
      const autoFillCandidate = chooseBambuDiscoveryAutoFillCandidate(
        discoveredCandidates,
        setupDraftRef.current,
      );
      if (autoFillCandidate) {
        applyCandidate(autoFillCandidate);
        setInfo(
          t(
            "settings.bambuDiscoveryAutoFilled",
            "Found one Bambu printer. Its IP address and serial were filled in automatically. No access code was changed or sent. Enter the access code, then check the printer identity before saving.",
          ),
        );
      }
    } catch (scanError) {
      if (!operation.isCurrent()) return;
      console.error(scanError);
      setError(
        toErrorMessage(
          scanError,
          t(
            "settings.bambuDiscoveryFailed",
            "Could not find Bambu printers on this network.",
          ),
        ),
      );
    } finally {
      operation.finish();
    }
  }

  function handleUseForSetup(candidate: BambuPrinterDiscoveryCandidate) {
    if (!canDiscover || busy || scan.isBusy() || !scan.isActive() || !currentCandidates.current.includes(candidate)) return;
    applyCandidate(candidate);
  }

  function applyCandidate(candidate: BambuPrinterDiscoveryCandidate) {
    setEditBambuLiveHost(candidate.host);
    setEditBambuLivePrinterSerial(candidate.printer_serial);
    setEditBambuLiveTlsCertificateFingerprint(null);
    setEditBambuLiveTlsSpkiFingerprint(null);
    setEditBambuLiveTlsTrustAction("KEEP");
    setEditBambuLiveTlsTrustState("UNPAIRED");
  }

  async function handleRecoverSavedAddress(candidate: BambuPrinterDiscoveryCandidate) {
    if (
      !canDiscover || busy || scan.isBusy() || !currentCandidates.current.includes(candidate) ||
      editPrinterDirty ||
      !editPrinterId ||
      editBambuLiveTlsTrustState !== "TRUSTED" ||
      !samePrinterSerial(editBambuLivePrinterSerial, candidate.printer_serial)
    ) {
      return;
    }
    const operation = recover.begin();
    if (!operation) return;
    setError(null);
    setInfo(null);
    try {
      const recovery = await recoverBambuLiveHost({
        printer_id: editPrinterId,
        host: candidate.host,
      }, { library_id: settingsClientLibraryId, target_generation: settingsClientTargetGeneration });
      if (!operation.isCurrent()) return;
      acceptRecoveredBambuLiveHost(recovery);
      try {
        await reloadSettings();
      } catch (reloadError) {
        console.error(reloadError);
      }
      if (!operation.isCurrent()) return;
      setInfo(
        t(
          "settings.bambuDiscoveryRecovered",
          "Recovered the saved live printer address.",
        ),
      );
    } catch (recoveryError) {
      if (!operation.isCurrent()) return;
      console.error(recoveryError);
      setError(
        toErrorMessage(
          recoveryError,
          t(
            "settings.bambuLiveRecoveryFailed",
            "Could not recover the saved live printer address.",
          ),
        ),
      );
    } finally {
      operation.finish();
    }
  }

  return {
    bambuDiscoveryCandidates: candidates,
    bambuDiscoveryHasScanned: hasScanned,
    bambuDiscoveryInterfaceAddress: interfaceAddress,
    bambuDiscoveryScanning: scan.busy,
    handleBambuDiscoveryInterfaceAddressChange: setInterfaceAddress,
    handleFindBambuPrinters: handleScan,
    handleRecoverBambuLiveAddress: handleRecoverSavedAddress,
    handleUseDiscoveredBambuPrinter: handleUseForSetup,
  };
}
