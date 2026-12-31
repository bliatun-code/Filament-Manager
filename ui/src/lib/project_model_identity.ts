import { journalEntries, planKey, validRunDetails } from "./inventory_plate_plan";
import { readVersionedLocalPreference, writeVersionedLocalPreference, type LocalPreferenceStorage } from "./local_preference_storage";
import { checkedCurrentRound, journalKey } from "./project_rounds";
import { projectPreferences } from "./project_preferences";
import type { SavedModel } from "./project_library";
import type { ProjectRun } from "./tauri_printer_client";

// Store evidence beside the journal, not in the usage ledger. This also
// preserves grouping after a print ages out of the local recent jobs list.
type Receipt = Pick<ProjectRun, "id" | "finished" | "grams">;
export type ModelProof = Receipt & {
  printer: string; plate: number; model?: string; preview?: string; standard?: Record<string, number>;
};
const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function normalize(value: unknown): ModelProof | null {
  const p = value as ModelProof | null;
  return p && typeof p.id === "string" && p.id.trim() && p.id.length <= 512 &&
    typeof p.printer === "string" && p.printer.trim() && Number.isSafeInteger(p.plate) && p.plate > 0 &&
    typeof p.finished === "string" && Number.isFinite(Date.parse(p.finished)) && Number(p.grams) > 0 &&
    (p.model === undefined || hash(p.model)) && (p.preview === undefined || hash(p.preview)) &&
    (p.model || p.preview) && validRunDetails({ grams: p.grams, cost: p.standard }) ? p : null;
}

export function modelProof(run: ProjectRun, printer: string): ModelProof | null {
  if (run.success !== true || !run.archived_plate || !hash(run.plate_digest) || !run.estimated ||
      run.grams !== run.planned_grams || !validRunDetails(run)) return null;
  return normalize({ id: run.id, printer, plate: run.plate, finished: run.finished, grams: run.grams,
    model: run.model_key, preview: run.preview_key, standard: run.cost == null ? run.standard_cost : undefined });
}

export function captureKey(key: string, id: string) {
  return key + ":capture:" + id;
}

export function saveProof(key: string, proof: ModelProof, storage: LocalPreferenceStorage) {
  return writeVersionedLocalPreference({ key: captureKey(key, proof.id), value: proof, version: 1, normalize, storage });
}

export function readProof(key: string, id: string, storage?: LocalPreferenceStorage) {
  const proof = readVersionedLocalPreference({ key: captureKey(key, id), version: 1, normalize, fallback: null, storage });
  return proof?.id === id ? proof : undefined;
}

export function proofAddition(key: string, raw: string) {
  try {
    const data = JSON.parse(raw);
    const p = data?.version === 1 && normalize(data.value);
    return !!p && key === captureKey(key.slice(0, "plates:".length + 64), p.id);
  } catch { return false; }
}

export function capturedRow(row: SavedModel) {
  const { project } = row;
  return !row.archived && !row.originalDigest && !project.historyActive && !!project.historyRun &&
    !!project.historyPrinterId && project.plates.length === 1 && !project.modelDigest && !project.enriched &&
    !project.slicedDigest && !!planKey(row.scope, project.digest);
}

function receiptProof(row: SavedModel, run: Receipt) {
  const key = planKey(row.scope, row.project.digest);
  if (!key || !capturedRow(row)) return;
  const proof = readProof(key, run.id);
  if (proof && proof.finished === run.finished && proof.grams === run.grams &&
      proof.plate === row.project.plates[0].index && proof.printer === row.project.historyPrinterId) return proof;
}

export function capturedStandardCost(row: SavedModel, run: Receipt) {
  return receiptProof(row, run)?.standard;
}

// Only a linked, successful execution can supply a bridge. An undo leaves
// its receipt to prevent replay, but removes it from this graph.
function linkedProofs(row: SavedModel) {
  const key = planKey(row.scope, row.project.digest);
  if (!key || !capturedRow(row)) return [];
  const store = projectPreferences(key + ":rounds");
  const round = checkedCurrentRound(key, store);
  if (!store || round == null) return [];
  const proofs: ModelProof[] = [];
  for (let i = 0; i <= round; i++) {
    const entries = journalEntries(store.getItem(journalKey(key, i) + ":" + row.project.plates[0].index));
    if (!entries) return [];
    for (const { run } of entries) {
      if (!run || run.failed || run.printerId !== row.project.historyPrinterId ||
          (i === 0 ? run.id !== row.project.historyRun : !run.automatic)) continue;
      const proof = receiptProof(row, run);
      if (proof) proofs.push(proof);
    }
    if (!proofs.length) return [];
  }
  return proofs;
}

export function hasCapturedIdentity(row: SavedModel) {
  return !!linkedProofs(row).length;
}

// Old archives may lack a MakerWorld ID. A matching verified preview
// (including filename, object multiset and plate) can only point to one model.
// Two different MakerWorld IDs must never merge through a legacy preview.
export function capturedModelGroups<T extends { row: SavedModel }>(items: T[]) {
  const rows = new Map<SavedModel, ModelProof[]>();
  const owners = new Map<string, Set<string>>();
  const previewKey = (row: SavedModel, p: ModelProof) => JSON.stringify([row.scope, p.printer, p.plate, p.preview]);
  for (const { row } of items) {
    if (rows.has(row)) continue;
    const proofs = linkedProofs(row);
    rows.set(row, proofs);
    for (const proof of proofs) {
      if (!proof.preview || !proof.model) continue;
      const key = previewKey(row, proof);
      if (!owners.has(key)) owners.set(key, new Set());
      owners.get(key)!.add(proof.model);
    }
  }
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const { row } = item;
    const proofs = rows.get(row)!;
    if (!proofs.length) continue;
    const models = new Set(proofs.flatMap(p => p.model ? [p.model] : []));
    const preview = previewKey(row, proofs[0]);
    const resolved = models.size ? models : owners.get(preview);
    if (resolved && resolved.size > 1) continue;
    const id = resolved?.size ? JSON.stringify([row.scope, proofs[0].plate, ...resolved]) : preview;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(item);
  }
  for (const [key, values] of groups) if (values.length < 2) groups.delete(key);
  return groups;
}
