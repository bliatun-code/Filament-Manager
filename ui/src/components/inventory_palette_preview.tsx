import { useId } from "react";
import { Box, RotateCw, X } from "lucide-react";
import { parseSwatchSpec } from "../lib/color_utils";
import { useI18n } from "../lib/i18n";
import { complementaryShades, printFinishLabels, type StockShade } from "../lib/inventory_color_map";
import { motifs, paletteSize, type Motif } from "../lib/inventory_palette_library";
import { ColorMapSwatch } from "./inventory_print_surface";

// Each relief uses the same four color slots, starting with the background.
// Hard stops represent coextruded colors, smooth stops represent gradients.
export function PaletteArtwork({ colors, motif }: { colors: string[]; motif: Motif }) {
  const id = useId();
  const fills = colors.map((key, i) => key.startsWith("#") ? key : `url(#${id}-color-${i})`);
  const [sky, sun = sky, peak = sun, forest = colors.length === 2 ? sky : peak] = fills;
  return (
    <svg viewBox="0 0 360 202" aria-hidden="true" className="block w-full rounded-xl shadow-md">
      <defs>
        {colors.map((key, i) => {
          const { kind, colors } = parseSwatchSpec(key);
          if (kind === "solid") return null;
          return (
            <linearGradient key={key} id={`${id}-color-${i}`} x2="100%" y2="50%">
              {kind === "gradient" && colors.map((color, j) => <stop key={j} offset={j / (colors.length - 1)} stopColor={color} />)}
              {kind === "multi" && colors.flatMap((color, j) => [j, j + 1].map(stop =>
                <stop key={`${j}-${stop}`} offset={stop / colors.length} stopColor={color} />))}
            </linearGradient>
          );
        })}
        <linearGradient id={`${id}-light`} x2="35%" y2="100%">
          <stop stopColor="white" stopOpacity=".22" /><stop offset=".55" stopColor="white" stopOpacity="0" />
          <stop offset="1" stopColor="black" stopOpacity=".14" />
        </linearGradient>
        <pattern id={`${id}-lines`} width="3" height="3" patternUnits="userSpaceOnUse">
          <path d="M0 0H3" stroke="black" strokeOpacity=".12" />
        </pattern>
        <filter id={`${id}-raised`} x="-20%" y="-25%" width="140%" height="160%">
          <feDropShadow dx="0" dy="3" stdDeviation="2" floodOpacity=".35" />
        </filter>
        <path id={`${id}-tree`} d="M0 0l-9 23h4l-9 17h6l-11 18h16v8h6v-8h16L8 40h6L5 23h4Z" />
      </defs>
      <rect width="360" height="202" fill={sky} />
      {motif === "orbit" ? (
        <g filter={`url(#${id}-raised)`}>
          <g fill={peak}>
            {[[29,53],[78,31],[300,125],[325,165],[238,25],[119,177],[43,147],[288,68]].map(([x,y]) =>
              <path key={x} transform={`translate(${x} ${y})`} d="M0 -8 2 -2 8 0 2 2 0 8 -2 2 -8 0 -2 -2Z" />)}
            <circle cx="54" cy="90" r="10" /><circle cx="302" cy="33" r="19" />
          </g>
          <g transform="translate(180 101) rotate(-19)">
            <ellipse rx="139" ry="28" stroke={peak} strokeWidth="9" fill="none" />
            <circle r="82" fill={sun} />
            <clipPath id={`${id}-planet`}><circle r="82" /></clipPath>
            <g clipPath={`url(#${id}-planet)`}>
              <path d="M-85 -59Q-16 -34 90 -60V-46Q-15 -21 -85 -45Z M-85 -33Q-20 -11 85 -31V-25Q0 -5 -85 -27Z M-85 44Q0 59 85 40V53Q0 72 -85 57Z" fill={forest} />
              <path d="M-89 10Q0 31 89 5V25Q0 49 -89 27Z" fill={peak} />
              <path d="M17 -90C88 -13 29 74 -48 78L70 109 112 -92Z" fill="black" opacity=".22" />
            </g>
            <path d="M-139 0A139 28 0 0 0 139 0" stroke={peak} strokeWidth="9" fill="none" />
            <path d="M-151 0A151 39 0 0 0 151 0" stroke={forest} strokeLinecap="round" strokeWidth="5" fill="none" />
          </g>
        </g>
      ) : motif === "lighthouse" ? (
        <g filter={`url(#${id}-raised)`}>
          <circle cx="99" cy="92" r="58" fill={sun} />
          <path d="M0 110H360V202H0Z" fill={forest} />
          <path d="M0 127Q28 112 63 127T127 127T190 127V202H0Z" fill={sky} />
          <path d="M63 117h69m-78 15h71m-36 13h56m-82 16h42m-33 17h25" stroke={sun} strokeWidth="5" strokeLinecap="round" />
          <path d="M0 166Q37 142 87 178T184 167V202H0Z M108 202L169 148 212 139 247 109 308 112 360 84V202Z" fill={forest} />
          <path d="M233 132 250 56H281L293 131Z" fill={peak} />
          <path d="M245 77H284L287 93H241Z M237 111H290L293 132H233Z" fill={sun} />
          <path d="M268 56H281L293 131H275Z" fill="black" opacity=".2" />
          <path fill={forest} d="M241 51H289V61H241Z M243 30 265 11 287 30Z" />
          <path fill={sun} stroke={peak} strokeWidth="5" d="M252 32H278V50H252Z" />
          <path d="M248 37 136 12V58L248 43Z" fill={peak} opacity=".36" />
          <path d="M44 48Q54 45 60 54Q66 43 76 43M129 68Q141 64 146 72Q151 63 159 64" fill="none" stroke={forest} strokeLinecap="round" strokeWidth="4" />
          <path d="M166 170 217 146 233 149 253 138M211 183 260 164 277 168 354 139M305 187 344 177" stroke={peak} strokeWidth="5" fill="none" />
        </g>
      ) : <>
        <g filter={`url(#${id}-raised)`} fill={sun}>
          <circle cx="260" cy="67" r="41" />
          <path d="M34 39h45m-23 9h48m66-20h24m-15 8h33" stroke={sun} strokeWidth="4" strokeLinecap="round" />
        </g>
        <g filter={`url(#${id}-raised)`}>
          <path fill={peak} d="M0 115 55 68 78 83 132 31 199 103 224 85 254 110 312 62 360 99V202H0Z" />
          <path fill="black" opacity=".21" d="M132 31 199 103 157 135 146 89 122 106 144 70ZM312 62 360 99V150L298 112 320 99Z" />
          <path fill={sun} d="M93 69 132 31 174 76 147 63 141 73 125 56 117 68 112 62Z M286 84 312 62 339 83 315 75 305 84 303 77Z" />
          <path fill={sky} d="M0 129Q89 109 173 126T360 116V202H0Z" />
          <path stroke={sun} strokeWidth="4" strokeLinecap="round" d="M224 139h50m-66 9h40m-13 9h31m-78 11h36" />
        </g>
        <g fill={forest} filter={`url(#${id}-raised)`}>
          <path d="M0 127Q70 139 132 171Q183 197 264 161L360 114V202H0Z" />
          {[[8,55,1.4],[43,83,1.1],[73,114,.7],[106,127,.6],[272,131,.5],[297,89,1],[332,55,1.25],[354,81,.9]].map(([x,y,k]) =>
            <use key={x} href={`#${id}-tree`} transform={`translate(${x} ${y}) scale(${k})`} />)}
        </g>
      </>}
      <rect width="360" height="202" fill={`url(#${id}-lines)`} />
      <rect width="360" height="202" fill={`url(#${id}-light)`} />
    </svg>
  );
}

