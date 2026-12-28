export function defaultSpoolTareWeightForVendor(vendor?: string | null): number {
  const normalized = (vendor ?? "").trim().toLowerCase();
  if (normalized.includes("bambu")) {
    return 250;
  }
  if (normalized.includes("esun")) {
    return 224;
  }
  return 0;
}

function hasExplicitTareWeight(value?: number | null): value is number {
  return value != null && Number.isFinite(value);
}

/** True when neither the spool nor its vendor says what the empty spool weighs. */
export function isSpoolTareWeightMissing(
  explicitTareWeightGrams?: number | null,
  vendor?: string | null,
): boolean {
  return !hasExplicitTareWeight(explicitTareWeightGrams) && defaultSpoolTareWeightForVendor(vendor) === 0;
}

export function resolveSpoolTareWeight(
  explicitTareWeightGrams?: number | null,
  vendor?: string | null,
): number {
  if (hasExplicitTareWeight(explicitTareWeightGrams)) {
    return Math.max(0, Math.round(explicitTareWeightGrams));
  }
  return defaultSpoolTareWeightForVendor(vendor);
}
