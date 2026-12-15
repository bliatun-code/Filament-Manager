import { albumData, encodeSource, modelData, type Patch, type ProjectRepository } from "./project_repository";
import { preferenceOwner } from "./project_preferences";
import type { SavedModel } from "./project_library";
import type { Album, Albums } from "./project_photos";

// Keep opt-in original files separate so dashboards never load the archives.
async function transaction<T>(start: (store: IDBObjectStore, files: IDBObjectStore, ignored: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("filament-manager-projects", 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("files");
      request.result.createObjectStore("ignored");
      if (!request.result.objectStoreNames.contains("models")) request.result.createObjectStore("models", { keyPath: ["scope", "project.digest"] }).createIndex("scope", "scope");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(["models", "files", "ignored"], "readonly");
      tx.onabort = () => reject(tx.error);
      const request = start(tx.objectStore("models"), tx.objectStore("files"), tx.objectStore("ignored"));
      tx.oncomplete = () => resolve(request.result);
    });
  } finally {
    db.close();
  }
}

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("filament-manager-project-photos", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("albums", { keyPath: ["scope", "digest"] }).createIndex("scope", "scope");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Keep personal photos independent of the parsed 3MF cache and reimports.
async function albumsFor(scope: string): Promise<Albums> {
  const db = await database();
  try {
    const albums = await new Promise<Album[]>((resolve, reject) => {
      const request = db.transaction("albums").objectStore("albums").index("scope").getAll(scope);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return new Map(albums.map(album => [album.digest, album]));
  } finally {
    db.close();
  }
}

// The legacy stores are read-only. Import only this exact library and never
// resurrect a tombstone, even when another desktop still has an old copy.
export async function migrateProjects(scope: string, db: ProjectRepository) {
  const marker = scope + ":host-import-v1";
  if (localStorage.getItem(marker) === "done") return;
  const models: SavedModel[] = await transaction(store => store.index("scope").getAll(scope));
  const albums = await albumsFor(scope);
  const ignored: IDBValidKey[] = await transaction((_, __, runs) => runs.getAllKeys(IDBKeyRange.bound([scope], [scope, []])));
  const preferences = new Map<string, Record<string, string>>();
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(scope + ":")) continue;
    const field = key.slice(scope.length + 1);
    const id = preferenceOwner(field);
    const raw = localStorage.getItem(key);
    if (!id || !raw) continue;
    const prefs = preferences.get(id) ?? {};
    prefs[field] = raw;
    preferences.set(id, prefs);
  }
  const pending = localStorage.getItem(marker);
  if (pending && !(JSON.parse(pending) as string[]).every(id => db.versions.has(id))) throw new Error("Project transfer unconfirmed");
  let batch: Patch[] = [];
  let size = 0;
  async function flush() {
    if (!batch.length) return;
    localStorage.setItem(marker, JSON.stringify(batch.map(item => item.id)));
    await db.save(batch);
    batch = [];
    size = 0;
  }
  const ignore = ignored.flatMap(key => Array.isArray(key) && key[0] === scope && typeof key[1] === "string" && !db.ignored.has(key[1]) ? [key[1]] : []);
  const shared = db.missingPreferences("shared", preferences.get("shared"));
  if (shared || ignore.length) batch.push({ id: "shared", preferences: shared, ignore });
  for (const row of models) {
    const id = row.project.digest;
    if (!id || row.scope !== scope) continue;
    const current = db.models.get(id);
    if (!current && db.versions.has(id)) continue;
    if (current && (current.project.modelDigest ?? id) !== (row.project.modelDigest ?? id)) continue;
    const file: { name: string; bytes: ArrayBuffer } | undefined = await transaction((_, files) => files.get([scope, id]));
    const album = !db.albums.has(id) && albums.get(id);
    const fields = db.missingPreferences(id, preferences.get(id));
    const source = !db.files.has(id) && file;
    if (current && !source && !fields && !album) continue;
    const entry: Patch = { id, model: !current || source ? modelData(current ?? row) : undefined, preferences: fields,
      album: album ? albumData(album) : undefined, original: source ? encodeSource(source.name, source.bytes) : undefined };
    const length = (entry.model?.length ?? 0) + (entry.album?.length ?? 0) + (entry.original?.length ?? 0);
    if (batch.length >= 64 || size + length > 4_000_000) await flush();
    batch.push(entry);
    size += length;
  }
  await flush();
  localStorage.setItem(marker, "done");
}
