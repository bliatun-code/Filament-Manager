import { createContext } from "react";
import { tagKey } from "../lib/project_tags";

export const TagPalette = createContext(new Map<string, string>());

const shades = [
  "bg-teal-500/15 text-teal-900 dark:text-teal-200",
  "bg-violet-500/15 text-violet-900 dark:text-violet-200",
  "bg-sky-500/15 text-sky-900 dark:text-sky-200",
  "bg-amber-500/15 text-amber-900 dark:text-amber-200",
  "bg-rose-500/15 text-rose-900 dark:text-rose-200",
];

export function tagClass(label: string) {
  let hash = 0;
  for (const char of tagKey(label)) hash = (hash * 53 + char.codePointAt(0)!) >>> 0;
  return "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold [overflow-wrap:anywhere] " + shades[hash % shades.length];
}

export function tagStyle(hex?: string) {
  if (!hex) return;
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return { backgroundColor: hex, color: 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff" };
}
