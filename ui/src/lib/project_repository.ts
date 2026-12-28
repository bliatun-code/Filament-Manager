import { exchangeProjects } from "./tauri_project_client";
import { paletteStorageKey } from "./inventory_palette_library";
import { getLibrarySyncPageStatus, type LibraryReadTarget } from "./tauri_library_sync_client";
import { bindProjectPreferences, notifyJournal, preferenceOwner } from "./project_preferences";
import { journalEntries } from "./inventory_plate_plan";
import type { LocalPreferenceStorage } from "./local_preference_storage";
import { ProjectPrinters, type PrinterMetadata } from "./project_printers";
import type { Album } from "./project_photos";
import type { SavedModel } from "./project_library";

export type TrashEntry = { id: string; revision: number; title: string; filename: string; at: number; photos: number; original: boolean };
type Raw = { trash?: Omit<TrashEntry, "id" | "revision">; id: string; revision: number; model: string | null; preferences: string | null; album: string | null; has_original: boolean; deleted: boolean };
type Reply = PrinterMetadata & { usage_supported?: boolean; trash_supported?: boolean; rows: Raw[]; more: boolean; revisions: Record<string, number>; original: string | null };
export type Patch = { trash?: "move" | "restore" | "purge"; id: string; model?: string; preferences?: Record<string, string>; album?: string; original?: string; ignore?: string[]; remove?: boolean };
type Request = {op: "changes"; after: number} | {op: "original"; id: string; revision: number} |
  {op: "save"; entries: (Patch & {expected: number})[]} |
  {op: "save_sliced_project"; entries: (Patch & {expected: number})[]; source: string};
type Exchange = (target: LibraryReadTarget, request: Request) => Promise<Reply>;
const exchange: Exchange = (target, request) => exchangeProjects<Reply>(target, request);

export function encodeSource(name: string, bytes: ArrayBuffer) {
  const data = new Uint8Array(bytes);
  const chunks: string[] = [];
  for (let i = 0; i < data.length; i += 24576) chunks.push(btoa(String.fromCharCode(...data.subarray(i, i + 24576))));
  return JSON.stringify({ name, bytes: chunks.join("") });
}

export async function decodeSource(raw: string, digest: string) {
  const file = JSON.parse(raw);
  if (typeof file.name !== "string" || !/\.3mf$/i.test(file.name) || /[\\/]/.test(file.name) ||
      typeof file.bytes !== "string" || file.bytes.length > 89478488) throw new Error("Invalid source");
  const binary = atob(file.bytes);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  if (Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("") !== digest) throw new Error("Model file changed");
  return { name: file.name as string, bytes: bytes.buffer };
}

export function modelData({ project, saved, archived, originalDigest }: SavedModel) {
  return JSON.stringify({ project, saved, archived, originalDigest });
}
export function albumData({ digest, images, revision, cover, crops }: Album) {
  return JSON.stringify({ digest, images, revision, cover, crops });
}

export class ProjectRepository {
  readonly printers = new ProjectPrinters();
  readonly models = new Map<string, SavedModel>();
  readonly albums = new Map<string, Album>();
  readonly files = new Set<string>();
  // Listed as saved, but the library could not hand the file out.
  private readonly damaged = new Set<string>();
  readonly versions = new Map<string, number>();
  readonly ignored = new Set<string>();
  readonly trash = new Map<string, TrashEntry>();
  trashSupported = false;
  usageSupported = false;

