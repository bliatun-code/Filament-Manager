import type { GalleryRun } from "./project_gallery";
import { albumCover, type Albums } from "./project_photos";
import { projectTitle } from "./project_name";

export type ProjectPrint = { item: GalleryRun; print: GalleryRun["history"]["prints"][number] };

// One physical session can exist in passive history and as a link in a plan.
// Prefer an explicit rejection, then an authored project. Hand-entered copies
// have no shared ID and can legitimately have the same timestamp.
export function projectPrints(runs: GalleryRun[]) {
  const sessions = new Map<string, ProjectPrint>();
  const manual: ProjectPrint[] = [];
  function priority({ item, print }: ProjectPrint) {
    return (print.run?.failed ? 4 : print.defect ? 2 : 0) + (item.project.historyRun ? 0 : 1);
  }
  for (const item of runs) {
    if (!item.project.digest) continue;
    for (const print of item.history.prints) {
      if (!Number.isFinite(new Date(print.at).getTime())) continue;
      const event = { item, print };
      if (!print.run) {
        manual.push(event);
        continue;
      }
      const old = sessions.get(print.run.id);
      if (!old || priority(event) > priority(old)) sessions.set(print.run.id, event);
    }
  }
  return [...sessions.values(), ...manual].sort((a, b) => b.print.at - a.print.at);
}

export function printArtwork(item: GalleryRun, albums?: Albums, plate?: number) {
  const { project, displayName } = item;
  const album = albums?.get(project.digest ?? "");
  // The original uncropped file is retained separately for editing. Only
  // show the user's rendered crop. In a journal prefer the actual plate.
  const photo = albumCover(album) ?? album?.images[0];
  const plateImage = plate != null ? project.plates.find(p => p.index === plate)?.image : null;
  const image = plateImage || photo || project.cover || project.plates.find(p => p.image)?.image;
  return { title: projectTitle(project.filename, displayName), image, personal: !!photo && !plateImage };
}
