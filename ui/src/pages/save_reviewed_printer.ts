import { createLibrarySyncHostPrinter } from "../lib/tauri_printer_client";
import { updatePrinterSettings } from "../lib/tauri_settings_printer_client";
import { normalizePrinterReconfigureDraft, shouldPersistLocalBambuLiveIntegration, type PrinterReconfigureDraft, type PreparedPrinterReconfigure } from "./settings_printer_model";

export function preparePrinterReconfigure(input: {
  currentExists: boolean;
  draft: PrinterReconfigureDraft;
  manageBambuLive?: boolean;
  baselineMediaEnabled?: boolean;
}): PreparedPrinterReconfigure {
  const normalized = normalizePrinterReconfigureDraft(input.draft);
  const { id, model, name } = normalized;

  if (!input.currentExists || !id || !model || !name) {
    return { ok: false, reason: "missing_printer" };
  }

  const liveHost = normalized.bambuLiveHost;
  const liveAccessCode = normalized.bambuLiveAccessCode;
  const livePrinterSerial = normalized.bambuLivePrinterSerial;
  const securityRemovalPending =
    normalized.bambuLiveAccessCodeAction === "CLEAR" ||
    normalized.bambuLiveTlsTrustAction === "CLEAR";
  const liveEnabled =
    normalized.bambuLiveEnabled && !securityRemovalPending;
  const accessCodeReady =
    (normalized.bambuLiveAccessCodeAction === "KEEP" &&
      normalized.bambuLiveAccessCodeConfigured) ||
    (normalized.bambuLiveAccessCodeAction === "REPLACE" && Boolean(liveAccessCode));
  const tlsTrustReady =
    (normalized.bambuLiveTlsTrustAction === "KEEP" &&
      normalized.bambuLiveTlsTrustState === "TRUSTED") ||
    (normalized.bambuLiveTlsTrustAction === "TRUST_CURRENT" &&
      Boolean(normalized.bambuLiveTlsCertificateFingerprint) &&
      Boolean(normalized.bambuLiveTlsSpkiFingerprint));
  if (
    input.manageBambuLive !== false &&
    liveEnabled &&
    (!liveHost || !accessCodeReady || !livePrinterSerial)
  ) {
    return { ok: false, reason: "missing_bambu_live_fields" };
  }
  if (
    input.manageBambuLive !== false &&
    liveEnabled &&
    !tlsTrustReady
  ) {
    return { ok: false, reason: "missing_bambu_live_trust" };
  }

  return {
    ok: true,
    printer: {
      id,
      model,
      name,
      ams_units: normalized.amsUnits,
      slots_per_ams: normalized.slotsPerUnit,
    },
    bambuLive: {
      enabled: liveEnabled,
      ...(input.baselineMediaEnabled !== normalized.bambuLiveMediaEnabled
        ? { mediaEnabled: normalized.bambuLiveMediaEnabled }
        : {}),
      host: liveHost,
      accessCode: liveAccessCode,
      accessCodeAction: normalized.bambuLiveAccessCodeAction,
      printerSerial: livePrinterSerial,
      tlsTrustAction: normalized.bambuLiveTlsTrustAction,
      expectedTlsCertificateSha256:
        normalized.bambuLiveTlsTrustAction === "TRUST_CURRENT"
          ? normalized.bambuLiveTlsCertificateFingerprint
          : null,
      expectedTlsSpkiSha256:
        normalized.bambuLiveTlsTrustAction === "TRUST_CURRENT"
          ? normalized.bambuLiveTlsSpkiFingerprint
          : null,
    },
  };
}

export async function saveReviewedPrinter(
  target: { host: string | null; review: { library_id: string; target_generation: number } },
  prepared: Extract<PreparedPrinterReconfigure, { ok: true }>,
  hasSavedIntegration: boolean,
) {
  const { printer, bambuLive } = prepared;
  if (target.host) {
    await createLibrarySyncHostPrinter(target.host, target.review.library_id, printer, {
      expected_target_generation: target.review.target_generation,
    });
    return;
  }

  const saveLive = shouldPersistLocalBambuLiveIntegration({
    enabled: bambuLive.enabled, hasSavedIntegration, settingsClientReadOnly: false,
  });
  const live = saveLive ? {
    printer_id: printer.id,
    enabled: bambuLive.enabled,
    media_enabled: bambuLive.mediaEnabled,
    host: bambuLive.host,
    access_code_action: bambuLive.accessCodeAction,
    access_code: bambuLive.accessCode,
    printer_serial: bambuLive.printerSerial,
    tls_trust_action: bambuLive.tlsTrustAction,
    expected_tls_certificate_sha256: bambuLive.expectedTlsCertificateSha256,
    expected_tls_spki_sha256: bambuLive.expectedTlsSpkiSha256,
  } : null;
  await updatePrinterSettings(printer, live, target.review);
}
