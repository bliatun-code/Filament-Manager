import { readJournal } from "./inventory_plate_plan";
import { productionTargets, readTargets, targets, type PlateTargets } from "./inventory_plate_targets";
import { MAX_LOCAL_PREFERENCE_LENGTH, readVersionedLocalPreference, writeVersionedLocalPreference,
  type LocalPreferenceStorage } from "./local_preference_storage";
import type { SelectedProject } from "./tauri_project_client";

export type ClosedRound = { closed: number; goal: PlateTargets };

function normalize(value: unknown): ClosedRound[] | null {
  if (!Array.isArray(value)) return null;
  const rounds: ClosedRound[] = [];
  for (const row of value) {
    const goal = targets(row?.goal);
    if (!goal || !Number.isSafeInteger(row.closed) || !Number.isFinite(new Date(row.closed).getTime())) return null;
    rounds.push({ closed: row.closed, goal });
  }
  return rounds;
}

export function closedRounds(key: string | null, storage?: LocalPreferenceStorage): ClosedRound[] {
  return key ? readVersionedLocalPreference({ key: key + ":rounds", version: 1, storage, fallback: [], normalize }) : [];
}

// Keep the first journal in place. Each round has its own journal and note.
// The model, recurring settings, queue and targets remain shared.
export function journalKey(key: string | null, round: number) {
  return key && round ? key + ":round:" + round : key;
}

export function startRound(key: string, current: number, storage?: LocalPreferenceStorage) {
  const past = closedRounds(key, storage);
  if (past.length !== current) return false;
  const value = [...past, { closed: Date.now(), goal: readTargets(key, storage) }];
  if (JSON.stringify({ version: 1, value }).length > MAX_LOCAL_PREFERENCE_LENGTH) return false;
  return writeVersionedLocalPreference({ key: key + ":rounds", version: 1, storage, value, normalize });
}

export function roundPlan(project: SelectedProject, key: string, index: number, goal: PlateTargets, storage?: LocalPreferenceStorage) {
  const journal = readJournal(journalKey(key, index), project.plates.map(p => p.index), storage);
  return productionTargets(project.plates, journal, null, goal);
}

export function previousRunIds(key: string | null, indices: number[], count: number, storage?: LocalPreferenceStorage) {
  const ids = new Set<string>();
  for (let i = 0; i < count; i++) {
    const journal = readJournal(journalKey(key, i), indices, storage);
    for (const entries of Object.values(journal)) {
      for (const event of entries) if (event.run) ids.add(event.run.id);
    }
  }
  return ids;
}

// A separate entry keeps notes editable even when a round's journal is closed.
export const PROJECT_NOTE_LIMIT = 2000;

function normalizeNote(value: unknown) {
  if (!value || typeof value !== "object" || !("text" in value) ||
    typeof value.text !== "string" || value.text.length > PROJECT_NOTE_LIMIT) return null;
  return { text: value.text };
}

export function readRoundNote(key: string | null, round: number, storage?: LocalPreferenceStorage) {
  const id = journalKey(key, round);
  if (!id || !Number.isSafeInteger(round) || round < 0) return "";
  return readVersionedLocalPreference({
    key: id + ":note", version: 1, normalize: normalizeNote, fallback: { text: "" }, storage,
  }).text;
}

export function saveRoundNote(key: string | null, round: number, text: string, storage?: LocalPreferenceStorage) {
  const id = journalKey(key, round);
  if (!id || !Number.isSafeInteger(round) || round < 0) return false;
  return writeVersionedLocalPreference({
    key: id + ":note", version: 1, normalize: normalizeNote, value: { text }, storage,
  });
}