  get saveState() { return this.blocked ? "unconfirmed" : this.pending ? "saving" : "saved"; }
  subscribeStorage = (notify: () => void) => {
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail?.scope === this.scope) notify();
    };
    window.addEventListener("fm-project-storage", changed);
    return () => window.removeEventListener("fm-project-storage", changed);
  };

  get amsTrash() { return this.preferences.get("shared")?.amsTrash; }

  private preferences = new Map<string, Record<string,string>>();
  private tail = Promise.resolve();
  private after = 0;
  private blocked = false;
  private updatingPreferences = false;
  private pending = 0;
  private editors = 0;
  private readonly scope: string;
  readonly target: LibraryReadTarget;
  private readonly send: Exchange;

  edit() {
    this.editors++;
    return () => { this.editors--; };
  }

  constructor(scope: string, target: LibraryReadTarget, send = exchange) {
    this.scope = scope;
    this.target = target;
    this.send = send;
  }

  private serial<T>(work: () => Promise<T>) {
    const task = this.tail.then(() => {
      if (this.blocked) throw new Error("Reload project library");
      return work();
    });
    this.tail = task.then(() => {}, () => {});
    return task;
  }

  private event(state: string) {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("fm-project-storage", { detail: { scope: this.scope, state } }));
  }

  bind() {
    const relative = (key: string) => key.slice(this.scope.length + 1);
    bindProjectPreferences(this.scope, {
      printers: this.printers,
      getItem: key => {
        const field = relative(key);
        return this.preferences.get(preferenceOwner(field)!)?.[field] ?? null;
      },
      setItem: (key, value) => {
        const field = relative(key);
        const id = preferenceOwner(field)!;
        if (this.blocked || this.updatingPreferences || (id !== "shared" && !this.models.has(id))) throw new Error("Project unavailable");
        const preferences = { ...this.preferences.get(id), [field]: value };
        this.preferences.set(id, preferences);
        void this.save([{ id, preferences }], true).catch(() => {});
      },
    });
  }

  // Stage library-wide edits without exposing partial results to readers. The Host
  // checks every revision and commits all patches in one SQLite transaction.
  async updatePreferences(scope: string, edit: (storage: LocalPreferenceStorage) => void, sliced?: File,
    replacement?: Pick<Patch, "id" | "model" | "original">) {
    if (scope !== this.scope || this.blocked || this.updatingPreferences) throw new Error("Library unavailable");
    const patches = new Map<string, Record<string, string>>();
    const fieldFor = (key: string) => {
      const field = key.slice(scope.length + 1);
      const id = preferenceOwner(field);
      if (!key.startsWith(scope + ":") || !id || (id !== "shared" && !this.models.has(id)))
        throw new Error("Invalid project key");
      return { id, field };
    };
    edit({
      getItem: key => {
        const { id, field } = fieldFor(key);
        return (patches.get(id) ?? this.preferences.get(id))?.[field] ?? null;
      },
      setItem: (key, value) => {
        const { id, field } = fieldFor(key);
        const prefs = patches.get(id) ?? { ...this.preferences.get(id) };
        if (prefs[field] === value && !sliced) return;
        prefs[field] = value;
        patches.set(id, prefs);
      },
    });
    // A replacement and the old run's plan share one revision and receipt.
    if (replacement && (!this.models.has(replacement.id) || !replacement.model ||
        [...patches.keys()].some(id => id !== replacement.id))) throw new Error("Invalid project replacement");
    if (!patches.size && !replacement) return;
    if (patches.size > 256) throw new Error("Project transaction too large");
    const entries = replacement ? [{ ...replacement, preferences: patches.get(replacement.id) }]
      : [...patches].map(([id, preferences]) => ({ id, preferences }));
    this.updatingPreferences = true;
    try { await this.save(entries, false, undefined, sliced); }
    finally { this.updatingPreferences = false; }
  }

  missingPreferences(id: string, local?: Record<string, string>) {
    if (!local) return;
    const saved = this.preferences.get(id);
    if (!saved) return local;
    const additions = Object.entries(local).filter(([key]) =>
      !Object.hasOwn(saved, key) && (id === "shared" || /:(name|favorite|tags)$/.test(key)));
    if (additions.length) return { ...saved, ...Object.fromEntries(additions) };
  }

  private apply(row: Raw) {
    const { id, revision, model, album, preferences } = row;
    if (id.startsWith("ignore:")) { this.ignored.add(id.slice(7)); return; }
    if ((this.versions.get(id) ?? 0) >= revision) return;
    if (row.deleted && row.trash) this.trash.set(id, { ...row.trash, id, revision });
    else this.trash.delete(id);
    if (row.deleted) {
      this.models.delete(id); this.albums.delete(id); this.files.delete(id); this.damaged.delete(id); this.preferences.delete(id);
    } else {
      if (model) {
        const data = JSON.parse(model);
        if (data.project?.digest !== id || !Array.isArray(data.project.plates)) throw new Error("Invalid project identity");
        this.models.set(id, { ...data, scope: this.scope });
      }
      if (album) this.albums.set(id, { ...JSON.parse(album), scope: this.scope });
      if (preferences) this.preferences.set(id, JSON.parse(preferences));
      if (row.has_original) { this.files.add(id); this.damaged.delete(id); }
    }
    this.versions.set(id, revision);
  }

  // A Client may be looking at a plate when its Host links the finished
  // job. Only accept a strict append to the journal. Drafts of every other
  // field keep the usual revision conflict protection.
  private automaticAppend(row: Raw) {
    const { id, model, album, preferences } = row;
    if (this.pending || this.updatingPreferences || row.deleted || !model || !preferences ||
        !this.models.has(id) || row.has_original !== this.files.has(id)) return false;
    const before = this.preferences.get(id) ?? {};
    const after: Record<string, string> = JSON.parse(preferences);
    const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key]);
    if (!fields.length || !fields.every(field => {
      if (preferenceOwner(field) !== id || !/^plates:[a-f0-9]{64}:(?:round:\d+:)?\d+$/.test(field) ||
          typeof after[field] !== "string") return false;
      const prior = journalEntries(before[field] ?? null);
      const next = journalEntries(after[field]);
      return prior && next && next.length > prior.length &&
        JSON.stringify(next.slice(0, prior.length)) === JSON.stringify(prior) &&
        next.slice(prior.length).every(entry => entry.run?.automatic && !entry.defect);
    })) return false;
    return JSON.stringify({ ...JSON.parse(model), scope: this.scope }) === JSON.stringify(this.models.get(id)) &&
      (!album ? !this.albums.has(id) :
        JSON.stringify({ ...JSON.parse(album), scope: this.scope }) === JSON.stringify(this.albums.get(id)));
  }

  refresh() {
    return this.serial(async () => {
      let changed = false;
      for (;;) {
        const page = await this.send(this.target, { op: "changes", after: this.after });
        this.trashSupported = page.trash_supported === true;
        this.usageSupported = page.usage_supported === true;
        if (page.more && !page.rows.length) throw new Error("Missing project page");
        for (const row of page.rows) {
          if (!Number.isSafeInteger(row.revision) || row.revision <= this.after) throw new Error("Invalid project revision");
          const newer = (this.versions.get(row.id) ?? 0) < row.revision;
          const appended = newer && this.automaticAppend(row);
          if (newer) {
            // Never give an open editor a newer revision for its stale draft.
            if ((this.pending || this.editors) && !appended && !row.id.startsWith("ignore:") &&
                (this.versions.has(row.id) || row.id === "shared")) {
              this.blocked = true;
              this.event("unconfirmed");
              throw new Error("Project changed on another desktop");
            }
            changed = true;
          }
          const added = this.editors && !this.versions.has(row.id) && row.model;
          this.apply(row);
          if (appended) notifyJournal(this.scope);
          if (added) window.dispatchEvent(new CustomEvent("fm-history-added", { detail: [structuredClone(this.models.get(row.id))] }));
          this.after = row.revision;
        }
        if (this.printers.update(page)) changed = true;
        if (!page.more) return changed;
      }
    });
  }

  save(entries: Patch[], optimistic = false, reviewed?: number, sliced?: File) {
    this.pending++;
    this.event("saving");
    return this.serial(async () => {
      if (reviewed != null && (entries.length !== 1 || reviewed !== this.versions.get(entries[0].id)))
        throw new Error("Project changed");
      if (entries.some(patch => patch.trash) && !this.trashSupported) throw new Error("Host update required");
      // A sliced upload is transient, independent of "keep original 3MF".
      // Never send it to an older Host or retry a missing receipt.
      const source = this.usageSupported && sliced ? encodeSource(sliced.name, await sliced.arrayBuffer()) : undefined;
      try {
        const patches = entries.map(entry => ({ ...entry, expected: this.versions.get(entry.id) ?? 0 }));
        const reply = await this.send(this.target, source ? { op: "save_sliced_project", entries: patches, source }
          : { op: "save", entries: patches });
        for (const patch of patches) {
          const revision = reply.revisions[patch.id];
          if (!Number.isSafeInteger(revision) || revision <= patch.expected) throw new Error("Invalid project receipt");
          if (patch.trash) {
            const row = reply.rows.find(r => r.id === patch.id && r.revision === revision);
            if (!row || (patch.trash === "restore" ? row.deleted || !row.model : !row.deleted) ||
                (patch.trash === "move") !== !!row.trash) throw new Error("Invalid trash receipt");
            this.apply(row);
          } else this.apply({ id: patch.id, revision, deleted: !!patch.remove, model: patch.model ?? null,
            album: patch.album ?? null, has_original: !!patch.original,
            preferences: patch.preferences && !optimistic ? JSON.stringify(patch.preferences) : null });
          for (const id of patch.ignore ?? []) this.ignored.add(id);
        }
        this.printers.update(reply);
      } catch (error) {
        // A lost receipt can mean the Host committed. Never replay the write.
        this.blocked = true;
        this.event("unconfirmed");
        throw error;
      }
    }).finally(() => {
      if (!--this.pending && !this.blocked) this.event("saved");
    });
  }

  hasCurrentOriginal(id: string) {
    const row = this.models.get(id);
    return !!row && this.files.has(id) && !this.damaged.has(id) &&
      (!row.originalDigest || row.originalDigest === (row.project.modelDigest ?? id));
  }

  source(id: string) {
    return this.serial(async () => {
      const model = this.models.get(id);
      if (!model || !this.hasCurrentOriginal(id)) return;
      const { original } = await this.send(this.target, { op: "original", id, revision: this.versions.get(id)! });
      if (!original) {
        // The file is there, but its content has changed. Let the user add it again.
        this.damaged.add(id);
        throw new Error("Missing original");
      }
      return decodeSource(original, model.project.modelDigest ?? id);
    });
  }
}

