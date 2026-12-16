#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const printerModelsPath = resolve(repoRoot, "src", "data", "supported_printer_models.json");
const bambuStudioCodesPath = resolve(
  repoRoot,
  "src",
  "data",
  "bambu_studio_printer_profile_codes.json",
);
const supportedProfiles = new Set([
  "bambu_multi",
  "bambu_a1",
  "prusa_mmu",
  "prusa_single",
  "prusa_indx_4",
  "prusa_indx_8",
  "prusa_mini",
  "prusa_xl",
  "prusa_xl_single",
  "prusa_xl_dual",
  "prusa_xl_five",
  "generic",
]);
function fail(message) {
  console.error(`Printer model check failed: ${message}`);
  process.exit(1);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

const models = JSON.parse(readFileSync(printerModelsPath, "utf8"));
const currentBambuStudioCodes = JSON.parse(readFileSync(bambuStudioCodesPath, "utf8"));
if (!Array.isArray(models) || models.length === 0) {
  fail("supported_printer_models.json must contain a non-empty array");
}
if (
  !Array.isArray(currentBambuStudioCodes) ||
  currentBambuStudioCodes.length === 0 ||
  currentBambuStudioCodes.some((code) => !nonEmptyString(code))
) {
  fail("bambu_studio_printer_profile_codes.json must contain non-empty codes");
}

const normalizedCurrentBambuStudioCodes = new Set();
const bambuStudioCodeErrors = [];
for (const [index, code] of currentBambuStudioCodes.entries()) {
  const normalized = code.trim().toUpperCase();
  if (code !== normalized) {
    bambuStudioCodeErrors.push(`codes[${index}] must be uppercase and trimmed: ${code}`);
  }
  if (normalizedCurrentBambuStudioCodes.has(normalized)) {
    fail(`bambu_studio_printer_profile_codes.json duplicates ${normalized}`);
  }
  normalizedCurrentBambuStudioCodes.add(normalized);
}
const sortedBambuStudioCodes = [...normalizedCurrentBambuStudioCodes].sort();
if (JSON.stringify(currentBambuStudioCodes) !== JSON.stringify(sortedBambuStudioCodes)) {
  bambuStudioCodeErrors.push("bambu_studio_printer_profile_codes.json must be sorted alphabetically");
}
if (bambuStudioCodeErrors.length > 0) {
  for (const error of bambuStudioCodeErrors) {
    console.error(`  - ${error}`);
  }
  fail(
    `${bambuStudioCodeErrors.length} Bambu Studio code validation error${
      bambuStudioCodeErrors.length === 1 ? "" : "s"
    }`,
  );
}

const seenModels = new Set();
const seenBambuCodes = new Set();
const errors = [];
for (const [index, entry] of models.entries()) {
  const label = `entries[${index}]`;
  if (typeof entry !== "object" || entry == null) {
    errors.push(`${label} must be an object`);
    continue;
  }

  if (!nonEmptyString(entry.model)) {
    errors.push(`${label}.model must be a non-empty string`);
  } else {
    const normalizedModel = entry.model.trim().toLowerCase();
    if (seenModels.has(normalizedModel)) {
      errors.push(`${label}.model duplicates ${entry.model}`);
    }
    seenModels.add(normalizedModel);
  }

  if (!supportedProfiles.has(entry.profile)) {
    errors.push(`${label}.profile is not supported: ${entry.profile}`);
  }

  if (entry.integrated_ams != null) {
    const rack = entry.integrated_ams;
    if (entry.profile !== "bambu_multi" || !nonEmptyString(entry.bambu_studio_code)
        || !nonEmptyString(rack.name) || ![7, 9].includes(rack.slots)
        || !Number.isInteger(rack.unit_id) || rack.unit_id < 0 || rack.unit_id > 253
        || !Number.isInteger(rack.tray_base) || rack.tray_base < 0 || rack.tray_base + rack.slots > 128) {
      errors.push(`${label}.integrated_ams requires a Bambu model, rack name, unit ID, tray base and seven or nine slots`);
    }
  }
  const rawBambuCode = entry.bambu_studio_code;
  if (rawBambuCode != null) {
    if (!nonEmptyString(rawBambuCode)) {
      errors.push(`${label}.bambu_studio_code must be non-empty when present`);
    } else if (!String(entry.model ?? "").trim().startsWith("Bambu Lab ")) {
      errors.push(`${label}.bambu_studio_code is only valid for Bambu Lab models`);
    } else {
      const normalizedCode = rawBambuCode.trim().toUpperCase();
      if (seenBambuCodes.has(normalizedCode)) {
        errors.push(`${label}.bambu_studio_code duplicates ${normalizedCode}`);
      }
      seenBambuCodes.add(normalizedCode);
    }
  }
}

for (const code of normalizedCurrentBambuStudioCodes) {
  if (!seenBambuCodes.has(code)) {
    errors.push(`missing current Bambu Studio printer code ${code}`);
  }
}
for (const code of [...seenBambuCodes].sort()) {
  if (!normalizedCurrentBambuStudioCodes.has(code)) {
    errors.push(`Bambu Studio printer code ${code} is not in the current code reference`);
  }
}

if (errors.length > 0) {
  for (const error of errors.slice(0, 25)) {
    console.error(`  - ${error}`);
  }
  if (errors.length > 25) {
    console.error(`  ...and ${errors.length - 25} more`);
  }
  fail(`${errors.length} validation error${errors.length === 1 ? "" : "s"}`);
}

console.log(`Printer model check ok (${models.length} models, ${seenBambuCodes.size} Bambu Studio codes).`);
