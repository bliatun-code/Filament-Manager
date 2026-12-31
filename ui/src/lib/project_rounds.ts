import { readJournal } from "./inventory_plate_plan";
import { projectPreferences } from "./project_preferences";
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

// Only a missing record means the first round. An unreadable round list
// must never make an old printer receipt current again.
export function checkedCurrentRound(key: string, storage?: LocalPreferenceStorage): number | null {
  const field = key + ":rounds";
  try {
    const source = storage ?? projectPreferences(field) ?? localStorage;
    if (source.getItem(field) === null) return 0;
    return readVersionedLocalPreference({ key: field, version: 1, storage: source, fallback: null, normalize })?.length ?? null;
  } catch { return null; }
}

// Keep the first journal in place. Each round has its own journal and note.
export function journalKey(key: string | null, round: number) {
  return key && round ? key + ":round:" + round : key;
}

// A report compares actual usage with the slice from that run. Keep only
// the numbers it needs, independently of later model and G-code updates.
type PlatePlan = [index: number, parts: number | null, grams: number | null, seconds: number | null, layers: number | null];
type RoundProfile = { printer: string | null; model: string; plates: PlatePlan[]; colors: string[] };

const swatch = (color: unknown): color is string => typeof color === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color);

// Match the eight color chips on a project card without copying the slice.
export function projectSwatches(project: SelectedProject) {
  return [...new Set(project.plates.flatMap(p => p.materials.map(m => m.color).filter(swatch)))].slice(0, 8);
}

function normalizeProfile(value: unknown): RoundProfile | null {
  const data = value as RoundProfile | null;
  if (!data || typeof data.model !== "string" || !/^[a-f0-9]{64}$/.test(data.model) ||
      !(data.printer === null || (typeof data.printer === "string" && data.printer.length <= 512)) ||
      !Array.isArray(data.colors) || data.colors.length > 8 || !data.colors.every(swatch) ||
      !Array.isArray(data.plates) || !data.plates.length || data.plates.length > 256) return null;
  const indices = new Set<number>();
  for (const row of data.plates) {
    if (!Array.isArray(row) || row.length !== 5) return null;
    const [index, parts, grams, seconds, layers] = row;
    if (!Number.isSafeInteger(index) || index < 1 || indices.has(index) ||
        (grams !== null && (!Number.isFinite(grams) || grams < 0)) ||
        [parts, seconds, layers].some(n => n !== null && (!Number.isSafeInteger(n) || n < 0))) return null;
    indices.add(index);
  }
  return data;
}

function roundProfile(key: string, index: number, indices: number[], storage?: LocalPreferenceStorage) {
  const profile = readVersionedLocalPreference({ key: journalKey(key, index) + ":profile", version: 1, storage,
    normalize: normalizeProfile, fallback: null });
  if (!profile || profile.plates.length !== indices.length) return null;
  const ids = new Set(indices);
  return profile.plates.every(([id]) => ids.has(id)) ? profile : null;
}

// Older closed runs used the shared plan. Freeze what was visible before
// changing it, without attributing the current profile to an older print.
export function preserveRoundPlans(key: string, project: SelectedProject, storage?: LocalPreferenceStorage, closing = false) {
  const count = closedRounds(key, storage).length;
  if (!count && !closing) return true;
  if (!project.digest || !key.endsWith(":plates:" + project.digest)) return false;
  const indices = project.plates.map(plate => plate.index);
  const plan: RoundProfile = { printer: null, model: project.modelDigest ?? project.digest, colors: projectSwatches(project),
    plates: project.plates.map(p => [p.index, p.parts ?? null, p.grams, p.seconds, p.layers ?? null]) };
  for (let i = 0; i < count + Number(closing); i++) {
    const field = journalKey(key, i) + ":profile";
    if (i < count && roundProfile(key, i, indices, storage)) continue;
    if (storage?.getItem(field) != null) return false;
    if (i === count && (!project.historyRun || project.modelDigest)) plan.printer = project.printer;
    if (JSON.stringify({ version: 1, value: plan }).length > MAX_LOCAL_PREFERENCE_LENGTH ||
        !writeVersionedLocalPreference({ key: field, version: 1, storage, value: plan, normalize: normalizeProfile })) return false;
  }
  return true;
}

export function startRound(key: string, current: number, storage?: LocalPreferenceStorage, project?: SelectedProject) {
  const past = closedRounds(key, storage);
  if (past.length !== current) return false;
  const value = [...past, { closed: Date.now(), goal: readTargets(key, storage) }];
  if (JSON.stringify({ version: 1, value }).length > MAX_LOCAL_PREFERENCE_LENGTH) return false;
  if (project && !preserveRoundPlans(key, project, storage, true)) return false;
  return writeVersionedLocalPreference({ key: key + ":rounds", version: 1, storage, value, normalize });
}

export function roundPlan(project: SelectedProject, key: string, index: number, goal: PlateTargets, storage?: LocalPreferenceStorage) {
  const indices = project.plates.map(p => p.index);
  const profile = roundProfile(key, index, indices, storage);
  const sameModel = profile?.model === (project.modelDigest ?? project.digest);
  const plates = profile ? profile.plates.map(([id, parts, grams, seconds, layers]) => {
    const original = sameModel && project.plates.find(p => p.index === id);
    return { index: id, parts: parts ?? undefined, grams, seconds, layers,
      image: original ? original.image : null, name: original ? original.name : null, materials: [] };
  }) : project.plates;
  const journal = readJournal(journalKey(key, index), indices, storage);
  const archived: SelectedProject = profile ? {
    digest: project.digest, filename: project.filename, historyRun: project.historyRun,
    historyName: project.historyName, historyPrinterId: project.historyPrinterId,
    modelDigest: profile.model !== project.digest ? profile.model : undefined,
    cover: project.cover, printer: profile.printer, plates,
  } : project;
  return { ...productionTargets(plates, journal, null, goal), project: archived, savedProfile: profile?.printer, savedColors: profile?.colors };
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
