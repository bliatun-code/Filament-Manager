import type { Locale } from "./i18n";
import { formatLocaleDateTime } from "../../../src-tauri/companion_browser/locale_format.js";
import { isStableLocalCompanionBaseUrl } from "./companion_url";

export function parsePositiveInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function waitForMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function parseNonNegativeInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

export function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatTrustedLanPairingExpiry(expiresAtMs: number, locale: Locale): string {
  return formatLocaleDateTime(expiresAtMs, locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatSettingsDateTime(raw: string, locale: Locale): string {
  const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
  const withTimezone = /(?:Z|[+-]\d{2}:\d{2})$/.test(normalized) ? normalized : `${normalized}Z`;
  const parsed = new Date(withTimezone);
  if (Number.isNaN(parsed.getTime())) {
    return raw;
  }
  return formatLocaleDateTime(parsed, locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDiagnosticJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? null, null, 2);
  } catch {
    return String(value);
  }
}

export function isFullBackupValidationFormat(format?: string | null): boolean {
  const normalized = (format ?? "").trim().toUpperCase();
  return normalized === "FULL_BACKUP" || normalized === "FILAMENT-MANAGER-BACKUP-V1" || normalized === "FILAMENT-MANAGER-BACKUP-V2";
}

export function extractBaseUrlFromPairingInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname.replace(/\/+$/, "") !== "/companion" ||
      parsed.hash ||
      !parsed.searchParams.get("pairing")
    ) {
      return null;
    }
    if (!isStableLocalCompanionBaseUrl(parsed.origin)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}
