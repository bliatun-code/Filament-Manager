import { invoke } from "./tauri_invoke";

export type ProjectPreview = {
  digest?: string;
  cover?: string | null;
  printer: string | null;
  plates: {
    index: number;
    parts?: number;
    layers?: number | null;
    revision?: string | null;
    exportKey?: string | null;
    layoutKey?: string | null;
    shapeKey?: string | null;
    previousExportKey?: string | null;
    previousRevision?: string | null;
    name: string | null;
    image: string | null;
    seconds: number | null;
    grams: number | null;
    materials: { id: number; color: string | null; material: string | null; grams: number | null;
      profileId?: string | null; diameterMm?: number | null }[];
  }[];
};

export async function inspectProject(file: File, previous?: SelectedProject | null) {
  if (!/\.3mf$/i.test(file.name) || !file.size || file.size > 64 * 1024 * 1024) throw new Error("Invalid 3MF");
  const profile = previous?.modelPrinter ?? previous?.printer;
  const legacy = profile && profile.length <= 512 && previous?.plates.some(p => p.exportKey && !p.layoutKey);
  const options = legacy ? { headers: { "x-project-profile": btoa(String.fromCharCode(...new TextEncoder().encode(profile))) } } : undefined;
  const data = await invoke<ProjectPreview>("inspect_bambu_project", new Uint8Array(await file.arrayBuffer()), options);
  return { ...data, filename: file.name };
}

export type SelectedProject = ProjectPreview & { filename: string; enriched?: boolean; modelPrinter?: string; slicedDigest?: string; modelDigest?: string; historyRun?: string; historyPrinterId?: string; historyName?: string; historyActive?: boolean };

// A later save in Bambu Studio changes the digest and supplies its own artwork.
export function isStudioCopy(project: SelectedProject) {
  const tag = / - CS-([a-f0-9]{12})\.3mf$/i.exec(project.filename);
  return !!tag && !!project.digest?.startsWith(tag[1].toLowerCase());
}

export type ProjectUpdate = {
  printer_id: string;
  plate: number;
  name: string | null;
  file: string | null;
  status: {
    phase: "printing" | "preparing" | "paused";
    hold: "current_print" | "review" | null;
    reminder?: boolean; covered: number; required: number; next: number | null; change_at: number | null;
    rolls: { reference: string; color: string; load: boolean }[];
  };
};

export function publishProjectStatus(expectedLibraryId: string, expectedTargetGeneration: number, rows: ProjectUpdate[], attention: boolean) {
  return invoke<void>("publish_project_status", { expectedLibraryId, expectedTargetGeneration, rows, attention });
}

export function takeProjectPhoto(target: import("./tauri_library_sync_client").LibraryReadTarget, code: string) {
  return invoke<string>("take_project_photo", { target, code });
}

export async function downloadProjectModel(filename: string, bytes: ArrayBuffer) {
  const label = new TextEncoder().encode(filename.replace(/\.3mf$/i, "").slice(0, 200) + "\0");
  const payload = new Uint8Array(label.length + bytes.byteLength);
  payload.set(label);
  payload.set(new Uint8Array(bytes), label.length);
  return invoke<string>("download_project_model", payload);
}

export async function studioMesh(file: File, index: number) {
  const bytes = await invoke<ArrayBuffer>("color_studio_mesh", new Uint8Array(await file.arrayBuffer()),
    { headers: { "x-fm-plate": String(index) } });
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength % 40) throw new Error("Invalid mesh");
  return bytes;
}

export async function studioCopy(file: File, changes: Record<number, string>) {
  if (!Object.keys(changes).length) return file;
  const bytes = await invoke<ArrayBuffer>("color_studio_copy", new Uint8Array(await file.arrayBuffer()),
    { headers: { "x-fm-colors": JSON.stringify(changes) } });
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength) throw new Error("Invalid 3MF");
  return new File([bytes], file.name.replace(/\.3mf$/i, " - Color Studio.3mf"));
}

export function exchangeProjects<T>(target: import("./tauri_library_sync_client").LibraryReadTarget, request: unknown) {
  return invoke<T>("project_library_exchange", { target, request });
}

export function getProjectCapture(target: import("./tauri_wishlist_client").WishlistPurchaseTarget) {
  return invoke<boolean | null>("get_project_capture", { target });
}

export function setProjectCapture(target: import("./tauri_wishlist_client").WishlistPurchaseTarget, enabled: boolean) {
  return invoke<void>("set_project_capture", { target, enabled });
}
