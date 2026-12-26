import { projectTitle } from "./project_name";
import { planKey } from "./inventory_plate_plan";
import { projectSummary, type SavedModel } from "./project_library";
import { roundPlan } from "./project_rounds";
import type { StatisticsPeriodReport } from "./tauri_client";
import type { LocalPreferenceStorage } from "./local_preference_storage";

export function calendarYear(year: number) {
  const boundary = (y: number) => new Date(y, 0, 1).toISOString().replace(".000Z", "Z");
  return { start_at_utc: boundary(year), end_at_utc: boundary(year + 1) };
}

export function printCalendar(year: number, report: StatisticsPeriodReport) {
  const colors = new Map<string, number>();
  const names = new Map<string, Set<string>>();
  for (const row of report.filament_consumption) {
    const color = row.hex_color?.toUpperCase();
    if (color && /^#[0-9A-F]{6}$/.test(color) && row.used_grams > 0) {
      const labels = names.get(color) ?? new Set<string>();
      if (row.color_name?.trim()) labels.add(row.color_name.trim());
      names.set(color, labels);
      colors.set(color, (colors.get(color) ?? 0) + row.used_grams);
    }
  }
  const months = Array.from({ length: 12 }, (_, m) => {
    const start = new Date(year, m, 1);
    const days = Array<number>(new Date(year, m + 1, 0).getDate()).fill(0);
    return { start, offset: (start.getDay() + 6) % 7, days, count: 0 };
  });
  for (const [stamp, count] of report.print_activity?.jobs ?? []) {
    const date = new Date(stamp * 1000);
    if (date.getFullYear() !== year) continue;
    const month = months[date.getMonth()];
    month.days[date.getDate() - 1] += count;
    month.count += count;
  }
  const ranked = [...colors].sort(([a, n], [b, m]) => m - n || a.localeCompare(b));
  const top = ranked[0];
  const labels = top && names.get(top[0]);
  return {
    months, colors: ranked,
    topColor: top && { hex: top[0], grams: top[1], name: labels?.size === 1 ? [...labels][0] : top[0] },
    count: months.reduce((n, m) => n + m.count, 0),
    days: months.reduce((n, m) => n + m.days.filter(Boolean).length, 0),
  };
}

export type YearTile = {
  digest: string; name: string; count: number; card: string; image?: string;
};

// Completed projects are counted once, in the year the last required plate
// finished. Extra accepted copies still contribute to the year's part count.
export function projectYear(models: SavedModel[], year: number, storage?: LocalPreferenceStorage) {
  let completed = 0;
  let parts = 0;
  let known = 0;
  let plates = 0;
  const tiles: YearTile[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    const { project, displayName, plan, rounds } = projectSummary(model, storage);
    const key = planKey(model.scope, project.digest)!;
    let count = 0;
    let latest = -Infinity;
    let preview: string | undefined;
    let finished = false;
    for (let i = 0; i <= rounds.length; i++) {
      const current = i === rounds.length ? { ...plan, project } : roundPlan(project, key, i, rounds[i].goal, storage);
      let last = 0;
      for (const plate of current.project.plates) {
        const row = current.rows.get(plate.index)!;
        const times = row.prints.map(copy => copy.run ? Date.parse(copy.run.finished) : copy.at).sort((a,b) => a-b);
        if (times.length >= row.target) last = Math.max(last, times[row.target - 1]);
        for (const copy of row.prints) {
          const at = copy.run ? Date.parse(copy.run.finished) : copy.at;
          if (new Date(at).getFullYear() !== year || (copy.run && seen.has(copy.run.id))) continue;
          if (copy.run) seen.add(copy.run.id);
          count++;
          latest = Math.max(at, latest);
          if (plate.image) preview ??= plate.image;
          if (plate.parts && Number.isSafeInteger(plate.parts) && plate.parts > 0) {
            parts += plate.parts;
            known++;
          }
        }
      }
      if (!current.outstanding && last && new Date(last).getFullYear() === year) finished = true;
    }
    if (finished) completed++;
    plates += count;
    if (count && project.digest) {
      const month = new Date(year, new Date(latest).getMonth(), 1).getTime();
      tiles.push({ digest: project.digest, name: projectTitle(project.filename, displayName), count,
        card: project.digest + ":" + month, image: project.cover || preview });
    }
  }
  tiles.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { completed, largest: tiles[0], tiles, parts, known, plates };
}
