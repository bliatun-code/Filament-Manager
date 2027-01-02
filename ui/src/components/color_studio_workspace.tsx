import { Bookmark, Check, CircleAlert, Columns2, FilePlus2, Lock, LockOpen, RotateCcw, RotateCw, Sparkles, Blend, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { changedColors, originalColors, STUDIO_VARIANT_LIMIT, studioAms, studioIdeas, studioLines, studioStock, studioVariants, type Colors, type Variant } from "../lib/color_studio";
import { formatSpoolReference } from "../lib/display_format";
import { useI18n } from "../lib/i18n";
import { printFinish, printFinishLabels } from "../lib/inventory_color_map";
import { formatDisplayGrams } from "../lib/number_display";
import { materialLabel, projectMaterialType } from "../lib/project_filament";
import type { StudioModel, StudioProps } from "./color_studio";
import { ColorStudioViewer } from "./color_studio_viewer";

type Workspace = StudioProps & {
  model: StudioModel;
  busy: boolean;
  onChange: (colors: Colors) => void;
  onSlice: () => void;
  onError: (message: string) => void;
  children: (plan: ReturnType<typeof studioAms>) => ReactNode;
};
const button = "studio-button app-soft-control";
const changed = (base: Colors, colors: Colors) => Object.keys(changedColors(base, colors)).length > 0;

export function StudioWorkspace({ model, scope, client, rolls, reservations, busy, onChange, onSlice, onError, children }: Workspace) {
  const { t, locale } = useI18n();
  const { colors, geometry, base, project, preview } = model;
  const plate = project.plates.find(p => p.index === model.plate)!;
  const priced = preview.plates.find(p => p.index === model.plate) ?? plate;
  const estimatedColors = useMemo(() => originalColors(preview), [preview]);
  const stock = useMemo(() => studioStock(rolls, reservations), [rolls, reservations]);
  const lines = useMemo(() => studioLines(priced, colors, stock), [priced, colors, stock]);
  const [selected, select] = useState<number>();
  const current = lines.find(line => line.m.id === selected) ?? lines[0];
  const [locked, lock] = useState(new Set<number>());
  const [printed, print] = useState(true);
  const [enough, restrict] = useState(false);
  const [round, setRound] = useState(0);
  const [style, setStyle] = useState("");
  const [compare, setCompare] = useState(false);
  const [against, setAgainst] = useState("");
  const [name, setName] = useState("");
  const variants = useMemo(() => studioVariants(scope, project.digest, base), [scope, project.digest, base]);
  const [saved, setSaved] = useState(variants.read);
  const other = saved.find(item => item.name === against);
  const sliced = !!lines.length && lines.every(line => line.grams != null);
  const onlyEnough = sliced && enough && !!reservations;
  const ideas = useMemo(() => studioIdeas(priced, colors, locked, stock, onlyEnough), [priced, colors, locked, stock, onlyEnough]);
  const original = t("studio.original", "Original");
  const custom = t("inventory.colorPalette", "Palette");
  const compareLabel = t("studio.compare", "Compare");
  const texture = t("inventory.printTexture", "Print texture");
  const finishNames = printFinishLabels(t);
  const finishes = useMemo(() => Object.fromEntries(lines.map(line => [line.m.id,
    line.roll ? printFinish(line.roll) : line.shade?.finishes[0] ?? "standard"])), [lines]);
  const compareFinishes = useMemo(() => compare ? Object.fromEntries(studioLines(plate, other?.colors ?? base, stock)
    .map(line => [line.m.id, line.roll ? printFinish(line.roll) : line.shade?.finishes[0] ?? "standard"])) : undefined,
  [compare, plate, other, base, stock]);
  const labels = { nature: t("inventory.inspireNature", "Nature"), retro: t("inventory.inspireRetro", "Retro"),
    pastel: t("inventory.inspirePastel", "Pastel"), neon: t("inventory.inspireNeon", "Neon") };
  const edited = changed(base, colors);
  const provisional = changed(estimatedColors, colors);
  const free = lines.filter(line => !locked.has(line.m.id) && line.key);
  const grams = (amount?: number | null) => amount == null ? "—" : formatDisplayGrams(amount, locale, { maximumFractionDigits: 2 });
  const needs = t("inventory.amsNeeded", "Needed (g)");
  const supply = t("studio.free", "Free on roll");
  const options = current && stock.shades(current.m).filter(shade => {
    if (!onlyEnough) return true;
    const trial = studioLines(priced, { ...colors, [current.m.id]: shade.key }, stock);
    return trial.find(line => line.m.id === current.m.id)?.enough;
  });
  function apply(next: Colors, label = "") {
    setStyle(label);
    onChange(next);
  }
  function store(next: Variant[]) {
    if (!variants.save(next)) {
      onError(t("inventory.paletteSaveError", "Could not save changes."));
      return false;
    }
    setSaved(next);
    onError("");
    return true;
  }
  return <>
    <fieldset className="studio-layout" disabled={busy}>
      <section className="studio-stage" aria-label={t("inventory.threePreview", "Preview 3MF")}>
        <div className="studio-tools">
          <button type="button" className="studio-button app-primary-action" disabled={!ideas.length}
            title={!ideas.length ? t("inventory.inspireNeedsColors", "Show at least two solid colors in stock to get suggestions.") : undefined}
            onClick={() => {
              const idea = ideas[round % ideas.length];
              apply(idea.colors, labels[idea.style]);
              setRound(round + 1);
            }}>
            <Sparkles size={16} aria-hidden="true" />{t("inventory.inspireMe", "Inspire me")}
          </button>
          <button type="button" className={button} aria-pressed={compare} onClick={() => setCompare(!compare)}>
            <Columns2 size={16} aria-hidden="true" />{compareLabel}
          </button>
          <button type="button" className={button} aria-pressed={printed} onClick={() => print(!printed)} title={texture}>
            <Blend size={16} aria-hidden="true" />{texture}
          </button>
          <button type="button" className={button} disabled={!edited} onClick={() => apply(base)}>
            <RotateCcw size={15} aria-hidden="true" />{original}
          </button>
        </div>
        <div className="studio-scene">
          <ColorStudioViewer model={geometry} colors={colors} printed={printed} finishes={finishes} compareFinishes={compareFinishes}
            compare={compare ? other?.colors ?? base : undefined}
            onPick={id => { if (lines.some(line => line.m.id === id)) select(id); }} />
          <div className="studio-captions" aria-live="polite">
            {compare && (saved.length ? <select aria-label={compareLabel} className="app-soft-control rounded-lg border px-2 py-1"
              value={other?.name ?? ""} onChange={e => setAgainst(e.target.value)}>
              <option value="">{original}</option>
              {saved.map(v => <option key={v.name}>{v.name}</option>)}
            </select> : <span>{original}</span>)}
            <span>{style || (edited ? custom : original)}</span>
          </div>
        </div>
      </section>
      <aside className="studio-side">
        <div className="studio-line">
          <h3 className="font-semibold">{custom} · {lines.length}</h3>
          <button type="button" className={button} disabled={free.length < 2} onClick={() => {
            const next = { ...colors };
            free.forEach(({ m }, i) => { next[m.id] = free[(i + 1) % free.length].key; });
            apply(next);
          }}><RotateCw size={14} aria-hidden="true" />{t("inventory.rotateColors", "Rotate colors")}</button>
        </div>
        <div className="studio-row studio-head"><span>{t("inventory.material", "Material")}</span><span>{needs}</span><span>{supply}</span></div>
        {lines.map(({ m, key, available, grams: amount, enough: ok, combined, roll }) => {
          const keep = locked.has(m.id);
          const label = keep ? t("studio.unlock", "Unlock color") : t("studio.lock", "Lock color");
          const material = materialLabel(projectMaterialType(m), locale, m.material) || t("common.unknown", "Unknown");
          const info = [material, key, roll && formatSpoolReference(roll.id), roll?.filamentName, roll?.colorName].filter(Boolean).join(" · ");
          return <div className="studio-row" key={m.id} data-selected={m.id === current?.m.id}>
            <button type="button" className="studio-select app-control-focus" aria-pressed={m.id === current?.m.id} title={info}
              data-testid={"studio-color-" + m.id} onClick={() => select(m.id)}>
              <span className="flex min-w-0 items-center gap-2">
                <span className="studio-chip" style={{ backgroundColor: key }} />
                <span className="min-w-0 text-left">{m.id} · {material}<small className="block">{key}</small></span>
              </span>
              <span>{grams(amount)}</span>
              <span>{grams(available)}
                {ok === false && <CircleAlert size={14} className="ml-1 inline text-amber-700 dark:text-amber-400" aria-label={t("inventory.plateWaiting", "Waiting for filament")} />}
                {ok === true && <Check size={14} className="ml-1 inline text-emerald-700 dark:text-emerald-400" aria-label={t("inventory.statusInStock", "In stock")} />}
              </span>
            </button>
            <button type="button" className="studio-lock app-control-focus" aria-label={label + " · " + m.id} aria-pressed={keep}
              title={label} onClick={() => {
                const next = new Set(locked);
                if (keep) next.delete(m.id); else next.add(m.id);
                lock(next);
              }}>{keep ? <Lock size={16} /> : <LockOpen size={16} />}</button>
            {combined !== amount && m.id === current.m.id &&
              <span className="col-span-full px-2 pb-1">{t("inventory.total", "Total")} · {grams(combined)}</span>}
          </div>;
        })}
        {project.plates.length > 1 && <p className="studio-hint">{t("studio.global", "Changing a filament color affects every plate that uses it.")}</p>}
        <div className="studio-line">
          <span>{sliced ? <>{t("inventory.total", "Total")} · {grams(priced.grams)}</> : t("inventory.threeUnsliced", "No sliced estimates")}</span>
          <button type="button" className={button} onClick={onSlice}>
            <FilePlus2 size={15} aria-hidden="true" />{t("inventory.addEstimates", "Add G-code estimates")}
          </button>
        </div>
        {!sliced ? <p className="studio-hint">{t("studio.hint", "Choose your printer in Bambu Studio, save the model and slice all plates for estimates.")}</p>
          : provisional && <p className="studio-hint">{t("studio.reslice", "These estimates use the original colors. Slice again to confirm the amounts.")}</p>}
        <label className="flex min-h-9 items-center gap-2">
          <input type="checkbox" disabled={!sliced || !reservations} checked={onlyEnough} onChange={e => restrict(e.target.checked)} />
          {t("studio.enough", "Only colors with enough on one roll")}
        </label>
        <hr />
        {current && <>
          <div className="studio-line">
            <label className="flex items-center gap-2 font-semibold">
              <input type="color" disabled={!current.key || locked.has(current.m.id)} value={current.key ?? "#888888"}
                onChange={e => apply({ ...colors, [current.m.id]: e.target.value.toUpperCase() })} />
              {current.key ?? t("common.unknown", "Unknown")}
            </label>
            {current.roll && <span>{formatSpoolReference(current.roll.id)} · {current.roll.colorName} · {finishNames[printFinish(current.roll)]}</span>}
          </div>
          {!reservations && <p>{t("inventory.error.loadSpools", "Could not load inventory spools.")}</p>}
          {!options?.length && reservations && <p>{t("inventory.plateWaiting", "Waiting for filament")}</p>}
          <div className="studio-swatches">
            {options?.map(shade => {
              const { roll, available } = stock.supply(shade);
              const info = [shade.key, roll?.colorName, roll?.filamentName, roll && formatSpoolReference(roll.id), grams(available)].filter(Boolean).join(" · ");
              return <button type="button" key={shade.key} disabled={!current.key || locked.has(current.m.id)}
                className="app-control-focus" title={info} aria-label={info} aria-pressed={current.key === shade.key}
                style={{ backgroundColor: shade.key }} onClick={() => apply({ ...colors, [current.m.id]: shade.key })}>
                {current.key === shade.key && <Check size={18} className="rounded-full bg-black/70 p-0.5 text-white" />}
              </button>;
            })}
          </div>
        </>}
        <hr />
        <div className="studio-line"><h3 className="font-semibold">{t("studio.variants", "Saved variants")} · {saved.length}/{STUDIO_VARIANT_LIMIT}</h3>
          <span>{t("settings.thisDevice", "This device")}</span></div>
        <form className="studio-line" onSubmit={e => {
          e.preventDefault();
          if (!name.trim()) return;
          if (saved.some(v => v.name.toLowerCase() === name.trim().toLowerCase())) return onError(t("inventory.paletteConflict", "Choose another name."));
          if (store([{ name: name.trim(), colors }, ...saved])) setName("");
        }}>
          <input className="app-soft-control app-control-focus min-h-9 min-w-0 flex-1 rounded-lg border px-2" value={name} maxLength={60}
            aria-label={t("inventory.paletteName", "Palette name")} placeholder={t("inventory.paletteName", "Palette name")} onChange={e => setName(e.target.value)} />
          <button type="submit" className={button} disabled={!name.trim() || !scope || saved.length >= STUDIO_VARIANT_LIMIT}><Bookmark size={15} aria-hidden="true" />{t("common.save", "Save")}</button>
        </form>
        {saved.map(item => <div className="studio-line" key={item.name}>
          <button type="button" className={button + " min-w-0 flex-1"} onClick={() => apply(item.colors, item.name)}>
            {Object.values(item.colors).slice(0, 5).map((color, i) => <span key={i} className="size-4 shrink-0 rounded-full border" style={{ backgroundColor: color }} />)}
            <span className="truncate">{item.name}</span>
          </button>
          <button type="button" className={button} aria-label={t("common.remove", "Remove") + " · " + item.name}
            onClick={() => { if (store(saved.filter(v => v !== item)) && other === item) setAgainst(""); }}><Trash2 size={15} /></button>
        </div>)}
      </aside>
    </fieldset>
    <div className="studio-footer">
      <div className="min-w-0 flex-1 text-xs">
        {project.printer && <span>{t("inventory.printProfile", "Print profile")} · {project.printer}</span>}
        {client && <p>{t("printers.usageUpload", "Saving sends the file to the paired host for verification.")}</p>}
      </div>
      <div className="studio-tools">{children(studioAms(lines, provisional))}</div>
    </div>
  </>;
}
