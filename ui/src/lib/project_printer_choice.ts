import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import { formatBambuStudioPrinterProfileCode, listSupportedPrinterModels } from "./printer_profiles";
import { printerKey } from "./project_printers";
import type { SelectedProject } from "./tauri_project_client";

type Printer = { id: string; name: string; model: string };
type Identity = { printerId?: string; printer: string };
type Print = { run?: Identity & { failed?: boolean } };

const models = listSupportedPrinterModels().filter(model => /^Bambu Lab /i.test(model))
  .map(model => model.slice(10));

// Match full catalog names and Studio codes. A1 mini and H2D Pro are
// distinct machines. Never infer a profile from a printer's display name.
export function profileModel(profile?: string | null) {
  if (!profile) return;
  const short = profile.trim().replace(/^Bambu Lab\s+/i, "")
    .replace(/\s+\d+[.,]\d+\s*(?:mm\s*)?(?:nozzle)?$/i, "").trim();
  const name = formatBambuStudioPrinterProfileCode(short);
  return models.find(model => model.toLowerCase() === name?.toLowerCase());
}

export function profileLabel(profile: string, locale: string) {
  const nozzle = /^(.*)\s+(\d+[.,]\d+)\s*(?:mm\s*)?nozzle$/i.exec(profile.trim());
  if (!nozzle) return profile;
  const size = new Intl.NumberFormat(locale).format(Number(nozzle[2].replace(",", ".")));
  return nozzle[1] + " · " + size + " mm";
}

function valid(value: unknown) {
  return typeof value === "string" && value.trim() && value.length <= 256 ? value : null;
}

export function preferredPrinter(roundKey: string, storage?: LocalPreferenceStorage) {
  return readVersionedLocalPreference<string | undefined>({
    key: roundKey + ":printer", version: 1, normalize: valid, storage, fallback: undefined,
  });
}

export function savePrinter(roundKey: string, id: string, storage?: LocalPreferenceStorage) {
  return writeVersionedLocalPreference({ key: roundKey + ":printer", version: 1, normalize: valid, storage, value: id });
}

export function printedOn(prints: Print[]) {
  const unique = new Map<string, Identity>();
  for (const { run } of prints) {
    if (run && !run.failed) unique.set(printerKey(run.printerId, run.printer), run);
  }
  return [...unique.values()];
}

export function printerChoice(printers: Printer[], options: {
  preferred?: string; profile?: string | null; review?: string; active: Identity[]; completed?: Identity[];
}) {
  const { preferred, review, active, completed } = options;
  const find = (id?: string) => printers.find(printer => printer.id === id);
  const mode = active.length ? "printing" : review && find(review) ? "review" : completed ? "printed" : "plan";
  const machines = mode === "printing" ? active : mode === "printed" ? completed! : [];
  const profile = profileModel(options.profile);
  const compatible = profile ? printers.filter(printer => profileModel(printer.model) === profile) : [];
  const suggested = compatible.length === 1 ? compatible[0] : undefined;
  const saved = find(preferred);
  const selected = mode === "plan" ? saved ?? suggested ?? (printers.length === 1 ? printers[0] : undefined)
    : mode === "review" ? find(review) : machines.length === 1 ? find(machines[0].printerId) : undefined;
  const model = profileModel(selected?.model);
  const mismatch = mode === "plan" && !!model && !!profile && model !== profile;
  return { mode, selected, machines, profile, model, mismatch,
    suggested: mode === "plan" && !!suggested && !saved && printers.length > 1 };
}

// A machine change cannot change the stored slice or historical usage.
// Withhold its estimates from the prospective queue until the file matches.
export function withoutEstimates(plates: SelectedProject["plates"]) {
  return plates.map(plate => ({ ...plate, grams: null, seconds: null, layers: null,
    materials: plate.materials.map(material => ({ ...material, grams: null })) }));
}
