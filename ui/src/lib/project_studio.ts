import { planKey } from "./inventory_plate_plan";
import { checkedOriginal, type SavedModel } from "./project_library";
import { modelData, repository } from "./project_repository";
import type { SelectedProject } from "./tauri_project_client";

// A color variant is a separate plan. Reopening an identical model must not
// replace the latest revision, linked estimates, archive state or print history.
export async function planStudioProject(scope: string, project: SelectedProject, file: File): Promise<SavedModel> {
  const id = project.digest;
  if (!id || !planKey(scope, id) || project.historyRun || project.enriched || project.modelDigest ||
      project.slicedDigest || project.filename !== file.name) throw new Error("Invalid studio model");
  const original = await checkedOriginal(file, id);
  const db = await repository(scope);
  const unconfirmed = () => db.saveState === "unconfirmed";
  if (unconfirmed()) throw new Error("PROJECT_UNCONFIRMED");
  if (db.trash.has(id)) throw new Error("PROJECT_IN_TRASH");
  const previous = db.models.get(id) ?? [...db.models.values()].find(row => row.project.modelDigest === id);
  if (previous && (previous.project.modelDigest ?? previous.project.digest) !== id) throw new Error("Project changed");
  const key = previous?.project.digest ?? id;
  if (previous && db.hasCurrentOriginal(key)) return previous;
  // An earlier import may have opted out of a stored copy. Only attach the
  // verified bytes in that case, with the same revision guard as a new plan.
  const row = previous ? { ...previous, originalDigest: id }
    : { scope, project, originalDigest: id, saved: Date.now(), archived: false };
  try {
    await db.save([{ id: key, model: modelData(row), original }], false, db.versions.get(key) ?? 0);
  } catch (error) {
    if (unconfirmed()) throw new Error("PROJECT_UNCONFIRMED", { cause: error });
    throw error;
  }
  window.dispatchEvent(new Event("fm-models-changed"));
  return row;
}
