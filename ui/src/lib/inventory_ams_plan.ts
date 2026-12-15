import type { StockShade } from "./inventory_color_map";
import { paletteSize } from "./inventory_palette_library";

export type AmsPlan = {
  slots: (string | null)[];
  rolls: Record<string, string>;
  grams: Record<string, string>;
};

export function initialPlan(keys: string[]): AmsPlan {
  return {
    slots: Array.from({ length: paletteSize }, (_, i) => keys[i] ?? null),
    rolls: {},
    grams: {},
  };
}

export function moveColor(plan: AmsPlan, from: number, to: number): AmsPlan {
  const slots = [...plan.slots];
  [slots[from], slots[to]] = [slots[to], slots[from]];
  return { ...plan, slots };
}

export function planRows(plan: AmsPlan, palette: StockShade[], material: string, reservations?: ReadonlyMap<string, number>) {
  return plan.slots.map(key => {
    const shade = palette.find(item => item.key === key);
    if (!shade) return null;
    const choices = shade.rolls.filter(roll => roll.remainingGrams == null || roll.remainingGrams > 0);
    // Never replace an explicit selection if its physical roll disappears.
    const chosen = plan.rolls[shade.key];
    const roll = chosen !== undefined ? choices.find(item => item.id === chosen)
      : choices.length === 1 && (!material || material === choices[0].material) ? choices[0] : undefined;
    const input = plan.grams[shade.key] ?? "";
    const needed = Number(input.replace(",", "."));
    const remaining = roll?.remainingGrams;
    const reserved = roll ? reservations?.get(roll.id) ?? 0 : 0;
    const balance = Number.isFinite(needed) && needed > 0 &&
      remaining != null && Number.isFinite(remaining) ? Math.round((remaining - needed - reserved) * 100) / 100 : null;
    return { shade, choices, roll, input, reserved, balance };
  });
}
