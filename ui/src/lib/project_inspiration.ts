import { historyPrinterKey } from "./project_printers";
import type { GalleryRun } from "./project_gallery";
import { historyDesign, historyTitle } from "./project_history_identity";
import { tagKey } from "./project_tags";
import type { Albums } from "./project_photos";
import { printArtwork, projectPrints, type ProjectPrint } from "./project_prints";

export type Inspiration = ReturnType<typeof inspirationDeck>[number];

function candidate(item: GalleryRun, print: ProjectPrint["print"] | undefined, albums: Albums | undefined, favorites: Set<string>) {
  const id = item.project.digest!;
  const art = printArtwork(item, albums);
  const favorite = favorites.has(id);
  const passive = item.project.historyRun && !item.round;
  const design = passive && historyDesign(item.project);
  // A synthetic printer/timestamp with no artwork is useful in the calendar
  // but not identifiable enough for a rediscovery suggestion.
  if (passive && !design && !art.image && !favorite && !item.tags?.length &&
    (!item.displayName || item.displayName === historyTitle(item.project, print?.run, item.row.saved))) return;
  return {
    ...art, favorite, id, item, last: print?.at ?? item.row.saved, seasonal: false, count: 0,
    colors: new Set<string>(), tags: new Set(item.tags?.map(tagKey)), days: new Set<string>(),
    // Group matching passive captures only for presentation, never merge a journal.
    group: design ? JSON.stringify([historyPrinterKey(item), item.project.modelDigest, print?.index,
      tagKey(design), tagKey(art.title)]) : id,
  };
}

// Produce a stable order for the local day. A library edit or a day change
// can change the order, so selection in the view is by digest, never index.
export function inspirationDeck(runs: GalleryRun[], albums: Albums | undefined, favorites: Set<string>, today: Date) {
  const ideas = new Map<string, NonNullable<ReturnType<typeof candidate>>>();
  for (const event of projectPrints(runs)) {
    const { item, print } = event;
    if (print.run?.failed || print.defect) continue;
    const idea = ideas.get(item.project.digest!) ?? candidate(item, print, albums, favorites);
    if (!idea) continue;
    const date = new Date(print.at);
    idea.seasonal ||= date.getFullYear() < today.getFullYear() && date.getMonth() === today.getMonth();
    idea.days.add(date.toDateString());
    idea.count++;
    for (const color of print.run?.colors ?? []) idea.colors.add(color.toUpperCase());
    ideas.set(idea.id, idea);
  }
  // With a new library there may be plans and covers but no accepted prints
  // yet. A plan is never counted or described as a past print.
  if (!ideas.size) {
    for (const item of runs) {
      if (item.past || item.row.archived || (item.status && item.status !== "planned") || item.project.historyRun || !item.project.digest ||
          item.history.prints.length || !Number.isFinite(new Date(item.row.saved).getTime())) continue;
      const idea = candidate(item, undefined, albums, favorites);
      if (!idea) continue;
      for (const plate of item.project.plates)
        for (const { color } of plate.materials)
          if (color && /^#[0-9a-f]{6}$/i.test(color)) idea.colors.add(color.toUpperCase());
      ideas.set(idea.id, idea);
    }
  }
  const quality = (idea: NonNullable<ReturnType<typeof candidate>>) =>
    (idea.personal ? 5 : idea.image ? 3 : 0) + (idea.favorite ? 3 : 0) + (idea.seasonal ? 3 : 0) +
    (idea.item.project.historyRun ? 0 : 2) + (idea.tags.size ? 1 : 0) + (idea.days.size > 1 ? 1 : 0);
  const used = new Set<string>();
  const ranked = [...ideas.values()].sort((a,b) => quality(b) - quality(a) || a.id.localeCompare(b.id))
    .filter(idea => {
      if (used.has(idea.group)) return false;
      used.add(idea.group);
      return true;
    });
  if (!ranked.length) return ranked;
  const day = Math.floor(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / 86400000);
  // Rotate the strongest candidates, and keep every other idea reachable.
  const top = ranked.filter(idea => quality(idea) >= quality(ranked[0]) - 3);
  const offset = day % top.length;
  return [...top.slice(offset), ...top.slice(0, offset), ...ranked.slice(top.length)];
}

export function inspirationSelection(deck: Inspiration[], selected?: string) {
  const index = Math.max(0, deck.findIndex(idea => idea.id === selected));
  const current = deck[index];
  const next = deck.length > 1 ? deck[(index + 1) % deck.length] : undefined;
  const related = deck.filter(idea => idea !== current).map(idea => {
    const tag = idea.item.tags?.find(label => current.tags.has(tagKey(label)));
    const colors = [...idea.colors].filter(color => current.colors.has(color));
    return { idea, tag, colors };
  }).sort((a,b) => Number(!!b.tag) - Number(!!a.tag) || b.colors.length - a.colors.length);
  return { current, next, related: related.slice(0, 3) };
}
