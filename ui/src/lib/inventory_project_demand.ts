import type { Project } from "./inventory_ams_projects";
import type { StockShade } from "./inventory_color_map";
import type { InventorySpool } from "./inventory_list_model";

type DemandLine = {
  key: string;
  id: string;
  roll?: InventorySpool;
  names: string[];
  needed: number;
  reserved: number;
  incomplete: boolean;
};

export function projectDemand(projects: Project[], stock: ReadonlyMap<string, StockShade>, editing?: string) {
  const groups = new Map<string, DemandLine>();
  let needed = 0;
  let reserved = 0;
  // Accumulate hundredths of a gram so shared rolls don't acquire phantom shortages.
  for (const project of projects) {
    if (project.stage === "completed" || project.name === editing) continue;
    for (const key of project.colors) {
      const id = project.plan.rolls[key];
      const group = JSON.stringify([key, id]);
      let line = groups.get(group);
      if (!line) {
        const roll = id ? stock.get(key)?.rolls.find(item => item.id === id &&
          (item.remainingGrams == null || item.remainingGrams > 0)) : undefined;
        line = { key, id, roll, names: [], needed: 0, reserved: 0, incomplete: false };
        groups.set(group, line);
      }
      line.names.push(project.name);
      const amount = Math.round(Number(project.plan.grams[key]?.replace(",", ".")) * 100);
      if (!(amount > 0)) {
        line.incomplete = true;
        continue;
      }
      line.needed += amount;
      needed += amount;
      if (line.roll && (project.stage === "ready" || project.stage === "active")) {
        line.reserved += amount;
        reserved += amount;
      }
    }
  }
  const reservations = new Map<string, number>();
  const lines = Array.from(groups.values(), line => {
    if (line.reserved) reservations.set(line.id, line.reserved / 100);
    const weight = line.roll?.remainingGrams;
    const remaining = weight != null && Number.isFinite(weight) ? weight : null;
    const shortage = remaining == null ? 0 : Math.max(0, line.needed - Math.round(remaining * 100)) / 100;
    return { ...line, remaining, shortage, needed: line.needed / 100, reserved: line.reserved / 100 };
  }).sort((a, b) => b.shortage - a.shortage || Number(!!a.roll) - Number(!!b.roll) || b.needed - a.needed);
  return { lines, reservations, needed: needed / 100, reserved: reserved / 100 };
}