export function observeProjectEditor(scope: string, ready?: () => void, failed?: () => void) {
  let active = true;
  let release: (() => void) | undefined;
  void repository(scope).then(db => {
    if (!active) return;
    release = db.edit();
    ready?.();
  }).catch(() => { if (active) failed?.(); });
  return () => { active = false; release?.(); };
}

const libraries = new Map<string, { generation: number; ready: Promise<ProjectRepository> }>();

export async function repository(scope: string) {
  const status = await getLibrarySyncPageStatus();
  const client = status.mode === "CLIENT";
  const generation = status.target_generation;
  const host = client ? status.host_base_url ?? null : null;
  if (generation == null || scope !== paletteStorageKey(status.library_id, client, host, generation)) throw new Error("Library changed");
  const existing = libraries.get(scope);
  if (existing?.generation === generation) return existing.ready;
  const target = { base_url: host, expected_library_id: status.library_id, target_generation: generation };
  const store = new ProjectRepository(scope, target);
  const ready = (async () => {
    await store.refresh();
    const { migrateProjects } = await import("./project_migration");
    await migrateProjects(scope, store);
    if (libraries.get(scope)?.generation !== generation) throw new Error("Library changed");
    store.bind();
    return store;
  })();
  libraries.set(scope, { generation, ready });
  try { return await ready; }
  catch (error) {
    if (libraries.get(scope)?.ready === ready) libraries.delete(scope);
    throw error;
  }
}