export function InventoryPalettePreview({ onModel, palette, shades, onChange, motif, onMotif, printed }: {
  onModel: () => void;
  printed: boolean;
  motif: Motif;
  onMotif: (value: Motif) => void;
  palette: StockShade[];
  shades: StockShade[];
  onChange: (keys: string[]) => void;
}) {
  const { t } = useI18n();
  const finishes = printFinishLabels(t);
  const keys = palette.map(item => item.key);
  const suggestions = palette.length < paletteSize ? complementaryShades(shades, palette) : [];
  const label = (shade: StockShade) => shade.rolls[0]?.colorName || shade.key;
  const describe = (shade: StockShade) => [label(shade), shade.key,
    printed && shade.finishes.map(finish => finishes[finish]).join(", ")].filter(Boolean).join(" · ");
  const titles = {
    mountains: t("inventory.mountains", "Mountains"),
    lighthouse: t("inventory.lighthouse", "Lighthouse"),
    orbit: t("inventory.orbit", "Orbit"),
  };
  return (
    <section className="min-w-0 rounded-2xl border border-[var(--app-theme-subtle-border)] bg-[var(--app-theme-subtle-background)] p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 aria-live="polite" className="text-sm font-semibold">{t("inventory.colorPalette", "Palette")} · {keys.length}/{paletteSize}</h3>
        <button type="button" disabled={keys.length < 2} onClick={() => onChange([...keys.slice(1), keys[0]])}
          className="app-control-focus app-soft-control inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 text-xs disabled:opacity-50">
          <RotateCw size={15} aria-hidden="true" />{t("inventory.rotateColors", "Rotate colors")}
        </button>
      </div>
      {keys.length > 0 && <PaletteArtwork colors={keys} motif={motif} />}
      <div className="mt-3 flex flex-wrap gap-1">
        {motifs.map(value => <button type="button" key={value}
          className="app-control-focus app-soft-control min-h-9 flex-1 rounded-lg border px-2 text-xs font-semibold [overflow-wrap:anywhere] aria-pressed:!bg-[var(--app-theme-primary-action-background)] aria-pressed:!text-[var(--app-theme-primary-action-text)]"
          aria-pressed={motif === value} onClick={() => onMotif(value)}>{titles[value]}</button>)}
        <button type="button" data-testid="palette-my-model" onClick={onModel}
          className="app-control-focus app-soft-control inline-flex min-h-9 flex-auto items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold">
          <Box aria-hidden="true" size={16} />{t("studio.model", "My model")}
        </button>
      </div>
      <p className="my-3 text-xs leading-5">{t("inventory.paletteHint", "Choose up to four colors. The first sets the background.")}</p>
      <ol className="grid grid-cols-4 gap-2">
        {Array.from({ length: paletteSize }, (_, i) => {
          const color = palette[i];
          const shade = printed && color ? shades.find(item => item.key === color.key) ?? color : color;
          return <li key={i} className="min-w-0">
            {shade ? (
              <button type="button" title={shade.key} aria-label={`${t("common.remove", "Remove")} · ${describe(shade)}`}
                onClick={() => onChange(keys.filter(key => key !== shade.key))}
                className="app-control-focus relative block w-full rounded-lg">
                <ColorMapSwatch shade={shade} className="h-11 rounded-lg" />
                <X size={18} aria-hidden="true" className="absolute right-1 top-1 rounded-full bg-black/75 p-0.5 text-white" />
                <span className="mt-1 block truncate text-xs">{label(shade)}</span>
              </button>
            ) : <span className="grid h-11 place-items-center rounded-lg border border-dashed text-sm opacity-60">{i+1}</span>}
          </li>;
        })}
      </ol>
      {palette.some(shade => !shade.rolls.length) && <p role="status" className="mt-2 text-xs [overflow-wrap:anywhere]">
        {t("inventory.shadeMissing", "Not in stock")} · {palette.filter(shade => !shade.rolls.length).map(shade => shade.key).join(", ")}
      </p>}
      {suggestions.length > 0 && <>
        <h4 className="mb-2 mt-4 text-sm font-semibold">{t("inventory.complementaryShades", "Complementary shades")}</h4>
        <div className="grid grid-cols-4 gap-2">
          {suggestions.map(shade => <button key={shade.key} type="button" title={shade.key}
            aria-label={`${t("common.add", "Add")} · ${describe(shade)}`}
            className="app-control-focus min-w-0 rounded-lg" onClick={() => onChange([...keys, shade.key])}>
            <ColorMapSwatch shade={shade} className="h-11 rounded-lg" />
            <span className="mt-1 block truncate text-xs">{label(shade)}</span>
          </button>)}
        </div>
      </>}
    </section>
  );
}
