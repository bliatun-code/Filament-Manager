import type { HistoryPrinter } from "./project_printers";
import { readModelTags } from "./project_tags";
import { roundPlan } from "./project_rounds";
import { planKey } from "./inventory_plate_plan";
import { projectHistory } from "./project_history";
import { projectSummary, type ProjectStatus, type SavedModel } from "./project_library";
import type { SelectedProject } from "./tauri_project_client";

export type GalleryRun = {
  historyPrinter?: HistoryPrinter;
  project: SelectedProject; displayName?: string; tags?: string[]; row: SavedModel; round: number; past: boolean; status?: ProjectStatus;
  history: Pick<ReturnType<typeof projectHistory>, "prints">;
};

export type GalleryCard = {
  key: string; project: SelectedProject; displayName?: string; tags?: string[]; at: number; count: number;
  prints: GalleryRun["history"]["prints"];
  plates: Map<number, number>; colors: Set<string>; runs: Map<number, GalleryRun>;
};

// A correction changes the verdict, never the month of the original copy.
export function galleryMonths(runs: GalleryRun[]) {
  const months = new Map<number, Map<string, GalleryCard>>();
  const seen = new Set<string>();
  for (const item of runs) {
    const { project, history, round } = item;
    if (!project.digest) continue;
    for (const print of history.prints) {
      const { at, run, index, defect } = print;
      if (defect || run?.failed || !Number.isFinite(at)) continue;
      if (run) {
        const id = JSON.stringify([project.digest, run.id]);
        if (seen.has(id)) continue;
        seen.add(id);
      }
      const date = new Date(at);
      const month = new Date(date.getFullYear(), date.getMonth(), 1).getTime();
      const cards = months.get(month) ?? new Map<string, GalleryCard>();
      months.set(month, cards);
      const card: GalleryCard = cards.get(project.digest) ?? {
        key: project.digest + ":" + month, project, displayName: item.displayName, tags: item.tags, at, count: 0,
        prints: [], plates: new Map(), colors: new Set(), runs: new Map(),
      };
      card.at = Math.max(card.at, at);
      card.count++;
      card.prints.push(print);
      card.plates.set(index, (card.plates.get(index) ?? 0) + 1);
      for (const color of run?.colors ?? []) card.colors.add(color.toUpperCase());
      card.runs.set(round, item);
      cards.set(project.digest, card);
    }
  }
  return [...months].sort(([a], [b]) => b - a).map(([month, cards]) => ({
    month, year: new Date(month).getFullYear(), cards: [...cards.values()].sort((a,b) => b.at - a.at),
  }));
}

// Count a printer session once across the visible projects. Manually recorded
// copies have no shared identity and remain individual events.
export function albumTimeline(months: ReturnType<typeof galleryMonths>) {
  const seen = new Set<string>();
  const events = months.flatMap(({ cards }) => cards.flatMap(card =>
    card.prints.map(print => ({ card, print })))).sort((a, b) => a.print.at - b.print.at)
    .filter(({ print }) => {
      if (!print.run) return true;
      if (seen.has(print.run.id)) return false;
      seen.add(print.run.id);
      return true;
    });
  const milestones = events.flatMap(({ card, print }, index) => {
    const number = index + 1;
    if (![1, 10, 25, 50].includes(number) && number % 100 !== 0) return [];
    return [{ number, at: print.at, card }];
  });
  return { milestones, prints: events.map(event => event.print) };
}

export type AlbumLink = { scope: string; generation: number; card: string; year?: number };

export function galleryRuns(entries: SavedModel[], scope: string) {
  return entries.flatMap(row => {
    const summary = projectSummary(row);
    const key = planKey(scope, row.project.digest)!;
    const tags = readModelTags(key);
    const archived = summary.rounds.map(({ closed, goal }, round) => {
      const plan = roundPlan(summary.project, key, round, goal);
      return { row, tags, project: plan.project, displayName: summary.displayName, historyPrinter: summary.historyPrinter,
        status: "archived" as const, goal, updated: closed, round, past: true, plan };
    });
    return [{ ...summary, row, tags, round: summary.rounds.length, past: false }, ...archived];
  }).map(item => ({ ...item, history: projectHistory(item.plan, undefined, scope) }))
    .sort((a,b) => b.updated - a.updated);
}

export function onThisDay(runs: GalleryRun[], today: Date) {
  const matches = runs.map(item => ({
    ...item,
    history: { prints: item.history.prints.filter(({ at }) => {
      const date = new Date(at);
      return date.getFullYear() < today.getFullYear() &&
        date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
    }) },
  }));
  return galleryMonths(matches).flatMap(group => group.cards);
}
