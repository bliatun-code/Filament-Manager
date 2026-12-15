import type { ProjectRepository, TrashEntry } from "./project_repository";
import { normalizeAmsProjects, saveProjects, type Project } from "./inventory_ams_projects";

export type AmsTrashEntry = { id: string; at: number; project: Project };
export type TrashedProject = AmsTrashEntry | TrashEntry;

function parseAmsTrash(raw?: string | null): AmsTrashEntry[] {
  if (raw == null) return [];
  const entries: AmsTrashEntry[] = JSON.parse(raw);
  const ids = new Set<string>();
  if (!Array.isArray(entries)) throw new Error("Invalid trash");
  return entries.map(({ id, at, project }) => {
    const clean = normalizeAmsProjects([project])?.[0];
    if (!clean || !Number.isSafeInteger(at) || at < 1 || at > 8640000000000000 ||
        typeof id !== "string" || !id.startsWith("ams:") || ids.has(id)) throw new Error("Invalid AMS item");
    ids.add(id);
    return { id, at, project: clean };
  });
}

export function readTrash(db: ProjectRepository) {
  const items: TrashedProject[] = [...db.trash.values()];
  // Keep independent 3MF records accessible if the shared AMS list is invalid.
  let invalidAms = false;
  try { items.push(...parseAmsTrash(db.amsTrash)); }
  catch { invalidAms = true; }
  return { items: items.sort((a, b) => b.at - a.at), invalidAms };
}

export function trashTitle(row: TrashedProject) {
  return "project" in row ? row.project.name : row.title;
}

// Both arrays belong to the same version of the shared AMS record.
// Commit them together or leave the active plan and its reservations untouched.
export async function changeAmsTrash(db: ProjectRepository, scope: string, action:
  { move: Project } | { item: AmsTrashEntry; restore: boolean }) {
  if (!db.trashSupported) throw new Error("Host update required");
  const key = scope + ":amsTrash";
  await db.updatePreferences(scope, storage => {
    // A display fallback (empty list) must never replace unreadable active plans.
    const raw = storage.getItem(scope + ":projects");
    const stored = raw === null ? { version: 1, value: [] } : JSON.parse(raw);
    const projects = stored?.version === 1 ? normalizeAmsProjects(stored.value) : null;
    if (!projects) throw new Error("Invalid AMS projects");
    const trash = parseAmsTrash(storage.getItem(key));
    if ("move" in action) {
      const index = projects.findIndex(row => row.name === action.move.name);
      if (index < 0 || JSON.stringify(projects[index]) !== JSON.stringify(normalizeAmsProjects([action.move])?.[0]))
        throw new Error("AMS project changed");
      trash.unshift({ id: "ams:" + crypto.randomUUID(), at: Date.now(), project: projects.splice(index, 1)[0] });
    } else {
      const index = trash.findIndex(item => item.id === action.item.id && item.at === action.item.at);
      if (index < 0) throw new Error("Trash changed");
      const removed = trash.splice(index, 1)[0];
      if (action.restore) {
        if (projects.some(row => row.name.toLowerCase() === removed.project.name.toLowerCase()))
          throw new Error("AMS_NAME_CONFLICT");
        projects.unshift(removed.project);
      }
    }
    const encoded = JSON.stringify(trash);
    if (new TextEncoder().encode(encoded).length > 65536 || !saveProjects(scope, projects, storage))
      throw new Error("Project storage full");
    storage.setItem(key, encoded);
  });
}

export async function resolveTrash(db: ProjectRepository, scope: string, item: TrashedProject, restore: boolean) {
  if (!db.trashSupported) throw new Error("Host update required");
  if ("project" in item) await changeAmsTrash(db, scope, { item, restore });
  else await db.save([{ id: item.id, trash: restore ? "restore" : "purge" }], false, item.revision);
  window.dispatchEvent(new Event("fm-models-changed"));
}
