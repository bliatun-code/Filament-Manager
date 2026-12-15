import { colorCoordinates, type StockShade } from "./inventory_color_map";

// Each reference lists background, highlight, midground and foreground.
// Reference colors are never returned as substitutes for missing inventory.
const styles = {
  nature: [
    ["#94CAE0", "#FFE1A6", "#568E72", "#183C36"],
    ["#F5BF8B", "#FFF0CA", "#A35430", "#353928"],
    ["#103656", "#CEFAEC", "#34BF98", "#151F30"],
  ],
  retro: [
    ["#FFE1B5", "#DE4736", "#F69820", "#22575C"],
    ["#256467", "#FEBD35", "#F4E9C9", "#8D392E"],
    ["#672F47", "#FEB043", "#F47453", "#28223D"],
  ],
  pastel: [
    ["#FFD0D9", "#FFF1B7", "#B4B5F6", "#6997BA"],
    ["#ACE2D6", "#FFF3E0", "#FFC491", "#BD80A2"],
    ["#C4B5FF", "#FFDBB1", "#99DFEB", "#7E73BB"],
  ],
  neon: [
    ["#251746", "#FE3C9B", "#00E6ED", "#141225"],
    ["#112842", "#CEF91F", "#9B53FF", "#0A1017"],
    ["#4E1CA8", "#00F7B4", "#FD4171", "#19163E"],
  ],
};

export type PaletteIdea = { style: keyof typeof styles; colors: string[] };
type Point = NonNullable<StockShade["point"]>;
type Solid = StockShade & { point: Point };

function distance(a: Point, b: Point) {
  return Math.hypot(a.light - b.light, a.a - b.a, a.b - b.b);
}

function match(reference: string[], available: Solid[]) {
  const chosen: Solid[] = [];
  for (const hex of reference) {
    if (chosen.length === available.length) break;
    const target = colorCoordinates(hex);
    let best: Solid | undefined;
    let score = Infinity;
    for (const shade of available) {
      if (chosen.includes(shade)) continue;
      // Discourage near-identical neighbors that hide the artwork's relief.
      let cost = distance(shade.point, target);
      for (const previous of chosen) {
        cost += Math.max(0, 0.14 - distance(previous.point, shade.point)) * 1.5;
      }
      if (cost < score) {
        best = shade;
        score = cost;
      }
    }
    if (best) chosen.push(best);
  }
  return chosen.map(shade => shade.key);
}

export function paletteIdeas(shades: StockShade[]): PaletteIdea[][] {
  const available = shades.filter((shade): shade is Solid => !!shade.point &&
    shade.rolls.some(roll => roll.remainingGrams == null || roll.remainingGrams > 0));
  if (available.length < 2) return [];

  const rounds: PaletteIdea[][] = [];
  const seen = new Set<string>();
  for (let i = 0; i < styles.nature.length; i++) {
    const ideas: PaletteIdea[] = [];
    for (const style of Object.keys(styles) as PaletteIdea["style"][]) {
      const colors = match(styles[style][i], available);
      const key = colors.join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      ideas.push({ style, colors });
    }
    if (ideas.length) rounds.push(ideas);
  }
  return rounds;
}
